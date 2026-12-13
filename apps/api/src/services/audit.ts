import { query } from '../db/index.js';
import { newId } from '../utils/crypto.js';

export async function logAudit(params: {
  shopId?: string | null;
  actorType: string;
  action: string;
  jobReference?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await query(
      `INSERT INTO audit_logs (id, shop_id, actor_type, action, job_reference, metadata_json)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        newId(),
        params.shopId ?? null,
        params.actorType,
        params.action,
        params.jobReference ?? null,
        JSON.stringify(params.metadata ?? {}),
      ]
    );
  } catch (err) {
    console.error('[AuditLog Error]', err instanceof Error ? err.message : err);
  }
}
