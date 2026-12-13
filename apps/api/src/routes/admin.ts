import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { query } from '../db/index.js';

export const adminRouter = Router();

function requirePlatformAdmin(
  req: import('express').Request,
  res: import('express').Response,
  next: import('express').NextFunction
): void {
  const key = req.headers['x-admin-key'];
  if (!config.platformAdminKey || typeof key !== 'string') {
    res.status(403).json({ error: 'Platform admin access is not configured or unauthorized' });
    return;
  }
  const a = Buffer.from(key);
  const b = Buffer.from(config.platformAdminKey);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    res.status(403).json({ error: 'Unauthorized platform admin key' });
    return;
  }
  next();
}

adminRouter.get('/limits', requirePlatformAdmin, async (_req, res) => {
  const r = await query(`SELECT * FROM platform_limits WHERE id = 1`);
  const row = r.rows[0];
  res.json({
    limits: {
      maxFileSizeMb: Number(row.max_file_size_mb),
      maxOrderSizeMb: Number(row.max_order_size_mb),
      maxFilesPerOrder: Number(row.max_files_per_order),
      maxZipExtractMb: Number(row.max_zip_extract_mb),
      maxZipDepth: Number(row.max_zip_depth),
      defaultRetentionMinutes: Number(row.default_retention_minutes),
      updatedAt: String(row.updated_at),
    },
  });
});

adminRouter.patch('/limits', requirePlatformAdmin, async (req, res) => {
  const schema = z.object({
    maxFileSizeMb: z.number().int().min(1).max(250).optional(),
    maxOrderSizeMb: z.number().int().min(5).max(1000).optional(),
    maxFilesPerOrder: z.number().int().min(1).max(200).optional(),
    maxZipExtractMb: z.number().int().min(1).max(500).optional(),
    maxZipDepth: z.number().int().min(0).max(5).optional(),
    defaultRetentionMinutes: z.number().int().min(5).max(1440).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid limits' });
    return;
  }
  const d = parsed.data;
  const updated = await query(
    `UPDATE platform_limits
     SET max_file_size_mb = COALESCE($1, max_file_size_mb),
         max_order_size_mb = COALESCE($2, max_order_size_mb),
         max_files_per_order = COALESCE($3, max_files_per_order),
         max_zip_extract_mb = COALESCE($4, max_zip_extract_mb),
         max_zip_depth = COALESCE($5, max_zip_depth),
         default_retention_minutes = COALESCE($6, default_retention_minutes),
         updated_at = NOW()
     WHERE id = 1
     RETURNING *`,
    [
      d.maxFileSizeMb ?? null,
      d.maxOrderSizeMb ?? null,
      d.maxFilesPerOrder ?? null,
      d.maxZipExtractMb ?? null,
      d.maxZipDepth ?? null,
      d.defaultRetentionMinutes ?? null,
    ]
  );
  const row = updated.rows[0];
  res.json({
    limits: {
      maxFileSizeMb: Number(row.max_file_size_mb),
      maxOrderSizeMb: Number(row.max_order_size_mb),
      maxFilesPerOrder: Number(row.max_files_per_order),
      maxZipExtractMb: Number(row.max_zip_extract_mb),
      maxZipDepth: Number(row.max_zip_depth),
      defaultRetentionMinutes: Number(row.default_retention_minutes),
      updatedAt: String(row.updated_at),
    },
  });
});
