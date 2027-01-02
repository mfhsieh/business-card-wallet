CREATE INDEX IF NOT EXISTS cards_category_idx ON cards (category);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cards_search_index_version_idx ON cards (search_index_version);
