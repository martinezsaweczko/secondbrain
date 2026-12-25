CREATE TABLE `users` (
	`id` int AUTO_INCREMENT NOT NULL,
	`email` varchar(254) NOT NULL,
	`google_sub` varchar(255) NOT NULL,
	`name` varchar(200) NOT NULL DEFAULT '',
	`picture_url` varchar(2048),
	`status` enum('pending','approved','blocked') NOT NULL DEFAULT 'pending',
	`role` enum('user','admin') NOT NULL DEFAULT 'user',
	`session_version` int NOT NULL DEFAULT 1,
	`created_at` datetime NOT NULL,
	`approved_at` datetime,
	`approved_by` int,
	`blocked_at` datetime,
	`last_login_at` datetime,
	CONSTRAINT `users_id` PRIMARY KEY(`id`),
	CONSTRAINT `users_email_uq` UNIQUE(`email`),
	CONSTRAINT `users_google_sub_uq` UNIQUE(`google_sub`)
);
--> statement-breakpoint
ALTER TABLE `users` ADD CONSTRAINT `users_approved_by_users_id_fk` FOREIGN KEY (`approved_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;