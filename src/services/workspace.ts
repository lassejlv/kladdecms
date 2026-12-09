import { Context, Effect } from "effect";
import { Forbidden } from "../api/errors";
import { atLeast, type Role } from "../domain/roles";

/** A project a request acts in (see ./projects.ts). */
export interface ProjectRef {
  readonly id: string;
  readonly slug: string;
  readonly isDefault: boolean;
}

/**
 * The workspace (Better Auth organization) a request acts in. Collections, Entries and Media scope
 * every query to it, so a handler cannot reach another workspace's data. The request adapter provides
 * it: from the admin's active workspace (after checking membership) or from the public route's slug,
 * in which case the slug is known up front. `userId` is who acts in it, when someone is signed in: the
 * author of the commits a write records, and `role` is their role there. `branch` is the branch it
 * reads and writes; absent means main. `project` is the
 * project collections and entries are scoped to; projects themselves, media, branches and history span the
 * workspace.
 */
export class Workspace extends Context.Service<
  Workspace,
  {
    readonly id: string;
    readonly slug?: string | undefined;
    /** Set when the request arrived on the workspace's active custom domain. */
    readonly host?: string | undefined;
    readonly userId?: string | undefined;
    readonly role?: Role | undefined;
    readonly branch?: { readonly id: string; readonly name: string } | undefined;
    /** The project collections and entries are scoped to: the one asked for, else the default project. */
    readonly project: ProjectRef;
  }
>()("kladde/Workspace") {}

/** Refuses unless whoever acts in the workspace has at least role `min`; anonymous readers have none. */
export const requireRole = (workspace: Workspace["Service"], min: Role, message: string) =>
  atLeast(workspace.role, min) ? Effect.void : Effect.fail(new Forbidden({ message }));
