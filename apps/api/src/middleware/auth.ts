import type { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db/index.js';

export interface AuthContext {
  userId: string;
  shopId: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthContext;
    }
  }
}

export function signOwnerJwt(payload: AuthContext): string {
  return jwt.sign(payload, config.jwtSecret, { expiresIn: '7d' });
}

export async function requireOwnerAuth(
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    const cookieToken = req.cookies?.printq_token as string | undefined;
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : undefined;
    const token = cookieToken || bearerToken;

    if (!token) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }

    // CSRF protection for cookie-authenticated mutating requests
    if (!bearerToken && cookieToken && ['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
      const allowed = config.appOrigin
        .split(',')
        .map((s) => s.trim().replace(/\/$/, ''))
        .filter(Boolean);
      const origin = (req.headers.origin || '').replace(/\/$/, '');
      if (config.nodeEnv === 'production' && origin && !allowed.includes(origin)) {
        res.status(403).json({ error: 'CSRF origin check failed' });
        return;
      }
    }

    const decoded = jwt.verify(token, config.jwtSecret) as AuthContext;
    // Verify shop ownership still exists in DB (tenant isolation)
    const check = await query<{ id: string }>(
      `SELECT id FROM shops WHERE id = $1 AND owner_id = $2`,
      [decoded.shopId, decoded.userId]
    );
    if (check.rowCount === 0) {
      res.status(401).json({ error: 'Invalid session or shop ownership' });
      return;
    }

    req.auth = decoded;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired session' });
  }
}
