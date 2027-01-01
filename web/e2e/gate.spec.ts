import { test, expect, type Page } from "@playwright/test";

const STAND_IN = process.env.STYLEPRINT_E2E_PUBLIK!;

interface StandIn {
  claimed: boolean;
  events: { event: string }[];
  reports: { appSlug: string; appVersion: string; description: string; email: string | null; screenshots: number; signed: boolean }[];
}
const standIn = async () => (await (await fetch(`${STAND_IN}/stand-in/state`)).json()) as StandIn;
const setStandIn = (change: Record<string, unknown>) =>
  fetch(`${STAND_IN}/stand-in/state`, { method: "POST", body: JSON.stringify(change) });

const bugButton = (page: Page) => page.getByRole("button", { name: "Report a Bug" });
const reportPage = (page: Page) => page.getByRole("dialog", { name: "Report a Bug" });

/** At the top right of the window, and over nothing that can be pressed or read. */
async function expectAtTopRight(page: Page) {
  const box = (await bugButton(page).boundingBox())!;
  const width = await page.evaluate(() => document.documentElement.clientWidth);
  expect(Math.round(width - box.x - box.width)).toBe(16);
  expect(box.y).toBeLessThan(30);
  const covered = await page.evaluate((b) => {
    const others = [...document.querySelectorAll("button, input, a, h1, h2, p, nav")].filter((e) => !e.closest("publik-report"));
    return others.some((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.left < b.x + b.width && r.right > b.x && r.top < b.y + b.height && r.bottom > b.y;
    });
  }, box);
  expect(covered).toBe(false);
}

test.describe.serial("sign in with publik", () => {
  test("the app's first screen is the sign-in, and a bug can be reported from it", async ({ page, request }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sign in with publik" })).toBeVisible();
    expect((await request.get("/api/profiles")).status()).toBe(403);
    await expectAtTopRight(page);

    await bugButton(page).focus();
    await page.keyboard.press("Enter");
    const report = reportPage(page);
    await expect(report.getByRole("button", { name: "Send Report" })).toBeDisabled();
    await expect(report.getByLabel("Email (optional)")).toHaveAttribute("placeholder", "We may reply to this address");
    await report.getByRole("textbox").first().fill("I cannot sign in from here.");
    await report.getByRole("button", { name: "Send Report" }).click();
    await expect(report.getByText("Report sent")).toBeVisible();
    await report.getByRole("button", { name: "Done" }).click();

    const [sent] = (await standIn()).reports;
    expect(sent).toMatchObject({ appSlug: "styleprint", screenshots: 0, signed: true });
    expect(sent.appVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(sent.description).toContain("I cannot sign in from here.");
    expect(sent.description).toContain("Pages: sign-in");
  });

  test("the sign-in opens inside the app, and closing it leaves the app shut", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("gate-sign_in").click();
    await page.frameLocator("iframe").locator("#cancel").click();
    await expect(page.getByTestId("gate-sign_in")).toBeVisible();
    await page.goto("/");
    await expect(page.getByTestId("gate")).toBeVisible();
    expect((await standIn()).events).toEqual([]);
  });

  test("signing in opens the app and counts the start", async ({ page, context }) => {
    await page.goto("/");
    await page.getByTestId("gate-sign_in").click();
    await page.frameLocator("iframe").locator("#approve").click();
    await expect(page.getByTestId("new-profile-name")).toBeVisible();
    expect(context.pages()).toHaveLength(1);
    await expect.poll(async () => (await standIn()).events.map((e) => e.event)).toEqual(["app_opened"]);
  });
});

