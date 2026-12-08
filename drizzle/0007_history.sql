CREATE TABLE `commits` (
	`id` text PRIMARY KEY NOT NULL,
	`organization_id` text NOT NULL,
	`branch_id` text,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	`collection_id` text,
	`parent_id` text,
	`source_id` text,
	`op` text NOT NULL,
	`message` text,
	`fields` text NOT NULL,
	`snapshot` text NOT NULL,
	`author_id` text,
	`sealed` integer DEFAULT false NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`organization_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `commits_target_branch_created_idx` ON `commits` (`target_id`,`branch_id`,`created_at`);--> statement-breakpoint
INSERT INTO `commits` (`id`, `organization_id`, `kind`, `target_id`, `op`, `fields`, `snapshot`, `created_at`, `updated_at`)
SELECT lower(hex(randomblob(16))), `organization_id`, 'collection', `id`, 'create', '[]',
	json_object('slug', `slug`, 'name', `name`, 'fields', json(`fields`)), `updated_at`, `updated_at`
FROM `collections`;
--> statement-breakpoint
INSERT INTO `commits` (`id`, `organization_id`, `kind`, `target_id`, `collection_id`, `op`, `fields`, `snapshot`, `created_at`, `updated_at`)
SELECT lower(hex(randomblob(16))), `organization_id`, 'entry', `id`, `collection_id`, 'create', '[]',
	json_object(
		'slug', `slug`,
		'status', `status`,
		'publishedAt', CASE WHEN `published_at` IS NULL THEN NULL ELSE strftime('%Y-%m-%dT%H:%M:%fZ', `published_at` / 1000.0, 'unixepoch') END,
		'data', json(`data`)
	), `updated_at`, `updated_at`
FROM `entries`;
