/**
 * Where a workspace's public content lives: its active custom domain (`host`) when it has one, else the
 * app's origin with the workspace slug in the path. One rule for content API and media URLs, server and UI.
 */
export interface PublicSite {
  readonly origin: string;
  readonly slug: string;
  readonly host?: string | null | undefined;
}

export const contentApiBase = ({ origin, slug, host }: PublicSite) =>
  host ? `https://${host}` : `${origin}/api/v1/w/${encodeURIComponent(slug)}`;

/** The path of a media file on a site: the host already names the workspace, so it has no slug. */
export const mediaPath = ({ slug, host }: Omit<PublicSite, "origin">, id: string, file: string) =>
  host ? `/media/${id}/${file}` : `/media/${encodeURIComponent(slug)}/${id}/${file}`;

export const mediaUrl = (site: PublicSite, id: string, file: string) =>
  `${site.host ? `https://${site.host}` : site.origin}${mediaPath(site, id, file)}`;
