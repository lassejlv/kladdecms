import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { BillingSettings } from "../components/billing-settings";
import { CustomDomainSettings } from "../components/custom-domain-settings";
import { DeleteAccount } from "../components/delete-account";
import { LanguagePicker } from "../components/language-picker";
import { type McpClient, McpSettings, mcpClients } from "../components/mcp-settings";
import { MemberSettings } from "../components/member-settings";
import { BarTitle, PageBar } from "../components/page-bar";
import { ProBadge, usePlan } from "../components/plan";
import { PreviewTokens } from "../components/preview-tokens";
import { ProjectSettings } from "../components/projects";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { WorkspaceSettings } from "../components/workspace-settings";
import { atLeast } from "../domain/roles";
import { useI18n } from "../i18n/context";
import { pageTitle } from "../i18n/head";
import { api, roleIn, signedIn } from "../lib/api";
import { cn } from "../lib/cn";
import { errorText } from "../lib/errors";
import { Route as AppRoute, useProjects, usePublicApi, useVersionControl } from "./_app";

type Tab = "account" | "workspace" | "project" | "members" | "api" | "mcp" | "domain" | "billing";
interface Search {
  readonly tab: Tab;
  readonly client?: McpClient;
  /** Polar's checkout redirects back with checkout=success. */
  readonly checkout?: "success";
}

const tabNames: ReadonlyArray<Tab> = ["account", "workspace", "project", "members", "api", "mcp", "domain", "billing"];

const currentOrigin = createIsomorphicFn()
  .server(async () => new URL((await import("@tanstack/react-start/server")).getRequest().url).origin)
  .client(async () => window.location.origin);

export const Route = createFileRoute("/_app/settings")({
  head: pageTitle("nav.settings"),
  validateSearch: (search: Record<string, unknown>): Search => ({
    tab: tabNames.includes(search.tab as Tab) ? (search.tab as Tab) : "account",
    ...(mcpClients.includes(search.client as McpClient) ? { client: search.client as McpClient } : {}),
    ...(search.checkout === "success" ? { checkout: "success" as const } : {}),
  }),
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: async ({ deps }) => {
    const [origin, apps, instance, billing] = await Promise.all([
      currentOrigin(),
      deps.tab === "mcp" ? signedIn(api.connectedApps()) : [],
      api.instance().catch(() => null),
      deps.tab === "billing" ? signedIn(api.billing()).catch(() => null) : null,
    ]);
    return { origin, apps, cloud: instance?.cloud === true, billing };
  },
  component: Settings,
});

