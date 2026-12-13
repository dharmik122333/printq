import http from 'node:http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { config } from './config.js';
import { initDatabase } from './db/index.js';
import { authRouter } from './routes/auth.js';
import { shopRouter } from './routes/shop.js';
import { jobsRouter } from './routes/jobs.js';
import { adminRouter } from './routes/admin.js';
import { attachWebSocketServer } from './realtime/wsHub.js';
import {
  ensureEphemeralDir,
  runExpirationSweep,
  startCleanupSweeper,
} from './services/ephemeralStorage.js';
import { findLibreOfficeBinary } from './services/officePreview.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  const allowedOrigins = config.appOrigin
    .split(',')
    .map((s) => s.trim().replace(/\/$/, ''))
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        const cleanOrigin = origin.replace(/\/$/, '');
        if (allowedOrigins.includes(cleanOrigin) || config.nodeEnv !== 'production') {
          return cb(null, true);
        }
        return cb(new Error('CORS origin blocked'));
      },
      credentials: true,
      exposedHeaders: ['X-Print-Warnings', 'Content-Disposition'],
    })
  );

  app.use(cookieParser());
  app.use(express.json({ limit: '2mb' }));

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
  });

  const uploadLimiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 45,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.get('/api/health', async (_req, res) => {
    const libreOffice = Boolean(await findLibreOfficeBinary());
    res.json({
      ok: true,
      service: 'printq-api',
      libreOfficeAvailable: libreOffice,
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api/auth', authLimiter, authRouter);
  app.use('/api/shop', shopRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/public/shops', uploadLimiter);
  app.use('/api', jobsRouter);

  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Unhandled API Error]', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

async function main() {
  await initDatabase();
  await ensureEphemeralDir();
  await runExpirationSweep();
  startCleanupSweeper();

  const app = createApp();
  const server = http.createServer(app);
  attachWebSocketServer(server);

  server.listen(config.port, () => {
    console.log(`[PrintQ API] Listening on http://localhost:${config.port}`);
    console.log(`[PrintQ Privacy Vault] Ephemeral dir: ${config.ephemeralDir}`);
  });
}

// Only start server when executed directly (not imported by unit/integration tests)
const isDirectRun =
  process.argv[1] &&
  (process.argv[1].endsWith('index.ts') || process.argv[1].endsWith('index.js'));

if (isDirectRun) {
  main().catch((err) => {
    console.error('[PrintQ Startup Fatal]', err);
    process.exit(1);
  });
}
