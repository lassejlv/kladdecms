CREATE TABLE "projects" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "projects_organization_slug_idx" ON "projects" USING btree ("organization_id","slug");--> statement-breakpoint
-- Every existing workspace gets a default project, which holds all of its collections.
INSERT INTO "projects" ("id", "organization_id", "slug", "name", "is_default")
SELECT gen_random_uuid()::text, "id", 'default', 'Default', true FROM "organization";--> statement-breakpoint
ALTER TABLE "collections" ADD COLUMN "project_id" text;--> statement-breakpoint
UPDATE "collections" c SET "project_id" = p."id" FROM "projects" p WHERE p."organization_id" = c."organization_id" AND p."is_default";--> statement-breakpoint
ALTER TABLE "collections" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "collections" ADD CONSTRAINT "collections_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
DROP INDEX "collections_organization_slug_idx";--> statement-breakpoint
CREATE UNIQUE INDEX "collections_project_slug_idx" ON "collections" USING btree ("project_id","slug");--> statement-breakpoint
CREATE INDEX "collections_organization_idx" ON "collections" USING btree ("organization_id");--> statement-breakpoint
ALTER TABLE "custom_domains" ADD COLUMN "project_id" text;--> statement-breakpoint
ALTER TABLE "custom_domains" ADD CONSTRAINT "custom_domains_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media" ADD COLUMN "project_id" text;--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
UPDATE "media" m SET "project_id" = p."id" FROM "projects" p WHERE p."organization_id" = m."organization_id" AND p."is_default";
