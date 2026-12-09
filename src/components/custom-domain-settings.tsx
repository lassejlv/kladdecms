import { useRouter } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { useI18n } from "../i18n/context";
import type { MessageKey, Translate } from "../i18n/translate";
import { ApiError, api, type CustomDomain, type DnsRecord } from "../lib/api";
import { betterProject, servedProject } from "../lib/domains";
import { errorText, issueText } from "../lib/errors";
import { relativeTime } from "../lib/text";
import { useProjects } from "../routes/_app";
import { ProBadge, UpgradePrompt, usePlan } from "./plan";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Field, Input } from "./ui/field";
import { Select } from "./ui/select";

/** A quiet "Copy" text action that says "Copied" for 1.5s. */
export function CopyButton({ value, label }: { readonly value: string; readonly label?: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? t("editor.copied") : (label ?? t("editor.copy"))}
      onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}
      className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-fg-muted text-xs hover:text-fg focus-visible:underline"
    >
      {copied ? t("editor.copied") : t("editor.copy")}
    </button>
  );
}

function StatusBadge({ status }: { readonly status: CustomDomain["status"] }) {
  const { t } = useI18n();
  if (status === "active") {
    return (
      <Badge tone="success">
        <span className="size-1.5 rounded-full bg-current" />
        {t("domain.active")}
      </Badge>
    );
  }
  return status === "pending" ? (
    <Badge tone="warning">{t("domain.pending")}</Badge>
  ) : (
    <Badge tone="danger">{t("domain.error")}</Badge>
  );
}

const message = (error: unknown, fallback: MessageKey, t: Translate) =>
  error instanceof ApiError ? errorText(error, t) : t(fallback);

/** Settings → Custom domain: connect one subdomain to the workspace's public content API (cloud only). */
export function CustomDomainSettings() {
  const { t } = useI18n();
  const free = usePlan() === "free";
  const router = useRouter();
  const [domains, setLoaded] = useState<ReadonlyArray<CustomDomain> | null>(null);
  const [loadError, setLoadError] = useState<{ readonly error: unknown }>();
  /** Keeps the shell's copy in step, since the Public API page and entry endpoints read it. */
  const setDomains = (next: ReadonlyArray<CustomDomain>) => {
    setLoaded(next);
    void router.invalidate();
  };

  useEffect(() => {
    let live = true;
    api.customDomains().then(
      async (list) => {
        if (!live) return;
        setLoaded(list);
        const stale = list.filter((domain) => domain.status !== "active");
        const fresh = await Promise.all(stale.map((domain) => api.refreshCustomDomain(domain.id).catch(() => domain)));
        if (live && fresh.length) {
          setLoaded(list.map((domain) => fresh.find((next) => next.id === domain.id) ?? domain));
          void router.invalidate();
        }
      },
      (error) => live && setLoadError({ error }),
    );
    return () => {
      live = false;
    };
  }, [router]);

  if (loadError) return <p className="m-0 text-danger">{message(loadError.error, "domain.loadFailed", t)}</p>;
  if (!domains) return <div className="h-24 animate-pulse rounded-card bg-fill" aria-hidden="true" />;
  const [domain] = domains;
  if (!domain && free) {
    return (
      <Section
        title={
          <span className="inline-flex items-center gap-2">
            {t("domain.tab")}
            <ProBadge />
          </span>
        }
        description={t("domain.addLede")}
      >
        <UpgradePrompt message={t("billing.limit.customDomains")} />
      </Section>
    );
  }
  return domain ? (
    <DomainDetails domain={domain} onChange={(next) => setDomains(next ? [next] : [])} />
  ) : (
    <AddDomain onAdded={(next) => setDomains([next])} />
  );
}

