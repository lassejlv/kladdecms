/**
 * Where a workspace's public content lives: its active custom domain (`host`) when it has one, else the
 * app's origin with the workspace slug in the path, plus `/p/<project>` for a project other than the default
 * one. One rule for content API and media URLs, server and UI.
 */
export interface PublicSite {
  readonly origin: string;
  readonly slug: string;
  readonly host?: string | null | undefined;
  /** A non-default project's slug; the default project is served without one. */
  readonly project?: string | null | undefined;
}

export const contentApiBase = ({ origin, slug, host, project }: PublicSite) =>
  host
    ? `https://${host}`
    : `${origin}/api/v1/w/${encodeURIComponent(slug)}${project ? `/p/${encodeURIComponent(project)}` : ""}`;

/** The path of a media file on a site: the host already names the workspace, so it has no slug. */
export const mediaPath = ({ slug, host }: Omit<PublicSite, "origin">, id: string, file: string) =>
  host ? `/media/${id}/${file}` : `/media/${encodeURIComponent(slug)}/${id}/${file}`;

export const mediaUrl = (site: PublicSite, id: string, file: string) =>
  `${site.host ? `https://${site.host}` : site.origin}${mediaPath(site, id, file)}`;
