import { describe, expect, it } from "vitest";
import { contentApiBase, mediaUrl } from "../src/domain/public-url";
import type { CustomDomain, Session } from "../src/lib/api";
import { publicApi } from "../src/lib/public-api";

const session: Session = {
  user: { id: "u1", email: "a@example.com", name: "A" },
  workspaces: [{ id: "ws1", name: "Kladde", slug: "kladde", role: "owner", versionControl: false }],
  activeWorkspaceId: "ws1",
};

const domain = (status: CustomDomain["status"]): CustomDomain => ({
  id: "cd1",
  hostname: "content.example.com",
  status,
  sslStatus: status === "active" ? "active" : "pending_validation",
  records: [],
  errors: [],
  checkedAt: null,
  createdAt: "2026-12-08T00:00:00.000Z",
});

describe("public URLs", () => {
  it("uses an active custom domain, with the app path as the secondary", () => {
    expect(publicApi(session, [domain("active")], "https://app.kladdecms.com")).toEqual({
      base: "https://content.example.com",
      appBase: "https://app.kladdecms.com/api/v1/w/kladde",
      domain: domain("active"),
    });
  });

  it("keeps the app path while the domain is pending or failed, and reports the domain", () => {
    for (const status of ["pending", "error"] as const) {
      expect(publicApi(session, [domain(status)], "https://app.kladdecms.com")).toEqual({
        base: "https://app.kladdecms.com/api/v1/w/kladde",
        appBase: "https://app.kladdecms.com/api/v1/w/kladde",
        domain: domain(status),
      });
    }
  });

  it("uses the app path with no domain, relative without an origin", () => {
    expect(publicApi(session)).toEqual({ base: "/api/v1/w/kladde", appBase: "/api/v1/w/kladde", domain: null });
    expect(publicApi({ ...session, workspaces: [], activeWorkspaceId: null }).base).toBe("/api/v1");
  });

  it("builds content and media URLs from the same rule", () => {
    const app = { origin: "https://app.kladdecms.com", slug: "kladde" };
    expect(contentApiBase(app)).toBe("https://app.kladdecms.com/api/v1/w/kladde");
    expect(contentApiBase({ ...app, host: "content.example.com" })).toBe("https://content.example.com");
    expect(mediaUrl(app, "m1", "a.png")).toBe("https://app.kladdecms.com/media/kladde/m1/a.png");
    expect(mediaUrl({ ...app, host: "content.example.com" }, "m1", "a.png")).toBe(
      "https://content.example.com/media/m1/a.png",
    );
  });
});
