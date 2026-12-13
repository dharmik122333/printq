import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { decryptBuffer, encryptBuffer, newId } from '../utils/crypto.js';
import { query } from '../db/index.js';
import { logAudit } from './audit.js';
import { broadcastToShop, broadcastToJob } from '../realtime/wsHub.js';

export interface StoredEphemeralBlob {
  storageRef: string;
  ivHex: string;
  authTagHex: string;
}

const UUID_BLOB_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.enc$/i;
const MEM_BLOB_RE = /^mem:\/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Encrypted in-memory vault for smaller files so they never touch disk
const memoryVault = new Map<string, Buffer>();

export async function ensureEphemeralDir(): Promise<void> {
  await fs.mkdir(config.ephemeralDir, { recursive: true, mode: 0o700 });
}

function resolveSafeBlobPath(storageRef: string): string {
  if (!UUID_BLOB_RE.test(storageRef)) {
    throw new Error('Invalid ephemeral storage reference');
  }
  const fullPath = path.resolve(config.ephemeralDir, storageRef);
  const rootPath = path.resolve(config.ephemeralDir);
  if (!fullPath.startsWith(rootPath + path.sep)) {
    throw new Error('Path traversal attempt blocked');
  }
  return fullPath;
}

export async function storeEncryptedEphemeralFile(plaintext: Buffer): Promise<StoredEphemeralBlob> {
  const { ciphertext, ivHex, authTagHex } = encryptBuffer(plaintext);

  if (plaintext.length <= config.inMemoryThresholdBytes) {
    const storageRef = `mem://${newId()}`;
    memoryVault.set(storageRef, ciphertext);
    return { storageRef, ivHex, authTagHex };
  }

  await ensureEphemeralDir();
  const storageRef = `${newId()}.enc`;
  const targetPath = resolveSafeBlobPath(storageRef);
  await fs.writeFile(targetPath, ciphertext, { mode: 0o600 });
  return { storageRef, ivHex, authTagHex };
}

export async function readEncryptedEphemeralFile(
  storageRef: string,
  ivHex: string,
  authTagHex: string
): Promise<Buffer> {
  if (MEM_BLOB_RE.test(storageRef)) {
    const ciphertext = memoryVault.get(storageRef);
    if (!ciphertext) {
      throw new Error('In-memory temporary file is no longer available (expired or restarted)');
    }
    return decryptBuffer(ciphertext, ivHex, authTagHex);
  }
  const targetPath = resolveSafeBlobPath(storageRef);
  const ciphertext = await fs.readFile(targetPath);
  return decryptBuffer(ciphertext, ivHex, authTagHex);
}

