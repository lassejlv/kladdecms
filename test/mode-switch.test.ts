import { env } from "cloudflare:test";
import { expect, it } from "vitest";
import { client, json, sessionCookie } from "./helpers";

it("keeps the self-hosted admin signed in after the instance switches to cloud mode", async () => {
  const selfHosted = client(env);
  const signedUp = await selfHosted.request("/api/auth/sign-up/email", {
    method: "POST",
    body: { email: "admin@example.com", password: "correct-horse-battery", name: "Admin" },
  });
  expect(signedUp.status).toBe(200);
  selfHosted.setCookie(sessionCookie(signedUp));
  expect(
    (
      await selfHosted.request("/api/v1/admin/collections", {
        method: "POST",
        body: { slug: "posts", name: "Posts", fields: [] },
      })
    ).status,
  ).toBe(201);

  const cloud = client({ ...env, IS_CLOUD_INSTANCE: "true" });
  expect(await json(await cloud.request("/api/v1/instance"))).toEqual({ cloud: true, signupOpen: true });
  const signedIn = await cloud.request("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: "admin@example.com", password: "correct-horse-battery" },
  });
  expect(signedIn.status).toBe(200);
  cloud.setCookie(sessionCookie(signedIn));
  expect((await json(await cloud.request("/api/v1/me"))).user).toMatchObject({ email: "admin@example.com" });
  const collections = await json(await cloud.request("/api/v1/admin/collections"));
  expect(collections.data.map((collection: { slug: string }) => collection.slug)).toEqual(["posts"]);
});
