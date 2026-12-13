import { Router } from 'express';
import { z } from 'zod';
import QRCode from 'qrcode';
import { query } from '../db/index.js';
import { requireOwnerAuth } from '../middleware/auth.js';
import { formatShopRow } from './auth.js';
import { generateRandomToken, newId, sha256Hex } from '../utils/crypto.js';
import { config } from '../config.js';
import { runExpirationSweep } from '../services/ephemeralStorage.js';
import { logAudit } from '../services/audit.js';
import { isAgentConnected } from '../realtime/wsHub.js';

export const shopRouter = Router();

// Public shop lookup by slug or qr_code_identifier (no sensitive owner info)
shopRouter.get('/public/:identifier', async (req, res) => {
  const id = req.params.identifier;
  const shopRes = await query(
    `SELECT id, shop_name, shop_slug, address, welcome_message, qr_code_identifier,
            retention_minutes, auto_delete_after_print, max_file_size_mb, max_order_size_mb, max_files_per_order
     FROM shops
     WHERE shop_slug = $1 OR qr_code_identifier = $1
     LIMIT 1`,
    [id]
  );

  if (shopRes.rowCount === 0) {
    res.status(404).json({ error: 'Printing shop not found' });
    return;
  }

  const s = shopRes.rows[0];
  res.json({
    shop: {
      id: s.id,
      shopName: s.shop_name,
      shopSlug: s.shop_slug,
      address: s.address,
      welcomeMessage: s.welcome_message,
      retentionMinutes: Number(s.retention_minutes),
      autoDeleteAfterPrint: Boolean(s.auto_delete_after_print),
      maxFileSizeMb: Number(s.max_file_size_mb),
      maxOrderSizeMb: Number(s.max_order_size_mb),
      maxFilesPerOrder: Number(s.max_files_per_order),
    },
  });
});

function buildCustomerUploadUrl(shopSlug: string, reqOrigin?: string): string {
  const base = reqOrigin || config.appOrigin;
  return `${base.replace(/\/$/, '')}/shop/${shopSlug}`;
}

shopRouter.get('/qr', requireOwnerAuth, async (req, res) => {
  const shopRes = await query(`SELECT * FROM shops WHERE id = $1`, [req.auth!.shopId]);
  if (shopRes.rowCount === 0) {
    res.status(404).json({ error: 'Shop not found' });
    return;
  }
  const shop = formatShopRow(shopRes.rows[0]);
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const uploadUrl = buildCustomerUploadUrl(shop.shopSlug, originHeader);
  const qrByIdUrl = `${(originHeader || config.appOrigin).replace(/\/$/, '')}/s/${shop.qrCodeIdentifier}`;

  const svg = await QRCode.toString(uploadUrl, {
    type: 'svg',
    margin: 2,
    width: 512,
    color: { dark: '#171717', light: '#FFF5E6' },
  });
  const pngDataUrl = await QRCode.toDataURL(uploadUrl, {
    margin: 2,
    width: 768,
    color: { dark: '#171717', light: '#FFF5E6' },
  });

  res.json({
    shop,
    uploadUrl,
    qrByIdUrl,
    svg,
    pngDataUrl,
  });
});

shopRouter.get('/qr/download', requireOwnerAuth, async (req, res) => {
  const format = req.query.format === 'svg' ? 'svg' : 'png';
  const shopRes = await query(`SELECT shop_slug FROM shops WHERE id = $1`, [req.auth!.shopId]);
  if (shopRes.rowCount === 0) {
    res.status(404).json({ error: 'Shop not found' });
    return;
  }
  const slug = String(shopRes.rows[0].shop_slug);
  const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
  const uploadUrl = buildCustomerUploadUrl(slug, originHeader);

  if (format === 'svg') {
    const svg = await QRCode.toString(uploadUrl, {
      type: 'svg',
      margin: 2,
      width: 800,
      color: { dark: '#171717', light: '#FFFFFF' },
    });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.setHeader('Content-Disposition', `attachment; filename="printq-${slug}-qr.svg"`);
    res.send(svg);
    return;
  }

  const png = await QRCode.toBuffer(uploadUrl, {
    type: 'png',
    margin: 2,
    width: 1024,
    color: { dark: '#171717', light: '#FFFFFF' },
  });
  res.setHeader('Content-Type', 'image/png');
  res.setHeader('Content-Disposition', `attachment; filename="printq-${slug}-qr.png"`);
  res.send(png);
});

