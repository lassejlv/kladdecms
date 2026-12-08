CREATE TABLE `custom_domains` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`hostname` text NOT NULL,
	`cloudflare_id` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`ssl_status` text,
	`records` text NOT NULL,
	`errors` text NOT NULL,
	`checked_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `custom_domains_hostname_idx` ON `custom_domains` (`hostname`);--> statement-breakpoint
CREATE INDEX `custom_domains_organization_idx` ON `custom_domains` (`organization_id`);--> statement-breakpoint
CREATE INDEX `custom_domains_status_checked_idx` ON `custom_domains` (`status`,`checked_at`);