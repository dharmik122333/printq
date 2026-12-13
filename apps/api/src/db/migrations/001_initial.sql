-- PrintQ PostgreSQL Schema (001_initial.sql)
-- Privacy-first: NO permanent storage of customer files or file contents.

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  reset_token_hash TEXT,
  reset_token_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE TABLE IF NOT EXISTS shops (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  shop_name TEXT NOT NULL,
  shop_slug TEXT NOT NULL UNIQUE,
  address TEXT,
  welcome_message TEXT DEFAULT 'Scan. Upload your photos or documents. We print them right away and delete your files automatically.',
  qr_code_identifier TEXT NOT NULL UNIQUE,
  retention_minutes INTEGER NOT NULL DEFAULT 30,
  auto_delete_after_print BOOLEAN NOT NULL DEFAULT TRUE,
  max_file_size_mb INTEGER NOT NULL DEFAULT 25,
  max_order_size_mb INTEGER NOT NULL DEFAULT 100,
  max_files_per_order INTEGER NOT NULL DEFAULT 30,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shops_owner ON shops (owner_id);
CREATE INDEX IF NOT EXISTS idx_shops_slug ON shops (shop_slug);
CREATE INDEX IF NOT EXISTS idx_shops_qr ON shops (qr_code_identifier);

CREATE TABLE IF NOT EXISTS print_jobs (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  job_reference TEXT NOT NULL,
  customer_note TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'uploading', 'submitted', 'processing', 'ready_to_print', 'printing', 'completed', 'failed', 'expired'
  )),
  file_count INTEGER NOT NULL DEFAULT 0,
  total_size_bytes BIGINT NOT NULL DEFAULT 0,
  access_token_hash TEXT NOT NULL,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_print_jobs_shop_created ON print_jobs (shop_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_print_jobs_ref ON print_jobs (job_reference);
CREATE INDEX IF NOT EXISTS idx_print_jobs_expires ON print_jobs (expires_at);

CREATE TABLE IF NOT EXISTS temporary_files (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES print_jobs(id) ON DELETE CASCADE,
  original_filename TEXT NOT NULL,
  detected_file_type TEXT NOT NULL,
  detected_mime TEXT NOT NULL,
  file_size BIGINT NOT NULL,
  page_count INTEGER,
  temporary_storage_reference TEXT,
  encryption_iv TEXT,
  encryption_auth_tag TEXT,
  processing_status TEXT NOT NULL DEFAULT 'pending' CHECK (processing_status IN ('pending', 'ready', 'failed', 'deleted')),
  preview_status TEXT NOT NULL DEFAULT 'supported' CHECK (preview_status IN ('supported', 'limited', 'unsupported')),
  preview_note TEXT,
  edits_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_temp_files_job ON temporary_files (job_id);
CREATE INDEX IF NOT EXISTS idx_temp_files_expires ON temporary_files (expires_at);

CREATE TABLE IF NOT EXISTS print_settings (
  id TEXT PRIMARY KEY,
  file_id TEXT NOT NULL UNIQUE REFERENCES temporary_files(id) ON DELETE CASCADE,
  paper_size TEXT NOT NULL DEFAULT 'A4',
  custom_width_mm DOUBLE PRECISION,
  custom_height_mm DOUBLE PRECISION,
  colour_mode TEXT NOT NULL DEFAULT 'colour',
  orientation TEXT NOT NULL DEFAULT 'portrait',
  duplex TEXT NOT NULL DEFAULT 'single',
  copies INTEGER NOT NULL DEFAULT 1,
  page_range TEXT NOT NULL DEFAULT 'all',
  scaling TEXT NOT NULL DEFAULT 'fit',
  custom_scale_percent INTEGER NOT NULL DEFAULT 100,
  print_quality TEXT NOT NULL DEFAULT 'normal',
  photo_layout TEXT NOT NULL DEFAULT 'single',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_print_settings_file ON print_settings (file_id);

CREATE TABLE IF NOT EXISTS printers (
  id TEXT PRIMARY KEY,
  shop_id TEXT NOT NULL REFERENCES shops(id) ON DELETE CASCADE,
  printer_name TEXT NOT NULL,
  connection_type TEXT NOT NULL DEFAULT 'browser' CHECK (connection_type IN ('browser', 'local_agent')),
  connection_status TEXT NOT NULL DEFAULT 'online' CHECK (connection_status IN ('online', 'offline', 'printing', 'error')),
  agent_token_hash TEXT,
  capabilities_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_seen_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_printers_shop ON printers (shop_id);

CREATE TABLE IF NOT EXISTS audit_logs (
  id TEXT PRIMARY KEY,
  shop_id TEXT REFERENCES shops(id) ON DELETE CASCADE,
  actor_type TEXT NOT NULL,
  action TEXT NOT NULL,
  job_reference TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_shop_created ON audit_logs (shop_id, created_at DESC);

CREATE TABLE IF NOT EXISTS platform_limits (
  id INTEGER PRIMARY KEY DEFAULT 1,
  max_file_size_mb INTEGER NOT NULL DEFAULT 25,
  max_order_size_mb INTEGER NOT NULL DEFAULT 100,
  max_files_per_order INTEGER NOT NULL DEFAULT 30,
  max_zip_extract_mb INTEGER NOT NULL DEFAULT 80,
  max_zip_depth INTEGER NOT NULL DEFAULT 2,
  default_retention_minutes INTEGER NOT NULL DEFAULT 30,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO platform_limits (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
