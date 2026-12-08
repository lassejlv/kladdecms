import { useRouter } from "@tanstack/react-router";
import { type ComponentType, type ReactNode, type SVGProps, useEffect, useState } from "react";
import { useI18n } from "../i18n/context";
import { ApiError, api, type ConnectedApp } from "../lib/api";
import { cn } from "../lib/cn";
import { relativeTime } from "../lib/text";
import { EmptyState } from "./empty";
import { PlugIcon } from "./icons";
import { ClaudeCodeLogo, ClaudeLogo, CursorLogo } from "./logos";
import { Button } from "./ui/button";
import { ConfirmDialog } from "./ui/dialog";

export type McpClient = "claude-code" | "cursor" | "claude" | "other";
export const mcpClients: ReadonlyArray<McpClient> = ["claude-code", "cursor", "claude", "other"];

const logos: Record<McpClient, ComponentType<SVGProps<SVGSVGElement>>> = {
  "claude-code": ClaudeCodeLogo,
  cursor: CursorLogo,
  claude: ClaudeLogo,
  other: PlugIcon,
};

const useCopied = () => {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return [copied, (value: string) => navigator.clipboard.writeText(value).then(() => setCopied(true))] as const;
};

/** DESIGN.md code block: ground surface, hairline, mono 12.5/20, a quiet "Copy" text action in the header. */
function CodeBlock({ label, value }: { readonly label: string; readonly value: string }) {
  const { t } = useI18n();
  const [copied, copy] = useCopied();
  return (
    <div className="overflow-hidden rounded-card bg-ground shadow-[inset_0_0_0_1px_var(--line)]">
      <div className="flex h-9 items-center justify-between border-line border-b px-4">
        <span className="text-fg-muted text-xs">{label}</span>
        <button
          type="button"
          onClick={() => copy(value)}
          className="cursor-pointer border-0 bg-transparent p-0 text-fg-muted text-xs hover:text-fg focus-visible:underline"
        >
          {copied ? t("editor.copied") : t("editor.copy")}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] text-fg leading-5">{value}</pre>
    </div>
  );
}

/** A single copyable line, like the Public API base URL. */
function CodeLine({ value }: { readonly value: string }) {
  const { t } = useI18n();
  const [copied, copy] = useCopied();
  return (
    <div className="flex h-10 items-center gap-3 rounded-card bg-ground px-4 shadow-[inset_0_0_0_1px_var(--line)]">
      <code className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{value}</code>
      <button
        type="button"
        onClick={() => copy(value)}
        className="shrink-0 cursor-pointer border-0 bg-transparent p-0 text-fg-muted text-xs hover:text-fg focus-visible:underline"
      >
        {copied ? t("editor.copied") : t("editor.copy")}
      </button>
    </div>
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

export const claudeCodeCommand = (endpoint: string) => `claude mcp add --transport http kladdecms ${endpoint}`;

function ClientSteps({ client, endpoint }: { readonly client: McpClient; readonly endpoint: string }) {
  const { t } = useI18n();
  const steps = {
    before: t(`mcp.steps.${client}.before` as const),
    after: t(`mcp.steps.${client}.after` as const),
  };
  const block =
    client === "claude-code"
      ? { label: "Terminal", value: claudeCodeCommand(endpoint) }
      : client === "cursor"
        ? {
            label: "mcp.json",
            value: JSON.stringify({ mcpServers: { kladdecms: { url: endpoint } } }, null, 2),
          }
        : client === "claude"
          ? { label: "URL", value: endpoint }
          : { label: "Terminal", value: "npx @modelcontextprotocol/inspector" };
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 text-fg-secondary">{steps.before}</p>
      {client === "other" ? <p className="m-0 text-fg-secondary">{steps.after}</p> : null}
      <CodeBlock label={block.label} value={block.value} />
      {client === "other" ? null : <p className="m-0 text-fg-secondary">{steps.after}</p>}
    </div>
  );
}

function ClientTabs({
  client,
  onChange,
}: {
  readonly client: McpClient;
  readonly onChange: (client: McpClient) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      role="tablist"
      aria-label={t("mcp.clientLabel")}
      className="inline-flex h-8 gap-0.5 self-start rounded-control bg-fill p-0.5 shadow-[inset_0_0_0_1px_var(--line)] max-md:h-10 max-md:max-w-full max-md:overflow-x-auto max-md:[scrollbar-width:none]"
    >
      {mcpClients.map((value) => {
        const Logo = logos[value];
        const active = value === client;
        return (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(value)}
            className={cn(
              "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-[calc(var(--r-control)-2px)] max-md:h-9 border-0 bg-transparent px-2.5 font-medium text-fg-muted text-sm [corner-shape:squircle] hover:text-fg [&_svg]:size-4 [&_svg]:shrink-0",
              active && "bg-fill-selected text-fg shadow-[0_1px_2px_rgb(0_0_0/0.3),inset_0_0_0_1px_var(--line)]",
            )}
          >
            <Logo />
            {t(`mcp.clients.${value}` as const)}
          </button>
        );
      })}
    </div>
  );
}

