import { readFileSync } from "node:fs";
import { type BrowserContext, devices, expect, type Page, test } from "@playwright/test";

const adminEmail = /^ADMIN_EMAIL=(.*)$/m.exec(readFileSync(".dev.vars", "utf8"))?.[1]?.trim() ?? "you@example.com";
const password = "correct-horse-battery";

test.describe.configure({ mode: "serial" });

let session: Awaited<ReturnType<BrowserContext["cookies"]>> | null = null;

/**
 * Signs in through the form once and reuses the session cookie afterwards, because Better Auth
 * rate-limits sign-in to 5 a minute. Pass fresh to go through the form (and its client-side loaders) again.
 */
const signIn = async (page: Page, { fresh = false } = {}) => {
  if (session && !fresh) {
    await page.context().addCookies(session);
    await page.goto("/");
    await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
    await page.waitForLoadState("networkidle");
    return;
  }
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
  session = await page.context().cookies();
};

/** Opens a collection from the sidebar; signing in lands on the project overview. */
const openCollection = async (page: Page, name: string) => {
  await page.getByRole("navigation", { name: "Collections" }).getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
};

test("signed-out visitors are sent to sign-in, and only the admin email can create the first account", async ({
  page,
}) => {
  await page.goto("/collections/blog-posts");
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("heading", { name: "Create the admin account" })).toBeVisible();

  await page.getByLabel("Name").fill("Lasse Vestergaard");
  await page.getByLabel("Email").fill("intruder@example.com");
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("alert")).toContainText("restricted to the configured admin email");
  await expect(page).toHaveURL(/\/sign-in$/);

  await page.getByLabel("Email").fill(adminEmail);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "No collections yet" })).toBeVisible();

  await page.getByRole("button", { name: "L Lasse", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to kladdecms" })).toBeVisible();

  await page.getByLabel("Email").fill(adminEmail);
  await page.getByLabel("Password").fill("wrong-password-123");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert")).toContainText(/invalid email or password/i);
});

test("create a collection, create an entry, see validation inline, then publish", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "New collection" }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("Blog posts");
  await expect(page.getByLabel("API slug")).toHaveValue("blog-posts");

  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: /Number/ }).click();
  const rating = page.getByRole("listitem", { name: "Field 2" });
  await rating.getByLabel("Label").fill("Rating");
  await rating.getByLabel("Max", { exact: true }).fill("5");

  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: /Markdown/ }).click();
  const body = page.getByRole("listitem", { name: "Field 3" });
  await body.getByLabel("Label").fill("Body");
  await body.getByLabel("API name").fill("1body");

  await page.getByRole("button", { name: "Create collection" }).click();
  await expect(body.getByRole("alert").first()).toContainText("Expected a field name");
  await body.getByLabel("API name").fill("body");
  await page.getByRole("button", { name: "Create collection" }).click();

  await expect(page).toHaveURL(/\/collections\/blog-posts$/);
  await expect(page.getByRole("heading", { name: "No entries yet" })).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Collections" }).getByRole("link", { name: /Blog posts/ }),
  ).toBeVisible();

  await page.getByRole("link", { name: "New entry" }).click();
  await page.getByLabel("Title").fill("Blåbærgrød på Færøerne");
  await expect(page.locator("#entry-slug")).toHaveValue("blaabaergroed-paa-faeroeerne");
  await page.getByLabel("Rating").fill("9");
  await page.getByRole("textbox", { name: "Body" }).fill("# Hej\n\nEn **god** opskrift.");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "<= 5" })).toBeVisible();
  await expect(page).toHaveURL(/\/entries\/new$/);

  await page.getByLabel("Rating").fill("4");
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page).toHaveURL(/\/collections\/blog-posts\/entries\/(?!new)[^/]+$/);
  await expect(page.locator("[data-entry]")).toBeVisible();
  const inspector = page.getByRole("complementary", { name: "Entry properties" });
  await expect(inspector.getByText("Published", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Update" })).toBeDisabled();

  await page.getByLabel("Rating").fill("5");
  await expect(page.getByRole("status")).toContainText("Unsaved changes");
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByLabel("Rating")).toHaveValue("4");

  await page.getByRole("tab", { name: "Preview" }).click();
  await expect(page.locator(".prose strong")).toHaveText("god");

  await page.getByRole("link", { name: "Blog posts" }).first().click();
  const row = page.getByRole("row", { name: /Blåbærgrød på Færøerne/ });
  await expect(row.getByText("Published")).toBeVisible();
  await expect(page.getByText("1 entry")).toBeVisible();

  await page.getByLabel("Filter by status").click();
  await page.getByRole("option", { name: "Status: Draft" }).click();
  await expect(page.getByText("No drafts.")).toBeVisible();
});

