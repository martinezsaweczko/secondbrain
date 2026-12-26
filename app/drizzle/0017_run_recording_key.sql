ALTER TABLE `note_runs` ADD CONSTRAINT `note_runs_recording_id_recordings_id_fk` FOREIGN KEY (`recording_id`) REFERENCES `recordings`(`id`) ON DELETE set null ON UPDATE no action;
