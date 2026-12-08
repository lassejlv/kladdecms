import { Context } from "effect";

/**
 * The workspace (Better Auth organization) a request acts in. Collections and Entries scope every
 * query to it, so a handler cannot reach another workspace's data. The request adapter provides it:
 * from the admin's active workspace (after checking membership) or from the public route's slug.
 */
export class Workspace extends Context.Service<Workspace, { readonly id: string }>()("kladde/Workspace") {}
