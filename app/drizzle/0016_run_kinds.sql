ALTER TABLE `note_runs`
	DROP FOREIGN KEY `note_runs_recording_id_recordings_id_fk`,
	MODIFY COLUMN `recording_id` char(36),
	ADD `kind` enum('notes','ask') DEFAULT 'notes' NOT NULL,
	ADD `question_id` char(36),
	ADD CONSTRAINT `note_runs_question_id_questions_id_fk` FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON DELETE set null ON UPDATE no action;
