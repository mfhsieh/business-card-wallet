-- Baseline migration (2026-12-28 user「整合」): the former
-- 0001–0017 migrations consolidated into the final schema, built
-- in one pass for a fresh database. This is a single-user Space
-- with no other deployments to upgrade, so the incremental chain
-- is retired. Safety on the existing database (existing cards): the
-- journal timestamp equals the last applied migration (0017), so
-- a timestamp-based migrator skips this file there, and every
-- statement is IF NOT EXISTS, so even if it does run against the
-- existing database it is a no-op that touches no data. Future
-- schema changes continue as new migrations after this baseline.
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  surname TEXT NOT NULL DEFAULT '',
  given_name TEXT NOT NULL DEFAULT '',
  middle_name TEXT NOT NULL DEFAULT '',
  name_prefix TEXT NOT NULL DEFAULT '',
  name_suffix TEXT NOT NULL DEFAULT '',
  name_en TEXT NOT NULL DEFAULT '',
  surname_en TEXT NOT NULL DEFAULT '',
  given_name_en TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  department TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  company_en TEXT NOT NULL DEFAULT '',
  department_en TEXT NOT NULL DEFAULT '',
  title_en TEXT NOT NULL DEFAULT '',
  tax_id TEXT NOT NULL DEFAULT '',
  mobile TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  fax TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  phones TEXT NOT NULL DEFAULT '[]',
  faxes TEXT NOT NULL DEFAULT '[]',
  emails TEXT NOT NULL DEFAULT '[]',
  urls TEXT NOT NULL DEFAULT '[]',
  address TEXT NOT NULL DEFAULT '',
  po_box TEXT NOT NULL DEFAULT '',
  extended_address TEXT NOT NULL DEFAULT '',
  street_address TEXT NOT NULL DEFAULT '',
  postal_code TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  district TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  background TEXT NOT NULL DEFAULT '',
  background_sources TEXT NOT NULL DEFAULT '[]',
  background_research_status TEXT NOT NULL DEFAULT '',
  background_research_started_at INTEGER,
  email_subject TEXT NOT NULL DEFAULT '',
  email_body TEXT NOT NULL DEFAULT '',
  image_blob_key TEXT,
  original_image_blob_key TEXT,
  crop_quad TEXT,
  photo_enhanced INTEGER NOT NULL DEFAULT 0,
  thumb_blob_key TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  save_request_id TEXT,
  slim_plan_cache TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS cards_save_request_id_unique ON cards (save_request_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS monthly_backups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month_key TEXT NOT NULL UNIQUE,
  blob_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  card_count INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  photos_missing INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS nav_state (
  id INTEGER PRIMARY KEY,
  view TEXT NOT NULL DEFAULT 'list',
  card_id INTEGER,
  detail_tab TEXT NOT NULL DEFAULT 'info',
  detail_order_source TEXT,
  scroll_y INTEGER NOT NULL DEFAULT 0,
  diag_log_enabled INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS sender_profile (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  name_history TEXT NOT NULL DEFAULT '[]',
  company_history TEXT NOT NULL DEFAULT '[]',
  title_history TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);