test("the bug button is on every page, at the smallest window too", async ({ page, request }) => {
  await page.setViewportSize({ width: 800, height: 600 });
  const profile = await (await request.post("/api/profiles", { data: { name: "Buttons" } })).json();
  const paragraph = "The disposal died on a Sunday, so I fixed it. Four minutes, and two years of dread gone. ".repeat(12);
  await request.post(`/api/ingest/${profile.id}/paste`, { data: { title: "One", text: paragraph, tag: "essay" } });
  await request.post(`/api/profiles/${profile.id}/build-style`);
  const document = await (
    await request.post("/api/documents", { data: { profileId: profile.id, title: "Draft", draftText: "Moreover, costs fell by 4% in Denver." } })
  ).json();
  await request.post(`/api/documents/${document.id}/rewrite`, { data: {} });

  await page.goto("/");
  await page.evaluate(
    ([p, d]) => {
      localStorage.setItem("styleprint.profileId", p);
      localStorage.setItem("styleprint.documentId", d);
    },
    [profile.id, document.id]
  );
  await page.reload();
  for (const step of ["profiles", "ingest", "rewrite", "wizard", "editor"]) {
    await page.getByTestId(`nav-${step}`).click();
    await expect(bugButton(page)).toHaveCount(1);
    await expectAtTopRight(page);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // A failure keeps the text, closed and opened again too; then it goes, with a screenshot.
  await setStandIn({ refuse: { "/api/report": { status: 503, body: "<html>busy</html>" } } });
  await bugButton(page).click();
  const report = reportPage(page);
  const text = report.getByRole("textbox").first();
  await text.fill("The editor lost my footnote.");
  await report.locator("input[type=file]").setInputFiles({ name: "my-secret-name.png", mimeType: "image/png", buffer: await page.screenshot() });
  await expect(report.getByRole("img", { name: "Screenshot 1" })).toBeVisible();
  await report.getByLabel("Email (optional)").fill("me@example.com");
  await report.getByRole("button", { name: "Send Report" }).click();
  await expect(report.getByRole("alert")).toContainText("Your text stays here.");
  await page.keyboard.press("Escape");
  await expect(report).toBeHidden();
  await setStandIn({ refuse: {} });
  await bugButton(page).click();
  await expect(text).toHaveValue("The editor lost my footnote.");
  await report.getByRole("button", { name: "Send Report" }).click();
  await expect(report.getByText("We may reply to the address you gave.")).toBeVisible();

  const sent = (await standIn()).reports.at(-1)!;
  expect(sent).toMatchObject({ screenshots: 1, email: "me@example.com" });
  expect(sent.description).toContain("Pages: profiles > ingest > rewrite > wizard > editor");
  for (const secret of ["Buttons", "Denver", "my-secret-name", "pk_"]) expect(sent.description).not.toContain(secret);
});

test("a call that needs paying for says why, and offers a plan inside the app or an own key", async ({ page }) => {
  await page.route("**/api/profiles", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 402,
          json: {
            error: {
              message: "You have no publik use left.",
              top_up_url: "https://example.invalid/",
              source: "publik",
              why: "Each rewrite calls an AI model.",
              features: ["Rewriting", "Style cards"],
            },
          },
        })
      : route.continue()
  );
  await page.goto("/");
  await page.getByTestId("new-profile-name").fill("x");
  await page.getByTestId("create-profile").click();

  const dialog = page.getByRole("dialog", { name: "This needs credit" });
  await expect(dialog).toContainText("Why you may need credit");
  await expect(dialog).toContainText("Each rewrite calls an AI model.");
  await expect(dialog.getByRole("listitem")).toHaveText(["Rewriting", "Style cards"]);
  await expect(dialog).toContainText("You have no publik use left.");
  await expect(dialog).not.toContainText("example.invalid");

  await dialog.getByTestId("get-plan").click();
  await page.frameLocator("iframe").locator("#approve").click();
  await expect(page.getByTestId("account-notice")).toContainText("publik account");

  await page.getByTestId("use-own-key").click();
  await page.getByTestId("own-key-input").fill("sk-of-my-own");
  await page.getByTestId("own-key-save").click();
  await expect(page.getByTestId("account-notice")).toContainText("your own key");
  await page.getByTestId("remove-own-key").click();
  await expect(page.getByTestId("remove-own-key")).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("account-dialog")).toBeHidden();
});
