-- the names of notes made before they were kept
INSERT IGNORE INTO `note_names` (`name`, `note_id`) SELECT SHA2(LOWER(`file`), 256), `id` FROM `notes` ORDER BY `created_at`, `position`;