test("drafts autosave", async ({ page }) => {
  await signIn(page);
  await openCollection(page, "Blog posts");
  await page.getByRole("link", { name: "New entry" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Kladde om æbleskiver");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page).toHaveURL(/\/entries\/(?!new)[^/]+$/);
  await expect(page.locator("[data-entry]")).toBeVisible();
  await page.getByRole("textbox", { name: "Title" }).fill("Kladde om æbleskiver og gløgg");
  await expect(page.getByRole("status")).toContainText("Saved");
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Kladde om æbleskiver og gløgg");
});

test("the command palette jumps to an entry", async ({ page }) => {
  await signIn(page);
  await openCollection(page, "Blog posts");
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search collections and entries" }).fill("blåbær");
  await expect(page.getByRole("option", { name: /Blåbærgrød på Færøerne/ })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Title")).toHaveValue("Blåbærgrød på Færøerne");
});

test("version control starts off and an owner turns it on in Settings → Workspace", async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole("button", { name: "Switch branch" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Change requests/ })).toHaveCount(0);
  await page.goto("/settings?tab=workspace");
  await page.waitForLoadState("networkidle");
  const toggle = page.getByRole("switch", { name: /Version control/ });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole("button", { name: "Switch branch" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Change requests/ })).toBeVisible();
});

