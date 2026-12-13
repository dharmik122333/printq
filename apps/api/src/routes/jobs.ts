import { Router } from 'express';
import multer from 'multer';
import sharp from 'sharp';
import { z } from 'zod';
import {
  DEFAULT_IMAGE_EDITS,
  JOB_STATUSES,
  imageEditsSchema,
  updatePrintSettingsSchema,
  type ImageEditState,
  type PrintSettingsDTO,
  type SupportedFileKind,
} from '@printq/shared';
import { config } from '../config.js';
import { query, withTransaction } from '../db/index.js';
import { requireOwnerAuth } from '../middleware/auth.js';
import {
  generateJobReference,
  generateRandomToken,
  newId,
  sha256Hex,
} from '../utils/crypto.js';
import { inspectAndUnpackFile, type InspectedFile, type LimitsConfig } from '../services/fileInspector.js';
import {
  purgeJobFiles,
  readEncryptedEphemeralFile,
  storeEncryptedEphemeralFile,
} from '../services/ephemeralStorage.js';
import { broadcastToJob, broadcastToShop, dispatchToAgent } from '../realtime/wsHub.js';
import { logAudit } from '../services/audit.js';
import {
  convertOfficeToPdfWithLibreOffice,
  generateSafeDocumentPreview,
} from '../services/officePreview.js';
import { buildPrintReadyPdf, renderEditedImageBuffer } from '../services/printEngine.js';

export const jobsRouter = Router();

// Short-lived single-use dispatch tokens for Local Print Agent downloads
const agentDownloadTokens = new Map<
  string,
  { jobId: string; shopId: string; printerId: string; fileIds?: string[]; expiresAt: number }
>();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 100 * 1024 * 1024, // hard ceiling; per-shop limit enforced after inspection
    files: 60,
  },
});

async function loadEffectiveLimits(shopRow: Record<string, unknown>): Promise<LimitsConfig> {
  const platRes = await query<{
    max_file_size_mb: number;
    max_order_size_mb: number;
    max_files_per_order: number;
    max_zip_extract_mb: number;
    max_zip_depth: number;
  }>(`SELECT * FROM platform_limits WHERE id = 1`);

  const plat = platRes.rows[0];
  const maxFileMb = Math.min(
    Number(shopRow.max_file_size_mb ?? config.limits.maxFileSizeMb),
    Number(plat?.max_file_size_mb ?? config.limits.maxFileSizeMb)
  );
  const maxOrderMb = Math.min(
    Number(shopRow.max_order_size_mb ?? config.limits.maxOrderSizeMb),
    Number(plat?.max_order_size_mb ?? config.limits.maxOrderSizeMb)
  );
  const maxFiles = Math.min(
    Number(shopRow.max_files_per_order ?? config.limits.maxFilesPerOrder),
    Number(plat?.max_files_per_order ?? config.limits.maxFilesPerOrder)
  );

  return {
    maxFileSizeBytes: maxFileMb * 1024 * 1024,
    maxOrderSizeBytes: maxOrderMb * 1024 * 1024,
    maxFilesPerOrder: maxFiles,
    maxZipExtractBytes: Number(plat?.max_zip_extract_mb ?? config.limits.maxZipExtractMb) * 1024 * 1024,
    maxZipDepth: Number(plat?.max_zip_depth ?? config.limits.maxZipDepth),
  };
}

function formatSettingsRow(row: Record<string, unknown>): PrintSettingsDTO {
  return {
    id: String(row.id),
    fileId: String(row.file_id),
    paperSize: row.paper_size as PrintSettingsDTO['paperSize'],
    customWidthMm: row.custom_width_mm != null ? Number(row.custom_width_mm) : null,
    customHeightMm: row.custom_height_mm != null ? Number(row.custom_height_mm) : null,
    colourMode: row.colour_mode as PrintSettingsDTO['colourMode'],
    orientation: row.orientation as PrintSettingsDTO['orientation'],
    duplex: row.duplex as PrintSettingsDTO['duplex'],
    copies: Number(row.copies),
    pageRange: String(row.page_range),
    scaling: row.scaling as PrintSettingsDTO['scaling'],
    customScalePercent: Number(row.custom_scale_percent),
    printQuality: row.print_quality as PrintSettingsDTO['printQuality'],
    photoLayout: row.photo_layout as PrintSettingsDTO['photoLayout'],
    updatedAt: String(row.updated_at),
  };
}

