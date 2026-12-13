import { Router } from 'express';
import { z } from 'zod';
import { loginSchema, registerSchema } from '@printq/shared';
import { query, withTransaction } from '../db/index.js';
import {
  generateRandomToken,
  hashPassword,
  newId,
  sha256Hex,
  slugifyShopName,
  verifyPassword,
} from '../utils/crypto.js';
import { requireOwnerAuth, signOwnerJwt } from '../middleware/auth.js';
import { config } from '../config.js';
import { logAudit } from '../services/audit.js';

export const authRouter = Router();

function setAuthCookie(res: import('express').Response, token: string): void {
  res.cookie('printq_token', token, {
    httpOnly: true,
    sameSite: config.nodeEnv === 'production' ? 'none' : 'lax',
    secure: config.nodeEnv === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

authRouter.post('/register', async (req, res) => {
  try {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data' });
      return;
    }
    const { shopName, ownerName, email, phone, password, address } = parsed.data;
    const normalizedEmail = email.toLowerCase();

    const existing = await query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [normalizedEmail]);
    if (existing.rowCount > 0) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }

    const userId = newId();
    const shopId = newId();
    const printerId = newId();
    const shopSlug = slugifyShopName(shopName);
    const qrId = generateRandomToken(9);
    const passwordHash = await hashPassword(password);

    await withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO users (id, name, email, phone, password_hash)
         VALUES ($1, $2, $3, $4, $5)`,
        [userId, ownerName, normalizedEmail, phone, passwordHash]
      );

      await tx.query(
        `INSERT INTO shops (id, owner_id, shop_name, shop_slug, address, qr_code_identifier)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [shopId, userId, shopName, shopSlug, address || null, qrId]
      );

      await tx.query(
        `INSERT INTO printers (id, shop_id, printer_name, connection_type, connection_status, capabilities_json)
         VALUES ($1, $2, 'Browser Print Dialog (Default)', 'browser', 'online', '{"duplex":true,"colour":true}'::jsonb)`,
        [printerId, shopId]
      );
    });

    const token = signOwnerJwt({ userId, shopId, email: normalizedEmail });
    setAuthCookie(res, token);

    await logAudit({
      shopId,
      actorType: 'owner',
      action: 'shop_registered',
      metadata: { shopSlug },
    });

    const shopRes = await query(`SELECT * FROM shops WHERE id = $1`, [shopId]);
    res.status(201).json({
      token,
      user: { id: userId, name: ownerName, email: normalizedEmail, phone },
      shop: formatShopRow(shopRes.rows[0]),
    });
  } catch (err) {
    console.error('[Register Error]', err);
    res.status(500).json({ error: 'Registration failed' });
  }
});

