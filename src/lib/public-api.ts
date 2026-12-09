import { contentApiBase } from "../domain/public-url";
import type { CustomDomain, Project, Session } from "./api";

/** Where the current project's public content API is served, as the UI should print it. */
export interface PublicApi {
  /** The URL to show and copy: the project's active custom domain root, else the app path (prefixed with origin). */
  readonly base: string;
  /** The app path, always served; shown as "Also available at" when a custom domain is the base. */
  readonly appBase: string;
  /** The project's custom domain whatever its status, for "not live yet" hints. */
  readonly domain: CustomDomain | null;
}

/**
 * The UI side of the public URL rule (see domain/public-url): an active custom domain (verified,
 * certificate issued) that serves the project replaces the app path; a pending or failed one doesn't.
 * A domain without a project serves the default project. A project other than the default one adds
 * `/p/<project>` to the app path; the default project keeps the workspace's own path.
 */
export const publicApi = (
  session: Session,
  domains: ReadonlyArray<CustomDomain> = [],
  origin = "",
  project: Pick<Project, "id" | "slug" | "isDefault"> | null = null,
): PublicApi => {
  const workspace = session.workspaces.find((candidate) => candidate.id === session.activeWorkspaceId);
  const own = project
    ? domains.filter((domain) => domain.projectId === project.id || (!domain.projectId && project.isDefault))
    : domains;
  const active = own.find((domain) => domain.status === "active");
  const site = { origin, slug: workspace?.slug ?? "", project: project && !project.isDefault ? project.slug : null };
  const appBase = workspace ? contentApiBase(site) : `${origin}/api/v1`;
  return {
    base: workspace && active ? contentApiBase({ ...site, host: active.hostname }) : appBase,
    appBase,
    domain: active ?? own[0] ?? null,
  };
};
