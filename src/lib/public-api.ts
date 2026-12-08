import { contentApiBase } from "../domain/public-url";
import type { CustomDomain, Session } from "./api";

/** Where the active workspace's public content API is served, as the UI should print it. */
export interface PublicApi {
  /** The URL to show and copy: the active custom domain's root, else the app path (prefixed with origin). */
  readonly base: string;
  /** The app path, always served; shown as "Also available at" when a custom domain is the base. */
  readonly appBase: string;
  /** The workspace's custom domain whatever its status, for "not live yet" hints. */
  readonly domain: CustomDomain | null;
}

/**
 * The UI side of the public URL rule (see domain/public-url): an active custom domain (verified,
 * certificate issued) replaces the app path; a pending or failed one doesn't.
 */
export const publicApi = (session: Session, domains: ReadonlyArray<CustomDomain> = [], origin = ""): PublicApi => {
  const workspace = session.workspaces.find((candidate) => candidate.id === session.activeWorkspaceId);
  const active = domains.find((domain) => domain.status === "active");
  const appBase = workspace ? contentApiBase({ origin, slug: workspace.slug }) : `${origin}/api/v1`;
  return {
    base: workspace && active ? contentApiBase({ origin, slug: workspace.slug, host: active.hostname }) : appBase,
    appBase,
    domain: active ?? domains[0] ?? null,
  };
};
