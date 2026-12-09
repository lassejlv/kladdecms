import { env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { invitation, member, user, workspacePlan } from "../src/db/schema";
import { databaseFor } from "../src/services/db";
import { capturedMail } from "../src/services/mailer";
import { client, json, lastMailTo, sessionCookie } from "./helpers";

const polar = {
  POLAR_ACCESS_TOKEN: "polar_oat_test",
  POLAR_WEBHOOK_SECRET: "whsec_dGVzdA==",
  POLAR_PRODUCT_PRO_MONTHLY: "prod-month",
  POLAR_PRODUCT_PRO_YEARLY: "prod-year",
};
const cloud: Env = {
  ...env,
  DB: env.MEMBERS_DB,
  IS_CLOUD_INSTANCE: "true",
  CF_SAAS_TOKEN: "cf-test",
  CF_ZONE_ID: "zone-test",
  CUSTOM_DOMAIN_TARGET: "customers.kladdecms.com",
  ...polar,
};
const selfHosted: Env = { ...env, DB: env.MEMBERS_SELF_DB, IS_CLOUD_INSTANCE: "false" };
const db = databaseFor(cloud);
const password = "correct-horse-battery";
const admin = "/api/v1/admin";

type Client = ReturnType<typeof client>;
let signUps = 0;

const signUp = async (as: Client, testEnv: Env, email: string, name = email.split("@")[0] ?? "") => {
  // Sign-up is rate limited per IP; each account here comes from its own address.
  const response = await as.request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password, name },
    headers: { "cf-connecting-ip": `192.0.2.${++signUps}` },
  });
  if (testEnv.IS_CLOUD_INSTANCE === "true") {
    const { pathname, search } = new URL(lastMailTo(email).link);
    as.setCookie(sessionCookie(await as.request(`${pathname}${search}`, { auth: false })));
  } else {
    as.setCookie(sessionCookie(response));
  }
  return json(await as.request("/api/v1/me"));
};

const send = async (as: Client, path: string, method = "GET", body?: unknown) => {
  const response = await as.request(path.startsWith("/api") ? path : `${admin}${path}`, { method, body });
  return { status: response.status, body: response.status === 204 ? {} : await json(response) };
};

const invite = (as: Client, email: string, role = "member") =>
  send(as, "/members/invitations", "POST", { email, role });

/** The invitation id from the newest mail to an address. */
const invitationIdFor = (email: string) => {
  const { link } = lastMailTo(email);
  expect(link).toMatch(/^http:\/\/localhost:5173\/invite\/[\w-]+$/);
  return new URL(link).pathname.split("/").pop() ?? "";
};

const makePro = (workspaceId: string) =>
  db
    .insert(workspacePlan)
    .values({
      organizationId: workspaceId,
      plan: "pro",
      interval: "month",
      status: "active",
      subscriptionId: `sub_${workspaceId}`,
      currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000),
      syncedAt: new Date(),
    })
    .onConflictDoUpdate({ target: workspacePlan.organizationId, set: { plan: "pro", status: "active" } });

const owner = client(cloud);
const bob = client(cloud);
const carol = client(cloud);
let team = "";
let bobMemberId = "";

