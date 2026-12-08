import { useRouter } from "@tanstack/react-router";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { ApiError, api, type CustomDomain, type DnsRecord } from "../lib/api";
import { timeAgo } from "../lib/text";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";
import { Field, Input } from "./ui/field";

/** A quiet "Copy" text action that says "Copied" for 1.5s. */
export function CopyButton({ value, label = "Copy" }: { readonly value: string; readonly label?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : label}
      onClick={() => navigator.clipboard.writeText(value).then(() => setCopied(true))}
      className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-fg-muted text-xs hover:text-fg focus-visible:underline"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

const statusBadge = {
  active: (
    <Badge tone="success">
      <span className="size-1.5 rounded-full bg-current" />
      Active
    </Badge>
  ),
  pending: <Badge tone="warning">Pending</Badge>,
  error: <Badge tone="danger">Error</Badge>,
} as const;

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/** Settings → Custom domain: connect one subdomain to the workspace's public content API (cloud only). */
export function CustomDomainSettings() {
  const router = useRouter();
  const [domains, setLoaded] = useState<ReadonlyArray<CustomDomain> | null>(null);
  const [loadError, setLoadError] = useState<string>();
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
      (error) => live && setLoadError(message(error, "Couldn't load your custom domain.")),
    );
    return () => {
      live = false;
    };
  }, [router]);

  if (loadError) return <p className="m-0 text-danger">{loadError}</p>;
  if (!domains) return <div className="h-24 animate-pulse rounded-card bg-fill" aria-hidden="true" />;
  const [domain] = domains;
  return domain ? (
    <DomainDetails domain={domain} onChange={(next) => setDomains(next ? [next] : [])} />
  ) : (
    <AddDomain onAdded={(next) => setDomains([next])} />
  );
}

function Section({ title, description, children }: { title: string; description?: ReactNode; children: ReactNode }) {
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
          ? (failure.issues.find((issue) => issue.path === "body.hostname")?.message ?? failure.message)
          : "Couldn't add the domain. Try again in a moment.",
      );
      setPending(false);
    }
  };

  return (
    <Section
      title="Custom domain"
      description="Serve this workspace's public content API from a subdomain you own, like content.example.com."
    >
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        <Field
          label="Hostname"
          htmlFor="hostname"
          error={error}
          help="Use a subdomain. Apex domains like example.com can't point here with a CNAME."
        >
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
            Add domain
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
      setError(message(failure, "Couldn't check the status. Try again in a moment."));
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
      setError(message(failure, "Couldn't remove the domain. Try again in a moment."));
    }
  };

  const required = domain.records.filter((record) => record.purpose === "routing");
  const optional = domain.records.filter((record) => record.purpose !== "routing");

  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="m-0 font-medium text-sm">Custom domain</h2>
        <div className="flex items-center gap-3 rounded-card bg-raised px-4 py-3 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)]">
          <span className="min-w-0 flex-1 truncate font-medium text-base">{domain.hostname}</span>
          {statusBadge[domain.status]}
          <Button size="sm" variant="ghost-muted" loading={refreshing} onClick={refresh}>
            Refresh
          </Button>
          <Button size="sm" variant="danger-ghost" onClick={() => setConfirming(true)}>
            Remove
          </Button>
        </div>
        <StatusLine domain={domain} />
        {error ? (
          <p role="alert" className="m-0 text-danger">
            {error}
          </p>
        ) : null}
      </section>

      {domain.status === "active" ? (
        <Section title="Content API" description="The same published entries as your workspace's public API.">
          <div className="flex h-10 items-center gap-3 rounded-card bg-ground px-4 shadow-[inset_0_0_0_1px_var(--line)]">
            <code className="min-w-0 flex-1 truncate font-mono text-xs">{`https://${domain.hostname}/entries`}</code>
            <CopyButton value={`https://${domain.hostname}/entries`} />
          </div>
        </Section>
      ) : null}

      <Section
        title="DNS record"
        description={
          domain.status === "active"
            ? "Keep this record at your DNS provider. Removing it takes the domain offline."
            : "Add this record at your DNS provider. If the domain is on Cloudflare, set the record to DNS only."
        }
      >
        <Records records={required} />
      </Section>

      {optional.length ? (
        <Section
          title="Optional: verify before you switch"
          description="Only needed if this hostname already serves traffic elsewhere. Add these first so the certificate is ready before the CNAME moves."
        >
          <Records records={optional} />
        </Section>
      ) : null}

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Remove ${domain.hostname}?`}
        description="The content API stops answering on this hostname within a minute. Remove the DNS record at your provider afterwards."
        confirmLabel="Remove domain"
        onConfirm={remove}
        pending={removing}
      />
    </>
  );
}

function StatusLine({ domain }: { readonly domain: CustomDomain }) {
  const checked = domain.checkedAt ? `Last checked: ${timeAgo(domain.checkedAt)}.` : "";
  if (domain.status === "active") {
    return <p className="m-0 text-fg-muted">Live with a Cloudflare certificate. {checked}</p>;
  }
  if (domain.status === "error") {
    return (
      <p className="m-0 text-danger">
        {domain.errors.length ? domain.errors.join(" ") : "Cloudflare couldn't verify this hostname."} {checked}
      </p>
    );
  }
  return (
    <p className="m-0 text-fg-muted">
      Waiting for DNS. Once the CNAME resolves, the certificate is issued and the domain goes live within a few minutes.{" "}
      {checked}
    </p>
  );
}

const recordLabel: Record<DnsRecord["type"], [string, string]> = {
  CNAME: ["Name", "Target"],
  TXT: ["Name", "Value"],
  HTTP: ["URL", "Body"],
};

function Records({ records }: { readonly records: ReadonlyArray<DnsRecord> }) {
  return (
    <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
      <ul className="m-0 list-none rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]">
        {records.map((record) => (
          <li
            key={`${record.type}:${record.name}`}
            className="grid grid-cols-[4rem_minmax(0,1fr)] gap-x-3 gap-y-2 border-line border-t px-4 py-3 first:border-t-0"
          >
            <span className="font-medium text-sm">{record.type}</span>
            <dl className="m-0 flex min-w-0 flex-col gap-2">
              {[record.name, record.value].map((value, index) => (
                <div key={recordLabel[record.type][index]} className="flex min-w-0 items-baseline gap-3">
                  <dt className="w-14 shrink-0 text-fg-muted">{recordLabel[record.type][index]}</dt>
                  <dd className="m-0 min-w-0 flex-1 font-mono text-sm [overflow-wrap:anywhere]">{value}</dd>
                  <CopyButton value={value} label={`Copy ${recordLabel[record.type][index]?.toLowerCase()}`} />
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}
