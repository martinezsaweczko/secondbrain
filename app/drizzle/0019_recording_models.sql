ALTER TABLE `recordings`
	ADD `wanted_model` varchar(16),
	ADD `heard_by` varchar(16),
	ADD `previous_transcript` mediumtext,
	ADD `previous_by` varchar(16);
