import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { Hono } from "hono";
import { html, raw } from "hono/html";
import type { HtmlEscapedString } from "hono/utils/html";
import type { AppEnv } from "../api/handler";
import type { Locale } from "../i18n/locales";
import { requestTranslator } from "../i18n/server";
import type { MessageKey, Translate } from "../i18n/translate";
import { markPath, markViewBox } from "../lib/brand";
import { createAuth, McpScope } from "../services/auth";
import { databaseFor } from "../services/db";
import { instanceUrl, trustedOrigins } from "../services/instance";
import { isMember, listWorkspaces } from "../services/workspaces";

const scopeText: Record<string, MessageKey> = {
  [McpScope.read]: "oauth.scopeRead",
  [McpScope.write]: "oauth.scopeWrite",
  offline_access: "oauth.scopeOffline",
};

interface Copy {
  readonly locale: Locale;
  readonly t: Translate;
}

/** Only the parameters Better Auth signed, so a page's own parameters never break the signature. */
const signedQuery = (url: URL) => {
  const params = url.searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  return new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
};

const styles = raw(`
:root{color-scheme:dark;--ground:#141414;--panel:#191919;--ink:245 245 245;--fg:rgb(var(--ink));--fg-muted:rgb(var(--ink)/.62);--fg-subtle:rgb(var(--ink)/.48);--line-strong:rgb(var(--ink)/.14);--line-hover:rgb(var(--ink)/.2);--line-focus:rgb(var(--ink)/.34);--fill-strong:rgb(var(--ink)/.14);--fill-strong-hover:rgb(var(--ink)/.2);--ring:rgb(var(--ink)/.2);--accent:#1372da;--accent-hover:#257cdc;--accent-fg:#fff;--danger:#ff7f7a;--elev-control:0 1px 2px rgb(0 0 0/.4);--elev-dialog:0 0 0 1px rgb(var(--ink)/.12),0 24px 64px -16px rgb(0 0 0/.7)}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--ground);color:var(--fg);font:400 14px/20px "Inter Variable","Inter",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased}
main{width:100%;max-width:400px;padding:24px}
.mark{display:block;width:32px;height:32px;margin:0 auto 24px;color:var(--fg)}
.card{background:var(--panel);border-radius:12px;box-shadow:var(--elev-dialog);padding:24px;display:grid;gap:16px}
form{display:grid;gap:16px}
h1{margin:0;font-size:18px;line-height:24px;font-weight:500}
p{margin:0}.muted{color:var(--fg-muted)}.subtle{color:var(--fg-subtle)}.error{color:var(--danger)}
label{display:grid;gap:6px;font-weight:500}
input,select{height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--line-strong);background:var(--ground);color:var(--fg);font:inherit;outline:none}
input:hover,select:hover{border-color:var(--line-hover)}
input:focus-visible,select:focus-visible{border-color:var(--line-focus);box-shadow:0 0 0 3px var(--ring)}
ul{margin:0;padding:0 0 0 18px;display:grid;gap:6px;color:var(--fg-muted)}
.scopes{display:grid;gap:8px}
.actions{display:flex;gap:8px;justify-content:flex-end}
button{height:32px;padding:0 12px;border:0;border-radius:8px;font:inherit;font-weight:500;cursor:pointer;box-shadow:var(--elev-control)}
button:focus-visible{outline:none;box-shadow:0 0 0 3px var(--ring)}
.primary{background:var(--accent);color:var(--accent-fg)}.primary:hover{background:var(--accent-hover)}
.neutral{background:var(--fill-strong);color:var(--fg)}.neutral:hover{background:var(--fill-strong-hover)}
.wide{width:100%}
`);

const mark = raw(
  `<svg class="mark" viewBox="${markViewBox}" width="32" height="32" fill="currentColor" role="img" aria-label="kladde"><path d="${markPath}"/></svg>`,
);