test("history lists each version, diffs it and restores an earlier one", async ({ page }) => {
  await signIn(page);
  await openCollection(page, "Blog posts");
  await page
    .getByRole("link", { name: /Blåbærgrød på Færøerne/ })
    .first()
    .click();
  await page.getByLabel("Rating").fill("5");
  await page.getByRole("button", { name: "Update" }).click();
  await expect(page.getByRole("button", { name: "Update" })).toBeDisabled();

  const inspector = page.getByRole("complementary", { name: "Entry properties" });
  await expect(inspector.getByRole("link", { name: /Edited Rating/ })).toBeVisible();
  await inspector.getByRole("link", { name: "View all history" }).click();
  await expect(page).toHaveURL(/\/history$/);

  const versions = page.getByRole("navigation", { name: "Versions" });
  await expect(versions.getByRole("button")).toHaveText([/Edited Rating.*Current/, /Published/, /Created/]);
  await expect(page.getByRole("heading", { name: "Rating", exact: true })).toBeVisible();
  await expect(page.locator("del")).toHaveText("4");
  await expect(page.locator("ins")).toHaveText("5");

  await versions.getByRole("button", { name: /Published/ }).click();
  await expect(page.getByRole("heading", { name: "Status", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restore this version" }).click();

  await expect(page).toHaveURL(/\/entries\/[^/]+$/);
  await expect(page.getByLabel("Rating")).toHaveValue("4");
  await expect(inspector.getByRole("link", { name: /Restored/ })).toBeVisible();
});

test("a branch keeps its edits away from main until it is deleted", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Switch branch" }).click();
  await page.getByRole("menuitem", { name: "New branch…" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Spring Menu");
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("spring-menu");
  await page.getByRole("dialog").getByRole("button", { name: "Create branch" }).click();
  await expect(page.getByRole("status").filter({ hasText: "You're on spring-menu." })).toBeVisible();
  await openCollection(page, "Blog posts");

  await page
    .getByRole("link", { name: /Blåbærgrød på Færøerne/ })
    .first()
    .click();
  await page.getByLabel("Rating").fill("2");
  await page.getByRole("button", { name: "Update" }).click();
  await expect(page.getByRole("button", { name: "Update" })).toBeDisabled();

  await page.getByRole("button", { name: "Switch to main" }).click();
  await expect(page.getByRole("status").filter({ hasText: "You're on" })).toHaveCount(0);
  await expect(page.getByLabel("Rating")).toHaveValue("4");

  await page.getByRole("button", { name: "Switch branch" }).click();
  await page.getByRole("menuitem", { name: /spring-menu/ }).click();
  await expect(page.getByLabel("Rating")).toHaveValue("2");

  await page.getByRole("button", { name: "Switch branch" }).click();
  await page.getByRole("menuitem", { name: "Delete spring-menu…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete branch" }).click();
  await expect(page.getByRole("status").filter({ hasText: "You're on" })).toHaveCount(0);
  await expect(page.getByLabel("Rating")).toHaveValue("4");
});

test("a change request merges a branch, with a conflict on main resolved field by field", async ({ page }) => {
  await signIn(page);
  await page.getByRole("button", { name: "Switch branch" }).click();
  await page.getByRole("menuitem", { name: "New branch…" }).click();
  await page.getByLabel("Name", { exact: true }).fill("autumn");
  await page.getByRole("dialog").getByRole("button", { name: "Create branch" }).click();
  await expect(page.getByRole("status").filter({ hasText: "You're on autumn." })).toBeVisible();
  await openCollection(page, "Blog posts");

  await page
    .getByRole("link", { name: /Blåbærgrød på Færøerne/ })
    .first()
    .click();
  await page.getByRole("textbox", { name: "Body" }).fill("Autumn body");
  await page.getByRole("button", { name: "Update" }).click();
  await expect(page.getByRole("button", { name: "Update" })).toBeDisabled();

  await page.getByRole("button", { name: "Open change request" }).click();
  await page.getByRole("dialog").getByLabel("Title", { exact: true }).fill("Autumn menu");
  await page.getByRole("dialog").getByRole("button", { name: "Open change request" }).click();
  await expect(page).toHaveURL(/\/change-requests\/1$/);
  await expect(page.getByRole("heading", { name: "Autumn menu" })).toBeVisible();

  await page.getByRole("button", { name: "Switch to main" }).click();
  // The switch reloads the layout under main; navigating before it lands remounts the editor mid-edit.
  await expect(page.getByRole("status").filter({ hasText: "You're on autumn." })).toBeHidden();
  await page
    .getByRole("navigation", { name: "Collections" })
    .getByRole("link", { name: /Blog posts/ })
    .click();
  await page
    .getByRole("link", { name: /Blåbærgrød på Færøerne/ })
    .first()
    .click();
  await page.getByRole("textbox", { name: "Body" }).fill("Main body");
  await page.getByRole("button", { name: "Update" }).click();
  await expect(page.getByRole("button", { name: "Update" })).toBeDisabled();

  await page.getByRole("link", { name: /Change requests/ }).click();
  await page.getByRole("link", { name: /Autumn menu/ }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 conflict to resolve" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Merge", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Write a different value" }).click();
  await page.getByLabel("New value for Body").fill("Settled body");
  await page.getByRole("button", { name: "Merge", exact: true }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Merge", exact: true }).click();
  await expect(page.getByText("Merged", { exact: true }).first()).toBeVisible();

  const me = await (await page.request.get("/api/v1/me")).json();
  const published = await (
    await page.request.get(
      `/api/v1/w/${me.workspaces[0].slug}/collections/blog-posts/entries/blaabaergroed-paa-faeroeerne`,
    )
  ).json();
  expect(published.data.body).toBe("Settled body");
  await page.getByRole("button", { name: "Delete branch" }).click();
  await expect(page.getByRole("button", { name: "Delete branch" })).toHaveCount(0);
});

test("turning version control off hides the branch switcher, change requests and history", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings?tab=workspace");
  await page.waitForLoadState("networkidle");
  const toggle = page.getByRole("switch", { name: /Version control/ });
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Switch branch" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Change requests/ })).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Collections" })
    .getByRole("link", { name: /Blog posts/ })
    .click();
  await page
    .getByRole("link", { name: /Blåbærgrød på Færøerne/ })
    .first()
    .click();
  await expect(page.getByLabel("Rating")).toBeVisible();
  await expect(page.getByRole("link", { name: "View all history" })).toHaveCount(0);
});

test("a project keeps its own collections: create, switch, rename, delete with the typed name", async ({ page }) => {
  await signIn(page);
  const switcher = page.getByRole("button", { name: "Switch project" });
  const sidebar = page.getByRole("navigation", { name: "Collections" });
  await expect(switcher).toHaveText("Default");
  await expect(page.getByRole("main").getByRole("link", { name: /Blog posts/ })).toContainText(/\d+ entr/);

  await switcher.click();
  await page.getByRole("menuitem", { name: "New project…" }).click();
  const dialog = page.getByRole("dialog", { name: "New project" });
  await dialog.getByLabel("Name").fill("Ærø Shop");
  await expect(dialog.getByLabel("API slug")).toHaveValue("aeroe-shop");
  await dialog.getByLabel("Description").fill("The island's webshop");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await expect(dialog).toBeHidden();
  await expect(switcher).toHaveText("Ærø Shop");
  await expect(page.getByRole("heading", { name: "No collections yet" })).toBeVisible();
  await expect(sidebar.getByRole("link")).toHaveCount(0);

  await page.getByRole("link", { name: "New collection" }).first().click();
  await page.getByLabel("Name", { exact: true }).fill("Products");
  await page.getByRole("button", { name: "Create collection" }).click();
  await expect(page).toHaveURL(/\/collections\/products$/);
  await expect(sidebar.getByRole("link")).toHaveText([/Products/]);

  await switcher.click();
  await page.getByRole("menuitem", { name: /Default/ }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(switcher).toHaveText("Default");
  await expect(sidebar.getByRole("link", { name: /Blog posts/ })).toBeVisible();
  await expect(sidebar.getByRole("link", { name: /Products/ })).toHaveCount(0);

  await switcher.click();
  await page.getByRole("menuitem", { name: /Ærø Shop/ }).click();
  await expect(sidebar.getByRole("link")).toHaveText([/Products/]);
  await expect(page.getByText("The island's webshop")).toBeVisible();

  const me = await (await page.request.get("/api/v1/me")).json();
  const workspace = me.workspaces[0].slug;
  expect(
    (await page.request.get(`/api/v1/w/${workspace}/p/aeroe-shop/collections/blog-posts/entries/x`)).status(),
  ).toBe(404);

  await page.goto("/settings?tab=project");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Name").fill("Ærø Webshop");
  await page.getByLabel("API slug").fill("aeroe-webshop");
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(switcher).toHaveText("Ærø Webshop");
  await expect(page.getByText(new RegExp(`/api/v1/w/${workspace}/p/aeroe-webshop$`))).toBeVisible();

  await page.getByRole("button", { name: "Delete project…" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete Ærø Webshop?" });
  const remove = confirm.getByRole("button", { name: "Delete project" });
  await expect(remove).toBeDisabled();
  await confirm.getByLabel("Type Ærø Webshop to confirm").fill("Ærø Shop");
  await expect(remove).toBeDisabled();
  await confirm.getByLabel("Type Ærø Webshop to confirm").fill("Ærø Webshop");
  await remove.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(switcher).toHaveText("Default");
  await expect(sidebar.getByRole("link", { name: /Blog posts/ })).toBeVisible();
  await switcher.click();
  await expect(page.getByRole("menuitem", { name: /Ærø/ })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.goto("/settings?tab=project");
  await page.waitForLoadState("networkidle");
  await expect(page.getByText("Default", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete project…" })).toHaveCount(0);
});

test("custom domain settings: add, read the DNS records, refresh to active, remove", async ({ page }) => {
  const target = "customers.kladdecms.com";
  type Domain = { id: string; hostname: string; status: string; [key: string]: unknown };
  let domain: Domain | null = null;
  await page.route("**/api/v1/instance", (route) => route.fulfill({ json: { cloud: true, signupOpen: true } }));
  await page.route("**/api/v1/admin/custom-domains**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET") return route.fulfill({ json: { data: domain ? [domain] : [], limit: 1 } });
    if (request.method() === "DELETE") {
      domain = null;
      return route.fulfill({ status: 204 });
    }
    if (path.endsWith("/refresh") && domain) {
      domain = {
        ...domain,
        status: "active",
        sslStatus: "active",
        errors: [],
        records: [{ type: "CNAME", name: domain.hostname, value: target, purpose: "routing" }],
      };
      return route.fulfill({ json: domain });
    }
    const { hostname } = request.postDataJSON() as { hostname: string };
    if (hostname === "example.com") {
      const message =
        "example.com is an apex domain, which can't point to kladde with a CNAME. Use a subdomain, like content.example.com.";
      return route.fulfill({
        status: 400,
        json: { error: { code: "validation_failed", message, issues: [{ path: "body.hostname", message }] } },
      });
    }
    domain = {
      id: "cd_1",
      hostname,
      status: "pending",
      sslStatus: "pending_validation",
      errors: ["custom hostname does not CNAME to this zone."],
      records: [
        { type: "CNAME", name: hostname, value: target, purpose: "routing" },
        {
          type: "TXT",
          name: `_cf-custom-hostname.${hostname}`,
          value: "8f1c2d9e-5b0a-4c7e-9a31-2f6d8e4b7c10",
          purpose: "ownership",
        },
      ],
      checkedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
    };
    return route.fulfill({ status: 201, json: domain });
  });

  await signIn(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Custom domain" }).click();
  await expect(page.getByRole("heading", { name: "Custom domain" })).toBeVisible();

  await page.getByLabel("Hostname").fill("example.com");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByRole("alert")).toContainText("apex domain");

  await page.getByLabel("Hostname").fill("content.example.com");
  await page.getByRole("button", { name: "Add domain" }).click();
  await expect(page.getByText("content.example.com", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Pending")).toBeVisible();
  await expect(page.getByText(target)).toBeVisible();
  await expect(page.getByText("_cf-custom-hostname.content.example.com")).toBeVisible();

  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(page.getByText("Active", { exact: true })).toBeVisible();
  await expect(page.getByText("https://content.example.com/entries")).toBeVisible();
  await expect(page.getByText("_cf-custom-hostname.content.example.com")).toHaveCount(0);

  await page.getByRole("button", { name: "Remove", exact: true }).click();
  await page.getByRole("button", { name: "Remove domain" }).click();
  await expect(page.getByLabel("Hostname")).toBeVisible();
  expect(domain).toBeNull();
});

test("a domain serving a project with nothing published warns, and one click serves the published one", async ({
  page,
}) => {
  await signIn(page);
  const created = await page.request.post("/api/v1/admin/projects", {
    data: { slug: "landing-v2", name: "Landing v2" },
    headers: { origin: new URL(page.url()).origin },
  });
  expect(created.status()).toBe(201);
  const empty = (await created.json()) as { id: string };

  let domain = {
    id: "cd_empty",
    hostname: "cms.example.dk",
    status: "active",
    sslStatus: "active",
    errors: [],
    records: [{ type: "CNAME", name: "cms.example.dk", value: "customers.kladdecms.com", purpose: "routing" }],
    checkedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    projectId: empty.id as string | null,
  };
  const patches: Array<unknown> = [];
  await page.route("**/api/v1/instance", (route) => route.fulfill({ json: { cloud: true, signupOpen: true } }));
  await page.route("**/api/v1/admin/custom-domains**", async (route) => {
    const request = route.request();
    if (request.method() === "PATCH") {
      const body = request.postDataJSON() as { project: string | null };
      patches.push(body);
      domain = { ...domain, projectId: body.project === null ? null : domain.projectId };
      return route.fulfill({ json: domain });
    }
    if (new URL(request.url()).pathname.endsWith("/refresh")) return route.fulfill({ json: domain });
    return route.fulfill({ json: { data: [domain], limit: 1 } });
  });

  await page.reload();
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("link", { name: "Custom domain" }).click();
  const warning = page.getByRole("alert").filter({ hasText: "nothing published" });
  await expect(warning).toContainText("cms.example.dk serves Landing v2");
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveText("Landing v2");

  await warning.getByRole("button", { name: /^Serve .+ instead$/ }).click();
  await expect.poll(() => patches).toEqual([{ project: null }]);
  await expect(warning).toBeHidden();
  await expect(page.getByRole("combobox", { name: "Project" })).toContainText("(default)");

  await page.unroute("**/api/v1/admin/custom-domains**");
  await page.unroute("**/api/v1/instance");
  const removed = await page.request.delete("/api/v1/admin/projects/landing-v2?confirm=Landing%20v2", {
    headers: { origin: new URL(page.url()).origin },
  });
  expect(removed.ok()).toBe(true);
});

test("an active custom domain becomes the public API base, with the app URL as secondary", async ({ page }) => {
  const domain = {
    id: "cd_1",
    hostname: "content.example.com",
    status: "active",
    sslStatus: "active",
    records: [{ type: "CNAME", name: "content.example.com", value: "customers.kladdecms.com", purpose: "routing" }],
    errors: [],
    checkedAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
  };
  await page.route("**/api/v1/admin/custom-domains", (route) => route.fulfill({ json: { data: [domain], limit: 1 } }));

  await signIn(page, { fresh: true });
  await page.getByRole("link", { name: "Public API" }).click();
  await expect(page.getByText("https://content.example.com", { exact: true })).toBeVisible();
  await expect(page.getByText("Also available at")).toBeVisible();
  await expect(page.getByText(/\/api\/v1\/w\/[a-z0-9-]+$/)).toBeVisible();
  await expect(page.getByText(/^curl https:\/\/content\.example\.com\/entries\?collection=/)).toBeVisible();

  await page.getByRole("link", { name: "Blog posts" }).first().click();
  await page.getByRole("row", { name: /Blåbærgrød på Færøerne/ }).click();
  await expect(page.getByText(/^https:\/\/content\.example\.com\/collections\/blog-posts\/entries\//)).toBeVisible();
});

test("with tenancy, the sidebar header switches workspaces", async ({ page }) => {
  const workspaces = [
    { id: "ws_1", name: "Kladde", slug: "kladde", role: "owner" },
    { id: "ws_2", name: "Ærø Turistforening", slug: "aeroe-turist", role: "member" },
  ];
  let active = "ws_1";
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({
      json: {
        user: { id: "u1", email: adminEmail, name: "Lasse Vestergaard", isInstanceAdmin: true },
        workspaces,
        activeWorkspaceId: active,
      },
    }),
  );
  await page.route("**/api/auth/organization/set-active", async (route) => {
    active = (route.request().postDataJSON() as { organizationId: string }).organizationId;
    await route.fulfill({ json: {} });
  });

  await signIn(page, { fresh: true });
  const switcher = page.getByRole("button", { name: /Kladde kladde/ });
  await expect(switcher).toBeVisible();
  await switcher.click();
  await page.getByRole("menuitem", { name: /Ærø Turistforening/ }).click();
  await expect.poll(() => active).toBe("ws_2");
  await expect(page.getByRole("button", { name: /Ærø Turistforening aeroe-turist/ })).toBeVisible();
});

test("password reset and email verification screens", async ({ page }) => {
  await page.route("**/api/auth/request-password-reset", (route) => route.fulfill({ json: { status: true } }));
  await page.route("**/api/auth/reset-password", (route) => route.fulfill({ json: { status: true } }));
  await page.route("**/api/v1/instance", (route) => route.fulfill({ json: { cloud: true, signupOpen: true } }));
  await page.route("**/api/auth/sign-up/email", (route) =>
    route.fulfill({ json: { token: null, user: { id: "u2", email: "ny@example.com", name: "Ny" } } }),
  );

  await page.goto("/sign-in");
  await page.getByRole("link", { name: "Forgot password?" }).click();
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByRole("button", { name: "Send reset link" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  await page.goto("/reset-password?token=abc123");
  await page.getByLabel("New password").fill("another-horse-battery");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByText("Your password is changed.")).toBeVisible();

  await page.getByRole("link", { name: "Create an account" }).click();
  await page.getByLabel("Name").fill("Ny Bruger");
  await page.getByLabel("Email").fill("ny@example.com");
  await page.getByLabel("Password").fill("correct-horse-battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  await page.goto("/reset-password?error=INVALID_TOKEN");
  await expect(page.getByRole("heading", { name: "This link has expired" })).toBeVisible();
  await page.goto("/verified");
  await expect(page.getByRole("heading", { name: "Email verified" })).toBeVisible();
});

test("AI assistants page shows this host's MCP endpoint, lists a connected app and revokes it", async ({
  page,
  request,
}) => {
  await signIn(page);
  const origin = new URL(page.url()).origin;

  await page.getByRole("link", { name: "AI assistants" }).first().click();
  await expect(page).toHaveURL(/\/settings\?tab=mcp/);
  await expect(page.getByText(`${origin}/mcp`, { exact: true })).toBeVisible();
  await expect(page.getByText(`claude mcp add --transport http kladdecms ${origin}/mcp`)).toBeVisible();
  await expect(page.getByRole("heading", { name: "No assistants connected yet" })).toBeVisible();
  await page.getByRole("tab", { name: "Cursor" }).click();
  await expect(page.getByText(`"url": "${origin}/mcp"`)).toBeVisible();

  // Seed a connected app through the real OAuth flow: register, authorize, approve on the consent screen.
  const redirectUri = "http://127.0.0.1:33418/callback";
  const registered = await request.post("/api/auth/oauth2/register", {
    data: {
      client_name: "Seeded agent",
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    },
  });
  expect(registered.status()).toBe(201);
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const authorize = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: "content:read offline_access",
    state: "e2e",
    code_challenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    code_challenge_method: "S256",
    resource: `${origin}/mcp`,
  });
  await page.goto(`/api/auth/oauth2/authorize?${authorize}`);
  await expect(page.getByRole("heading", { name: "Allow Seeded agent to use kladde?" })).toBeVisible();
  const callback = page.waitForRequest((sent) => sent.url().startsWith(`${redirectUri}?code=`));
  await page.getByRole("button", { name: "Approve" }).click();
  await callback;
  // Nothing listens on the loopback callback, so the browser lands on its own error page.
  await page.waitForURL((url) => url.href.startsWith("chrome-error:") || url.href.startsWith(redirectUri));

  await page.goto("/settings?tab=mcp");
  await page.waitForLoadState("networkidle");
  const list = page.getByRole("list", { name: "Connected apps" });
  await expect(list.getByText("Seeded agent")).toBeVisible();
  await expect(list.getByText(/Read only · Connected/)).toBeVisible();
  await list.getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByRole("heading", { name: "Revoke Seeded agent?" })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: "Revoke" }).click();
  await expect(page.getByRole("heading", { name: "No assistants connected yet" })).toBeVisible();
});

test("an unverified account lands on check-your-email instead of an error page", async ({ page }) => {
  const unverified = { error: { code: "forbidden", message: "Verify your email address first" } };
  await signIn(page);
  await page.route("**/api/v1/admin/collections/*/entries*", (route) =>
    route.fulfill({ status: 403, json: unverified }),
  );
  await page.route("**/api/auth/send-verification-email", (route) => route.fulfill({ json: { status: true } }));
  await page.route("**/api/auth/get-session", async (route) => {
    const response = await route.fetch();
    const session = await response.json();
    await route.fulfill({ response, json: session && { ...session, user: { ...session.user, emailVerified: false } } });
  });
  await page.getByRole("navigation", { name: "Collections" }).getByRole("link").first().click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByText(adminEmail)).toBeVisible();
  await page.getByRole("button", { name: "Resend the link" }).click();
  await expect(page.getByRole("button", { name: "Link sent" })).toBeDisabled();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page.getByRole("heading", { name: "Sign in to kladdecms" })).toBeVisible();

  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({ status: 403, json: { code: "EMAIL_NOT_VERIFIED", message: "Email not verified" } }),
  );
  await page.getByLabel("Email").fill("ny@example.com");
  await page.getByLabel("Password").fill("correct-horse-battery");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();
  await expect(page.getByText("ny@example.com")).toBeVisible();
  await expect(page.getByRole("link", { name: "Back to sign in" })).toBeVisible();
});

const pixel = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAADCAIAAAA7ljmRAAAAFElEQVR4nGMULrrFAANMDEgAhQMAMpABZW6nTBMAAAAASUVORK5CYII=",
  "base64",
);

test("upload to the media library, pick it in an entry, publish, and serve it publicly", async ({ page }) => {
  await signIn(page, { fresh: true });
  await page.goto("/collections/new", { waitUntil: "networkidle" });
  await page.getByLabel("Name", { exact: true }).fill("Gallery");
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: /Media/ }).click();
  const cover = page.getByRole("listitem", { name: "Field 2" });
  await cover.getByLabel("Label").fill("Cover");
  await cover.getByRole("combobox", { name: "Accepts" }).click();
  await page.getByRole("option", { name: "Images" }).click();
  await page.getByRole("button", { name: "Create collection" }).click();
  await expect(page).toHaveURL(/\/collections\/gallery$/);

  await page.getByRole("link", { name: "Media", exact: true }).click();
  await expect(page).toHaveURL(/\/media$/);
  await page
    .getByTestId("media-file-input")
    .setInputFiles({ name: "Blåbær.png", mimeType: "image/png", buffer: pixel });
  const tile = page.getByRole("button", { name: /Blåbær\.png/ });
  await expect(tile).toContainText("PNG · 77 bytes · 4×3");
  await tile.click();
  await page.getByLabel("Alt text").fill("A blue pixel");
  await page.getByLabel("Alt text").blur();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();

  await page.getByRole("link", { name: /Gallery/ }).click();
  await page.getByRole("link", { name: "New entry" }).click();
  await page.getByLabel("Title").fill("Blå pixel");
  await page.getByRole("button", { name: "Choose from library" }).click();
  const picker = page.getByRole("dialog", { name: "Choose an image" });
  await picker.getByRole("button", { name: /Blåbær\.png/ }).click();
  await picker.getByRole("button", { name: "Use image" }).click();
  await expect(picker).toBeHidden();
  await expect(page.getByText("PNG · 77 bytes · 4×3")).toBeVisible();
  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.getByText("Published", { exact: true }).first()).toBeVisible();

  const me = await (await page.request.get("/api/v1/me")).json();
  const slug = me.workspaces[0].slug;
  const entry = await (await page.request.get(`/api/v1/w/${slug}/collections/gallery/entries/blaa-pixel`)).json();
  expect(entry.data.cover).toMatchObject({ mime: "image/png", size: 77, width: 4, height: 3, alt: "A blue pixel" });
  expect(entry.data.cover.url).toMatch(new RegExp(`/media/${slug}/[0-9a-f-]{36}/blaabaer\\.png$`));

  const file = await page.request.get(entry.data.cover.url);
  expect(file.status()).toBe(200);
  expect(Buffer.from(await file.body()).equals(pixel)).toBe(true);
  expect(file.headers()["cache-control"]).toBe("public, max-age=31536000, immutable");
  expect(file.headers()["content-type"]).toBe("image/png");
  expect(file.headers().etag).toBeTruthy();
  const range = await page.request.get(entry.data.cover.url, { headers: { range: "bytes=0-7" } });
  expect(range.status()).toBe(206);
  expect(range.headers()["content-range"]).toBe("bytes 0-7/77");
});

test("switching to Danish sticks across reloads and sign-in, and beats the signed-out language", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings");
  await page.waitForLoadState("networkidle");
  await page.getByRole("combobox", { name: "Language" }).click();
  await page.getByRole("option", { name: "Dansk" }).click();
  await expect(page.getByRole("heading", { name: "Sprog" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Samlinger" }).or(page.getByText("Samlinger").first())).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "da");

  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(page.locator("html")).toHaveAttribute("lang", "da");
  await expect(page.getByRole("tab", { name: "Konto" }).or(page.getByRole("link", { name: "Konto" }))).toBeVisible();

  await page.context().clearCookies();
  // Its own client address, so this sign-in has its own slot under Better Auth's 5-a-minute limit.
  await page.setExtraHTTPHeaders({ "cf-connecting-ip": "203.0.113.42" });
  await page.goto("/sign-in");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Sign in to kladdecms" })).toBeVisible();
  await page.getByRole("combobox", { name: "Language" }).click();
  await page.getByRole("option", { name: "Deutsch" }).click();
  await expect(page.getByRole("heading", { name: "Bei kladdecms anmelden" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "de");

  await page.getByLabel("E-Mail").fill(adminEmail);
  await page.getByLabel("Passwort").fill(password);
  await page.getByRole("button", { name: "Anmelden" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
  await expect(page.locator("html")).toHaveAttribute("lang", "da");
  await page.goto("/settings");
  await page.waitForLoadState("networkidle");
  await expect(page.getByRole("heading", { name: "Sprog" })).toBeVisible();

  await page.getByRole("combobox", { name: "Sprog" }).click();
  await page.getByRole("option", { name: "Automatisk" }).click();
  await expect(page.getByRole("heading", { name: "Language" })).toBeVisible();
});

const { defaultBrowserType: _webkit, ...iPhone } = devices["iPhone 14"];

test.describe("on a phone", () => {
  test.use(iPhone);

  test("the drawer navigates, and an entry is created, published and updated from the bottom bar", async ({ page }) => {
    await signIn(page);
    await expect(page.getByRole("complementary", { name: "Sidebar" })).toBeHidden();

    await page.getByRole("button", { name: "Open navigation" }).click();
    const drawer = page.getByRole("dialog", { name: "Sidebar" });
    await expect(drawer).toBeVisible();
    await expect.poll(async () => (await drawer.boundingBox())?.x).toBe(0);
    const box = await drawer.boundingBox();
    if (!box) throw new Error("drawer has no box");
    await page.mouse.move(box.x + box.width - 24, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 8, box.y + box.height / 2, { steps: 8 });
    await page.mouse.up();
    await expect(drawer).toBeHidden();

    await page.getByRole("button", { name: "Open navigation" }).click();
    await drawer.getByRole("button", { name: "Switch project" }).click();
    await expect(page.getByRole("menuitem", { name: /Default/ })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "New project…" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toBeVisible();
    await drawer.getByRole("link", { name: /Blog posts/ }).click();
    await expect(drawer).toBeHidden();
    await expect(page).toHaveURL(/\/collections\/blog-posts$/);
    await expect(page.getByRole("link", { name: /Blåbærgrød på Færøerne/ })).toBeVisible();

    await page.getByRole("link", { name: "New entry" }).click();
    await page.getByRole("textbox", { name: "Title" }).fill("Rødgrød fra mobilen");
    await page.getByLabel("Rating").fill("2");
    await page.getByRole("button", { name: "Publish" }).click();
    await expect(page).toHaveURL(/\/entries\/(?!new)[^/]+$/);
    await expect(page.locator("[data-entry]")).toBeVisible();
    await expect(page.getByRole("status")).toContainText("Published");

    await page.getByLabel("Rating").fill("3");
    await expect(page.getByRole("status")).toContainText("Unsaved changes");
    await page.getByRole("button", { name: "Update" }).click();
    await expect(page.getByRole("status")).toContainText("no changes");
    await page.reload();
    await expect(page.getByLabel("Rating")).toHaveValue("3");

    const fontSize = await page.getByLabel("Rating").evaluate((input) => getComputedStyle(input).fontSize);
    expect(fontSize).toBe("16px");
  });
});
