import type { CustomDomain, ProjectSummary } from "./api";

/** The project a domain serves: its own project, else the workspace's default one. */
export const servedProject = (domain: CustomDomain, projects: ReadonlyArray<ProjectSummary>) =>
  projects.find((project) => project.id === domain.projectId) ?? projects.find((project) => project.isDefault);

/** The domain that serves a project at its root, if any. */
export const domainFor = (
  project: ProjectSummary,
  domains: ReadonlyArray<CustomDomain>,
  projects: ReadonlyArray<ProjectSummary>,
) => domains.find((domain) => servedProject(domain, projects)?.id === project.id);

/**
 * When the served project has nothing published but another project does, the one to serve instead: the
 * project with the most published entries. A domain on an empty project answers with an empty list, which
 * reads as broken.
 */
export const betterProject = (served: ProjectSummary | undefined, projects: ReadonlyArray<ProjectSummary>) => {
  if (!served || served.publishedCount > 0) return undefined;
  return projects
    .filter((project) => project.id !== served.id && project.publishedCount > 0)
    .toSorted((a, b) => b.publishedCount - a.publishedCount)[0];
};
