import { createFileRoute, Link, useRouter } from "@tanstack/react-router";
import { createIsomorphicFn } from "@tanstack/react-start";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { CustomDomainSettings } from "../components/custom-domain-settings";
import { type McpClient, McpSettings, mcpClients, mcpCopy } from "../components/mcp-settings";
import { BarTitle, PageBar } from "../components/page-bar";
import { Button } from "../components/ui/button";
import { Field, Input } from "../components/ui/field";
import { ApiError, api, signedIn } from "../lib/api";
import { cn } from "../lib/cn";
import { Route as AppRoute, usePublicApi } from "./_app";

type Tab = "account" | "api" | "mcp" | "domain";
interface Search {
  readonly tab: Tab;
  readonly client?: McpClient;
}

const currentOrigin = createIsomorphicFn()
  .server(async () => new URL((await import("@tanstack/react-start/server")).getRequest().url).origin)
  .client(async () => window.location.origin);

export const Route = createFileRoute("/_app/settings")({
  head: () => ({ meta: [{ title: "Settings · kladdecms" }] }),
  validateSearch: (search: Record<string, unknown>): Search => ({
    tab: search.tab === "api" || search.tab === "mcp" || search.tab === "domain" ? search.tab : "account",
    ...(mcpClients.includes(search.client as McpClient) ? { client: search.client as McpClient } : {}),
  }),
  loaderDeps: ({ search }) => ({ tab: search.tab }),
  loader: async ({ deps }) => {
    const [origin, apps, instance] = await Promise.all([
      currentOrigin(),
      deps.tab === "mcp" ? signedIn(api.connectedApps()) : [],
      api.instance().catch(() => null),
    ]);
    return { origin, apps, cloud: instance?.cloud === true };
  },
  component: Settings,
});

function Settings() {
  const { tab: requested } = Route.useSearch();
  const { cloud } = Route.useLoaderData();
  const tab = requested === "domain" && !cloud ? "account" : requested;
  const tabs: ReadonlyArray<readonly [Tab, string]> = [
    ["account", "Account"],
    ["api", "Public API"],
    ["mcp", mcpCopy.tab],
    ...(cloud ? ([["domain", "Custom domain"]] as const) : []),
  ];
  return (
    <>
      <PageBar>
        <BarTitle>Settings</BarTitle>
      </PageBar>
      <div className="min-h-0 flex-1 overflow-y-auto px-12 py-10">
        <div className="mx-auto flex max-w-content flex-col gap-8">
          <nav className="flex gap-5 border-line border-b" aria-label="Settings sections">
            {tabs.map(([value, label]) => (
              <Link
                key={value}
                to="/settings"
                search={{ tab: value }}
                aria-current={tab === value ? "page" : undefined}
                className={cn(
                  "relative -mb-px border-b pb-2.5 font-medium no-underline",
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
          ) : tab === "domain" ? (
            <CustomDomainSettings />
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

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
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
  const router = useRouter();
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
      setNameState(error instanceof ApiError ? error.message : "Couldn't save your name.");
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
      setPasswordState(error instanceof ApiError ? error.message : "Couldn't change your password.");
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
      <Section title="Profile">
        <form onSubmit={saveName} className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Name" htmlFor="name" error={nameState.length > 6 ? nameState : undefined}>
              <Input id="name" value={name} onChange={(event) => setName(event.target.value)} autoComplete="name" />
            </Field>
            <Field label="Email" htmlFor="email" help="Your sign-in email can't be changed here.">
              <Input id="email" value={session.user.email} disabled />
            </Field>
          </div>
          <div className="flex items-center gap-3">
            <Button
              type="submit"
              loading={nameState === "saving"}
              disabled={!name.trim() || name.trim() === session.user.name}
            >
              Save name
            </Button>
            {nameState === "saved" ? <span className="text-fg-subtle text-xs">Saved</span> : null}
          </div>
        </form>
      </Section>
      <div className="h-px bg-line" />
      <Section title="Password" description="Other devices stay signed in.">
        <form onSubmit={changePassword} className="flex flex-col gap-4">
          <div className="grid grid-cols-2 gap-4">
            <Field label="Current password" htmlFor="current">
              <Input id="current" name="current" type="password" autoComplete="current-password" required />
            </Field>
            <Field label="New password" htmlFor="next" help="At least 8 characters.">
              <Input id="next" name="next" type="password" autoComplete="new-password" required minLength={8} />
            </Field>
          </div>
          <div className="flex items-center gap-3">
            <Button type="submit" loading={passwordState === "saving"}>
              Change password
            </Button>
            {message(passwordState, "Password changed") ? (
              <span
                className={cn("text-xs", passwordState === "saved" ? "text-fg-subtle" : "text-danger")}
                role="status"
              >
                {message(passwordState, "Password changed")}
              </span>
            ) : null}
          </div>
        </form>
      </Section>
      <div className="h-px bg-line" />
      <Section title="Session">
        <div>
          <Button onClick={signOut}>Sign out</Button>
        </div>
      </Section>
    </>
  );
}

function PublicApi() {
  const { collections } = AppRoute.useLoaderData();
  const { origin } = Route.useLoaderData();
  const { base, appBase, domain } = usePublicApi(origin);
  const example = collections[0]?.slug ?? "posts";
  const endpoints = [
    ["GET", "/entries?collection=:collection&limit=20&cursor=:cursor", "Published entries, newest first"],
    ["GET", "/entries/:id", "One published entry by id"],
    ["GET", "/collections/:collection/entries/:slug", "One published entry by slug"],
  ] as const;
  const curl = `curl ${base}/entries?collection=${example}&limit=2`;

  return (
    <>
      <Section
        title="Base URL"
        description="Published entries are public and need no key. Responses are cached at the edge for 60 seconds."
      >
        <CodeLine value={base} />
        {base !== appBase ? (
          <p className="m-0 flex min-w-0 items-baseline gap-2 text-fg-muted">
            <span className="shrink-0">Also available at</span>
            <code className="min-w-0 truncate font-mono text-xs">{appBase}</code>
          </p>
        ) : domain ? (
          <p className="m-0 text-fg-muted">
            {domain.hostname} isn't live yet.{" "}
            <Link to="/settings" search={{ tab: "domain" }} className="text-fg underline decoration-fg/30">
              Check its status
            </Link>
          </p>
        ) : null}
      </Section>
      <Section title="Endpoints">
        <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
          <ul className="m-0 list-none rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
            {endpoints.map(([method, path, description]) => (
              <li key={path} className="flex items-center gap-3 border-line border-t px-4 py-3 first:border-t-0">
                <span className="w-9 shrink-0 font-medium text-success text-xs">{method}</span>
                <code className="min-w-0 flex-1 truncate font-mono text-xs">{path}</code>
                <span className="shrink-0 text-fg-muted text-xs">{description}</span>
              </li>
            ))}
          </ul>
        </div>
      </Section>
      <Section title="Example">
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
    </>
  );
}

function CodeLine({ value }: { readonly value: string }) {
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
        {copied ? "Copied" : "Copy"}
      </button>
    </div>
  );
}
