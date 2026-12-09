import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { raw } from "./db";
import { client, cloudEnv, json, lastMailTo, sessionCookie } from "./helpers";

const alice = client(cloudEnv);
const bob = client(cloudEnv);
const anonymous = client(cloudEnv);
const password = "correct-horse-battery";

const signUp = (as: ReturnType<typeof client>, email: string, name: string) =>
  as.request("/api/auth/sign-up/email", { method: "POST", body: { email, password, name } });
const signIn = (as: ReturnType<typeof client>, email: string, pw = password, headers?: Record<string, string>) =>
  as.request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email, password: pw },
    ...(headers ? { headers } : {}),
  });

/** Signs up, follows the verification link, and keeps the resulting session. */
const signUpVerified = async (as: ReturnType<typeof client>, email: string, name: string) => {
  expect((await signUp(as, email, name)).status).toBe(200);
  const { pathname, search } = new URL(lastMailTo(email).link);
  const verified = await as.request(`${pathname}${search}`, { auth: false });
  expect([200, 302]).toContain(verified.status);
  as.setCookie(sessionCookie(verified));
  expect(as.cookie).toMatch(/session_token=/);
  return json(await as.request("/api/v1/me"));
};

describe("cloud mode", () => {
  it("reports open sign-up", async () => {
    expect(await json(await anonymous.request("/api/v1/instance"))).toEqual({ cloud: true, signupOpen: true });
  });

  it("lets anyone sign up but requires a verified email before any access", async () => {
    const response = await signUp(alice, "alice@example.com", "Alice Ærø");
    expect(response.status).toBe(200);
    expect(sessionCookie(response)).toBe("");

    const mail = lastMailTo("alice@example.com");
    expect(mail.subject).toBe("Verify your email for kladde");
    expect(mail.link.startsWith("http://localhost:5173/api/auth/verify-email?token=")).toBe(true);
    expect(mail.html).toContain(`href="${mail.link.replaceAll("&", "&amp;")}"`);
    expect(mail.text.replace(mail.link, "")).not.toMatch(/[A-Z]{2,}/);

    expect((await signIn(alice, "alice@example.com")).status).toBe(403);

    const { pathname, search } = new URL(mail.link);
    const verified = await alice.request(`${pathname}${search}`, { auth: false });
    alice.setCookie(sessionCookie(verified));
    const me = await json(await alice.request("/api/v1/me"));
    expect(me.user).toMatchObject({ email: "alice@example.com", isInstanceAdmin: false });
    expect(me.workspaces).toEqual([
      { id: me.activeWorkspaceId, name: "Alice Ærø", slug: "alice-aero", role: "owner", versionControl: false },
    ]);
  });

  it("marks ADMIN_EMAIL as the instance admin with its own workspace", async () => {
    const admin = client(cloudEnv);
    const me = await signUpVerified(admin, "admin@example.com", "Admin");
    expect(me.user.isInstanceAdmin).toBe(true);
    expect(me.workspaces).toHaveLength(1);
  });

  it("keeps workspaces isolated for reads and writes", async () => {
    const bobMe = await signUpVerified(bob, "bob@example.com", "Alice Ærø");
    expect(bobMe.workspaces[0].slug).toMatch(/^alice-aero-[0-9a-f]{6}$/);
    const aliceMe = await json(await alice.request("/api/v1/me"));
    const aliceSlug = aliceMe.workspaces[0].slug;
    const bobSlug = bobMe.workspaces[0].slug;

    const collection = { slug: "posts", name: "Posts", fields: [{ name: "title", type: "text", required: true }] };
    expect((await alice.request("/api/v1/admin/collections", { method: "POST", body: collection })).status).toBe(201);
    const aliceEntry = await json(
      await alice.request("/api/v1/admin/collections/posts/entries", {
        method: "POST",
        body: { slug: "secret", data: { title: "Alice only" } },
      }),
    );
    await alice.request(`/api/v1/admin/entries/${aliceEntry.id}/publish`, { method: "POST" });

    expect(await json(await bob.request("/api/v1/admin/collections"))).toEqual({ data: [] });
    expect((await bob.request("/api/v1/admin/collections/posts")).status).toBe(404);
    expect((await bob.request(`/api/v1/admin/entries/${aliceEntry.id}`)).status).toBe(404);
    expect(
      (await bob.request(`/api/v1/admin/entries/${aliceEntry.id}`, { method: "PATCH", body: { data: { title: "x" } } }))
        .status,
    ).toBe(404);
    expect((await bob.request(`/api/v1/admin/entries/${aliceEntry.id}/unpublish`, { method: "POST" })).status).toBe(
      404,
    );
    expect((await bob.request(`/api/v1/admin/entries/${aliceEntry.id}`, { method: "DELETE" })).status).toBe(404);
    expect((await bob.request("/api/v1/admin/collections/posts", { method: "DELETE" })).status).toBe(404);

    expect((await bob.request("/api/v1/admin/collections", { method: "POST", body: collection })).status).toBe(201);
    expect(
      (
        await bob.request("/api/v1/admin/collections", {
          method: "POST",
          body: { slug: "links", name: "Links", fields: [{ name: "post", type: "reference", collection: "posts" }] },
        })
      ).status,
    ).toBe(201);
    const stolenReference = await bob.request("/api/v1/admin/collections/links/entries", {
      method: "POST",
      body: { slug: "steal", data: { post: aliceEntry.id } },
    });
    expect(stolenReference.status).toBe(400);

    const setActive = await bob.request("/api/auth/organization/set-active", {
      method: "POST",
      body: { organizationId: aliceMe.activeWorkspaceId },
    });
    expect(setActive.status).not.toBe(200);
    expect(await json(await bob.request("/api/v1/me"))).toMatchObject({ activeWorkspaceId: bobMe.activeWorkspaceId });

    const alicePublic = await json(await anonymous.request(`/api/v1/w/${aliceSlug}/entries`));
    expect(alicePublic.data.map((entry: { id: string }) => entry.id)).toEqual([aliceEntry.id]);
    expect(await json(await anonymous.request(`/api/v1/w/${bobSlug}/entries`))).toEqual({ data: [], nextCursor: null });
    expect((await anonymous.request(`/api/v1/w/${bobSlug}/entries/${aliceEntry.id}`)).status).toBe(404);
    expect((await anonymous.request(`/api/v1/w/${bobSlug}/collections/posts/entries/secret`)).status).toBe(404);
    expect((await anonymous.request("/api/v1/w/nobody/entries")).status).toBe(404);
  });

  it("answers an unverified session with email_not_verified", async () => {
    await raw(env.CLOUD_DB).prepare(`update "user" set email_verified = false where email = 'alice@example.com'`).run();
    const response = await alice.request("/api/v1/me");
    expect(response.status).toBe(403);
    expect(await json(response)).toEqual({
      error: { code: "email_not_verified", message: "Verify your email address first" },
    });
    await raw(env.CLOUD_DB).prepare(`update "user" set email_verified = true where email = 'alice@example.com'`).run();
    expect((await alice.request("/api/v1/me")).status).toBe(200);
  });

  it("resets a password by email", async () => {
    const requested = await anonymous.request("/api/auth/request-password-reset", {
      method: "POST",
      body: { email: "bob@example.com", redirectTo: "/reset-password" },
    });
    expect(requested.status).toBe(200);
    const mail = lastMailTo("bob@example.com");
    expect(mail.subject).toBe("Reset your kladde password");
    const token = new URL(mail.link).pathname.split("/").at(-1);
    expect(mail.link.startsWith("http://localhost:5173/api/auth/reset-password/")).toBe(true);

    const reset = await anonymous.request("/api/auth/reset-password", {
      method: "POST",
      body: { token, newPassword: "a-brand-new-password" },
    });
    expect(reset.status).toBe(200);
    expect((await bob.request("/api/v1/me")).status).toBe(401);
    expect((await signIn(bob, "bob@example.com", "a-brand-new-password")).status).toBe(200);
  });

  it("rate limits sign-in attempts per client IP", async () => {
    const headers = { "cf-connecting-ip": "203.0.113.7" };
    const statuses: number[] = [];
    for (let attempt = 0; attempt < 7; attempt++) {
      statuses.push((await signIn(anonymous, "alice@example.com", "wrong-password", headers)).status);
    }
    expect(statuses.slice(0, 5).every((status) => status === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });
});