authRouter.post('/login', async (req, res) => {
  try {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }
    const email = parsed.data.email.toLowerCase();
    const userRes = await query<{
      id: string;
      name: string;
      email: string;
      phone: string;
      password_hash: string;
    }>(`SELECT id, name, email, phone, password_hash FROM users WHERE email = $1`, [email]);

    if (userRes.rowCount === 0) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }
    const user = userRes.rows[0];
    const ok = await verifyPassword(parsed.data.password, user.password_hash);
    if (!ok) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const shopRes = await query(`SELECT * FROM shops WHERE owner_id = $1 LIMIT 1`, [user.id]);
    if (shopRes.rowCount === 0) {
      res.status(404).json({ error: 'No shop associated with this account' });
      return;
    }
    const shop = formatShopRow(shopRes.rows[0]);
    const token = signOwnerJwt({ userId: user.id, shopId: shop.id, email: user.email });
    setAuthCookie(res, token);

    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, phone: user.phone },
      shop,
    });
  } catch (err) {
    console.error('[Login Error]', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie('printq_token', { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', requireOwnerAuth, async (req, res) => {
  const userRes = await query<{ id: string; name: string; email: string; phone: string }>(
    `SELECT id, name, email, phone FROM users WHERE id = $1`,
    [req.auth!.userId]
  );
  const shopRes = await query(`SELECT * FROM shops WHERE id = $1`, [req.auth!.shopId]);
  if (userRes.rowCount === 0 || shopRes.rowCount === 0) {
    res.status(404).json({ error: 'Account not found' });
    return;
  }
  res.json({
    user: userRes.rows[0],
    shop: formatShopRow(shopRes.rows[0]),
  });
});

authRouter.post('/forgot-password', async (req, res) => {
  const schema = z.object({ email: z.string().email() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email is required' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const userRes = await query<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email]);
  let devResetToken: string | undefined;

  if (userRes.rowCount > 0) {
    const rawToken = generateRandomToken(24);
    const tokenHash = sha256Hex(rawToken);
    await query(
      `UPDATE users
       SET reset_token_hash = $1,
           reset_token_expires_at = NOW() + INTERVAL '30 minutes'
       WHERE id = $2`,
      [tokenHash, userRes.rows[0].id]
    );
    if (config.nodeEnv !== 'production') {
      devResetToken = rawToken;
    }
  }

  res.json({
    ok: true,
    message:
      'If an account exists for that email, password reset instructions have been issued.',
    ...(devResetToken ? { devResetToken } : {}),
  });
});

authRouter.post('/reset-password', async (req, res) => {
  const schema = z.object({
    token: z.string().min(10),
    newPassword: z.string().min(8).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid reset token and new password (min 8 chars) required' });
    return;
  }

  const tokenHash = sha256Hex(parsed.data.token);
  const userRes = await query<{ id: string }>(
    `SELECT id FROM users WHERE reset_token_hash = $1 AND reset_token_expires_at > NOW()`,
    [tokenHash]
  );
  if (userRes.rowCount === 0) {
    res.status(400).json({ error: 'Reset token is invalid or expired' });
    return;
  }

  const passwordHash = await hashPassword(parsed.data.newPassword);
  await query(
    `UPDATE users
     SET password_hash = $1,
         reset_token_hash = NULL,
         reset_token_expires_at = NULL,
         updated_at = NOW()
     WHERE id = $2`,
    [passwordHash, userRes.rows[0].id]
  );

  res.json({ ok: true, message: 'Password updated successfully. You can now sign in.' });
});

authRouter.patch('/account', requireOwnerAuth, async (req, res) => {
  const schema = z.object({
    name: z.string().trim().min(2).max(100).optional(),
    phone: z.string().trim().min(7).max(25).optional(),
    currentPassword: z.string().optional(),
    newPassword: z.string().min(8).max(128).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid account update' });
    return;
  }

  const { name, phone, currentPassword, newPassword } = parsed.data;
  if (newPassword) {
    if (!currentPassword) {
      res.status(400).json({ error: 'Current password is required to set a new password' });
      return;
    }
    const userRes = await query<{ password_hash: string }>(
      `SELECT password_hash FROM users WHERE id = $1`,
      [req.auth!.userId]
    );
    const valid = await verifyPassword(currentPassword, userRes.rows[0].password_hash);
    if (!valid) {
      res.status(400).json({ error: 'Current password is incorrect' });
      return;
    }
    const newHash = await hashPassword(newPassword);
    await query(`UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [
      newHash,
      req.auth!.userId,
    ]);
  }

  if (name || phone) {
    await query(
      `UPDATE users
       SET name = COALESCE($1, name),
           phone = COALESCE($2, phone),
           updated_at = NOW()
       WHERE id = $3`,
      [name ?? null, phone ?? null, req.auth!.userId]
    );
  }

  const updated = await query<{ id: string; name: string; email: string; phone: string }>(
    `SELECT id, name, email, phone FROM users WHERE id = $1`,
    [req.auth!.userId]
  );
  res.json({ user: updated.rows[0] });
});

export function formatShopRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    shopName: String(row.shop_name),
    shopSlug: String(row.shop_slug),
    address: row.address ? String(row.address) : null,
    welcomeMessage: row.welcome_message ? String(row.welcome_message) : null,
    qrCodeIdentifier: String(row.qr_code_identifier),
    retentionMinutes: Number(row.retention_minutes),
    autoDeleteAfterPrint: Boolean(row.auto_delete_after_print),
    maxFileSizeMb: Number(row.max_file_size_mb),
    maxOrderSizeMb: Number(row.max_order_size_mb),
    maxFilesPerOrder: Number(row.max_files_per_order),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}
