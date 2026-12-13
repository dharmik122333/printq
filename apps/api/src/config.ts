import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '../../.env') });

function parseEncryptionKey(raw?: string): Buffer {
  if (raw && /^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (raw && raw.length >= 32) {
    return crypto.createHash('sha256').update(raw).digest();
  }
  // Ephemeral per-process key in development if none configured
  return crypto.randomBytes(32);
}

export const config = {
  port: Number(process.env.PORT || 4000),
  nodeEnv: process.env.NODE_ENV || 'development',
  appOrigin: process.env.APP_ORIGIN || 'http://localhost:5173',
  apiPublicUrl: process.env.API_PUBLIC_URL || 'http://localhost:4000',
  databaseUrl: process.env.DATABASE_URL || '',
  jwtSecret:
    process.env.JWT_SECRET ||
    (process.env.NODE_ENV === 'production'
      ? (() => {
          throw new Error('JWT_SECRET must be set in production');
        })()
      : 'dev-only-jwt-secret-change-in-production-min-32'),
  fileEncryptionKey: parseEncryptionKey(process.env.FILE_ENCRYPTION_KEY),
  ephemeralDir:
    process.env.EPHEMERAL_DIR ||
    path.join(os.tmpdir(), 'printq-ephemeral-vault'),
  defaultRetentionMinutes: Number(process.env.DEFAULT_RETENTION_MINUTES || 30),
  cleanupIntervalSeconds: Number(process.env.CLEANUP_INTERVAL_SECONDS || 30),
  inMemoryThresholdBytes: Number(process.env.IN_MEMORY_THRESHOLD_BYTES || 512 * 1024),
  failedRetryMinutes: Number(process.env.FAILED_RETRY_MINUTES || 10),
  platformAdminKey: process.env.PLATFORM_ADMIN_KEY || '',
  limits: {
    maxFileSizeMb: Number(process.env.MAX_FILE_SIZE_MB || 25),
    maxOrderSizeMb: Number(process.env.MAX_ORDER_SIZE_MB || 100),
    maxFilesPerOrder: Number(process.env.MAX_FILES_PER_ORDER || 30),
    maxZipExtractMb: Number(process.env.MAX_ZIP_EXTRACT_MB || 80),
    maxZipDepth: Number(process.env.MAX_ZIP_DEPTH || 2),
  },
};
