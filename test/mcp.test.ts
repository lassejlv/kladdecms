import { env } from "cloudflare:test";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";
import { app } from "../src/api/app";
import { withRequestContext } from "../src/services/request-context";
import { raw } from "./db";
import { client as httpClient, json, origin, sessionCookie } from "./helpers";

const admin = httpClient(env);
const resource = `${origin}/mcp`;
const redirectUri = "http://127.0.0.1:33418/callback";

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

const pkce = async () => {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
};

const form = (values: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(values).toString(),
});

const claims = (jwt: string) => JSON.parse(atob(jwt.split(".")[1]?.replaceAll("-", "+").replaceAll("_", "/") ?? ""));

let clientId = "";
let workspaceId = "";

/** Approves on the consent screen in the token's workspace and returns the client callback URL. */
const approve = async (consentUrl: URL, as = admin, workspace = workspaceId) => {
  const consentPage = await as.request(`${consentUrl.pathname}${consentUrl.search}`);
  expect(consentPage.status).toBe(200);
  const pageHtml = await consentPage.text();
  expect(pageHtml).toContain("Allow Test agent to use kladde?");
  expect(pageHtml).toContain(`value="${workspace}"`);
  const oauthQuery = pageHtml.match(/name="oauth_query" value="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&") ?? "";
  const approved = await app.request(
    "/oauth/consent",
    {
      method: "POST",
      headers: { origin, cookie: as.cookie, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ oauth_query: oauthQuery, workspace, decision: "approve" }).toString(),
    },
    env,
  );
  expect(approved.status).toBe(302);
  return new URL(approved.headers.get("location") ?? "");
};

/** Runs authorization code + PKCE (through the consent screen when consent is not yet stored) and returns the tokens. */
const authorize = async (scope: string, as = admin, workspace = workspaceId) => {
  const { verifier, challenge } = await pkce();
  const params = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope,
    state: "xyz",
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource,
  });
  const authorized = await as.request(`/api/auth/oauth2/authorize?${params}`);
  expect(authorized.status).toBe(302);
  const next = new URL(authorized.headers.get("location") ?? "", origin);
  const callback = next.pathname === "/oauth/consent" ? await approve(next, as, workspace) : next;
  expect(`${callback.origin}${callback.pathname}`).toBe(redirectUri);
  expect(callback.searchParams.get("state")).toBe("xyz");
  expect(callback.searchParams.get("iss")).toBe(`${origin}/api/auth`);

  const token = await app.request(
    "/api/auth/oauth2/token",
    form({
      grant_type: "authorization_code",
      code: callback.searchParams.get("code") ?? "",
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    }),
    env,
  );
  expect(token.status).toBe(200);
  return (await token.json()) as { access_token: string; refresh_token?: string; scope: string; expires_in: number };
};

/**
 * MCP requests go through the request context like production (src/server.ts): its database clients close
 * once the response is handed back, while a Streamable HTTP response keeps running the tool call.
 */
const mcpFetch = async (url: string | URL, init?: RequestInit) => {
  const request = new Request(new URL(String(url), origin), init);
  return withRequestContext(request, env, () => app.fetch(request, env));
};

const connect = async (accessToken: string, mode: "auto" | "legacy") => {
  const client = new Client({ name: "kladde-test", version: "1.0.0" }, { versionNegotiation: { mode } });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      fetch: mcpFetch,
      requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    }),
  );
  return client;
};

/** Structured content of a tool result, checking the text block carries the same JSON for content-only clients. */
const structured = (result: unknown) => {
  const { content, structuredContent } = result as {
    content: Array<{ type: string; text?: string }>;
    structuredContent: Record<string, any>;
  };
  expect(content).toHaveLength(1);
  expect(content[0]?.type).toBe("text");
  expect(JSON.parse(content[0]?.text ?? "")).toEqual(structuredContent);
  return structuredContent;
};

