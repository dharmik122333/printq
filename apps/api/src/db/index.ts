import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool, type PoolClient } from 'pg';
import { PGlite } from '@electric-sql/pglite';
import { config } from '../config.js';

export interface QueryResult<T = Record<string, unknown>> {
  rows: T[];
  rowCount: number;
}

export interface DbClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>;
}

let pgPool: Pool | null = null;
let pglite: PGlite | null = null;
let initialized = false;

export async function initDatabase(options?: { memoryOnly?: boolean }): Promise<void> {
  if (initialized) return;

  if (config.databaseUrl) {
    pgPool = new Pool({
      connectionString: config.databaseUrl,
      ssl:
        config.nodeEnv === 'production' && !config.databaseUrl.includes('localhost')
          ? { rejectUnauthorized: false }
          : undefined,
    });
    await pgPool.query('SELECT 1');
  } else {
    const dataDir = options?.memoryOnly
      ? undefined
      : path.resolve(process.cwd(), '.pglite-data');
    pglite = dataDir ? new PGlite(dataDir) : new PGlite();
    await pglite.waitReady;
  }

  await runMigrations();
  initialized = true;
}

async function runMigrations(): Promise<void> {
  const here = path.dirname(fileURLToPath(import.meta.url));
  let migrationsDir = path.join(here, 'migrations');
  const exists = await fs.stat(migrationsDir).then(() => true).catch(() => false);
  if (!exists) {
    migrationsDir = path.resolve(here, '../../src/db/migrations');
  }
  const files = (await fs.readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort();

  for (const file of files) {
    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    if (pgPool) {
      await pgPool.query(sql);
    } else if (pglite) {
      await pglite.exec(sql);
    }
  }
}

export async function query<T = Record<string, unknown>>(
  sql: string,
  params: unknown[] = []
): Promise<QueryResult<T>> {
  if (!initialized) {
    await initDatabase();
  }
  if (pgPool) {
    const res = await pgPool.query(sql, params);
    return { rows: res.rows as T[], rowCount: res.rowCount ?? res.rows.length };
  }
  if (pglite) {
    const res = await pglite.query<T>(sql, params);
    return {
      rows: res.rows,
      rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0),
    };
  }
  throw new Error('Database not initialized');
}

export async function withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  if (!initialized) {
    await initDatabase();
  }
  if (pgPool) {
    const client: PoolClient = await pgPool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn({
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await client.query(sql, params);
          return { rows: res.rows as R[], rowCount: res.rowCount ?? res.rows.length };
        },
      });
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  if (pglite) {
    return pglite.transaction(async (tx) => {
      return fn({
        async query<R = Record<string, unknown>>(sql: string, params: unknown[] = []) {
          const res = await tx.query<R>(sql, params);
          return {
            rows: res.rows,
            rowCount: res.rows.length > 0 ? res.rows.length : (res.affectedRows ?? 0),
          };
        },
      });
    });
  }

  throw new Error('Database not initialized');
}

export async function closeDatabase(): Promise<void> {
  if (pgPool) {
    await pgPool.end();
    pgPool = null;
  }
  if (pglite) {
    await pglite.close();
    pglite = null;
  }
  initialized = false;
}
