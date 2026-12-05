// Beginner path, end to end, in a real browser: the path stays on, a new name is saved by "Next",
// recipes build themselves, mock is reachable without the engine list, unmarked frames can be marked Keep,
// and Export / Deploy show the beginner order. Skipped when Chrome is not installed.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { createMockPng } from "../src/mock-image.mjs";
import { startStudio } from "./helpers/studio-server.mjs";

function findChrome() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/chromium-browser-stable",
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || null;
}
const CHROME = findChrome();

async function waitFor(fn, { timeout = 40_000, step = 250, what = "condition" } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, step));
  }
  throw new Error(`timed out waiting for ${what}${last instanceof Error ? `: ${last.message}` : ""}`);
}

describe("beginner path in a real browser", { skip: CHROME ? false : "no Chrome/Chromium found (set CHROME_PATH)" }, () => {
  let studio;
  let browser;
  let page;
  const consoleErrors = [];

  before(async () => {
    studio = await startStudio({
      adminWallet: false,
      extraEnv: { WELCOME_CREDITS: "100", EARLY_WELCOME_CREDITS: "100", PROJECTS_FREE: "3", PROJECT_EXTRA_CREDITS: "30" },
    });
    const cookie = await studio.signIn();
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext({ locale: "uk-UA", viewport: { width: 1400, height: 900 } });
    const [name, ...rest] = cookie.split("=");
    await context.addCookies([{ name, value: rest.join("="), url: `http://127.0.0.1:${studio.port}` }]);
    page = await context.newPage();
    page.on("console", (m) => {
      if (m.type() === "error") consoleErrors.push(m.text());
    });
    page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message}`));
    await page.goto(`http://127.0.0.1:${studio.port}/studio/`);
    await page.waitForSelector("#o-name");
    await waitFor(async () => (await page.inputValue("#o-id")) === "pfp-portrait", { what: "portrait template" });
  });

  after(async () => {
    await browser?.close();
    await studio?.stop();
  });

  const tab = (name) => page.click(`nav [data-tab="${name}"]`);
  const waitReload = async (action) => {
    const loaded = page.waitForEvent("load");
    await action();
    await loaded;
    await page.waitForSelector("#o-id", { state: "attached" });
    await waitFor(async () => (await page.$$("#projects-list li")).length > 0, { what: "the studio to boot again" });
  };
  const balance = async () => (await studio.call("GET", "/api/me")).json.balance;

  it("leaves the beginner path on and does not mark the template as done", async () => {
    assert.equal(await page.isChecked("#path-beginner"), true);
    const done = await page.$$eval("#steps li", (items) => items.slice(0, 3).map((li) => li.classList.contains("done")));
    assert.deepEqual(done, [false, false, false], "Overview, Base and Constructor stay open until the author saves a project");
  });

  it("puts the scenario and the form above My projects and hides the extra jumps", async () => {
    const y = async (sel) => Math.round((await page.locator(sel).boundingBox()).y);
    assert.ok(await y("#series-mode-card") < await y("#home-collection"));
    assert.ok(await y("#home-collection") < await y("#projects-card"));
    assert.equal(await page.isHidden("#stages-guide"), true);
    assert.equal(await page.isHidden("#o-spin"), true);
    assert.equal(await page.isHidden("#mode-apply"), false, "the hybrid recommendation stays; only the jump buttons hide");
    const jump = page.locator(".mode-jumps button").first();
    assert.equal(await jump.isHidden(), true);
  });

  it("adapts Constructor and Generate to layers, then to AI-only", async () => {
    await page.check("#mode-layers");
    await tab("ctor");
    await waitFor(async () => page.locator("#ctor-layers").isVisible(), { what: "layers card" });
    const layersY = (await page.locator("#ctor-layers").boundingBox()).y;
    const changeY = (await page.locator("#ctor-change-card").boundingBox()).y;
    assert.ok(layersY < changeY, "the PNG card stands above the prompt");
    assert.equal(await page.$eval("#ctor-change-card", (el) => el.open), false);
    assert.equal(await page.$eval("#ctor-stylelock-card", (el) => el.open), false);
    await tab("render");
    assert.equal(await page.$eval("#g-compose", (el) => el.classList.contains("primary")), true);
    assert.equal(await page.$eval("#g-ai-details", (el) => el.open), false);
    const composeY = (await page.locator("#g-layers").boundingBox()).y;
    const aiY = (await page.locator("#g-ai-details").boundingBox()).y;
    assert.ok(composeY < aiY, "Compose stands above the AI block");
    await tab("home");
    await page.check("#mode-ai");
    await tab("render");
    assert.equal(await page.$eval("#g-layers-fold", (el) => el.open), false);
    await tab("home");
    await page.check("#mode-hybrid");
  });

  it("saves a new series when Next is pressed on Overview", async () => {
    await page.fill("#o-name", "Beginner Path");
    await page.fill("#o-size", "3");
    await waitFor(async () => (await page.inputValue("#o-id")) === "beginner-path", { what: "slug from the name" });
    await waitReload(() => page.click("#path-go"));
    assert.equal(await page.isChecked("#path-beginner"), true, "the path survives the reload");
    const mine = (await studio.call("GET", "/api/projects")).json;
    assert.equal(mine.active, "beginner-path.json");
    assert.equal(await page.locator("#tab-base").evaluate((el) => el.classList.contains("on")), true);
  });

  it("Next with a new ID over the open project asks instead of starting another series", async () => {
    await page.click('nav [data-tab="home"]');
    await waitFor(async () => (await page.inputValue("#o-id")) === "beginner-path", { what: "the open series on Overview" });
    await page.fill("#o-id", "beginner-other");
    await page.click("#path-go");
    await waitFor(async () => /ID змінено/.test(await page.textContent("#o-msg")), { what: "the ID-changed notice" });
    assert.equal(await page.locator("#tab-home").evaluate((el) => el.classList.contains("on")), true, "the author stays on Overview");
    const mine = (await studio.call("GET", "/api/projects")).json;
    assert.equal(mine.active, "beginner-path.json", "no new project was started by Next");
    assert.equal(mine.projects.some((p) => p.file === "beginner-other.json"), false);
    await page.fill("#o-id", "beginner-path");
    await page.click("#path-go");
    await waitFor(async () => page.locator("#tab-base").evaluate((el) => el.classList.contains("on")), { what: "Base after putting the ID back" });
  });

  it("uploads a base, builds texts on Next, and generates the pilot on mock", async () => {
    await page.selectOption("#base-role", { index: 0 });
    await page.setInputFiles("#base-file", { name: "primary.png", mimeType: "image/png", buffer: createMockPng({ seed: 11, title: "beginner" }) });
    await waitFor(async () => !(await page.isDisabled("#base-upload")), { what: "upload button" });
    await page.click("#base-upload");
    await waitFor(async () => {
      const r = await studio.call("GET", "/api/base/list");
      const files = r.json?.files || r.json;
      return Array.isArray(files) && files.some((f) => f.primary);
    }, { what: "primary base" });

    await tab("recipes");
    await waitFor(async () => (await page.inputValue("#r-preset")) === "beginner-path.json", { what: "recipes follow the new series" });
    const before = await balance();
    await page.click("#r-next");
    await waitFor(async () => {
      if (await page.locator("#tab-render").evaluate((el) => el.classList.contains("on"))) return true;
      const toast = (await page.locator(".toast").allTextContents()).join(" | ");
      if (toast) throw new Error(`next failed: ${toast}`);
      return false;
    }, { what: "Generate tab", timeout: 20_000 });
    await waitFor(async () => !(await page.isVisible("#g-needs-recipes")), { what: "recipes were built by Next" });
    assert.equal(await balance(), before, "building texts is free");

    assert.equal(await page.isVisible("#g-run-mock"), true);
    assert.equal(await page.isHidden("#g-engine"), true, "the full engine list stays hidden");
    assert.equal(await page.isHidden("#g-pilots"), true);
    await page.check("#g-run-mock");
    await page.fill("#g-pilot", "2");
    await page.click("#g-estimate");
    await waitFor(async () => /Згенерувати: 2/.test(await page.textContent("#g-plan-out") || ""), { what: "estimate" });
    const plan = await page.textContent("#g-plan-out");
    const cost = Number(/Вартість: (\d+) кр/.exec(plan)?.[1]);
    assert.ok(Number.isFinite(cost));
    const chargedBefore = await balance();
    await page.click("#g-run");
    await waitFor(
      async () => /100%/.test(await page.textContent("#g-progress-pct") || "") && (await page.$$("#g-thumbs img")).length === 2,
      { what: "mock generation" },
    );
    assert.equal(chargedBefore - (await balance()), cost, "the charge matches the estimate");
  });

  it("marks every unmarked frame Keep and continues to Export, Deploy and Market", async () => {
    await tab("gallery");
    await waitFor(async () => (await page.$$("#v-grid .tile")).length >= 2, { what: "frames in review" });
    assert.equal(await page.isHidden("#v-redo"), true, "the duplicate redo button is advanced-only");
    assert.equal(await page.isVisible("#v-quick-redo"), true);
    await page.click("#v-keep-unmarked");
    await waitFor(async () => (await page.$$("#v-grid .tile.keep")).length >= 1, { what: "keep marks" });
    await page.click("#v-next");
    await waitFor(async () => page.locator("#tab-export").evaluate((el) => el.classList.contains("on")), { what: "Export tab" });

    assert.equal(await page.isHidden("#x-release-card"), true);
    const checklistY = (await page.locator("#x-checklist-card").boundingBox()).y;
    const bundleY = (await page.locator("#x-bundle-card").boundingBox()).y;
    const archiveY = (await page.locator("#x-archive-card").boundingBox()).y;
    assert.ok(archiveY < checklistY && checklistY < bundleY, "archive and checklist stand above the ZIP");
    assert.equal(await page.locator("#x-archive-card").locator("#x-set").count(), 1);

    await tab("deploy");
    const buildY = (await page.locator("#d-build-card").boundingBox()).y;
    const commandsY = (await page.locator("#d-pc").boundingBox()).y;
    assert.ok(buildY < commandsY, "the kit form stands above the terminal commands");
    assert.equal(await page.isVisible("#d-commands-text"), true);
    const commands = await page.textContent("#d-commands-text");
    assert.match(commands, /series hidden/);
    assert.match(commands, /--devnet/);

    await tab("market");
    await waitFor(async () => page.locator("#tab-market").evaluate((el) => el.classList.contains("on")), { what: "Market tab" });
    assert.deepEqual(consoleErrors.filter((m) => !/status of 402/.test(m)), []);
  });
});
