CREATE TABLE `notes` (
	`id` char(36) NOT NULL,
	`recording_id` char(36) NOT NULL,
	`position` int NOT NULL,
	`file` varchar(120) NOT NULL,
	`title` varchar(200) NOT NULL,
	`content` mediumtext NOT NULL,
	`sha256` char(64) NOT NULL,
	`status` enum('planned','published','removed','changed','missing') NOT NULL DEFAULT 'planned',
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `notes_id` PRIMARY KEY(`id`),
	CONSTRAINT `notes_recording_position_uq` UNIQUE(`recording_id`,`position`),
	CONSTRAINT `notes_recording_id_note_jobs_recording_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `note_jobs`(`recording_id`) ON DELETE cascade
);
