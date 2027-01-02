CREATE TABLE monthly_backups_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month_key TEXT NOT NULL,
  volume_index INTEGER NOT NULL DEFAULT 1,
  volume_count INTEGER NOT NULL DEFAULT 1,
  blob_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  card_count INTEGER NOT NULL DEFAULT 0,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  photos_missing INTEGER NOT NULL DEFAULT 0,
  sha256 TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  UNIQUE (month_key, volume_index)
);
--> statement-breakpoint
INSERT INTO monthly_backups_new (id, month_key, volume_index, volume_count, blob_key, file_name, card_count, size_bytes, photos_missing, sha256, created_at)
SELECT id, month_key, 1, 1, blob_key, file_name, card_count, size_bytes, photos_missing, sha256, created_at FROM monthly_backups;
--> statement-breakpoint
DROP TABLE monthly_backups;
--> statement-breakpoint
ALTER TABLE monthly_backups_new RENAME TO monthly_backups;