// 1. Customer Upload Endpoint (Public, no customer login required)
jobsRouter.post('/public/shops/:identifier/jobs', upload.array('files', 60), async (req, res) => {
  try {
    const identifier = req.params.identifier;
    const shopRes = await query(
      `SELECT * FROM shops WHERE shop_slug = $1 OR qr_code_identifier = $1 LIMIT 1`,
      [identifier]
    );
    if (shopRes.rowCount === 0) {
      res.status(404).json({ error: 'Printing shop not found' });
      return;
    }
    const shop = shopRes.rows[0];
    const shopId = String(shop.id);
    const retentionMinutes = Number(shop.retention_minutes || config.defaultRetentionMinutes);

    const uploadedFiles = req.files as Express.Multer.File[] | undefined;
    if (!uploadedFiles || uploadedFiles.length === 0) {
      res.status(400).json({ error: 'Please select at least one photo or document to print.' });
      return;
    }

    const limits = await loadEffectiveLimits(shop);
    const customerNote =
      typeof req.body?.customerNote === 'string'
        ? req.body.customerNote.trim().slice(0, 240) || null
        : null;

    // Validate & unpack every uploaded file (including safe ZIP extraction)
    const inspected: InspectedFile[] = [];
    const zipState = { totalExtractedBytes: 0, totalFiles: 0 };

    for (const f of uploadedFiles) {
      const unpacked = await inspectAndUnpackFile(f.originalname, f.buffer, limits, 0, zipState);
      inspected.push(...unpacked);
    }

    if (inspected.length === 0) {
      res.status(400).json({ error: 'No supported printable files found in your upload.' });
      return;
    }
    if (inspected.length > limits.maxFilesPerOrder) {
      res.status(400).json({
        error: `Order exceeds maximum ${limits.maxFilesPerOrder} files allowed by this shop.`,
      });
      return;
    }

    const totalSizeBytes = inspected.reduce((sum, item) => sum + item.buffer.length, 0);
    if (totalSizeBytes > limits.maxOrderSizeBytes) {
      res.status(400).json({
        error: `Total order size exceeds ${Math.round(limits.maxOrderSizeBytes / (1024 * 1024))} MB limit.`,
      });
      return;
    }

    // Encrypt each file into ephemeral vault
    const encryptedBlobs: Array<{
      file: InspectedFile;
      storageRef: string;
      ivHex: string;
      authTagHex: string;
    }> = [];

    try {
      for (const file of inspected) {
        const stored = await storeEncryptedEphemeralFile(file.buffer);
        encryptedBlobs.push({ file, ...stored });
      }
    } catch (encErr) {
      // Roll back encrypted blobs if any fail
      await Promise.all(
        encryptedBlobs.map((b) =>
          import('../services/ephemeralStorage.js').then((m) =>
            m.securelyDeleteEphemeralBlob(b.storageRef)
          )
        )
      );
      throw encErr;
    }

    const jobId = newId();
    const jobReference = generateJobReference();
    const accessToken = generateRandomToken(24);
    const accessTokenHash = sha256Hex(accessToken);
    const expiresAt = new Date(Date.now() + retentionMinutes * 60 * 1000);

    await withTransaction(async (tx) => {
      await tx.query(
        `INSERT INTO print_jobs (
          id, shop_id, job_reference, customer_note, status, file_count, total_size_bytes, access_token_hash, expires_at
        ) VALUES ($1, $2, $3, $4, 'ready_to_print', $5, $6, $7, $8)`,
        [
          jobId,
          shopId,
          jobReference,
          customerNote,
          encryptedBlobs.length,
          totalSizeBytes,
          accessTokenHash,
          expiresAt.toISOString(),
        ]
      );

      for (const item of encryptedBlobs) {
        const fileId = newId();
        await tx.query(
          `INSERT INTO temporary_files (
            id, job_id, original_filename, detected_file_type, detected_mime, file_size, page_count,
            temporary_storage_reference, encryption_iv, encryption_auth_tag,
            processing_status, preview_status, preview_note, edits_json, expires_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'ready', $11, $12, $13::jsonb, $14)`,
          [
            fileId,
            jobId,
            item.file.originalFilename,
            item.file.detectedFileType,
            item.file.detectedMime,
            item.file.buffer.length,
            item.file.pageCount,
            item.storageRef,
            item.ivHex,
            item.authTagHex,
            item.file.previewStatus,
            item.file.previewNote,
            JSON.stringify(DEFAULT_IMAGE_EDITS),
            expiresAt.toISOString(),
          ]
        );

        const defaultPaper = item.file.detectedFileType === 'image' ? '4x6' : 'A4';
        await tx.query(
          `INSERT INTO print_settings (id, file_id, paper_size)
           VALUES ($1, $2, $3)`,
          [newId(), fileId, defaultPaper]
        );
      }
    });

    await logAudit({
      shopId,
      actorType: 'customer',
      action: 'job_submitted',
      jobReference,
      metadata: { fileCount: encryptedBlobs.length, totalSizeBytes },
    });

    broadcastToShop(shopId, {
      type: 'job_created',
      jobId,
      jobReference,
      fileCount: encryptedBlobs.length,
      totalSizeBytes,
      status: 'ready_to_print',
      createdAt: new Date().toISOString(),
    });

    res.status(201).json({
      jobId,
      jobReference,
      accessToken,
      status: 'ready_to_print',
      fileCount: encryptedBlobs.length,
      totalSizeBytes,
      expiresAt: expiresAt.toISOString(),
      shopName: String(shop.shop_name),
      files: encryptedBlobs.map((b) => ({
        filename: b.file.originalFilename,
        fileType: b.file.detectedFileType,
        sizeBytes: b.file.buffer.length,
        pageCount: b.file.pageCount,
      })),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Upload failed';
    res.status(400).json({ error: message });
  }
});

// 2. Customer Live Job Status (token-authenticated)
jobsRouter.get('/public/jobs/:jobId/status', async (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!token) {
    res.status(401).json({ error: 'Access token required' });
    return;
  }

  const jobRes = await query(
    `SELECT j.id, j.job_reference, j.status, j.file_count, j.total_size_bytes, j.created_at, j.expires_at, j.completed_at,
            s.shop_name, s.retention_minutes, s.auto_delete_after_print
     FROM print_jobs j
     JOIN shops s ON s.id = j.shop_id
     WHERE j.id = $1 AND j.access_token_hash = $2`,
    [req.params.jobId, sha256Hex(token)]
  );

  if (jobRes.rowCount === 0) {
    res.status(404).json({ error: 'Print job not found or unauthorized' });
    return;
  }

  const row = jobRes.rows[0];
  const deletedRes = await query<{ active_count: string }>(
    `SELECT COUNT(*)::text AS active_count FROM temporary_files WHERE job_id = $1 AND deleted_at IS NULL`,
    [req.params.jobId]
  );

  res.json({
    jobId: row.id,
    jobReference: row.job_reference,
    status: row.status,
    fileCount: Number(row.file_count),
    totalSizeBytes: Number(row.total_size_bytes),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    completedAt: row.completed_at,
    shopName: row.shop_name,
    retentionMinutes: Number(row.retention_minutes),
    autoDeleteAfterPrint: Boolean(row.auto_delete_after_print),
    filesDeleted: Number(deletedRes.rows[0]?.active_count ?? 0) === 0,
  });
});

// 3. Owner: List Print Jobs + Overview Stats
jobsRouter.get('/owner/jobs', requireOwnerAuth, async (req, res) => {
  const shopId = req.auth!.shopId;
  const statusFilter = typeof req.query.status === 'string' ? req.query.status : 'all';
  const search = typeof req.query.search === 'string' ? req.query.search.trim().toUpperCase() : '';
  const sort = req.query.sort === 'oldest' ? 'ASC' : 'DESC';

  const params: unknown[] = [shopId];
  const whereClauses = ['j.shop_id = $1'];

  if (statusFilter !== 'all' && JOB_STATUSES.includes(statusFilter as (typeof JOB_STATUSES)[number])) {
    params.push(statusFilter);
    whereClauses.push(`j.status = $${params.length}`);
  }
  if (search) {
    params.push(`%${search}%`);
    whereClauses.push(`UPPER(j.job_reference) LIKE $${params.length}`);
  }

  const jobsRes = await query(
    `SELECT j.id, j.shop_id, j.job_reference, j.customer_note, j.status, j.file_count,
            j.total_size_bytes, j.error_message, j.created_at, j.expires_at, j.completed_at
     FROM print_jobs j
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY j.created_at ${sort}
     LIMIT 150`,
    params
  );

  // Fetch file summaries for listed jobs
  const jobIds = jobsRes.rows.map((r) => String(r.id));
  const filesByJob = new Map<string, Array<Record<string, unknown>>>();

  if (jobIds.length > 0) {
    const filesRes = await query(
      `SELECT tf.id, tf.job_id, tf.original_filename, tf.detected_file_type, tf.detected_mime,
              tf.file_size, tf.page_count, tf.processing_status, tf.preview_status, tf.preview_note,
              tf.edits_json, tf.created_at, tf.expires_at, tf.deleted_at,
              ps.id AS ps_id, ps.paper_size, ps.custom_width_mm, ps.custom_height_mm,
              ps.colour_mode, ps.orientation, ps.duplex, ps.copies, ps.page_range,
              ps.scaling, ps.custom_scale_percent, ps.print_quality, ps.photo_layout, ps.updated_at AS ps_updated_at
       FROM temporary_files tf
       JOIN print_settings ps ON ps.file_id = tf.id
       WHERE tf.job_id = ANY($1::text[])
       ORDER BY tf.created_at ASC`,
      [jobIds]
    );
    for (const f of filesRes.rows) {
      const jid = String(f.job_id);
      if (!filesByJob.has(jid)) filesByJob.set(jid, []);
      filesByJob.get(jid)!.push(formatTempFileRow(f));
    }
  }

  const statsRes = await query<{
    total_today: string;
    pending: string;
    completed: string;
    failed: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE created_at >= DATE_TRUNC('day', NOW()))::text AS total_today,
       COUNT(*) FILTER (WHERE status IN ('submitted', 'processing', 'ready_to_print', 'printing'))::text AS pending,
       COUNT(*) FILTER (WHERE status = 'completed')::text AS completed,
       COUNT(*) FILTER (WHERE status = 'failed')::text AS failed
     FROM print_jobs
     WHERE shop_id = $1`,
    [shopId]
  );

  const s = statsRes.rows[0] || { total_today: '0', pending: '0', completed: '0', failed: '0' };

  res.json({
    stats: {
      totalToday: Number(s.total_today),
      pending: Number(s.pending),
      completed: Number(s.completed),
      failed: Number(s.failed),
    },
    jobs: jobsRes.rows.map((j) => ({
      id: String(j.id),
      shopId: String(j.shop_id),
      jobReference: String(j.job_reference),
      customerNote: j.customer_note ? String(j.customer_note) : null,
      status: String(j.status),
      fileCount: Number(j.file_count),
      totalSizeBytes: Number(j.total_size_bytes),
      errorMessage: j.error_message ? String(j.error_message) : null,
      createdAt: String(j.created_at),
      expiresAt: String(j.expires_at),
      completedAt: j.completed_at ? String(j.completed_at) : null,
      files: filesByJob.get(String(j.id)) || [],
    })),
  });
});

function formatTempFileRow(f: Record<string, unknown>) {
  return {
    id: String(f.id),
    jobId: String(f.job_id),
    originalFilename: String(f.original_filename),
    detectedFileType: String(f.detected_file_type) as SupportedFileKind,
    detectedMime: String(f.detected_mime),
    fileSize: Number(f.file_size),
    pageCount: f.page_count != null ? Number(f.page_count) : null,
    processingStatus: String(f.processing_status),
    previewStatus: String(f.preview_status),
    previewNote: f.preview_note ? String(f.preview_note) : null,
    edits: { ...DEFAULT_IMAGE_EDITS, ...((f.edits_json as Record<string, unknown>) || {}) },
    printSettings: {
      id: String(f.ps_id),
      fileId: String(f.id),
      paperSize: String(f.paper_size),
      customWidthMm: f.custom_width_mm != null ? Number(f.custom_width_mm) : null,
      customHeightMm: f.custom_height_mm != null ? Number(f.custom_height_mm) : null,
      colourMode: String(f.colour_mode),
      orientation: String(f.orientation),
      duplex: String(f.duplex),
      copies: Number(f.copies),
      pageRange: String(f.page_range),
      scaling: String(f.scaling),
      customScalePercent: Number(f.custom_scale_percent),
      printQuality: String(f.print_quality),
      photoLayout: String(f.photo_layout),
      updatedAt: String(f.ps_updated_at),
    },
    createdAt: String(f.created_at),
    expiresAt: String(f.expires_at),
    deletedAt: f.deleted_at ? String(f.deleted_at) : null,
  };
}

// Helper: load encrypted file with strict tenant isolation
async function loadOwnerFile(fileId: string, shopId: string) {
  const res = await query(
    `SELECT tf.*, j.shop_id
     FROM temporary_files tf
     JOIN print_jobs j ON j.id = tf.job_id
     WHERE tf.id = $1 AND j.shop_id = $2`,
    [fileId, shopId]
  );
  if (res.rowCount === 0) return null;
  return res.rows[0];
}

// 4. Owner: Binary Preview Stream (Images & PDFs) — strict no-store, tenant isolated
jobsRouter.get('/owner/files/:fileId/preview', requireOwnerAuth, async (req, res) => {
  try {
    const file = await loadOwnerFile(req.params.fileId, req.auth!.shopId);
    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    if (file.deleted_at || !file.temporary_storage_reference) {
      res.status(410).json({ error: 'Temporary file has been deleted or expired' });
      return;
    }

    const buf = await readEncryptedEphemeralFile(
      String(file.temporary_storage_reference),
      String(file.encryption_iv),
      String(file.encryption_auth_tag)
    );

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const fileType = String(file.detected_file_type);
    if (fileType === 'image') {
      const applyEdits = req.query.edited === 'true';
      if (applyEdits) {
        const { pngBuffer } = await renderEditedImageBuffer(
          buf,
          file.edits_json as Partial<ImageEditState>
        );
        res.setHeader('Content-Type', 'image/png');
        res.send(pngBuffer);
        return;
      }

      // If HEIC/HEIF or raw preview, convert HEIC to PNG for browser display
      const mime = String(file.detected_mime);
      if (mime === 'image/heic' || mime === 'image/heif') {
        const png = await sharp(buf).rotate().png().toBuffer();
        res.setHeader('Content-Type', 'image/png');
        res.send(png);
        return;
      }
      res.setHeader('Content-Type', mime);
      res.send(buf);
      return;
    }

    if (fileType === 'pdf') {
      res.setHeader('Content-Type', 'application/pdf');
      res.send(buf);
      return;
    }

    // Try LibreOffice PDF conversion for Office preview if requested
    const converted = await convertOfficeToPdfWithLibreOffice(buf, String(file.original_filename));
    if (converted) {
      res.setHeader('Content-Type', 'application/pdf');
      res.send(converted);
      return;
    }

    res.status(415).json({ error: 'Binary preview not supported for this document type' });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Preview error' });
  }
});

// 5. Owner: Safe Document Preview (TXT, CSV, DOCX, XLSX, PPTX, DOC, PPT)
jobsRouter.get('/owner/files/:fileId/document-preview', requireOwnerAuth, async (req, res) => {
  try {
    const file = await loadOwnerFile(req.params.fileId, req.auth!.shopId);
    if (!file) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    if (file.deleted_at || !file.temporary_storage_reference) {
      res.status(410).json({ error: 'Temporary file has been deleted or expired' });
      return;
    }

    const buf = await readEncryptedEphemeralFile(
      String(file.temporary_storage_reference),
      String(file.encryption_iv),
      String(file.encryption_auth_tag)
    );

    const preview = await generateSafeDocumentPreview(
      buf,
      String(file.detected_file_type) as SupportedFileKind,
      String(file.original_filename)
    );

    res.setHeader('Cache-Control', 'no-store');
    res.json({ preview });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Preview failed' });
  }
});

// 6. Owner: Update per-file Print Settings
jobsRouter.patch('/owner/files/:fileId/settings', requireOwnerAuth, async (req, res) => {
  const parsed = updatePrintSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid print settings' });
    return;
  }

  const file = await loadOwnerFile(req.params.fileId, req.auth!.shopId);
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  const d = parsed.data;
  const updated = await query(
    `UPDATE print_settings
     SET paper_size = COALESCE($1, paper_size),
         custom_width_mm = CASE WHEN $2::double precision IS NOT NULL THEN $2::double precision ELSE custom_width_mm END,
         custom_height_mm = CASE WHEN $3::double precision IS NOT NULL THEN $3::double precision ELSE custom_height_mm END,
         colour_mode = COALESCE($4, colour_mode),
         orientation = COALESCE($5, orientation),
         duplex = COALESCE($6, duplex),
         copies = COALESCE($7, copies),
         page_range = COALESCE($8, page_range),
         scaling = COALESCE($9, scaling),
         custom_scale_percent = COALESCE($10, custom_scale_percent),
         print_quality = COALESCE($11, print_quality),
         photo_layout = COALESCE($12, photo_layout),
         updated_at = NOW()
     WHERE file_id = $13
     RETURNING *`,
    [
      d.paperSize ?? null,
      d.customWidthMm ?? null,
      d.customHeightMm ?? null,
      d.colourMode ?? null,
      d.orientation ?? null,
      d.duplex ?? null,
      d.copies ?? null,
      d.pageRange ?? null,
      d.scaling ?? null,
      d.customScalePercent ?? null,
      d.printQuality ?? null,
      d.photoLayout ?? null,
      req.params.fileId,
    ]
  );

  res.json({ printSettings: formatSettingsRow(updated.rows[0]) });
});

// 7. Owner: Save Photo / Page Edits
jobsRouter.patch('/owner/files/:fileId/edits', requireOwnerAuth, async (req, res) => {
  const parsed = imageEditsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid edit state' });
    return;
  }

  const file = await loadOwnerFile(req.params.fileId, req.auth!.shopId);
  if (!file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }

  await query(`UPDATE temporary_files SET edits_json = $1::jsonb WHERE id = $2`, [
    JSON.stringify(parsed.data),
    req.params.fileId,
  ]);

  res.json({ edits: parsed.data });
});

async function assembleJobPdf(jobId: string, shopId: string, fileIds?: string[]) {
  const jobRes = await query(
    `SELECT * FROM print_jobs WHERE id = $1 AND shop_id = $2`,
    [jobId, shopId]
  );
  if (jobRes.rowCount === 0) {
    throw new Error('Print job not found');
  }

  const filesRes = await query(
    `SELECT tf.*, ps.id AS ps_id, ps.paper_size, ps.custom_width_mm, ps.custom_height_mm,
            ps.colour_mode, ps.orientation, ps.duplex, ps.copies, ps.page_range,
            ps.scaling, ps.custom_scale_percent, ps.print_quality, ps.photo_layout, ps.updated_at AS ps_updated_at
     FROM temporary_files tf
     JOIN print_settings ps ON ps.file_id = tf.id
     WHERE tf.job_id = $1 AND tf.deleted_at IS NULL
     ORDER BY tf.created_at ASC`,
    [jobId]
  );

  const selected =
    fileIds && fileIds.length > 0
      ? filesRes.rows.filter((r) => fileIds.includes(String(r.id)))
      : filesRes.rows;

  if (selected.length === 0) {
    throw new Error('No active printable files found (files may have expired or been deleted).');
  }

  const items = [];
  for (const row of selected) {
    if (!row.temporary_storage_reference) continue;
    const buf = await readEncryptedEphemeralFile(
      String(row.temporary_storage_reference),
      String(row.encryption_iv),
      String(row.encryption_auth_tag)
    );
    const formatted = formatTempFileRow(row);
    items.push({
      filename: formatted.originalFilename,
      fileType: formatted.detectedFileType,
      buffer: buf,
      edits: formatted.edits as ImageEditState,
      settings: formatted.printSettings as PrintSettingsDTO,
    });
  }

  return buildPrintReadyPdf(items);
}

// 8. Owner: Mode A Browser Printing — Generate Unified Print-Ready PDF
jobsRouter.post('/owner/jobs/:jobId/print-bundle', requireOwnerAuth, async (req, res) => {
  try {
    const schema = z.object({ fileIds: z.array(z.string()).optional() });
    const parsed = schema.safeParse(req.body || {});
    const fileIds = parsed.success ? parsed.data.fileIds : undefined;

    const { pdfBuffer, warnings } = await assembleJobPdf(
      req.params.jobId,
      req.auth!.shopId,
      fileIds
    );

    await query(`UPDATE print_jobs SET status = 'printing' WHERE id = $1 AND shop_id = $2`, [
      req.params.jobId,
      req.auth!.shopId,
    ]);
    broadcastToShop(req.auth!.shopId, {
      type: 'job_updated',
      jobId: req.params.jobId,
      status: 'printing',
    });
    broadcastToJob(req.params.jobId, {
      type: 'job_status',
      jobId: req.params.jobId,
      status: 'printing',
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    if (warnings.length > 0) {
      res.setHeader('X-Print-Warnings', JSON.stringify(warnings));
    }
    res.send(pdfBuffer);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to build print bundle' });
  }
});

// 9. Owner: Mode B Local Print Agent Dispatch
jobsRouter.post('/owner/jobs/:jobId/dispatch-agent', requireOwnerAuth, async (req, res) => {
  const schema = z.object({
    printerId: z.string(),
    fileIds: z.array(z.string()).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Printer ID is required' });
    return;
  }

  const printerRes = await query<{ id: string; printer_name: string }>(
    `SELECT id, printer_name FROM printers WHERE id = $1 AND shop_id = $2 AND connection_type = 'local_agent'`,
    [parsed.data.printerId, req.auth!.shopId]
  );
  if (printerRes.rowCount === 0) {
    res.status(404).json({ error: 'Local print agent not found for this shop' });
    return;
  }

  const dispatchToken = generateRandomToken(24);
  agentDownloadTokens.set(dispatchToken, {
    jobId: req.params.jobId,
    shopId: req.auth!.shopId,
    printerId: parsed.data.printerId,
    fileIds: parsed.data.fileIds,
    expiresAt: Date.now() + 2 * 60 * 1000,
  });

  const sent = dispatchToAgent(parsed.data.printerId, {
    type: 'print_dispatch',
    jobId: req.params.jobId,
    dispatchToken,
    printerName: printerRes.rows[0].printer_name,
  });

  if (!sent) {
    agentDownloadTokens.delete(dispatchToken);
    res.status(409).json({
      error: 'Local Print Agent is offline. Start the PrintQ Local Agent on the shop computer or use Browser Printing.',
    });
    return;
  }

  await query(`UPDATE print_jobs SET status = 'printing' WHERE id = $1 AND shop_id = $2`, [
    req.params.jobId,
    req.auth!.shopId,
  ]);
  broadcastToShop(req.auth!.shopId, {
    type: 'job_updated',
    jobId: req.params.jobId,
    status: 'printing',
  });
  broadcastToJob(req.params.jobId, {
    type: 'job_status',
    jobId: req.params.jobId,
    status: 'printing',
  });

  res.json({ ok: true, dispatched: true });
});

// 10. Local Print Agent: Fetch Print-Ready PDF Bundle (single-use short-lived token + agent token)
jobsRouter.get('/agent/jobs/:jobId/bundle', async (req, res) => {
  try {
    const dispatchToken = String(req.headers['x-dispatch-token'] || '');
    const agentToken = String(req.headers['x-agent-token'] || '');
    const entry = agentDownloadTokens.get(dispatchToken);

    if (!entry || entry.jobId !== req.params.jobId || entry.expiresAt < Date.now()) {
      res.status(401).json({ error: 'Invalid or expired dispatch token' });
      return;
    }

    const printerCheck = await query<{ id: string }>(
      `SELECT id FROM printers WHERE id = $1 AND agent_token_hash = $2`,
      [entry.printerId, sha256Hex(agentToken)]
    );
    if (printerCheck.rowCount === 0) {
      res.status(403).json({ error: 'Unauthorized agent' });
      return;
    }

    agentDownloadTokens.delete(dispatchToken);
    const { pdfBuffer } = await assembleJobPdf(entry.jobId, entry.shopId, entry.fileIds);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Cache-Control', 'no-store');
    res.send(pdfBuffer);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Bundle fetch failed' });
  }
});

// 11. Local Print Agent: Report Print Completion or Error
jobsRouter.post('/agent/jobs/:jobId/report', async (req, res) => {
  const printerId = String(req.headers['x-printer-id'] || '');
  const agentToken = String(req.headers['x-agent-token'] || '');
  const printerRes = await query<{ id: string; shop_id: string }>(
    `SELECT id, shop_id FROM printers WHERE id = $1 AND agent_token_hash = $2`,
    [printerId, sha256Hex(agentToken)]
  );
  if (printerRes.rowCount === 0) {
    res.status(403).json({ error: 'Unauthorized agent' });
    return;
  }

  const schema = z.object({
    status: z.enum(['completed', 'failed']),
    errorMessage: z.string().max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status report' });
    return;
  }

  const shopId = printerRes.rows[0].shop_id;
  await updateJobCompletion(req.params.jobId, shopId, parsed.data.status, parsed.data.errorMessage);
  res.json({ ok: true });
});

async function updateJobCompletion(
  jobId: string,
  shopId: string,
  status: 'ready_to_print' | 'printing' | 'completed' | 'failed',
  errorMessage?: string
) {
  const retryCutoff = new Date(Date.now() + config.failedRetryMinutes * 60 * 1000).toISOString();
  await query(
    `UPDATE print_jobs
     SET status = $1,
         error_message = $2,
         completed_at = CASE WHEN $1 = 'completed' THEN NOW() ELSE completed_at END,
         expires_at = CASE WHEN $1 = 'failed' THEN LEAST(expires_at, $5::timestamptz) ELSE expires_at END
     WHERE id = $3 AND shop_id = $4`,
    [status, errorMessage ?? null, jobId, shopId, retryCutoff]
  );

  let filesDeleted = false;
  if (status === 'completed') {
    const shopRes = await query<{ auto_delete_after_print: boolean }>(
      `SELECT auto_delete_after_print FROM shops WHERE id = $1`,
      [shopId]
    );
    if (shopRes.rows[0]?.auto_delete_after_print) {
      await purgeJobFiles(jobId, 'printed');
      filesDeleted = true;
    }
  }

  broadcastToShop(shopId, { type: 'job_updated', jobId, status, filesDeleted });
  broadcastToJob(jobId, { type: 'job_status', jobId, status, filesDeleted });
  return filesDeleted;
}

// 12. Owner: Update Job Status (e.g. confirm Browser Print Completed -> triggers Auto-Deletion!)
jobsRouter.post('/owner/jobs/:jobId/status', requireOwnerAuth, async (req, res) => {
  const schema = z.object({
    status: z.enum(['ready_to_print', 'printing', 'completed', 'failed']),
    errorMessage: z.string().max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }

  const check = await query(`SELECT id FROM print_jobs WHERE id = $1 AND shop_id = $2`, [
    req.params.jobId,
    req.auth!.shopId,
  ]);
  if (check.rowCount === 0) {
    res.status(404).json({ error: 'Print job not found' });
    return;
  }

  const filesDeleted = await updateJobCompletion(
    req.params.jobId,
    req.auth!.shopId,
    parsed.data.status,
    parsed.data.errorMessage
  );

  res.json({ ok: true, status: parsed.data.status, filesDeleted });
});

// 13. Owner: Manual Immediate File Purge
jobsRouter.post('/owner/jobs/:jobId/purge', requireOwnerAuth, async (req, res) => {
  const check = await query(`SELECT id FROM print_jobs WHERE id = $1 AND shop_id = $2`, [
    req.params.jobId,
    req.auth!.shopId,
  ]);
  if (check.rowCount === 0) {
    res.status(404).json({ error: 'Print job not found' });
    return;
  }
  const purgedCount = await purgeJobFiles(req.params.jobId, 'manual_purge');
  res.json({ ok: true, purgedCount });
});
