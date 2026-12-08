# Version control for content

Git-style history, branches and change requests for entries and collection schemas. Media is not versioned: files stay shared across branches, and a branch that references a file sees the same bytes as main.

## On or off per workspace

Version control is a workspace setting (`organization.version_control`), **off by default**. Commits are written either way, so turning it on later shows the real history. While it is off, the admin hides history, branches, change requests and preview tokens; the API answers `404 version_control_disabled` on their endpoints and on any `?ref=` other than main, and ignores a branch cookie; MCP doesn't list `list_branches`, `create_branch` or `open_change_request` and refuses `ref`. Only owners switch it (Settings → Workspace), and turning it off is refused while a branch or change request is open. Migration 0010 turned it on for workspaces that already had branches, open change requests or preview tokens. The check is one primary-key read, made only on version control routes, on `?ref=`, or when a branch cookie is present, so main reads don't pay for it.

## Data model

Three new tables and no change to the existing ones. `entries` and `collections` stay exactly what they are today: the materialised state of **main**, so the public API, the admin list and every existing index keep working untouched.

```
commits         id, organization_id, branch_id (null = main), kind ('entry' | 'collection'),
                target_id, collection_id, parent_id, source_id, op, message, fields (json),
                snapshot (json), author_id, sealed, created_at, updated_at
branches        id, organization_id, name, created_by, created_at, merged_at
branch_docs     branch_id, kind, target_id, organization_id, collection_id,
                head_commit_id, base_commit_id, deleted          pk (branch_id, kind, target_id)
```

- **A commit is a full snapshot** of one document: an entry's `{ slug, status, publishedAt, data }` or a collection's `{ slug, name, fields }`. Snapshots instead of stored diffs because documents are small, a snapshot never needs replaying, Restore is a copy, and any two commits diff directly. Diffs are computed on read (`src/domain/diff.ts`, shared by the admin, the API and MCP).
- **History is per document.** `parent_id` is the previous commit of the same document on the same line (main or a branch); a restore or merge commit also points at the commit it came from in `source_id`. This is what the History panel shows; there is no workspace-wide tree to scan.
- `op` is `create | update | publish | unpublish | delete | restore | merge`. `fields` lists the changed field names. `message` is optional; when it is empty the admin renders one from `op` and `fields` in the reader's language ("Edited Title and Body"), so no English is stored.
- Indexes: `(target_id, branch_id, created_at)` for history and "head of this document on main", `(branch_id, collection_id)` on `branch_docs` for the overlay.

## Commits

Every write that changes a document creates a commit **in the same D1 batch** as the write (update `entries` + insert `commits`), so the table and its history can't disagree. Publish and unpublish are commits. Delete is a commit (`op: delete`, last snapshot kept), so history outlives the row.

**Autosave coalescing.** A save amends the document's latest commit instead of adding one when all hold: same author, same branch, `op` is `create` or `update`, no message, not `sealed`, created less than 2 minutes ago, and the entry is a draft. The window is measured from the commit's creation, so one commit never covers more than about two minutes of typing. A message, a publish, an Update of a published entry, a restore and a merge always create a new commit. A commit is **sealed** when it becomes a branch's base for that document (see below), so the base never changes under a branch.

**Restore** writes the old snapshot as a new `restore` commit on top; nothing is rewritten. Restoring an entry keeps its current publish state (restoring content is not publishing).

**Backfill.** Migration 0007 inserts one `create` commit per existing entry and collection from the current rows (author null, shown as "Imported"). It only inserts.

## Branches

Each workspace has an implicit `main` (no row; `branch_id` null). A branch is a name plus a copy-on-write overlay: creating one is a single insert.

- **Reads on a branch:** a document with a `branch_docs` row comes from its head commit's snapshot (or is hidden if `deleted`); every other document falls through to **live main**.
- **First write on a branch** copies the document: insert `branch_docs` with `base_commit_id` = main's current head of that document, seal that commit, insert the branch commit (`parent_id` = base). One batch.
- **Create on a branch** gives the new document a normal UUID and `base_commit_id` null. Deleting on a branch writes a tombstone. Deleting a whole collection is main-only.
- **Changed from the brief: fall through to live main, not to main at the branch's base commit.** Reason: reading main "as of" a point in time needs a history scan per document (latest commit with seq ≤ base) on every branch read and list, which is the slow path the performance rule forbids, while live fall-through is one indexed anti-join on top of today's query. Correctness for merging is unchanged, because the 3-way base is recorded per document at the moment the branch first copies it, which is exactly the version the editor saw and changed. The visible difference is friendlier for a CMS: a fix on main shows up on every branch that hasn't touched that entry.
- **Which branch the admin is on:** a `kladde_branch` cookie holding a branch id; the API resolves `?ref=<name>` first, then the cookie, and falls back to main if the branch isn't in the active workspace. MCP tools take an explicit `ref`.
- **Published means published on main.** A branch carries each entry's status in its snapshot, so publishing on a branch means "publish on merge". The public API only ever reads `entries`.

