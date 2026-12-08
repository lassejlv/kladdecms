ALTER TABLE `organization` ADD `version_control` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `organization` SET `version_control` = true WHERE `id` IN (
	SELECT `organization_id` FROM `branches`
	UNION SELECT `organization_id` FROM `change_requests` WHERE `status` = 'open'
	UNION SELECT `organization_id` FROM `preview_tokens`
);
