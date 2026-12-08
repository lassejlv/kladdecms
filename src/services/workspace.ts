import { Context } from "effect";

/**
 * The workspace (Better Auth organization) a request acts in. Collections, Entries and Media scope
 * every query to it, so a handler cannot reach another workspace's data. The request adapter provides
 * it: from the admin's active workspace (after checking membership) or from the public route's slug,
 * in which case the slug is known up front. `userId` is who acts in it, when someone is signed in: the
 * author of the commits a write records. `branch` is the branch it reads and writes; absent means main.
 */
export class Workspace extends Context.Service<
  Workspace,
  {
    readonly id: string;
    readonly slug?: string | undefined;
    /** Set when the request arrived on the workspace's active custom domain. */
    readonly host?: string | undefined;
    readonly userId?: string | undefined;
    readonly branch?: { readonly id: string; readonly name: string } | undefined;
  }
>()("kladde/Workspace") {}