describe("MCP over OAuth", () => {
  it("publishes protected resource and authorization server metadata", async () => {
    const prm = await json(await app.request("/.well-known/oauth-protected-resource/mcp", {}, env));
    expect(prm).toMatchObject({
      resource,
      authorization_servers: [`${origin}/api/auth`],
      scopes_supported: ["content:read", "content:write"],
    });

    const as = await json(await app.request("/.well-known/oauth-authorization-server/api/auth", {}, env));
    expect(as).toMatchObject({
      issuer: `${origin}/api/auth`,
      authorization_endpoint: `${origin}/api/auth/oauth2/authorize`,
      token_endpoint: `${origin}/api/auth/oauth2/token`,
      registration_endpoint: `${origin}/api/auth/oauth2/register`,
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
    });
    expect(as.scopes_supported).toEqual(expect.arrayContaining(["offline_access", "content:read", "content:write"]));
  });

  it("answers an unauthenticated /mcp request with 401 and the resource metadata challenge", async () => {
    const response = await mcpFetch(resource, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(response.status).toBe(401);
    const challenge = response.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`);
    expect(challenge).toContain('scope="content:read content:write"');
  });

  it("registers a client and runs authorization code with PKCE through sign-in and consent", async () => {
    const signedUp = await admin.request("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: "admin@example.com", password: "correct-horse-battery", name: "Admin" },
    });
    admin.setCookie(sessionCookie(signedUp));
    workspaceId = (await json(await admin.request("/api/v1/me"))).activeWorkspaceId;

    const registered = await app.request(
      "/api/auth/oauth2/register",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          client_name: "Test agent",
          redirect_uris: [redirectUri],
          token_endpoint_auth_method: "none",
          grant_types: ["authorization_code", "refresh_token"],
          response_types: ["code"],
        }),
      },
      env,
    );
    expect(registered.status).toBe(201);
    clientId = (await json(registered)).client_id;

    const unauthenticated = await app.request(
      `/api/auth/oauth2/authorize?${new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "content:read", code_challenge: "x".repeat(43), code_challenge_method: "S256", resource })}`,
      {},
      env,
    );
    expect(unauthenticated.status).toBe(302);
    const signInUrl = new URL(unauthenticated.headers.get("location") ?? "", origin);
    expect(signInUrl.pathname).toBe("/oauth/sign-in");
    const signInPage = await (await app.request(`${signInUrl.pathname}${signInUrl.search}`, {}, env)).text();
    // "no-referrer" would make browsers send `Origin: null` on the form post, which the origin check refuses.
    expect(signInPage).toContain('<meta name="referrer" content="same-origin" />');
    const signedQuery = signInPage.match(/name="oauth_query" value="([^"]+)"/)?.[1]?.replaceAll("&amp;", "&") ?? "";
    const signInForm = (password: string) =>
      app.request(
        "/oauth/sign-in",
        {
          method: "POST",
          headers: { origin, "content-type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ email: "admin@example.com", password, oauth_query: signedQuery }).toString(),
        },
        env,
      );
    const wrong = await signInForm("wrong-password");
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).toContain("Invalid email or password.");
    const signedIn = await signInForm("correct-horse-battery");
    expect(signedIn.status).toBe(302);
    expect(new URL(signedIn.headers.get("location") ?? "", origin).pathname).toBe("/oauth/consent");
    expect(signedIn.headers.get("set-cookie")).toContain("session_token=");
    const crossSite = await app.request(
      "/oauth/sign-in",
      { method: "POST", headers: { origin: "https://evil.example" }, body: new URLSearchParams({}) },
      env,
    );
    expect(crossSite.status).toBe(403);

    const tokens = await authorize("content:read content:write offline_access");
    expect(tokens.scope.split(" ").sort()).toEqual(["content:read", "content:write", "offline_access"]);
    expect(tokens.refresh_token).toEqual(expect.any(String));
    expect(tokens.expires_in).toBeLessThanOrEqual(600);
    const accessClaims = claims(tokens.access_token);
    expect(accessClaims).toMatchObject({ aud: resource, "https://kladdecms.com/workspace": workspaceId });
  });

  it("serves the tools to a 2026-07-28 client and a legacy client, scoped to the token's workspace", async () => {
    const { access_token } = await authorize("content:read content:write offline_access");
    for (const mode of ["auto", "legacy"] as const) {
      const mcp = await connect(access_token, mode);
      expect(mcp.getProtocolEra()).toBe(mode === "auto" ? "modern" : "legacy");
      const { tools } = await mcp.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        "create_collection",
        "create_entry",
        "create_project",
        "get_collection",
        "get_entry",
        "list_collections",
        "list_entries",
        "list_projects",
        "publish_entry",
        "unpublish_entry",
        "update_collection",
        "update_entry",
      ]);
      const createEntry = tools.find((tool) => tool.name === "create_entry");
      expect(createEntry?.inputSchema).toMatchObject({
        type: "object",
        required: expect.arrayContaining(["collection", "slug", "data"]),
      });
      await mcp.close();
    }

    let mcp = await connect(access_token, "auto");
    const created = await mcp.callTool({
      name: "create_collection",
      arguments: { slug: "notes", name: "Notes", fields: [{ name: "title", type: "text", required: true }] },
    });
    expect(structured(created)).toMatchObject({ slug: "notes" });

    const invalid = await mcp.callTool({
      name: "create_entry",
      arguments: { collection: "notes", slug: "a", data: { title: " " } },
    });
    expect(invalid.isError).toBe(true);
    expect(invalid.content).toEqual([{ type: "text", text: "Invalid data\n- data.title: Required: enter a value" }]);
    expect(invalid.structuredContent).toEqual({
      error: {
        code: "validation_failed",
        message: "Invalid data",
        issues: [{ path: "data.title", message: "Required: enter a value" }],
        requestId: expect.any(String),
      },
    });

    const entry = structured(
      await mcp.callTool({
        name: "create_entry",
        arguments: { collection: "notes", slug: "first", data: { title: "First" } },
      }),
    );
    expect(entry).toMatchObject({ status: "draft", collection: "notes" });
    expect(structured(await mcp.callTool({ name: "publish_entry", arguments: { id: entry.id } }))).toMatchObject({
      status: "published",
    });
    expect(
      structured(await mcp.callTool({ name: "get_entry", arguments: { collection: "notes", slug: "first" } })),
    ).toMatchObject({ id: entry.id });
    expect(
      structured(await mcp.callTool({ name: "list_entries", arguments: { collection: "notes", status: "published" } })),
    ).toMatchObject({ data: [{ id: entry.id }], total: 1 });
    expect(
      structured(
        await mcp.callTool({
          name: "update_entry",
          arguments: { id: entry.id, data: { title: "First, edited" } },
        }),
      ),
    ).toMatchObject({ data: { title: "First, edited" }, status: "published" });
    expect(structured(await mcp.callTool({ name: "unpublish_entry", arguments: { id: entry.id } }))).toMatchObject({
      status: "draft",
    });
    expect(
      structured(
        await mcp.callTool({ name: "update_collection", arguments: { collection: "notes", name: "Journal" } }),
      ),
    ).toMatchObject({ name: "Journal" });
    expect(structured(await mcp.callTool({ name: "list_collections", arguments: {} })).data).toHaveLength(1);
    expect(
      structured(await mcp.callTool({ name: "get_collection", arguments: { collection: "notes" } })),
    ).toMatchObject({
      slug: "notes",
    });
    expect((await mcp.callTool({ name: "get_entry", arguments: { id: "missing" } })).isError).toBe(true);

    const refused = await mcp.callTool({ name: "update_entry", arguments: { id: entry.id, ref: "anything" } });
    expect(refused.structuredContent).toMatchObject({ error: { code: "version_control_disabled" } });

    // Projects: tools take `project`, defaulting to the workspace's default project.
    expect(structured(await mcp.callTool({ name: "list_projects", arguments: {} })).data).toMatchObject([
      { slug: "default", isDefault: true, collectionCount: 1 },
    ]);
    expect(
      structured(await mcp.callTool({ name: "create_project", arguments: { slug: "app", name: "App" } })),
    ).toMatchObject({ slug: "app", isDefault: false });
    expect(
      structured(
        await mcp.callTool({
          name: "create_collection",
          arguments: { project: "app", slug: "notes", name: "App notes", fields: [{ name: "title", type: "text" }] },
        }),
      ),
    ).toMatchObject({ slug: "notes", name: "App notes" });
    const appEntry = structured(
      await mcp.callTool({
        name: "create_entry",
        arguments: { project: "app", collection: "notes", slug: "first", data: { title: "In the app" } },
      }),
    );
    expect(
      structured(
        await mcp.callTool({ name: "get_entry", arguments: { project: "app", collection: "notes", slug: "first" } }),
      ),
    ).toMatchObject({ id: appEntry.id });
    expect(
      structured(await mcp.callTool({ name: "get_entry", arguments: { collection: "notes", slug: "first" } })),
    ).toMatchObject({ id: entry.id });
    expect((await mcp.callTool({ name: "get_entry", arguments: { id: appEntry.id } })).isError).toBe(true);
    expect(
      structured(await mcp.callTool({ name: "list_collections", arguments: { project: "app" } })).data,
    ).toMatchObject([{ name: "App notes" }]);
    const noProject = await mcp.callTool({ name: "list_collections", arguments: { project: "nope" } });
    expect(noProject.structuredContent).toMatchObject({
      error: { code: "not_found", message: 'Project "nope" not found' },
    });
    await mcp.close();

    // Branch and change request tools appear once the workspace turns version control on.
    await admin.request("/api/v1/admin/workspace", { method: "PATCH", body: { versionControl: true } });
    mcp = await connect(access_token, "auto");
    expect((await mcp.listTools()).tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["list_branches", "create_branch", "open_change_request"]),
    );
    expect(structured(await mcp.callTool({ name: "create_branch", arguments: { name: "mcp-draft" } }))).toMatchObject({
      name: "mcp-draft",
    });
    expect(
      structured(
        await mcp.callTool({
          name: "update_entry",
          arguments: {
            id: entry.id,
            data: { title: "First, on a branch" },
            message: "Draft via MCP",
            ref: "mcp-draft",
          },
        }),
      ),
    ).toMatchObject({ data: { title: "First, on a branch" } });
    expect(structured(await mcp.callTool({ name: "get_entry", arguments: { id: entry.id } }))).toMatchObject({
      data: { title: "First, edited" },
    });
    expect(
      structured(await mcp.callTool({ name: "get_entry", arguments: { id: entry.id, ref: "mcp-draft" } })),
    ).toMatchObject({ data: { title: "First, on a branch" } });
    expect(structured(await mcp.callTool({ name: "list_branches", arguments: {} })).data).toEqual([
      expect.objectContaining({ name: "mcp-draft", changes: 1 }),
    ]);
    expect(
      structured(
        await mcp.callTool({
          name: "open_change_request",
          arguments: { branch: "mcp-draft", title: "Retitle the first note", description: "From MCP" },
        }),
      ),
    ).toMatchObject({ number: 1, status: "open", branch: "mcp-draft" });
    const unknown = await mcp.callTool({ name: "list_entries", arguments: { collection: "notes", ref: "nope" } });
    expect(unknown.content).toEqual([{ type: "text", text: 'Branch "nope" not found' }]);
    await mcp.close();

    const rest = await json(await admin.request("/api/v1/admin/collections/notes/entries"));
    expect(rest.data.map((row: { id: string }) => row.id)).toEqual([entry.id]);
  });

  it("runs collection and entry tools for 2026-07-28 and legacy clients, in the default and a named project", async () => {
    // A legacy client gets an SSE response before the tool has run, so its queries come after the request
    // context handed the response back (LAS-451: on Postgres, they hit an ended client).
    const { access_token } = await authorize("content:read content:write offline_access");
    for (const mode of ["auto", "legacy"] as const) {
      const mcp = await connect(access_token, mode);
      const projectSlug = `era-${mode}`;
      expect(
        structured(await mcp.callTool({ name: "create_project", arguments: { slug: projectSlug, name: projectSlug } })),
      ).toMatchObject({ slug: projectSlug });
      for (const project of [undefined, projectSlug]) {
        const scope = project === undefined ? {} : { project };
        const collection = `pages-${mode}`;
        expect(
          structured(
            await mcp.callTool({
              name: "create_collection",
              arguments: { ...scope, slug: collection, name: "Pages", fields: [{ name: "title", type: "text" }] },
            }),
          ),
        ).toMatchObject({ slug: collection });
        const entry = structured(
          await mcp.callTool({
            name: "create_entry",
            arguments: { ...scope, collection, slug: "home", data: { title: `Home in ${project ?? "default"}` } },
          }),
        );
        expect(entry).toMatchObject({ status: "draft", collection });
        expect(
          structured(await mcp.callTool({ name: "publish_entry", arguments: { ...scope, id: entry.id } })),
        ).toMatchObject({ status: "published" });
        expect(structured(await mcp.callTool({ name: "list_collections", arguments: scope })).data).toEqual(
          expect.arrayContaining([expect.objectContaining({ slug: collection })]),
        );
        expect(
          structured(await mcp.callTool({ name: "list_entries", arguments: { ...scope, collection } })).data,
        ).toMatchObject([{ id: entry.id, status: "published" }]);
      }
      expect(
        structured(await mcp.callTool({ name: "list_projects", arguments: {} })).data.map(
          (project: { slug: string }) => project.slug,
        ),
      ).toEqual(expect.arrayContaining(["default", projectSlug]));
      await mcp.close();
    }
  });

  it("refuses writes with a read-only token and asks for the write scope", async () => {
    const { access_token } = await authorize("content:read");
    const call = (name: string, args: Record<string, unknown>) =>
      mcpFetch(resource, {
        method: "POST",
        headers: {
          authorization: `Bearer ${access_token}`,
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });

    const read = await call("list_collections", {});
    expect(read.status).toBe(200);

    const write = await call("create_collection", { slug: "nope", name: "Nope", fields: [] });
    expect(write.status).toBe(403);
    expect(write.headers.get("www-authenticate")).toMatch(/error="insufficient_scope".*scope="content:write"/);
  });

  it("answers write tools with read_only during maintenance while read tools keep working", async () => {
    const { access_token } = await authorize("content:read content:write");
    const frozen: Env = { ...env, MAINTENANCE_READONLY: "true" };
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await app.request(
        resource,
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${access_token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
        },
        frozen,
      );
      expect(response.status).toBe(200);
      const text = await response.text();
      const payload = text.startsWith("{") ? text : (text.match(/^data: (.*)$/m)?.[1] ?? "");
      return JSON.parse(payload).result as { isError?: boolean; structuredContent: Record<string, any> };
    };

    const read = await call("list_collections", {});
    expect(read.isError).toBeUndefined();
    expect(structured(read).data.length).toBeGreaterThan(0);

    const write = await call("create_collection", { slug: "frozen", name: "Frozen", fields: [] });
    expect(write.isError).toBe(true);
    expect(write.structuredContent.error.code).toBe("read_only");
    expect(
      (await call("list_collections", {})).structuredContent.data.map((c: { slug: string }) => c.slug),
    ).not.toContain("frozen");
  });

  it("rotates refresh tokens and stops refreshing after revocation", async () => {
    const tokens = await authorize("content:read offline_access");
    const refreshed = await app.request(
      "/api/auth/oauth2/token",
      form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token ?? "", client_id: clientId, resource }),
      env,
    );
    expect(refreshed.status).toBe(200);
    const next = (await refreshed.json()) as { access_token: string; refresh_token: string };
    expect(next.refresh_token).not.toBe(tokens.refresh_token);

    const revoked = await app.request(
      "/api/auth/oauth2/revoke",
      form({ token: next.refresh_token, token_type_hint: "refresh_token", client_id: clientId }),
      env,
    );
    expect(revoked.status).toBe(200);
    const afterRevoke = await app.request(
      "/api/auth/oauth2/token",
      form({ grant_type: "refresh_token", refresh_token: next.refresh_token, client_id: clientId, resource }),
      env,
    );
    expect(afterRevoke.status).toBe(400);

    const rows = await raw(env.DB).prepare("select token from oauth_refresh_token").all<{ token: string }>();
    expect(rows.results.some((row) => row.token === next.refresh_token)).toBe(false);
  });

  it("denies the request when the user clicks Deny", async () => {
    const { challenge } = await pkce();
    const params = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: "content:write",
      state: "deny",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource,
      prompt: "consent",
    });
    const authorized = await admin.request(`/api/auth/oauth2/authorize?${params}`);
    const consentUrl = new URL(authorized.headers.get("location") ?? "", origin);
    const oauthQuery = (await (await admin.request(`${consentUrl.pathname}${consentUrl.search}`)).text())
      .match(/name="oauth_query" value="([^"]+)"/)?.[1]
      ?.replaceAll("&amp;", "&");
    const denied = await app.request(
      "/oauth/consent",
      {
        method: "POST",
        headers: { origin, cookie: admin.cookie, "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          oauth_query: oauthQuery ?? "",
          workspace: workspaceId,
          decision: "deny",
        }).toString(),
      },
      env,
    );
    expect(denied.status).toBe(302);
    expect(new URL(denied.headers.get("location") ?? "").searchParams.get("error")).toBe("access_denied");
  });

  it("gives a member's token the member's role: entries yes, schema no, and nothing once removed", async () => {
    const invited = await admin.request("/api/v1/admin/members/invitations", {
      method: "POST",
      body: { email: "writer@example.com", role: "member" },
    });
    expect(invited.status).toBe(201);
    const { id } = await json(invited);
    const writer = httpClient(env);
    const joined = await writer.request(`/api/v1/invitations/${id}/sign-up`, {
      method: "POST",
      body: { name: "Writer", password: "correct-horse-battery" },
    });
    expect(joined.status).toBe(201);
    writer.setCookie(sessionCookie(joined));

    const tokens = await authorize("content:read content:write", writer);
    const mcp = await connect(tokens.access_token, "auto");
    const names = (await mcp.listTools()).tools.map((tool) => tool.name);
    expect(names).toContain("create_entry");
    expect(names).toContain("list_projects");
    expect(names).not.toContain("create_project");
    expect(names).not.toContain("create_collection");
    expect(names).not.toContain("update_collection");
    await expect(
      mcp.callTool({ name: "update_collection", arguments: { collection: "notes", name: "Mine now" } }),
    ).rejects.toThrow(/not found/);
    const entry = await mcp.callTool({
      name: "create_entry",
      arguments: { collection: "notes", slug: "from-writer", data: { title: "Hi" } },
    });
    expect(entry.isError).toBeFalsy();
    await mcp.close();

    const { members } = await json(await admin.request("/api/v1/admin/members"));
    const writerId = members.find((m: { email: string }) => m.email === "writer@example.com").id;
    expect((await admin.request(`/api/v1/admin/members/${writerId}`, { method: "DELETE" })).status).toBe(204);
    const after = await mcpFetch(resource, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(after.status).toBe(401);
  });

  it("lists connected apps for the workspace and revokes one at once", async () => {
    const tokens = await authorize("content:read content:write offline_access");
    const listed = await json(await admin.request("/api/v1/admin/connected-apps"));
    expect(listed.data).toEqual([
      {
        clientId,
        name: "Test agent",
        uri: null,
        scopes: expect.arrayContaining(["content:read", "content:write", "offline_access"]),
        connectedAt: expect.any(String),
        lastUsedAt: expect.any(String),
      },
    ]);

    expect((await admin.request("/api/v1/admin/connected-apps/unknown-client", { method: "DELETE" })).status).toBe(404);
    expect((await app.request(`/api/v1/admin/connected-apps/${clientId}`, { method: "DELETE" }, env)).status).toBe(401);

    const revoked = await admin.request(`/api/v1/admin/connected-apps/${encodeURIComponent(clientId)}`, {
      method: "DELETE",
    });
    expect(revoked.status).toBe(204);
    expect(await json(await admin.request("/api/v1/admin/connected-apps"))).toEqual({ data: [] });

    const call = await mcpFetch(resource, {
      method: "POST",
      headers: {
        authorization: `Bearer ${tokens.access_token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(call.status).toBe(401);
    expect(call.headers.get("www-authenticate")).toContain('error="invalid_token"');

    const refresh = await app.request(
      "/api/auth/oauth2/token",
      form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token ?? "", client_id: clientId, resource }),
      env,
    );
    expect(refresh.status).toBe(400);
  });
});