function Section({ title, description, children }: { title: ReactNode; description?: ReactNode; children: ReactNode }) {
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

function AddDomain({ onAdded }: { readonly onAdded: (domain: CustomDomain) => void }) {
  const { t } = useI18n();
  const [hostname, setHostname] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(undefined);
    try {
      onAdded(await api.addCustomDomain(hostname));
    } catch (failure) {
      setError(
        failure instanceof ApiError
          ? issueText(failure.issues.find((issue) => issue.path === "body.hostname")?.message ?? failure.message, t)
          : t("domain.addFailed"),
      );
      setPending(false);
    }
  };

  return (
    <Section title={t("domain.tab")} description={t("domain.addLede")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field label={t("domain.hostname")} htmlFor="hostname" error={error} help={t("domain.hostnameHelp")}>
          <Input
            id="hostname"
            value={hostname}
            onChange={(event) => setHostname(event.target.value)}
            placeholder="content.example.com"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
          />
        </Field>
        <div>
          <Button type="submit" variant="primary" loading={pending} disabled={!hostname.trim()}>
            {t("domain.add")}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function DomainDetails({
  domain,
  onChange,
}: {
  readonly domain: CustomDomain;
  readonly onChange: (domain: CustomDomain | null) => void;
}) {
  const { t } = useI18n();
  const [refreshing, setRefreshing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string>();

  const refresh = async () => {
    setRefreshing(true);
    setError(undefined);
    try {
      onChange(await api.refreshCustomDomain(domain.id));
    } catch (failure) {
      setError(message(failure, "domain.refreshFailed", t));
    } finally {
      setRefreshing(false);
    }
  };

  const remove = async () => {
    setRemoving(true);
    try {
      await api.removeCustomDomain(domain.id);
      setConfirming(false);
      onChange(null);
    } catch (failure) {
      setRemoving(false);
      setConfirming(false);
      setError(message(failure, "domain.removeFailed", t));
    }
  };

  const required = domain.records.filter((record) => record.purpose === "routing");
  const optional = domain.records.filter((record) => record.purpose !== "routing");

  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="m-0 font-medium text-sm">{t("domain.tab")}</h2>
        <div className="flex flex-col rounded-card bg-raised shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)]">
          <div className="flex items-center gap-3 px-4 py-3 max-md:flex-wrap">
            <span className="min-w-0 flex-1 truncate font-medium text-base max-md:basis-full">{domain.hostname}</span>
            <StatusBadge status={domain.status} />
            <Button size="sm" variant="ghost-muted" loading={refreshing} onClick={refresh}>
              {t("domain.refresh")}
            </Button>
            <Button size="sm" variant="danger-ghost" onClick={() => setConfirming(true)}>
              {t("domain.remove")}
            </Button>
          </div>
          <DomainProject domain={domain} onChange={onChange} />
        </div>
        <StatusLine domain={domain} />
        {error ? (
          <p role="alert" className="m-0 text-danger">
            {error}
          </p>
        ) : null}
      </section>

      {domain.status === "active" ? (
        <Section title={t("domain.contentApi")} description={t("domain.contentApiHelp")}>
          <div className="flex h-10 items-center gap-3 rounded-card bg-ground px-4 shadow-[inset_0_0_0_1px_var(--line)]">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{`https://${domain.hostname}/entries`}</code>
            <CopyButton value={`https://${domain.hostname}/entries`} />
          </div>
        </Section>
      ) : null}

      <Section
        title={t("domain.dnsRecord")}
        description={domain.status === "active" ? t("domain.dnsKeep") : t("domain.dnsAdd")}
      >
        <Records records={required} />
      </Section>

      {optional.length ? (
        <Section title={t("domain.preverifyTitle")} description={t("domain.preverifyHelp")}>
          <Records records={optional} />
        </Section>
      ) : null}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t("domain.removeTitle", { hostname: domain.hostname })}
        description={t("domain.removeBody")}
        confirmLabel={t("domain.removeConfirm")}
        onConfirm={remove}
        pending={removing}
      />
    </>
  );
}

/**
 * Which project the domain serves at its root (no project is the default one), inside the domain's card so
 * it's always in view. A served project with nothing published while another has entries gets a warning
 * with a one-click switch, because the domain then answers with an empty list.
 */
function DomainProject({
  domain,
  onChange,
}: {
  readonly domain: CustomDomain;
  readonly onChange: (domain: CustomDomain) => void;
}) {
  const { t } = useI18n();
  const projects = useProjects().data;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const selected = servedProject(domain, projects);
  if (!selected) return null;
  const better = betterProject(selected, projects);

  const pick = async (slug: string) => {
    const project = projects.find((candidate) => candidate.slug === slug);
    if (!project || project.id === selected.id) return;
    setPending(true);
    setError(undefined);
    try {
      onChange(await api.setCustomDomainProject(domain.id, project.isDefault ? null : project.slug));
    } catch (failure) {
      setError(message(failure, "domain.projectFailed", t));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 border-line border-t px-4 py-3">
      <div className="flex items-center gap-3 max-md:flex-col max-md:items-stretch max-md:gap-2">
        <span className="shrink-0 text-fg-muted" aria-hidden="true">
          {t("domain.serves")}
        </span>
        <Select
          aria-label={t("domain.project")}
          className={pending ? "w-72 opacity-50 max-md:w-full" : "w-72 max-md:w-full"}
          value={selected.slug}
          options={projects.map((project) => ({
            value: project.slug,
            label: project.isDefault ? t("domain.projectDefault", { name: project.name }) : project.name,
          }))}
          onChange={(slug) => void pick(slug)}
        />
        <span className="min-w-0 text-fg-subtle text-xs max-md:hidden">
          {t("domain.servesPublished", { count: selected.publishedCount })}
        </span>
      </div>
      {better ? (
        <div role="alert" className="flex items-start gap-3 max-md:flex-col max-md:items-stretch">
          <p className="m-0 flex min-w-0 flex-1 gap-2.5 [overflow-wrap:anywhere]">
            <span className="mt-[7px] size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
            <span className="min-w-0">
              {t("domain.emptyProject", {
                hostname: domain.hostname,
                project: selected.name,
                other: better.name,
                count: better.publishedCount,
              })}
            </span>
          </p>
          <Button size="sm" variant="neutral" loading={pending} onClick={() => void pick(better.slug)}>
            {t("domain.serveInstead", { project: better.name })}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function StatusLine({ domain }: { readonly domain: CustomDomain }) {
  const { t, locale } = useI18n();
  const checked = domain.checkedAt ? t("domain.lastChecked", { when: relativeTime(domain.checkedAt, locale) }) : "";
  if (domain.status === "active") {
    return (
      <p className="m-0 text-fg-muted">
        {t("domain.live")} {checked}
      </p>
    );
  }
  if (domain.status === "error") {
    return (
      <p className="m-0 text-danger">
        {domain.errors.length ? domain.errors.join(" ") : t("domain.verifyFailed")} {checked}
      </p>
    );
  }
  return (
    <p className="m-0 text-fg-muted">
      {t("domain.waiting")} {checked}
    </p>
  );
}

const name = { label: "domain.recordName", copy: "domain.copyName" } as const;

const recordLabels: Record<DnsRecord["type"], readonly [Labels, Labels]> = {
  CNAME: [name, { label: "domain.recordTarget", copy: "domain.copyTarget" }],
  TXT: [name, { label: "domain.recordValue", copy: "domain.copyValue" }],
  HTTP: [
    { label: "domain.recordUrl", copy: "domain.copyUrl" },
    { label: "domain.recordBody", copy: "domain.copyBody" },
  ],
};

interface Labels {
  readonly label: MessageKey;
  readonly copy: MessageKey;
}

function Records({ records }: { readonly records: ReadonlyArray<DnsRecord> }) {
  const { t } = useI18n();
  return (
    <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
      <ul className="m-0 list-none rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
        {records.map((record) => (
          <li
            key={`${record.type}:${record.name}`}
            className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 gap-y-2 border-line border-t px-4 py-3 first:border-t-0 max-md:grid-cols-1"
          >
            <span className="font-medium text-sm">{record.type}</span>
            <dl className="m-0 flex min-w-0 flex-col gap-2">
              {[record.name, record.value].map((value, index) => {
                const labels = recordLabels[record.type][index === 0 ? 0 : 1];
                return (
                  <div key={labels.label} className="flex min-w-0 items-baseline gap-3 max-md:flex-wrap max-md:gap-y-1">
                    <dt className="w-14 shrink-0 text-fg-muted max-md:flex-1">{t(labels.label)}</dt>
                    <dd className="m-0 min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere] max-md:order-last max-md:basis-full">
                      {value}
                    </dd>
                    <CopyButton value={value} label={t(labels.copy)} />
                  </div>
                );
              })}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