export async function securelyDeleteEphemeralBlob(storageRef: string | null): Promise<boolean> {
  if (!storageRef) return false;
  if (MEM_BLOB_RE.test(storageRef)) {
    const buf = memoryVault.get(storageRef);
    if (buf) {
      buf.fill(0);
      memoryVault.delete(storageRef);
      return true;
    }
    return false;
  }
  try {
    const targetPath = resolveSafeBlobPath(storageRef);
    const stat = await fs.stat(targetPath).catch(() => null);
    if (!stat) return false;
    // Overwrite small/medium temporary blobs with random bytes before unlinking
    if (stat.size > 0 && stat.size <= 32 * 1024 * 1024) {
      const zeroOrRandom = crypto.randomBytes(Math.min(stat.size, 65536));
      const fh = await fs.open(targetPath, 'r+');
      try {
        let offset = 0;
        while (offset < stat.size) {
          const chunkLen = Math.min(zeroOrRandom.length, stat.size - offset);
          await fh.write(zeroOrRandom, 0, chunkLen, offset);
          offset += chunkLen;
        }
        await fh.sync();
      } finally {
        await fh.close();
      }
    }
    await fs.unlink(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function purgeJobFiles(jobId: string, reason: 'printed' | 'expired' | 'manual_purge' | 'failed'): Promise<number> {
  const jobRes = await query<{ id: string; shop_id: string; job_reference: string; status: string }>(
    `SELECT id, shop_id, job_reference, status FROM print_jobs WHERE id = $1`,
    [jobId]
  );
  if (jobRes.rowCount === 0) return 0;
  const job = jobRes.rows[0];

  const filesRes = await query<{ id: string; temporary_storage_reference: string | null }>(
    `SELECT id, temporary_storage_reference FROM temporary_files WHERE job_id = $1 AND deleted_at IS NULL`,
    [jobId]
  );

  let deletedCount = 0;
  for (const f of filesRes.rows) {
    const removed = await securelyDeleteEphemeralBlob(f.temporary_storage_reference);
    if (removed || f.temporary_storage_reference) {
      deletedCount++;
    }
  }

  await query(
    `UPDATE temporary_files
     SET temporary_storage_reference = NULL,
         encryption_iv = NULL,
         encryption_auth_tag = NULL,
         processing_status = 'deleted',
         deleted_at = NOW()
     WHERE job_id = $1 AND deleted_at IS NULL`,
    [jobId]
  );

  if (reason === 'expired' && !['completed', 'expired'].includes(job.status)) {
    await query(
      `UPDATE print_jobs SET status = 'expired' WHERE id = $1`,
      [jobId]
    );
    broadcastToShop(job.shop_id, { type: 'job_updated', jobId, status: 'expired' });
    broadcastToJob(jobId, { type: 'job_status', jobId, status: 'expired', filesDeleted: true });
  } else {
    broadcastToShop(job.shop_id, { type: 'job_files_purged', jobId, reason });
    broadcastToJob(jobId, { type: 'job_files_purged', jobId, reason, filesDeleted: true });
  }

  await logAudit({
    shopId: job.shop_id,
    actorType: reason === 'expired' ? 'system_sweeper' : 'owner',
    action: `files_purged_${reason}`,
    jobReference: job.job_reference,
    metadata: { purgedFileCount: filesRes.rowCount },
  });

  return deletedCount;
}

export async function runExpirationSweep(): Promise<{ expiredJobs: number; orphanBlobsRemoved: number }> {
  // 1. Expire jobs whose expires_at has passed
  const expiredRes = await query<{ id: string }>(
    `SELECT id FROM print_jobs
     WHERE expires_at <= NOW()
       AND status NOT IN ('completed', 'expired')`
  );

  for (const row of expiredRes.rows) {
    await purgeJobFiles(row.id, 'expired');
  }

  // 2. Also purge any files whose expires_at passed even if job is completed/failed
  const overdueFilesRes = await query<{ job_id: string }>(
    `SELECT DISTINCT job_id FROM temporary_files
     WHERE expires_at <= NOW() AND deleted_at IS NULL`
  );
  for (const row of overdueFilesRes.rows) {
    await purgeJobFiles(row.job_id, 'expired');
  }

  // 3. Remove any orphan .enc blobs on disk not referenced by active temporary_files
  let orphanBlobsRemoved = 0;
  try {
    await ensureEphemeralDir();
    const diskFiles = await fs.readdir(config.ephemeralDir);
    if (diskFiles.length > 0) {
      const activeRes = await query<{ temporary_storage_reference: string }>(
        `SELECT temporary_storage_reference FROM temporary_files
         WHERE temporary_storage_reference IS NOT NULL AND deleted_at IS NULL`
      );
      const activeSet = new Set(activeRes.rows.map((r) => r.temporary_storage_reference));
      for (const file of diskFiles) {
        if (UUID_BLOB_RE.test(file) && !activeSet.has(file)) {
          if (await securelyDeleteEphemeralBlob(file)) {
            orphanBlobsRemoved++;
          }
        }
      }
    }
  } catch {
    // Ignore directory read errors
  }

  return { expiredJobs: expiredRes.rowCount, orphanBlobsRemoved };
}

let sweepTimer: NodeJS.Timeout | null = null;

export function startCleanupSweeper(): void {
  if (sweepTimer) return;
  const intervalMs = Math.max(10, config.cleanupIntervalSeconds) * 1000;
  sweepTimer = setInterval(() => {
    runExpirationSweep().catch((err) => {
      console.error('[PrintQ Cleanup Sweeper Error]', err instanceof Error ? err.message : err);
    });
  }, intervalMs);
  sweepTimer.unref();
}

export function stopCleanupSweeper(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
}
