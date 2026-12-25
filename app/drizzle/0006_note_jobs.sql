CREATE TABLE `note_jobs` (
	`recording_id` char(36) NOT NULL,
	`state` enum('queued','writing','done','failed','undoing','undone') NOT NULL DEFAULT 'queued',
	`attempts` int NOT NULL DEFAULT 0,
	`token` char(36),
	`lease_until` datetime(3),
	`error_code` varchar(32),
	`timezone` varchar(64),
	`suggestions` text,
	`requested_at` datetime(3) NOT NULL,
	`started_at` datetime(3),
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `note_jobs_recording_id` PRIMARY KEY(`recording_id`),
	KEY `note_jobs_state_lease_idx` (`state`,`lease_until`),
	CONSTRAINT `note_jobs_recording_id_recordings_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `recordings`(`id`) ON DELETE cascade
);