## Preview

`GET /api/v1/w/:workspace/…?ref=<branch>` serves the branch's view (its published entries, falling through to main) when the request has `Authorization: Bearer <preview token>`. Without a valid token it is 401, never the branch. Preview responses are `Cache-Control: private, no-store`. Tokens are per workspace, created and revoked in Settings, stored as SHA-256 hashes, shown once. Requests without `ref` take today's code path and never look at a token.

## Change requests

```
change_requests        id, organization_id, number, branch_id, title, description, status
                       ('open' | 'merged' | 'closed'), author_id, created_at, updated_at, merged_at, merged_by
change_request_events  id, change_request_id, author_id, kind ('comment' | 'approve' | 'merge' | 'close' | 'reopen'),
                       body, created_at
```

One events table holds comments, approvals and the timeline. Any workspace member can approve (no roles exist yet). One open request per branch.

**Diff.** Per document on the branch: added, changed or deleted, then per field. Text and markdown get a line diff with word-level highlights; other fields show old → new.

**Merge** is computed per document from three snapshots: base (`base_commit_id`), ours (main's head now) and theirs (the branch head).

- Main unchanged since base: theirs applies as is.
- Otherwise per field (slug, status and each data key; for collections name and each field definition by name): changed on one side takes that side; changed to the same value on both is fine; changed differently on both is a **conflict**.
- Delete on one side and change on the other is a conflict on the whole document. A slug taken on main by another entry is a conflict on `slug`.
- Conflicts are resolved in the UI field by field: ours, theirs or an edited value. The merge request sends the resolutions; the server recomputes and refuses if anything is unresolved.
- Publish state follows the branch's version of each entry (after resolution).

**Atomic merge.** D1 has no interactive transactions, so the whole merge is one `batch`: guard statements, then collections (created first so new entries can reference them), entries, merge commits on main, the change request and branch marked merged. Each guard is `select json(case when <main head id:updated_at of the doc> is <expected> then '1' else 'main moved' end) from change_requests where id = ?`: if main moved (or a working commit was amended) since the merge was planned, `json()` raises, D1 rolls the whole batch back, and the API answers 409 so the UI recomputes. The guard's argument depends on a subquery, so SQLite can't fold it to a constant at prepare time. Before writing, merged entries are validated against their collection as it will be after the merge; references and media ids are not re-checked. A merged branch keeps its row (`merged_at`, hidden from the switcher) until someone deletes it from the request page; the request keeps the branch name and a summary of what it merged.

## API and MCP

- Phase 1: `GET /admin/entries/:id/commits`, `GET /admin/collections/:slug/commits`, `GET /admin/commits/:id`, `POST /admin/entries/:id/restore`, `POST /admin/collections/:slug/restore`; creating or updating an entry and updating a collection accept an optional `message` (the MCP write tools get it too).
- Phase 2: `GET/POST /admin/branches`, `DELETE /admin/branches/:name`, `POST /admin/branch` (switch; sets or clears the cookie), `GET/POST/DELETE /admin/preview-tokens`; `?ref=<name>` on every content route (admin with the session, public with a preview token). MCP: `list_branches`, `create_branch`, and an optional `ref` on every collection and entry tool.
- Phase 3: `/admin/change-requests` (list, open, get with diff, comment, approve, close, merge). MCP: `open_change_request`. Merging is human-only and has no MCP tool.

## Performance

- Public reads without `ref`: no change, no joins, same indexes.
- Writes: one extra indexed read (the latest commit, for coalescing) and one extra statement in the existing batch.
- Branch reads: one anti-join on `branch_docs`' primary key plus the overlay rows of that collection.
- History lists page by `(target_id, branch_id, created_at)`.

We rely on D1 `batch` atomicity in three places: write plus commit, first branch write (overlay row, seal, commit), and merge.

## Phases

1. Commits and history: tables, backfill, commit on every write, History panel (list, diff any two, Restore) in the entry editor and schema builder, API and tests.
2. Branches: overlay, switcher next to the workspace with a clear "You're on <branch>" state, editing on a branch, `?ref=` preview tokens, MCP `ref`. Isolation tests.
3. Change requests: list and detail with diff, comments, approve, merge with per-field conflict resolution; MCP `open_change_request`; an e2e from branch to merged public result.
