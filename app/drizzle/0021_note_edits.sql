ALTER TABLE `notes`
	MODIFY COLUMN `status` enum('planned','published','removed','changed','missing','skipped') NOT NULL DEFAULT 'planned',
	ADD `action` enum('create','edit') DEFAULT 'create' NOT NULL,
	ADD `before_content` mediumtext,
	ADD `before_sha256` char(64);