shopRouter.post('/qr/regenerate', requireOwnerAuth, async (req, res) => {
  const newQrId = generateRandomToken(9);
  const updated = await query(
    `UPDATE shops SET qr_code_identifier = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
    [newQrId, req.auth!.shopId]
  );
  await logAudit({
    shopId: req.auth!.shopId,
    actorType: 'owner',
    action: 'qr_regenerated',
  });
  res.json({ shop: formatShopRow(updated.rows[0]) });
});

shopRouter.patch('/profile', requireOwnerAuth, async (req, res) => {
  const schema = z.object({
    shopName: z.string().trim().min(2).max(100).optional(),
    address: z.string().trim().max(240).nullable().optional(),
    welcomeMessage: z.string().trim().max(400).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid shop profile' });
    return;
  }

  const { shopName, address, welcomeMessage } = parsed.data;
  const updated = await query(
    `UPDATE shops
     SET shop_name = COALESCE($1, shop_name),
         address = COALESCE($2, address),
         welcome_message = COALESCE($3, welcome_message),
         updated_at = NOW()
     WHERE id = $4
     RETURNING *`,
    [shopName ?? null, address === undefined ? null : address, welcomeMessage === undefined ? null : welcomeMessage, req.auth!.shopId]
  );
  res.json({ shop: formatShopRow(updated.rows[0]) });
});

shopRouter.patch('/privacy', requireOwnerAuth, async (req, res) => {
  const schema = z.object({
    retentionMinutes: z.number().int().min(5).max(1440).optional(),
    autoDeleteAfterPrint: z.boolean().optional(),
    maxFileSizeMb: z.number().int().min(1).max(100).optional(),
    maxOrderSizeMb: z.number().int().min(5).max(500).optional(),
    maxFilesPerOrder: z.number().int().min(1).max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid privacy settings' });
    return;
  }

  const d = parsed.data;
  const updated = await query(
    `UPDATE shops
     SET retention_minutes = COALESCE($1, retention_minutes),
         auto_delete_after_print = COALESCE($2, auto_delete_after_print),
         max_file_size_mb = COALESCE($3, max_file_size_mb),
         max_order_size_mb = COALESCE($4, max_order_size_mb),
         max_files_per_order = COALESCE($5, max_files_per_order),
         updated_at = NOW()
     WHERE id = $6
     RETURNING *`,
    [
      d.retentionMinutes ?? null,
      d.autoDeleteAfterPrint ?? null,
      d.maxFileSizeMb ?? null,
      d.maxOrderSizeMb ?? null,
      d.maxFilesPerOrder ?? null,
      req.auth!.shopId,
    ]
  );

  await logAudit({
    shopId: req.auth!.shopId,
    actorType: 'owner',
    action: 'privacy_settings_updated',
    metadata: d,
  });

  res.json({ shop: formatShopRow(updated.rows[0]) });
});

shopRouter.post('/privacy/purge-expired', requireOwnerAuth, async (req, res) => {
  const result = await runExpirationSweep();
  await logAudit({
    shopId: req.auth!.shopId,
    actorType: 'owner',
    action: 'manual_expiration_sweep',
    metadata: result,
  });
  res.json(result);
});

shopRouter.get('/audit', requireOwnerAuth, async (req, res) => {
  const logs = await query(
    `SELECT id, actor_type, action, job_reference, metadata_json, created_at
     FROM audit_logs
     WHERE shop_id = $1
     ORDER BY created_at DESC
     LIMIT 50`,
    [req.auth!.shopId]
  );
  res.json({ logs: logs.rows });
});

shopRouter.get('/printers', requireOwnerAuth, async (req, res) => {
  const rows = await query<{
    id: string;
    shop_id: string;
    printer_name: string;
    connection_type: string;
    connection_status: string;
    capabilities_json: Record<string, unknown>;
    last_seen_at: string | null;
    created_at: string;
  }>(`SELECT id, shop_id, printer_name, connection_type, connection_status, capabilities_json, last_seen_at, created_at FROM printers WHERE shop_id = $1 ORDER BY created_at ASC`, [
    req.auth!.shopId,
  ]);

  const printers = rows.rows.map((p) => ({
    id: p.id,
    shopId: p.shop_id,
    printerName: p.printer_name,
    connectionType: p.connection_type,
    connectionStatus:
      p.connection_type === 'local_agent'
        ? isAgentConnected(p.id)
          ? 'online'
          : 'offline'
        : p.connection_status,
    capabilities: p.capabilities_json || {},
    lastSeenAt: p.last_seen_at,
    createdAt: p.created_at,
  }));

  res.json({ printers });
});

shopRouter.post('/printers/pair', requireOwnerAuth, async (req, res) => {
  const schema = z.object({ printerName: z.string().trim().min(2).max(100) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Printer name is required' });
    return;
  }

  const printerId = newId();
  const rawAgentToken = `pqa_${generateRandomToken(28)}`;
  const tokenHash = sha256Hex(rawAgentToken);

  await query(
    `INSERT INTO printers (id, shop_id, printer_name, connection_type, connection_status, agent_token_hash, capabilities_json)
     VALUES ($1, $2, $3, 'local_agent', 'offline', $4, '{"directPrint":true}'::jsonb)`,
    [printerId, req.auth!.shopId, parsed.data.printerName, tokenHash]
  );

  await logAudit({
    shopId: req.auth!.shopId,
    actorType: 'owner',
    action: 'local_agent_paired',
    metadata: { printerId },
  });

  res.status(201).json({
    printerId,
    printerName: parsed.data.printerName,
    agentToken: rawAgentToken, // Shown once!
  });
});

shopRouter.delete('/printers/:printerId', requireOwnerAuth, async (req, res) => {
  await query(`DELETE FROM printers WHERE id = $1 AND shop_id = $2`, [
    req.params.printerId,
    req.auth!.shopId,
  ]);
  res.json({ ok: true });
});
