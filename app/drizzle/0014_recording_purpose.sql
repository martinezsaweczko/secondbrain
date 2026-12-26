ALTER TABLE `recordings`
	ADD `purpose` enum('note','question') DEFAULT 'note' NOT NULL,
	ADD `timezone` varchar(64);
