-- videos share the audience predicate with stories (custom lists)
ALTER TABLE videos ADD COLUMN audience_list_id TEXT REFERENCES audience_lists(id) ON DELETE SET NULL;