function Settings() {
  const { tab: requested, checkout } = Route.useSearch();
  const { cloud, billing: billingData } = Route.useLoaderData();
  const { session, projects } = AppRoute.useLoaderData();
  const { t } = useI18n();
  const role = roleIn(session);
  const billing = session.billing === true && role === "owner";
  const domain = cloud && atLeast(role, "admin");
  const tab =
    (requested === "domain" && !domain) ||
    (requested === "billing" && !billing) ||
    (requested === "project" && !projects.current)
      ? "account"
      : requested;
  const tabs: ReadonlyArray<readonly [Tab, string]> = [
    ["account", t("settings.account")],
    ["workspace", t("workspace.tab")],
    ...(projects.current ? ([["project", t("project.tab")]] as const) : []),
    ["members", t("members.tab")],
    ["api", t("nav.publicApi")],
    ["mcp", t("mcp.tab")],
    ...(domain ? ([["domain", t("domain.tab")]] as const) : []),
    ...(billing ? ([["billing", t("billing.tab")]] as const) : []),
  ];
  return (
    <>
      <PageBar>
        <BarTitle>{t("nav.settings")}</BarTitle>
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-12 py-10 max-md:px-4 max-md:pt-4 max-md:pb-[calc(2rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto flex max-w-content flex-col gap-8">
          <nav
            className="flex gap-5 border-line border-b max-md:-mx-4 max-md:overflow-x-auto max-md:border-b-0 max-md:px-4 max-md:shadow-[inset_0_-1px_0_var(--line)] max-md:[scrollbar-width:none]"
            aria-label={t("settings.sections")}
          >
            {tabs.map(([value, label]) => (
              <Link
                key={value}
                to="/settings"
                search={{ tab: value }}
                aria-current={tab === value ? "page" : undefined}
                className={cn(
                  "relative -mb-px shrink-0 whitespace-nowrap border-b pb-2.5 font-medium no-underline max-md:mb-0 max-md:pt-2 max-md:pb-3",
                  tab === value ? "border-fg text-fg" : "border-transparent text-fg-muted hover:text-fg",
                )}
              >
                {label}
              </Link>
            ))}
          </nav>
          {tab === "api" ? (
            <PublicApi />
          ) : tab === "mcp" ? (
            <Assistants />
          ) : tab === "billing" ? (
            <BillingSettings initial={billingData} justPaid={checkout === "success"} />
          ) : tab === "domain" ? (
            <CustomDomainSettings />
          ) : tab === "workspace" ? (
            <WorkspaceSettings />
          ) : tab === "project" ? (
            <Project />
          ) : tab === "members" ? (
            <MemberSettings />
          ) : (
            <Account />
          )}
        </div>
      </div>
    </>
  );
}

function Assistants() {
  const { origin, apps } = Route.useLoaderData();
  const { client } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <McpSettings
      endpoint={`${origin}/mcp`}
      apps={apps}
      client={client ?? "claude-code"}
      onClientChange={(next) => navigate({ search: { tab: "mcp", client: next }, replace: true, resetScroll: false })}
    />
  );
}

function Section({ title, description, children }: { title: ReactNode; description?: string; children: ReactNode }) {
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

function Account() {
  const { session } = AppRoute.useLoaderData();
  const { cloud } = Route.useLoaderData();
  const router = useRouter();
  const { t } = useI18n();
  const [name, setName] = useState(session.user.name);
  const [nameState, setNameState] = useState<"idle" | "saving" | "saved" | string>("idle");
  const [passwordState, setPasswordState] = useState<"idle" | "saving" | "saved" | string>("idle");

  const saveName = async (event: FormEvent) => {
    event.preventDefault();
    setNameState("saving");
    try {
      await api.updateUser({ name: name.trim() });
      setNameState("saved");
      await router.invalidate({ sync: true });
    } catch (error) {
      setNameState(errorText(error, t));
    }
  };

  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    setPasswordState("saving");
    try {
      await api.changePassword(String(form.get("current") ?? ""), String(form.get("next") ?? ""));
      formElement.reset();
      setPasswordState("saved");
    } catch (error) {
      setPasswordState(errorText(error, t));
    }
  };

  const signOut = async () => {
    await api.signOut().catch(() => undefined);
    await router.navigate({ to: "/sign-in" });
  };

  const message = (state: string, done: string) =>
    state === "saved" ? done : state === "idle" || state === "saving" ? undefined : state;

  return (
    <>
      <Section title={t("settings.profile")}>
        <form onSubmit={saveName} className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
            <Field label={t("auth.name")} htmlFor="name" error={nameState.length > 6 ? nameState : undefined}>
              <Input id="name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" />
            </Field>
            <Field label={t("auth.email")} htmlFor="email" help={t("settings.emailFixed")}>
              <Input id="email" value={session.user.email} disabled />
            </Field>
          </div>
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              loading={nameState === "saving"}
              disabled={!name.trim() || name.trim() === session.user.name}
            >
              {t("settings.saveName")}
            </Button>
            {nameState === "saved" ? <span className="text-fg-subtle text-xs">{t("save.saved")}</span> : null}
          </div>
        </form>
      </Section>
      <div className="h-px bg-line" />
      <Section title={t("settings.language")} description={t("settings.languageHelp")}>
        <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
          <LanguagePicker account className="w-full" />
        </div>
      </Section>
      <div className="h-px bg-line" />
      <Section title={t("auth.password")} description={t("settings.passwordLede")}>
        <form onSubmit={changePassword} className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4 max-md:grid-cols-1">
            <Field label={t("settings.currentPassword")} htmlFor="current">
              <Input id="current" name="current" type="password" autoComplete="current-password" required />
            </Field>
            <Field label={t("auth.newPassword")} htmlFor="next" help={t("auth.passwordHelp")}>
              <Input id="next" name="next" type="password" autoComplete="new-password" required minLength={8} />
            </Field>
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" loading={passwordState === "saving"}>
              {t("auth.changePassword")}
            </Button>
            {message(passwordState, t("settings.passwordChanged")) ? (
              <span
                className={cn("text-xs", passwordState === "saved" ? "text-fg-subtle" : "text-danger")}
                role="status"
              >
                {message(passwordState, t("settings.passwordChanged"))}
              </span>
            ) : null}
          </div>
        </form>
      </Section>
      <div className="h-px bg-line" />
      <Section title={t("settings.session")}>
        <div>
          <Button onClick={signOut}>{t("auth.signOut")}</Button>
        </div>
      </Section>
      {cloud ? (
        <>
          <div className="h-px bg-line" />
          <DeleteAccount email={session.user.email} />
        </>
      ) : null}
    </>
  );
}

function Project() {
  const { session, branches } = AppRoute.useLoaderData();
  const { origin } = Route.useLoaderData();
  const { current } = useProjects();
  const { t } = useI18n();
  const { base, appBase } = usePublicApi(origin);
  if (!current) return null;
  return (
    <ProjectSettings
      key={current.id}
      project={current}
      canManage={atLeast(roleIn(session), "admin")}
      onBranch={branches.current !== null}
      apiBase={
        <>
          <CodeLine value={base} />
          {base !== appBase ? (
            <p className="m-0 flex min-w-0 items-baseline gap-2 text-fg-muted">
              <span className="shrink-0">{t("api.alsoAvailable")}</span>
              <code className="min-w-0 truncate font-mono text-xs">{appBase}</code>
            </p>
          ) : null}
        </>
      }
    />
  );
}

function PublicApi() {
  const versionControl = useVersionControl();
  const { collections, session } = AppRoute.useLoaderData();
  const { origin } = Route.useLoaderData();
  const { t } = useI18n();
  const { base, appBase, domain } = usePublicApi(origin);
  const free = usePlan() === "free";
  const example = collections[0]?.slug ?? "posts";
  const endpoints = [
    ["GET", "/entries?collection=:collection&limit=20&cursor=:cursor", t("api.listEndpoint")],
    ["GET", "/entries/:id", t("api.byIdEndpoint")],
    ["GET", "/collections/:collection/entries/:slug", t("api.bySlugEndpoint")],
  ] as const;
  const curl = `curl ${base}/entries?collection=${example}&limit=2`;

  return (
    <>
      <Section title={t("api.baseUrl")} description={t("api.baseUrlHelp")}>
        <CodeLine value={base} />
        {base !== appBase ? (
          <p className="m-0 flex min-w-0 items-baseline gap-2 text-fg-muted">
            <span className="shrink-0">{t("api.alsoAvailable")}</span>
            <code className="min-w-0 truncate font-mono text-xs">{appBase}</code>
          </p>
        ) : domain ? (
          <p className="m-0 text-fg-muted">
            {t("api.domainNotLive", { hostname: domain.hostname })}{" "}
            <Link to="/settings" search={{ tab: "domain" }} className="text-fg underline decoration-fg/30">
              {t("api.checkDomain")}
            </Link>
          </p>
        ) : null}
      </Section>
      <Section title={t("api.endpoints")}>
        <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
          <ul className="m-0 list-none rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
            {endpoints.map(([method, path, description]) => (
              <li
                key={path}
                className="flex items-center gap-3 border-line border-t px-4 py-3 first:border-t-0 max-md:flex-wrap max-md:gap-y-1"
              >
                <span className="w-9 shrink-0 font-medium text-success text-xs">{method}</span>
                <code className="min-w-0 flex-1 truncate font-mono text-xs">{path}</code>
                <span className="shrink-0 text-fg-muted text-xs max-md:basis-full max-md:pl-12">{description}</span>
              </li>
            ))}
          </ul>
        </div>
      </Section>
      <Section title={t("api.example")}>
        <CodeLine value={curl} />
        <pre className="m-0 overflow-x-auto rounded-card bg-ground px-4 py-3.5 font-mono text-[12.5px] text-fg leading-5 shadow-[inset_0_0_0_1px_var(--line)]">
          {JSON.stringify(
            {
              data: [
                {
                  id: "…",
                  collection: example,
                  slug: "…",
                  status: "published",
                  data: { "…": "…" },
                  publishedAt: "2026-12-08T10:00:00.000Z",
                },
              ],
              nextCursor: "…",
            },
            null,
            2,
          )}
        </pre>
      </Section>
      {versionControl ? (
        <Section
          title={
            free ? (
              <span className="inline-flex items-center gap-2">
                {t("preview.title")}
                <ProBadge />
              </span>
            ) : (
              t("preview.title")
            )
          }
          description={t("preview.description")}
        >
          <PreviewTokens
            base={base}
            copyLine={(value) => <CodeLine value={value} />}
            canManage={atLeast(roleIn(session), "admin")}
          />
        </Section>
      ) : null}
    </>
  );
}

function CodeLine({ value }: { readonly value: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <div className="flex h-10 items-center gap-3 rounded-card bg-ground px-4 shadow-[inset_0_0_0_1px_var(--line)]">
      <code className="min-w-0 flex-1 truncate font-mono text-xs">{value}</code>
      <button
        type="button"
        onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}
        className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-fg-muted text-xs hover:text-fg focus-visible:underline"
      >
        {copied ? t("editor.copied") : t("editor.copy")}
      </button>
    </div>
  );
}
