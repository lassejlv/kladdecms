import { readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

const adminEmail = /^ADMIN_EMAIL=(.*)$/m.exec(readFileSync(".dev.vars", "utf8"))?.[1]?.trim() ?? "you@example.com";
const password = "correct-horse-battery";

test.describe.configure({ mode: "serial" });

const signIn = async (page: Page) => {
  await page.goto("/sign-in");
  await page.getByLabel("Email").fill(adminEmail);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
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
  await expect(page.getByText("No collections yet.")).toBeVisible();

  await page.getByRole("button", { name: /Lasse/ }).click();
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
  await expect(page.getByLabel("Slug")).toHaveValue("blog-posts");

  await page.getByRole("button", { name: "Add field" }).click();
  const rating = page.getByRole("listitem", { name: "Field 2" });
  await rating.getByLabel("Label").fill("Rating");
  await rating.getByLabel("Type").click();
  await page.getByRole("option", { name: "Number" }).click();
  await rating.getByLabel("Max", { exact: true }).fill("5");

  await page.getByRole("button", { name: "Add field" }).click();
  const body = page.getByRole("listitem", { name: "Field 3" });
  await body.getByLabel("Label").fill("Body");
  await body.getByLabel("API name").fill("1body");
  await body.getByLabel("Type").click();
  await page.getByRole("option", { name: "Markdown" }).click();

  await page.getByRole("button", { name: "Create collection" }).click();
  await expect(body.getByRole("alert")).toContainText("Expected a field name");
  await body.getByLabel("API name").fill("body");
  await page.getByRole("button", { name: "Create collection" }).click();

  await expect(page).toHaveURL(/\/collections\/blog-posts$/);
  await expect(page.getByText("No entries yet.")).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Collections" }).getByRole("link", { name: "Blog posts" }),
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
  const inspector = page.getByRole("complementary", { name: "Entry properties" });
  await expect(inspector.getByText("Published", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();

  await page.getByRole("tab", { name: "Preview" }).click();
  await expect(page.locator(".prose strong")).toHaveText("god");

  await page.getByRole("link", { name: "Blog posts" }).first().click();
  const row = page.getByRole("row", { name: /Blåbærgrød på Færøerne/ });
  await expect(row.getByText("Published")).toBeVisible();

  await page.getByRole("link", { name: "Drafts" }).click();
  await expect(page.getByText("No drafts.")).toBeVisible();
});

test("the command palette jumps to an entry", async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole("heading", { name: "Blog posts" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox", { name: "Search collections and entries" }).fill("blåbær");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Title")).toHaveValue("Blåbærgrød på Færøerne");
});
