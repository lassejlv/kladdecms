CREATE TABLE `workspace_plan` (
	`organization_id` text PRIMARY KEY NOT NULL,
	`plan` text NOT NULL,
	`interval` text,
	`status` text NOT NULL,
	`subscription_id` text,
	`customer_id` text,
	`current_period_end` integer,
	`cancel_at_period_end` integer DEFAULT false NOT NULL,
	`synced_at` integer NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
