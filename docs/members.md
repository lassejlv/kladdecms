# Team members and roles

Every workspace has members, each with one role. The rules live in the services (`src/services/members.ts`,
`src/domain/roles.ts` and the checks in Projects, Collections, CustomDomains, PreviewTokens, ChangeRequests and
WorkspaceSettings), so the admin API and MCP tokens follow the same ones.

| Can…                                                 | Owner | Admin          | Member |
| ---------------------------------------------------- | ----- | -------------- | ------ |
| Work on entries, media, branches and change requests | Yes   | Yes            | Yes    |
| Merge a change request that changes collections      | Yes   | Yes            | No     |
| Create, change, restore and delete collections       | Yes   | Yes            | No     |
| Create, rename and delete projects                   | Yes   | Yes            | No     |
| Custom domain, preview tokens                        | Yes   | Yes            | No     |
| Invite, change roles, remove                         | Yes   | All but owners | No     |
| Make someone an owner                                | Yes   | No             | No     |
| Version control switch, billing                      | Yes   | No             | No     |
| Leave                                                | Yes\* | Yes            | Yes    |

\* A workspace always keeps one owner: the last owner can't leave, step down or be removed. Hand ownership to someone
else first (change their role to owner).

An MCP token acts with its user's role in the token's workspace: members don't get the `create_project`, `create_collection` and
`update_collection` tools, and removing someone ends their tokens' access at once.

## Invitations

- **Invite** (Settings → Members): an email address and a role (admin or member). The mail goes out through the
  Mailer in the invitee's saved language when they have an account, else the inviter's. Inviting the same address
  again sends a fresh link (7 days) without taking another seat. If the mail can't be sent, the invitation still
  stands and admins can copy its link from the list.
- **Accept** (`/invite/<id>`): signed in as the invited address, one click. Without an account, the page creates
  one (name and password); it starts verified, since the link came from that inbox, and joins the workspace instead of
  getting a personal one. This is also how people join a self-hosted instance, whose open sign-up is otherwise
  limited to `ADMIN_EMAIL`.
- **Revoke**: the link stops working.

The invitation id is a random UUID and acts as the secret. Better Auth's own `/api/auth/organization/*` endpoints are
closed except `set-active` (switching workspaces), so every change goes through the roles and the plan limit.

## Limits

`members` in `src/domain/plans.ts`: Free 1 (the owner, so invitations are refused with an upgrade prompt), Pro 25.
Members and unexpired pending invitations both count. After a downgrade nobody is removed, but new invitations are
refused while the workspace is over its limit. The instance admin's own workspaces and self-hosted instances have no
limit.

Someone removed from (or leaving) their last workspace gets a new personal workspace on their next request.
