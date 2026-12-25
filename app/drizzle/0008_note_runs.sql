CREATE TABLE `note_runs` (
	`id` int AUTO_INCREMENT NOT NULL,
	`recording_id` char(36) NOT NULL,
	`model` varchar(100) NOT NULL,
	`outcome` varchar(32) NOT NULL,
	`duration_ms` int NOT NULL,
	`cost_usd` decimal(10,6),
	`turns` int,
	`input_tokens` int,
	`output_tokens` int,
	`cache_read_tokens` int,
	`cache_write_tokens` int,
	`created_at` datetime(3) NOT NULL,
	CONSTRAINT `note_runs_id` PRIMARY KEY(`id`),
	KEY `note_runs_recording_idx` (`recording_id`),
	CONSTRAINT `note_runs_recording_id_recordings_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `recordings`(`id`) ON DELETE cascade
);