function AppRow({ app, onRevoke }: { readonly app: ConnectedApp; readonly onRevoke: () => void }) {
  const { t, locale } = useI18n();
  const canWrite = app.scopes.includes("content:write");
  const meta = [
    canWrite ? t("mcp.readWrite") : t("mcp.readOnly"),
    t("mcp.connected", { when: relativeTime(app.connectedAt, locale) }),
    ...(app.lastUsedAt ? [t("mcp.lastActive", { when: relativeTime(app.lastUsedAt, locale) })] : []),
  ].join(" · ");
  return (
    <li className="flex items-center gap-3 border-line border-t px-4 py-3 first:border-t-0">
      <span className="grid size-8 shrink-0 place-items-center rounded-control bg-fill-strong font-medium text-fg text-sm">
        {app.name.slice(0, 1).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <p className="m-0 truncate font-medium text-fg">{app.name}</p>
        <p className="m-0 truncate text-fg-muted">{meta}</p>
      </div>
      <Button variant="danger-ghost" onClick={onRevoke}>
        {t("mcp.revoke")}
      </Button>
    </li>
  );
}

export function McpSettings({
  endpoint,
  apps,
  client,
  onClientChange,
}: {
  readonly endpoint: string;
  readonly apps: ReadonlyArray<ConnectedApp>;
  readonly client: McpClient;
  readonly onClientChange: (client: McpClient) => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [revoking, setRevoking] = useState<ConnectedApp | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [commandCopied, copyCommand] = useCopied();

  const revoke = async () => {
    if (!revoking) return;
    setPending(true);
    setFailed(false);
    try {
      await api.revokeConnectedApp(revoking.clientId);
      setRevoking(null);
      await router.invalidate({ sync: true });
    } catch (error) {
      setFailed(!(error instanceof ApiError && error.status === 404));
      if (error instanceof ApiError && error.status === 404) setRevoking(null);
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <p className="m-0 text-fg-muted">{t("mcp.intro")}</p>
      <Section title={t("mcp.serverTitle")} description={t("mcp.serverHelp")}>
        <CodeLine value={endpoint} />
      </Section>
      <div className="h-px bg-line" />
      <Section title={t("mcp.connectTitle")}>
        <ClientTabs client={client} onChange={onClientChange} />
        <ClientSteps client={client} endpoint={endpoint} />
      </Section>
      <div className="h-px bg-line" />
      <Section title={t("mcp.appsTitle")} description={apps.length > 0 ? t("mcp.appsHelp") : undefined}>
        {apps.length === 0 ? (
          <EmptyState
            icon={PlugIcon}
            title={t("mcp.emptyTitle")}
            action={
              <Button variant="primary" onClick={() => copyCommand(claudeCodeCommand(endpoint))}>
                {commandCopied ? t("editor.copied") : t("mcp.copyCommand")}
              </Button>
            }
          >
            {t("mcp.emptyBody")}
          </EmptyState>
        ) : (
          <div className="rounded-shell bg-ground p-0.5 shadow-[inset_0_0_0_1px_var(--line)]">
            <ul
              aria-label={t("mcp.appsTitle")}
              className="m-0 list-none rounded-[calc(var(--r-shell)-3px)] bg-raised p-0 shadow-[var(--elev-card),inset_0_0_0_1px_var(--line)] [corner-shape:squircle]"
            >
              {apps.map((app) => (
                <AppRow key={app.clientId} app={app} onRevoke={() => setRevoking(app)} />
              ))}
            </ul>
          </div>
        )}
        {failed ? (
          <p className="m-0 text-danger" role="alert">
            {t("mcp.revokeFailed")}
          </p>
        ) : null}
      </Section>
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        title={t("mcp.revokeTitle", { name: revoking?.name ?? "" })}
        description={t("mcp.revokeBody")}
        confirmLabel={t("mcp.revoke")}
        onConfirm={revoke}
        pending={pending}
      />
    </>
  );
}
