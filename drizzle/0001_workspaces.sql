CREATE TABLE `invitation` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`email` text NOT NULL,
	`role` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`inviter_id` text NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`inviter_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `invitation_organizationId_idx` ON `invitation` (`organization_id`);--> statement-breakpoint
CREATE INDEX `invitation_email_idx` ON `invitation` (`email`);--> statement-breakpoint
CREATE TABLE `member` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'member' NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `member_organizationId_idx` ON `member` (`organization_id`);--> statement-breakpoint
CREATE INDEX `member_userId_idx` ON `member` (`user_id`);--> statement-breakpoint
CREATE TABLE `organization` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`slug` text NOT NULL,
	`logo` text,
	`created_at` integer NOT NULL,
	`metadata` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `organization_slug_unique` ON `organization` (`slug`);--> statement-breakpoint
CREATE TABLE `rate_limit` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`count` integer NOT NULL,
	`last_request` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `rate_limit_key_unique` ON `rate_limit` (`key`);--> statement-breakpoint
ALTER TABLE `user` ADD `is_instance_admin` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `session` ADD `active_organization_id` text;--> statement-breakpoint
-- Backfill: one personal workspace per existing user, owned by that user.
INSERT INTO `organization` (`id`, `name`, `slug`, `created_at`)
SELECT 'ws_' || `id`, `name`, `base` || CASE WHEN `n` > 1 THEN '-' || `n` ELSE '' END, `created_at`
FROM (
	SELECT `id`, `name`, `created_at`, `base`, row_number() OVER (PARTITION BY `base` ORDER BY `created_at`, `id`) AS `n`
	FROM (
		SELECT `id`, `name`, `created_at`,
			CASE WHEN `s` = '' OR `s` GLOB '*[^a-z0-9-]*' THEN 'workspace' ELSE `s` END AS `base`
		FROM (
			SELECT `id`, `name`, `created_at`,
				trim(replace(replace(replace(replace(replace(replace(replace(lower(trim(`name`)), ' ', '-'), '_', '-'), '.', '-'), '+', '-'), '@', '-'), '--', '-'), '--', '-'), '-') AS `s`
			FROM `user`
		)
	)
);--> statement-breakpoint
INSERT INTO `member` (`id`, `organization_id`, `user_id`, `role`, `created_at`)
SELECT 'mb_' || `id`, 'ws_' || `id`, `id`, 'owner', `created_at` FROM `user`;--> statement-breakpoint
UPDATE `session` SET `active_organization_id` = 'ws_' || `user_id`;--> statement-breakpoint
-- Until now only ADMIN_EMAIL could sign up, so the first user is the instance admin.
UPDATE `user` SET `is_instance_admin` = 1 WHERE `id` = (SELECT `id` FROM `user` ORDER BY `created_at`, `id` LIMIT 1);--> statement-breakpoint
-- Rebuild collections and entries with organization_id NOT NULL. Existing rows belong to the first user's workspace.
-- Order matters on D1, where foreign keys stay on: new entries reference __new_collections, so dropping the old
-- collections table cascades into nothing, and the renames rewrite the reference back to `collections`.
CREATE TABLE `__new_collections` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`fields` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);--> statement-breakpoint
INSERT INTO `__new_collections` (`id`, `organization_id`, `slug`, `name`, `fields`, `created_at`, `updated_at`)
SELECT `id`, (SELECT 'ws_' || `id` FROM `user` ORDER BY `created_at`, `id` LIMIT 1), `slug`, `name`, `fields`, `created_at`, `updated_at`
FROM `collections`;--> statement-breakpoint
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
SELECT e.`id`, c.`organization_id`, e.`collection_id`, e.`slug`, e.`data`, e.`status`, e.`created_at`, e.`updated_at`, e.`published_at`
FROM `entries` e JOIN `__new_collections` c ON c.`id` = e.`collection_id`;--> statement-breakpoint
DROP TABLE `entries`;--> statement-breakpoint
DROP TABLE `collections`;--> statement-breakpoint
ALTER TABLE `__new_collections` RENAME TO `collections`;--> statement-breakpoint
ALTER TABLE `__new_entries` RENAME TO `entries`;--> statement-breakpoint
CREATE UNIQUE INDEX `collections_organization_slug_idx` ON `collections` (`organization_id`,`slug`);--> statement-breakpoint
CREATE UNIQUE INDEX `entries_collection_slug_idx` ON `entries` (`collection_id`,`slug`);--> statement-breakpoint
CREATE INDEX `entries_collection_status_published_idx` ON `entries` (`collection_id`,`status`,`published_at`);--> statement-breakpoint
CREATE INDEX `entries_organization_status_published_idx` ON `entries` (`organization_id`,`status`,`published_at`);--> statement-breakpoint
CREATE INDEX `entries_collection_updated_idx` ON `entries` (`collection_id`,`updated_at`);