const page = async (
  { locale }: Copy,
  title: string,
  body: HtmlEscapedString | Promise<HtmlEscapedString>,
  status = 200,
) =>
  new Response(
    String(
      await html`<!doctype html>
<html lang="${locale}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="referrer" content="same-origin" />
    <title>${title} · kladde</title>
    <style>${styles}</style>
  </head>
  <body>
    <main>${mark}<div class="card">${body}</div></main>
  </body>
</html>`,
    ),
    {
      status,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-frame-options": "DENY" },
    },
  );

const hostOf = (uri: string) => {
  try {
    return new URL(uri).host || uri;
  } catch {
    return uri;
  }
};

/** Form posts must come from this app: the session cookie is SameSite=Lax, and this closes the rest. */
const sameOrigin = (request: Request, env: Env) => {
  const origin = request.headers.get("origin");
  const allowed = [new URL(instanceUrl(env)).origin, ...trustedOrigins(env)];
  return origin !== null && allowed.includes(origin);
};

/** Calls a Better Auth endpoint the way the browser would, keeping its Set-Cookie headers. */
const callAuth = (env: Env, request: Request, path: string, body: unknown) => {
  const headers = new Headers({ "content-type": "application/json", origin: new URL(instanceUrl(env)).origin });
  for (const name of ["cookie", "cf-connecting-ip", "user-agent"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return createAuth(env).handler(
    new Request(new URL(`/api/auth${path}`, instanceUrl(env)), {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
  );
};

/** Follows a Better Auth `{ redirect, url }` answer with a 302, passing its cookies on. */
const redirectFrom = async (response: Response) => {
  const body = (await response.json().catch(() => ({}))) as { url?: string };
  if (!body.url) return undefined;
  const headers = new Headers({ location: body.url });
  for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
};

const signInForm = ({ t }: Copy, query: string, error?: string, email = "") => html`
  <h1>${t("oauth.signInTitle")}</h1>
  <p class="muted">${t("oauth.signInLede")}</p>
  ${error ? html`<p class="error" role="alert">${error}</p>` : ""}
  <form method="post">
    <input type="hidden" name="oauth_query" value="${query}" />
    <label>${t("auth.email")} <input name="email" type="email" autocomplete="email" required value="${email}" /></label>
    <label
      >${t("auth.password")} <input name="password" type="password" autocomplete="current-password" required
    /></label>
    <button class="primary wide" type="submit">${t("auth.signIn")}</button>
  </form>
`;

const failure = (copy: Copy, title: MessageKey, detail: MessageKey, status: number) =>
  page(copy, copy.t(title), html`<h1>${copy.t(title)}</h1><p class="muted">${copy.t(detail)}</p>`, status);

/** The OAuth sign-in and consent screens Better Auth's authorize endpoint redirects to. */
export const oauthPages = new Hono<AppEnv>()
  .get("/sign-in", async (c) => {
    const copy = await requestTranslator(c.req.raw);
    return page(copy, copy.t("auth.signIn"), signInForm(copy, signedQuery(new URL(c.req.url))));
  })
  .post("/sign-in", async (c) => {
    const copy = await requestTranslator(c.req.raw);
    if (!sameOrigin(c.req.raw, c.env)) return failure(copy, "oauth.notAllowed", "oauth.reopenSignIn", 403);
    const form = await c.req.formData();
    const email = String(form.get("email") ?? "");
    const query = String(form.get("oauth_query") ?? "");
    const response = await callAuth(c.env, c.req.raw, "/sign-in/email", {
      email,
      password: String(form.get("password") ?? ""),
      oauth_query: query,
    });
    const redirect = response.ok ? await redirectFrom(response) : undefined;
    if (redirect) return redirect;
    const message =
      response.status === 403
        ? copy.t("oauth.verifyFirst")
        : response.status === 429
          ? copy.t("errors.tooManyRequests")
          : copy.t("errors.invalidCredentials");
    return page(
      copy,
      copy.t("auth.signIn"),
      signInForm(copy, query, message, email),
      response.ok ? 400 : response.status,
    );
  })
  .get("/consent", async (c) => {
    const query = signedQuery(new URL(c.req.url));
    const auth = createAuth(c.env);
    const { secret } = await auth.$context;
    if (!(await verifyOAuthQueryParams(query, secret))) {
      return failure(await requestTranslator(c.req.raw), "oauth.expired", "oauth.startAgain", 400);
    }
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return c.redirect(`/oauth/sign-in?${query}`);
    const copy = await requestTranslator(c.req.raw, (session.user as { language?: unknown }).language);
    const { t } = copy;
    const params = new URLSearchParams(query);
    const clientId = params.get("client_id") ?? "";
    const client = await auth.api.getOAuthClientPublic({ query: { client_id: clientId }, headers: c.req.raw.headers });
    const workspaces = await listWorkspaces(databaseFor(c.env), session.user.id);
    const active = session.session.activeOrganizationId;
    const scopes = (params.get("scope") ?? "").split(" ").filter(Boolean);
    const name = client.client_name ?? hostOf(clientId);
    const clientUri =
      typeof client.client_uri === "string" && client.client_uri.startsWith("https:") ? client.client_uri : "";
    return page(
      copy,
      t("oauth.allowTitle"),
      html`
        <h1>${t("oauth.allowHeading", { name })}</h1>
        <p class="muted">
          ${clientUri ? t("oauth.clientSays", { host: hostOf(clientUri) }) : ""}
          ${clientId.startsWith("https://") ? t("oauth.clientPublished", { host: hostOf(clientId) }) : ""}
          ${t("oauth.returnTo", { host: hostOf(params.get("redirect_uri") ?? "") })}
        </p>
        <form method="post">
          <input type="hidden" name="oauth_query" value="${query}" />
          <label
            >${t("oauth.workspace")}
            <select name="workspace">
              ${workspaces.map(
                (workspace) =>
                  html`<option value="${workspace.id}" ${workspace.id === active ? "selected" : ""}>
                    ${workspace.name}
                  </option>`,
              )}
            </select>
          </label>
          <div class="scopes">
            <p>${t("oauth.ableTo")}</p>
            <ul>
              ${scopes.map((scope) => {
                const key = scopeText[scope];
                return html`<li>${key ? t(key) : scope}</li>`;
              })}
            </ul>
          </div>
          <p class="subtle">${t("oauth.signedInAs", { email: session.user.email })}</p>
          <div class="actions">
            <button class="neutral" type="submit" name="decision" value="deny">${t("oauth.deny")}</button>
            <button class="primary" type="submit" name="decision" value="approve">${t("oauth.approve")}</button>
          </div>
        </form>
      `,
    );
  })
  .post("/consent", async (c) => {
    const copy = await requestTranslator(c.req.raw);
    if (!sameOrigin(c.req.raw, c.env)) return failure(copy, "oauth.notAllowed", "oauth.reopenConsent", 403);
    const form = await c.req.formData();
    const query = String(form.get("oauth_query") ?? "");
    const accept = form.get("decision") === "approve";
    if (accept) {
      const session = await createAuth(c.env).api.getSession({ headers: c.req.raw.headers });
      const workspace = String(form.get("workspace") ?? "");
      if (!session || !(await isMember(databaseFor(c.env), session.user.id, workspace))) {
        return failure(copy, "oauth.notAllowed", "oauth.notYourWorkspace", 403);
      }
      const switched = await callAuth(c.env, c.req.raw, "/organization/set-active", { organizationId: workspace });
      if (!switched.ok) return failure(copy, "oauth.notAllowed", "oauth.workspaceUnusable", 403);
    }
    const response = await callAuth(c.env, c.req.raw, "/oauth2/consent", { accept, oauth_query: query });
    const redirect = response.ok ? await redirectFrom(response) : undefined;
    return redirect ?? failure(copy, "errors.pageTitle", "oauth.startAgain", 400);
  });