describe("team members on the cloud", () => {
  it("blocks invitations on Free with an upgrade prompt: the owner is the one member", async () => {
    const me = await signUp(owner, cloud, "owner@example.com", "Olivia");
    team = me.activeWorkspaceId;
    const refused = await invite(owner, "bob@example.com");
    expect(refused.status).toBe(402);
    expect(refused.body.error).toMatchObject({ code: "plan_limit", limit: "members" });
    expect(refused.body.error.message).toContain("Upgrade to Pro");
    const list = await send(owner, "/members");
    expect(list.body).toMatchObject({ limit: 1, used: 1, role: "owner", invitations: [] });
    expect(list.body.members).toEqual([expect.objectContaining({ email: "owner@example.com", role: "owner" })]);
  });

  it("invites by email on Pro, in the invitee's language, and the invitee creates a verified account that joins", async () => {
    await makePro(team);
    const sent = await invite(owner, " Bob@Example.com ");
    expect(sent.status).toBe(201);
    expect(sent.body).toMatchObject({ email: "bob@example.com", role: "member", emailSent: true });
    const mail = lastMailTo("bob@example.com");
    expect(mail.subject).toBe("Olivia invited you to Olivia on kladde");
    const id = invitationIdFor("bob@example.com");

    const details = await send(bob, `/api/v1/invitations/${id}`);
    expect(details.body).toMatchObject({
      email: "bob@example.com",
      role: "member",
      status: "pending",
      hasAccount: false,
      workspace: { id: team, name: "Olivia" },
      invitedBy: "Olivia",
    });

    const mailsBefore = capturedMail.length;
    const weak = await send(bob, `/api/v1/invitations/${id}/sign-up`, "POST", { name: "Bob", password: "short" });
    expect(weak.status).toBe(400);
    const joined = await bob.request(`/api/v1/invitations/${id}/sign-up`, {
      method: "POST",
      body: { name: "Bob", password },
    });
    expect(joined.status).toBe(201);
    expect(await json(joined)).toEqual({ workspaceId: team });
    bob.setCookie(sessionCookie(joined));
    // No verification mail: the invitation link already proved the address.
    expect(capturedMail.slice(mailsBefore).filter((m) => m.to === "bob@example.com")).toEqual([]);
    const me = await json(await bob.request("/api/v1/me"));
    expect(me.activeWorkspaceId).toBe(team);
    expect(me.workspaces).toEqual([expect.objectContaining({ id: team, role: "member" })]);

    expect((await send(bob, `/api/v1/invitations/${id}`)).body.status).toBe("accepted");
    expect((await send(bob, `/api/v1/invitations/${id}/sign-up`, "POST", { name: "Bob", password })).status).toBe(404);
    const list = await send(owner, "/members");
    expect(list.body.used).toBe(2);
    bobMemberId = list.body.members.find((m: { email: string }) => m.email === "bob@example.com").id;
  });

  it("sends the invitation in an existing account's saved language and lets that account accept after signing in", async () => {
    const me = await signUp(carol, cloud, "carol@example.com", "Carol");
    await carol.request("/api/auth/update-user", { method: "POST", body: { language: "da" } });
    expect((await invite(owner, "carol@example.com", "admin")).status).toBe(201);
    const mail = lastMailTo("carol@example.com");
    expect(mail.subject).toBe("Olivia har inviteret dig til Olivia på kladde");
    const id = invitationIdFor("carol@example.com");
    expect((await send(carol, `/api/v1/invitations/${id}`)).body.hasAccount).toBe(true);
    expect((await send(carol, `/api/v1/invitations/${id}/sign-up`, "POST", { name: "C", password })).status).toBe(409);

    const stranger = client(cloud);
    await signUp(stranger, cloud, "dave@example.com");
    const wrong = await send(stranger, `/api/v1/invitations/${id}/accept`, "POST");
    expect(wrong.status).toBe(403);
    expect((await send(client(cloud), `/api/v1/invitations/${id}/accept`, "POST")).status).toBe(401);

    const accepted = await send(carol, `/api/v1/invitations/${id}/accept`, "POST");
    expect(accepted).toEqual({ status: 200, body: { workspaceId: team } });
    const workspaces = (await json(await carol.request("/api/v1/me"))).workspaces;
    expect(workspaces.map((w: { id: string; role: string }) => [w.id, w.role])).toEqual([
      [me.activeWorkspaceId, "owner"],
      [team, "admin"],
    ]);
    expect((await send(carol, `/api/v1/invitations/${id}/accept`, "POST")).status).toBe(404);
    const switched = await carol.request("/api/auth/organization/set-active", {
      method: "POST",
      body: { organizationId: team },
    });
    expect(switched.status).toBe(200);
  });

  it("revokes a pending invitation so its link stops working", async () => {
    expect((await invite(owner, "erin@example.com")).status).toBe(201);
    const id = invitationIdFor("erin@example.com");
    const pending = await send(owner, "/members");
    expect(pending.body.invitations).toEqual([
      expect.objectContaining({ id, email: "erin@example.com", url: `http://localhost:5173/invite/${id}` }),
    ]);
    expect((await send(bob, `/members/invitations/${id}`, "DELETE")).status).toBe(403);
    expect((await send(owner, `/members/invitations/${id}`, "DELETE")).status).toBe(204);
    expect((await send(owner, `/members/invitations/${id}`, "DELETE")).status).toBe(404);
    expect((await send(owner, `/api/v1/invitations/${id}`)).body.status).toBe("canceled");
    expect(
      (await send(client(cloud), `/api/v1/invitations/${id}/sign-up`, "POST", { name: "E", password })).status,
    ).toBe(404);
  });

  it("lets members work on content only", async () => {
    expect((await send(owner, "/collections", "POST", { slug: "posts", name: "Posts", fields: [] })).status).toBe(201);
    expect((await send(bob, "/collections/posts/entries", "POST", { slug: "hello", data: {} })).status).toBe(201);
    expect((await send(owner, "/workspace", "PATCH", { versionControl: true })).status).toBe(200);
    expect((await send(bob, "/branches", "POST", { name: "bobs-draft" })).status).toBe(201);
    const refusals = await Promise.all([
      send(bob, "/collections", "POST", { slug: "pages", name: "Pages", fields: [] }),
      send(bob, "/collections/posts", "PATCH", { name: "Articles" }),
      send(bob, "/collections/posts", "DELETE"),
      send(bob, "/workspace", "PATCH", { versionControl: true }),
      send(bob, "/custom-domains", "POST", { hostname: "cms.example.org" }),
      send(bob, "/preview-tokens", "POST", { name: "Preview" }),
      send(bob, "/billing/checkout", "POST", { interval: "month", currency: "usd" }),
      invite(bob, "frank@example.com"),
      send(bob, `/members/${bobMemberId}`, "PATCH", { role: "admin" }),
    ]);
    expect(refusals.map((r) => r.status)).toEqual([403, 403, 403, 403, 403, 403, 403, 403, 403]);
    const view = await send(bob, "/members");
    expect(view.body).toMatchObject({ role: "member", invitations: [] });
    expect(view.body.members).toHaveLength(3);
  });

  it("lets admins manage schema and members but never owners", async () => {
    expect((await send(owner, `/members/${bobMemberId}`, "PATCH", { role: "admin" })).body.role).toBe("admin");
    expect((await send(bob, "/collections", "POST", { slug: "pages", name: "Pages", fields: [] })).status).toBe(201);
    expect((await send(bob, "/workspace", "PATCH", { versionControl: true })).status).toBe(403);
    const ownerId = (await send(owner, "/members")).body.members.find((m: { role: string }) => m.role === "owner").id;
    expect((await send(bob, `/members/${bobMemberId}`, "PATCH", { role: "owner" })).status).toBe(403);
    expect((await send(bob, `/members/${ownerId}`, "PATCH", { role: "member" })).status).toBe(403);
    expect((await send(bob, `/members/${ownerId}`, "DELETE")).status).toBe(403);
    expect((await send(bob, `/members/${bobMemberId}`, "DELETE")).status).toBe(409);
    expect((await invite(bob, "frank@example.com", "admin")).status).toBe(201);
    expect((await invite(bob, "grace@example.com", "owner")).status).toBe(400);
  });

  it("keeps at least one owner", async () => {
    const ownerId = (await send(owner, "/members")).body.members.find((m: { role: string }) => m.role === "owner").id;
    expect((await send(owner, `/members/${ownerId}`, "PATCH", { role: "admin" })).status).toBe(409);
    expect((await send(owner, "/members/leave", "POST")).status).toBe(409);
  });

  it("counts pending invitations towards Pro's 25 and ignores expired ones", async () => {
    const { used } = (await send(owner, "/members")).body;
    expect(used).toBe(4); // owner, bob, carol + frank's pending invitation
    const now = Date.now();
    const [ownerRow] = await db.select({ id: user.id }).from(user).where(eq(user.email, "owner@example.com"));
    for (let i = 0; i < 21; i++) {
      await db.insert(invitation).values({
        id: `seed-${i}`,
        organizationId: team,
        email: `seed-${i}@example.com`,
        role: "member",
        status: "pending",
        expiresAt: new Date(now + 86_400_000),
        createdAt: new Date(now),
        inviterId: ownerRow?.id ?? "",
      });
    }
    expect((await send(owner, "/members")).body).toMatchObject({ used: 25, limit: 25 });
    const full = await invite(owner, "zoe@example.com");
    expect(full.status).toBe(402);
    expect(full.body.error.message).toContain("25 members of the Pro plan");
    // Sending a pending invitation again doesn't take another seat.
    expect((await invite(owner, "seed-3@example.com")).status).toBe(201);
    await db
      .update(invitation)
      .set({ expiresAt: new Date(now - 1000) })
      .where(eq(invitation.id, "seed-0"));
    expect((await invite(owner, "zoe@example.com")).status).toBe(201);
  });

  it("blocks new invitations after a downgrade but removes no one", async () => {
    await db.delete(workspacePlan).where(eq(workspacePlan.organizationId, team));
    const refused = await invite(owner, "yuri@example.com");
    expect(refused.status).toBe(402);
    const list = await send(owner, "/members");
    expect(list.body).toMatchObject({ limit: 1, used: 25 });
    expect(list.body.members).toHaveLength(3);
    expect((await send(bob, "/collections/posts/entries", "POST", { slug: "still", data: {} })).status).toBe(201);
    await makePro(team);
  });

  it("removes a member, who loses access at once and gets a workspace of their own", async () => {
    const entry = await send(owner, "/collections/posts/entries", "POST", { slug: "private", data: {} });
    expect((await send(bob, `/entries/${entry.body.id}`)).status).toBe(200);
    expect((await send(owner, `/members/${bobMemberId}`, "DELETE")).status).toBe(204);
    expect((await send(bob, `/entries/${entry.body.id}`)).status).toBe(404);
    const me = await json(await bob.request("/api/v1/me"));
    expect(me.workspaces).toEqual([expect.objectContaining({ role: "owner" })]);
    expect(me.activeWorkspaceId).not.toBe(team);
    const back = await bob.request("/api/auth/organization/set-active", {
      method: "POST",
      body: { organizationId: team },
    });
    expect(back.status).not.toBe(200);
  });

  it("lets an owner hand over ownership and leave", async () => {
    const carolId = (await send(owner, "/members")).body.members.find(
      (m: { email: string }) => m.email === "carol@example.com",
    ).id;
    expect((await send(owner, `/members/${carolId}`, "PATCH", { role: "owner" })).body.role).toBe("owner");
    expect((await send(owner, "/members/leave", "POST")).status).toBe(204);
    const me = await json(await owner.request("/api/v1/me"));
    expect(me.workspaces.map((w: { id: string }) => w.id)).not.toContain(team);
    const rows = await db.select({ role: member.role }).from(member).where(eq(member.organizationId, team));
    expect(rows.map((row) => row.role)).toEqual(["owner"]);
  });

  it("closes Better Auth's own organization endpoints except switching workspaces", async () => {
    for (const action of [
      "invite-member",
      "accept-invitation",
      "remove-member",
      "update-member-role",
      "delete",
      "leave",
      "create",
      "update",
    ]) {
      expect((await carol.request(`/api/auth/organization/${action}`, { method: "POST", body: {} })).status).toBe(404);
    }
  });

  it("exempts the instance admin's own workspace from the member limit", async () => {
    const instanceAdmin = client(cloud);
    await signUp(instanceAdmin, cloud, "admin@example.com");
    expect((await invite(instanceAdmin, "helper@example.com")).status).toBe(201);
    expect((await send(instanceAdmin, "/members")).body.limit).toBeNull();
  });
});

describe("team members when self-hosted", () => {
  it("has no member limit and opens sign-up only to invited addresses", async () => {
    const operator = client(selfHosted);
    await signUp(operator, selfHosted, "admin@example.com");
    const stranger = client(selfHosted);
    expect(
      (
        await stranger.request("/api/auth/sign-up/email", {
          method: "POST",
          body: { email: "ivy@example.com", password, name: "Ivy" },
        })
      ).status,
    ).toBe(403);
    expect((await invite(operator, "ivy@example.com", "admin")).status).toBe(201);
    expect((await send(operator, "/members")).body.limit).toBeNull();
    const id = invitationIdFor("ivy@example.com");
    const joined = await stranger.request(`/api/v1/invitations/${id}/sign-up`, {
      method: "POST",
      body: { name: "Ivy", password },
    });
    expect(joined.status).toBe(201);
    stranger.setCookie(sessionCookie(joined));
    const me = await json(await stranger.request("/api/v1/me"));
    expect(me.user).toMatchObject({ email: "ivy@example.com", isInstanceAdmin: false });
    expect(me.workspaces).toEqual([expect.objectContaining({ role: "admin" })]);
  });
});
