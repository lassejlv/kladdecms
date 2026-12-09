# Deleting an account, and what stays where

This covers app.kladdecms.com (the cloud instance). A self-hosted instance has no account deletion in the admin:
its operator owns the database, and the instance admin can't delete the last admin anyway.

## Deleting an account

Settings → Account → Delete account. The dialog shows, for every workspace the account is in:

- **Deleted**: workspaces the account owns and nobody else is in, with their entry count and media size.
- **Left**: workspaces it doesn't own, or co-owns with another owner. It just stops being a member.
- **Blocking**: workspaces it owns alone while other people are in them. Deletion is refused (409) until someone else
  is made an owner (Settings → Members) or the other members are removed. The dialog links to each one's members.

It asks for the account's email, typed, and its password (`POST /api/v1/account/deletion {email, password}`,
answered `202`).

### At once, in the request

The account is locked out before anything else: its sessions (signed out everywhere), its password, and its OAuth
consents and tokens (MCP stops working) are deleted. A job row in `account_deletion` records the user id, the email
for the confirmation mail, its language and the workspaces to delete.

### Then, as a job (`src/services/account-deletion.ts`)

Started right after the request (`waitUntil`) and continued by the 5-minute cron. Each run works for up to 20 seconds;
a run that runs out of time continues on the next one, and a failed run retries with backoff (1, 2, 4… minutes, at
most an hour), keeping the error on the job. Every step is idempotent, so a re-run after any failure only does what is
left. For each deleted workspace, in this order:

1. **Subscription**: a Pro subscription is revoked in Polar right away (`DELETE /v1/subscriptions/{id}`; needs
   `subscriptions:write` on `POLAR_ACCESS_TOKEN`). Already ended counts as done. No refund is made automatically.
2. **Custom domains**: each Cloudflare for SaaS custom hostname is removed, then its row.
3. **Media**: every R2 object under `w/<workspace id>/`, 1,000 at a time.
4. **Request counter**: the workspace's Durable Object storage (API request and media egress counts) is wiped.
5. **App grants** other people gave for the workspace (OAuth consents and tokens whose reference is the workspace).
6. **The workspace row**, which takes everything else with it by foreign key: collections, entries, commits,
   branches and their documents, change requests with comments and approvals, media rows, preview tokens, the plan
   row, members and invitations.

Then the account itself: verification tokens, OAuth clients it registered, invitations addressed to it in other
workspaces, and the user row, which takes its sessions, accounts, memberships and the invitations it sent with it.
What it wrote in workspaces that stay (entries, commits, comments, media) stays there, with the author set to
nobody. Last, a confirmation mail goes to the address in the job, and the job row is deleted.

`test/account-deletion.test.ts` checks, on D1 and on Postgres, that no row in any table still holds the account's id,
its email or its deleted workspace's id afterwards.

## What lingers, and for how long

| Where                                             | What                                                | How long                                                                 |
| ------------------------------------------------- | --------------------------------------------------- | ------------------------------------------------------------------------ |
| Neon (production Postgres) point-in-time history  | Every row as it was                                 | 1 day (`history_retention_seconds` 86400 on `kladdecms-prod`)            |
| Neon backup branches made before a migration      | A copy of the database at that moment               | Until the branch is deleted; deploys delete theirs within 7 days         |
| `account_deletion`                                | User id, email, language, workspace ids             | Until the job finishes (minutes; longer only while a step keeps failing) |
| Polar (merchant of record)                        | Customer, orders, invoices, tax records             | As Polar's own retention and tax law require; not deleted by us          |
| Cloudflare Workers logs                           | Request lines (request id, path, status), no bodies | Cloudflare's Workers Logs retention                                      |
| Cloudflare Email Sending                          | Delivery records of mails sent to the address       | Cloudflare's retention                                                   |
| Old D1 databases `kladdecms-weur` and `kladdecms` | Copies from before the move to Neon (9 Dec 2026)    | Until they are deleted                                                   |

The confirmation mail says backups can hold a copy for up to 7 more days.
