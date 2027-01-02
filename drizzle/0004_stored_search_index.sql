ALTER TABLE cards ADD COLUMN search_text TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE cards ADD COLUMN background_text TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE cards ADD COLUMN search_index_version INTEGER NOT NULL DEFAULT 0;
