-- Secondary query indexes for list pagination (ORDER BY created_at DESC, id DESC),
-- pending background-research lookups, and aligning monthly_backups' named unique
-- index with server/src/schema.ts.
CREATE INDEX IF NOT EXISTS cards_created_at_id_idx ON cards (created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cards_bg_research_status_idx ON cards (background_research_status);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS monthly_backups_month_volume_unique ON monthly_backups (month_key, volume_index);
