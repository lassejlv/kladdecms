CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`description` text,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `projects_organization_slug_idx` ON `projects` (`organization_id`,`slug`);--> statement-breakpoint
-- Every existing workspace gets a default project, which holds all of its collections.
INSERT INTO `projects` (`id`, `organization_id`, `slug`, `name`, `is_default`)
SELECT lower(hex(randomblob(16))), `id`, 'default', 'Default', 1 FROM `organization`;--> statement-breakpoint
-- Rebuild collections with project_id NOT NULL, in 0001's order: D1 keeps foreign keys on, so new entries reference
-- __new_collections before the old tables go, dropping the old collections table cascades into nothing, and the
-- renames rewrite the reference back to `collections`.
CREATE TABLE `__new_collections` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`project_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`fields` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
INSERT INTO `__new_collections` (`id`, `organization_id`, `project_id`, `slug`, `name`, `fields`, `created_at`, `updated_at`)
SELECT c.`id`, c.`organization_id`, p.`id`, c.`slug`, c.`name`, c.`fields`, c.`created_at`, c.`updated_at`
FROM `collections` c JOIN `projects` p ON p.`organization_id` = c.`organization_id` AND p.`is_default` = 1;--> statement-breakpoint
CREATE TABLE `__new_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`collection_id` text NOT NULL,
	`slug` text NOT NULL,
	`data` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`published_at` integer,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`) REFERENCES `__new_collections`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
INSERT INTO `__new_entries` (`id`, `organization_id`, `collection_id`, `slug`, `data`, `status`, `created_at`, `updated_at`, `published_at`)
SELECT `id`, `organization_id`, `collection_id`, `slug`, `data`, `status`, `created_at`, `updated_at`, `published_at`
FROM `entries`;--> statement-breakpoint
DROP TABLE `entries`;--> statement-breakpoint
DROP TABLE `collections`;--> statement-breakpoint
ALTER TABLE `__new_collections` RENAME TO `collections`;--> statement-breakpoint
ALTER TABLE `__new_entries` RENAME TO `entries`;--> statement-breakpoint
CREATE UNIQUE INDEX `collections_project_slug_idx` ON `collections` (`project_id`,`slug`);--> statement-breakpoint
CREATE INDEX `collections_organization_idx` ON `collections` (`organization_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `entries_collection_slug_idx` ON `entries` (`collection_id`,`slug`);--> statement-breakpoint
CREATE INDEX `entries_collection_status_published_idx` ON `entries` (`collection_id`,`status`,`published_at`);--> statement-breakpoint
CREATE INDEX `entries_organization_status_published_idx` ON `entries` (`organization_id`,`status`,`published_at`);--> statement-breakpoint
CREATE INDEX `entries_collection_updated_idx` ON `entries` (`collection_id`,`updated_at`);--> statement-breakpoint
ALTER TABLE `custom_domains` ADD `project_id` text REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
ALTER TABLE `media` ADD `project_id` text REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null;--> statement-breakpoint
UPDATE `media` SET `project_id` = (SELECT p.`id` FROM `projects` p WHERE p.`organization_id` = `media`.`organization_id` AND p.`is_default` = 1);
