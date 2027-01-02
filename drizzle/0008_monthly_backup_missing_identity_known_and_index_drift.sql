ALTER TABLE monthly_backups ADD COLUMN missing_photos_known INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
UPDATE monthly_backups SET missing_photos_known = 1 WHERE photos_missing = 0 OR missing_photos <> '[]';
--> statement-breakpoint
DROP INDEX IF EXISTS monthly_backups_month_volume_unique;
