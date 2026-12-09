import { Link, useRouter } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useState } from "react";
import { useI18n } from "../i18n/context";
import { ApiError, api, type ProjectList, type ProjectSummary } from "../lib/api";
import { servedProject } from "../lib/domains";
import { errorText, translatedIssues } from "../lib/errors";
import { slugify } from "../lib/text";
import { useCustomDomains, useProjects } from "../routes/_app";
import { CheckIcon, ChevronUpDownIcon, CubeIcon, PlusIcon, SettingsIcon } from "./icons";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog } from "./ui/dialog";
import { Field, Input, InputGroup, Textarea } from "./ui/field";
import { Menu, MenuItem, MenuLabel, MenuSeparator } from "./ui/menu";

/**
 * Switches the project the admin works in (null is the default project) and reloads everything through it.
 * A collection page can't follow into another project, so it goes to the new project's overview.
 */
export function useSwitchProject() {
  const router = useRouter();
  return async (slug: string | null) => {
    await api.switchProject(slug);
    await router.invalidate({ sync: true });
    if (router.state.location.pathname.startsWith("/collections")) await router.navigate({ to: "/" });
  };
}

/** The sidebar's project picker, under the workspace and branch: every project, then New project for admins. */
export function ProjectSwitcher({
  projects,
  canManage,
}: {
  readonly projects: ProjectList;
  readonly canManage: boolean;
}) {
  const { t } = useI18n();
  const switchTo = useSwitchProject();
  const [creating, setCreating] = useState(false);
  const { current } = projects;
  if (!current) return null;

  return (
    <>
      <Menu
        align="start"
        width="w-60"
        trigger={
          <button
            type="button"
            aria-label={t("project.switcher")}
            className="flex h-8 w-full min-w-0 cursor-pointer items-center gap-2 rounded-item bg-transparent px-2 text-left text-fg-secondary hover:bg-fill hover:text-fg focus-visible:ring-3 focus-visible:ring-ring max-md:h-11 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-fg-icon"
          >
            <CubeIcon />
            <span className="min-w-0 flex-1 truncate">{current.name}</span>
            <ChevronUpDownIcon />
          </button>
        }
      >
        <MenuLabel>{t("project.projects")}</MenuLabel>
        {projects.data.map((project) => (
          <MenuItem
            key={project.id}
            onClick={() =>
              project.id === current.id ? undefined : void switchTo(project.isDefault ? null : project.slug)
            }
          >
            <span className="min-w-0 flex-1 truncate">{project.name}</span>
            <span className="shrink-0 text-fg-subtle text-xs tabular-nums">
              {t("project.collections", { count: project.collectionCount })}
            </span>
            {project.id === current.id ? <CheckIcon /> : null}
          </MenuItem>
        ))}
        <MenuSeparator />
        {canManage ? (
          <MenuItem onClick={() => setCreating(true)}>
            <PlusIcon />
            {t("project.new")}
          </MenuItem>
        ) : null}
        <MenuItem render={<Link to="/settings" search={{ tab: "project" }} />}>
          <SettingsIcon />
          {t("project.settings")}
        </MenuItem>
      </Menu>
      {canManage ? <NewProjectDialog open={creating} onOpenChange={setCreating} /> : null}
    </>
  );
}

function NewProjectDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [description, setDescription] = useState("");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const projects = useProjects().data;
  // A domain whose project has nothing published is waiting for content: offer it to the new project.
  const idleDomain = useCustomDomains().find((domain) => {
    const served = servedProject(domain, projects);
    return served !== undefined && served.publishedCount === 0;
  });
  const [serve, setServe] = useState(false);

  const reset = () => {
    setServe(false);
    setName("");
    setSlug("");
    setSlugEdited(false);
    setDescription("");
    setIssues({});
    setError(undefined);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setIssues({});
    setError(undefined);
    try {
      const project = await api.createProject({
        name: name.trim(),
        slug,
        description: description.trim() || null,
      });
      if (serve && idleDomain) await api.setCustomDomainProject(idleDomain.id, project.slug);
      await api.switchProject(project.slug);
      await router.invalidate({ sync: true });
      await router.navigate({ to: "/" });
      onOpenChange(false);
      reset();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "conflict") setIssues({ "body.slug": t("project.slugTaken") });
      else if (cause instanceof ApiError && cause.issues.length > 0) setIssues(translatedIssues(cause, t));
      else setError(errorText(cause, t));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) reset();
      }}
      title={t("project.newTitle")}
      description={t("project.newBody")}
      footer={
        <>
          <Button variant="ghost-muted" onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" type="submit" form="new-project" loading={pending} disabled={!name.trim() || !slug}>
            {t("project.create")}
          </Button>
        </>
      }
    >
      <form id="new-project" onSubmit={submit} noValidate className="flex flex-col gap-5">
        <ProjectFields
          name={name}
          slug={slug}
          description={description}
          issues={issues}
          autoFocus
          onName={(next) => {
            setName(next);
            if (!slugEdited) setSlug(slugify(next));
          }}
          onSlug={(next) => {
            setSlug(next);
            setSlugEdited(true);
          }}
          onDescription={setDescription}
        />
        {idleDomain ? (
          <Checkbox checked={serve} onChange={setServe}>
            {t("project.serveOnDomain", { hostname: idleDomain.hostname })}
          </Checkbox>
        ) : null}
        {error ? (
          <p role="alert" className="m-0 text-danger">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

/** Name, API slug and description: the same three fields when creating a project and in its settings. */
function ProjectFields({
  name,
  slug,
  description,
  issues,
  disabled,
  autoFocus,
  onName,
  onSlug,
  onDescription,
}: {
  readonly name: string;
  readonly slug: string;
  readonly description: string;
  readonly issues: Readonly<Record<string, string>>;
  readonly disabled?: boolean;
  readonly autoFocus?: boolean;
  readonly onName: (name: string) => void;
  readonly onSlug: (slug: string) => void;
  readonly onDescription: (description: string) => void;
}) {
  const { t } = useI18n();
  return (
    <>
      <Field label={t("project.name")} htmlFor="project-name" error={issues["body.name"]}>
        <Input
          id="project-name"
          value={name}
          autoFocus={autoFocus}
          autoComplete="off"
          disabled={disabled}
          placeholder={t("project.namePlaceholder")}
          aria-invalid={issues["body.name"] ? true : undefined}
          onChange={(event) => onName(event.target.value)}
        />
      </Field>
      <Field label={t("project.slug")} htmlFor="project-slug" error={issues["body.slug"]} help={t("project.slugHelp")}>
        <InputGroup
          id="project-slug"
          prefix="/p/"
          className="font-mono text-xs"
          value={slug}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          invalid={Boolean(issues["body.slug"])}
          onChange={(event) => onSlug(event.target.value.toLowerCase().replace(/\s+/g, "-"))}
        />
      </Field>
      <Field
        label={t("project.description")}
        htmlFor="project-description"
        error={issues["body.description"]}
        help={t("project.descriptionHelp")}
        className="col-span-full"
      >
        <Textarea
          id="project-description"
          value={description}
          disabled={disabled}
          maxLength={1000}
          className="min-h-16"
          onChange={(event) => onDescription(event.target.value)}
        />
      </Field>
    </>
  );
}

function Section({
  title,
  description,
  children,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4">
      <div>
        <h2 className="m-0 font-medium text-sm">{title}</h2>
        {description ? <p className="m-0 mt-1 text-fg-muted">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * Settings → Project: the current project's name, slug and description, its public API base, and (for
 * admins, on main, never the default project) Delete behind a typed-name confirmation. Members read it.
 */
export function ProjectSettings({
  project,
  canManage,
  onBranch,
  apiBase,
}: {
  readonly project: ProjectSummary;
  readonly canManage: boolean;
  /** Projects are deleted on main only. */
  readonly onBranch: boolean;
  /** The project's public API base, as a copyable line. */
  readonly apiBase: ReactNode;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [name, setName] = useState(project.name);
  const [slug, setSlug] = useState(project.slug);
  const [description, setDescription] = useState(project.description ?? "");
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [state, setState] = useState<"idle" | "saving" | "saved" | { readonly error: string }>("idle");

  const changed =
    name.trim() !== project.name || slug !== project.slug || (description.trim() || null) !== project.description;

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setState("saving");
    setIssues({});
    try {
      await api.updateProject(project.slug, {
        name: name.trim(),
        slug,
        description: description.trim() || null,
      });
      setState("saved");
      await router.invalidate({ sync: true });
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "conflict") setIssues({ "body.slug": t("project.slugTaken") });
      else if (cause instanceof ApiError && cause.issues.length > 0) setIssues(translatedIssues(cause, t));
      setState({ error: errorText(cause, t) });
    }
  };

  return (
    <>
      <Section
        title={
          <span className="inline-flex items-center gap-2">
            {t("project.tab")}
            {project.isDefault ? <Badge>{t("project.defaultBadge")}</Badge> : null}
          </span>
        }
        description={project.isDefault ? t("project.defaultLede") : t("project.lede")}
      >
        <form onSubmit={save} noValidate className="flex flex-col gap-5">
          <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
            <ProjectFields
              name={name}
              slug={slug}
              description={description}
              issues={issues}
              disabled={!canManage}
              onName={(next) => {
                setName(next);
                setState("idle");
              }}
              onSlug={(next) => {
                setSlug(next);
                setState("idle");
              }}
              onDescription={(next) => {
                setDescription(next);
                setState("idle");
              }}
            />
          </div>
          {canManage ? (
            <div className="flex items-center gap-3">
              <Button type="submit" loading={state === "saving"} disabled={!changed || !name.trim() || !slug}>
                {t("project.save")}
              </Button>
              {state === "saved" ? (
                <span className="text-fg-subtle text-xs">{t("save.saved")}</span>
              ) : typeof state === "object" && Object.keys(issues).length === 0 ? (
                <span role="alert" className="text-danger text-xs">
                  {state.error}
                </span>
              ) : null}
            </div>
          ) : (
            <p className="m-0 text-fg-subtle text-xs">{t("project.adminsOnly")}</p>
          )}
        </form>
      </Section>
      <div className="h-px bg-line" />
      <Section title={t("nav.publicApi")} description={t("project.publicApiHelp")}>
        {apiBase}
      </Section>
      {canManage && !project.isDefault ? (
        <>
          <div className="h-px bg-line" />
          <DeleteProject project={project} onBranch={onBranch} />
        </>
      ) : null}
    </>
  );
}

function DeleteProject({ project, onBranch }: { readonly project: ProjectSummary; readonly onBranch: boolean }) {
  const { t } = useI18n();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<{ readonly field?: "confirm"; readonly text: string } | null>(null);

  const remove = async (event?: FormEvent) => {
    event?.preventDefault();
    if (typed !== project.name) return;
    setPending(true);
    setError(null);
    try {
      await api.deleteProject(project.slug, typed);
      await api.switchProject(null);
      setOpen(false);
      await router.invalidate({ sync: true });
      await router.navigate({ to: "/" });
    } catch (cause) {
      const field = cause instanceof ApiError && cause.issues.some((issue) => issue.path.endsWith("confirm"));
      setError(field ? { field: "confirm", text: t("project.wrongName") } : { text: errorText(cause, t) });
    } finally {
      setPending(false);
    }
  };

  return (
    <Section title={t("project.deleteTitle")} description={t("project.deleteLede")}>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="danger"
          disabled={onBranch}
          onClick={() => {
            setTyped("");
            setError(null);
            setOpen(true);
          }}
        >
          {t("project.delete")}
        </Button>
        {onBranch ? <span className="text-fg-subtle text-xs">{t("project.deleteOnBranch")}</span> : null}
      </div>
      <Dialog
        open={open}
        onOpenChange={(next) => (pending ? undefined : setOpen(next))}
        title={t("project.deleteDialogTitle", { name: project.name })}
        description={t("project.deleteBody", { count: project.entryCount })}
        footer={
          <>
            <Button variant="ghost-muted" onClick={() => setOpen(false)} disabled={pending}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              type="submit"
              form="delete-project"
              loading={pending}
              disabled={typed !== project.name}
            >
              {t("project.deleteConfirm")}
            </Button>
          </>
        }
      >
        <form id="delete-project" onSubmit={remove} noValidate className="flex flex-col gap-4">
          <Field
            label={t("project.typeName", { name: project.name })}
            htmlFor="delete-project-name"
            error={error?.field === "confirm" ? error.text : undefined}
          >
            <Input
              id="delete-project-name"
              value={typed}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-invalid={error?.field === "confirm" ? true : undefined}
              onChange={(event) => setTyped(event.target.value)}
            />
          </Field>
          {error && !error.field ? (
            <p role="alert" className="m-0 text-danger">
              {error.text}
            </p>
          ) : null}
        </form>
      </Dialog>
    </Section>
  );
}
