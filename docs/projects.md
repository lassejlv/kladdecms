# Projects inside workspaces (LAS-449)

Workspace → **projects** → collections → entries. A project is one site or app: a name, a slug unique per
workspace and an optional description. Unlimited on every plan (Lasse: "No limit"), so plans.ts is untouched.

## Data model

- New table `projects`: `id`, `organization_id` (cascade), `slug`, `name`, `description` (nullable),
  `is_default` (boolean), timestamps. Unique `(organization_id, slug)`.
- `collections.project_id` NOT NULL → projects (cascade). The slug index moves from `(organization_id, slug)` to
  `(project_id, slug)`. `organization_id` stays on collections and entries, so every workspace check is unchanged.
- `entries` gets no new column: every entry query already joins its collection, so it filters on
  `collections.project_id`. A reference field points at a collection slug, so references resolve inside the project.
- `media.project_id` (nullable, set null): the project a file was uploaded in, only for the library filter.
- `custom_domains.project_id` (nullable, set null): the project a domain serves; null means the default project.
- **The default project** is the row with `is_default`. Every workspace has exactly one. It can be renamed (name and
  slug) but not deleted. Old paths, MCP calls without `project`, and domains without a project all resolve to it.
  It's created with the workspace (`ensurePersonalWorkspace`) and by the migration for existing ones.
- Collection commit snapshots carry `project` (the project id). Branch-created collections need it to land in the
  right project on merge. Old snapshots without it count as the default project.

## Migration (non-destructive, both dialects)

- **D1 (`drizzle/0014_projects.sql`):** create `projects`, insert one "Default"/`default` project per organization,
  then rebuild `collections` with `project_id` filled from it. The rebuild follows 0001's order, which is safe with D1's
  foreign keys on: new collections, then new entries pointing at it, copy, drop old entries, drop old collections, rename.
  `media` and `custom_domains` get `ADD COLUMN` (nullable). Media is backfilled to the default project.
- **Postgres (`drizzle-pg/0004_projects.sql`):** create the table, insert defaults, add `project_id` nullable,
  backfill, then `SET NOT NULL`, swap the unique index. Prod runs it in one transaction with its journal row, after
  a Neon backup branch.
- **Tests:** a backfill test seeds pre-migration workspaces with collections, entries, media and a domain, migrates, and
  checks that every collection sits in its workspace's default project and that all row counts are unchanged.

## API

- **Public:** `/api/v1/w/:workspace/p/:project/{entries, entries/:id, collections/:c/entries/:slug}`. The old
  `/api/v1/w/:workspace/...` paths serve the default project. Both are the same handlers. An unknown project is 404.
  Workspace and project resolve in one query, so a public read costs no extra round trip.
- **Admin:** like branches. The current project is the `kladde_project` cookie (HttpOnly, project id), overridden by
  `?project=<slug>` on any admin route. A missing or foreign project falls back to the default one. Collections,
  entries, schema and the collection list are scoped to it.
  - `GET /admin/projects` returns the projects with collection and entry counts, plus `current`.
  - `POST /admin/projects` creates one (admin+). `POST /admin/project { slug }` sets the cookie (`null` is the default project).
  - `GET|PATCH /admin/projects/:project`: rename, slug, description (admin+).
  - `DELETE /admin/projects/:project?confirm=<name>` (admin+, main only, never the default project). It records a
    `delete` commit per collection, then deletes the project, cascading collections and entries.
- **Roles:** owner and admin create, rename and delete projects. Members read projects and work inside them.

## Version control and media

- Branches, change requests and history stay workspace-wide. Branch-created collections carry their project. If that
  project is gone at merge time, the collection lands in the default project. CR diffs return each document's project,
  and the UI groups them by project.
- Media is one library per workspace. Uploads record the current project. The library lists all files by default,
  with a project filter (`?projectId=<id>`; `?project=` on an admin route picks the project the request acts in).

## Custom domains

- Domain settings get a project picker. `PATCH /admin/custom-domains/:id { project }` changes it.
- The picker sits inside the domain's card ("Serves [project] · N published entries"), so the served project is always
  in view. If that project has nothing published while another project has published entries, an inline warning
  explains that the domain answers with an empty list and offers "Serve <project> instead" (the project with the most
  published entries). `GET /admin/projects` returns `publishedCount` per project for this.
- Creating a project offers "Serve this project on <domain>" (unchecked) when the workspace's domain serves a project
  with nothing published. The project overview shows "Served on <domain>", or "Not on a custom domain" with a link to
  the domain settings (cloud instances; the link for admins).
- The host lookup joins the domain's project (or the default one). The domain serves that project's content API at
  its root. The host cache keeps its 60 s TTL and is cleared when a domain is repointed.
- content.lassejlv.dev and cms.lassejlv.dk have no project, so they keep serving the default project, which holds all
  of today's content.

## MCP

- `list_projects` (read). `create_project` (admin+, write scope).
- `project` (slug, optional) on every collection and entry tool. It defaults to the default project. An unknown slug is
  a tool error.

## Admin UI

- **Sidebar:** a project switcher under the workspace and branch switchers. It has "New project" for admins. The
  collections listed are the current project's.
- **Project overview** at `/` (the current dashboard): the project's name and description, plus its collections with
  entry counts.
- **Settings → Project:** name, slug and description. Delete sits in a danger zone with a typed-name confirmation.
  Members see it read-only.
- Media library: a project filter. Custom domains: a project picker. CR diff: grouped by project.
- All 8 locales, 390px, DESIGN.md and TASTE.md, Lunicons only.

## Delivery

Two PRs, so the backend can go out first without a UI change:

1. **Backend:** migration, services, API, domains, MCP, tests on D1 and Postgres. It's safe to deploy alone: the UI
   keeps working on the default project.
2. **UI:** stacked on (1). It's needed before anyone can see or create a second project.
