// The beginner path in a real browser: every tab's "Next" leads on without hunting for the next button, and never does
// something the author did not ask for. Overview "Next" saves but does not start a new series over the open one; Recipes
// "Next" builds the recipes, keeps them while the preset is unchanged and rebuilds them once it changed; Generate has the
// free-practice / series-engine switch; Review marks the unmarked frames Keep in one click.
// Mock engine, 0 credits. Needs a Chrome/Chromium (CHROME_PATH or a standard install); without one the file is skipped.
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { createMockPng } from "../src/mock-image.mjs";
import { startStudio } from "./helpers/studio-server.mjs";

const CHROME = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean).find((p) => existsSync(p)) || null;

async function waitFor(fn, { timeout = 30_000, step = 200, what = "condition" } = {}) {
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

describe("beginner path: Next on every tab", { skip: CHROME ? false : "no Chrome/Chromium found (set CHROME_PATH)" }, () => {
  let studio;
  let browser;
  let page;
  const pageErrors = [];
  before(async () => {
    studio = await startStudio({ extraEnv: { WELCOME_CREDITS: "100", PROJECTS_FREE: "3" } });
    const cookie = await studio.signIn();
    browser = await chromium.launch({ executablePath: CHROME, headless: true });
    const context = await browser.newContext({ locale: "uk-UA", viewport: { width: 1400, height: 900 } });
    const [name, ...rest] = cookie.split("=");
    await context.addCookies([{ name, value: rest.join("="), url: `http://127.0.0.1:${studio.port}` }]);
    page = await context.newPage();
    page.on("pageerror", (e) => pageErrors.push(e.message));
    await page.goto(`http://127.0.0.1:${studio.port}/studio/`);
    await page.waitForSelector("#o-name");
    await page.check("#path-beginner");
  });
  after(async () => {
    await browser?.close();
    await studio?.stop();
  });

  const tab = (name) => page.click(`nav [data-tab="${name}"]`);
  const onTab = (name) => page.$eval(`#tab-${name}`, (el) => el.classList.contains("on"));
  const presetFiles = async () => (await studio.call("GET", "/api/presets")).json.presets.map((p) => p.file);
  const archiveFiles = async () => (await studio.call("GET", "/api/archive/list")).json.archives.map((a) => a.file);

  it("Overview: a saved series is started, then Next with a new ID asks instead of starting another", async () => {
    await page.fill("#o-name", "Шлях Новачка");
    await page.fill("#o-id", "beg-one");
    await page.fill("#o-size", "3");
    const loaded = page.waitForEvent("load");
    await page.click("#o-start");
    await loaded;
    await page.waitForSelector("#o-id", { state: "attached" });
    await waitFor(async () => (await presetFiles()).includes("beg-one.json"), { what: "the series on disk" });
    await tab("home");
    await waitFor(async () => (await page.inputValue("#o-id")) === "beg-one", { what: "the open series on Overview" });

    await page.fill("#o-id", "beg-other");
    await page.click("#path-go");
    await waitFor(async () => /ID змінено/.test(await page.textContent("#o-msg")), { what: "the ID-changed notice" });
    assert.equal(await onTab("home"), true, "the author stays on Overview to choose");
    assert.equal((await presetFiles()).includes("beg-other.json"), false, "no new series was started by Next");
    await page.fill("#o-id", "beg-one");
  });

  it("Recipes: Next builds the recipes, keeps them while the preset is unchanged, rebuilds them after a change", async () => {
    await tab("recipes");
    await page.selectOption("#r-preset", "beg-one.json");
    await page.evaluate(() => { document.getElementById("r-count").textContent = ""; });
    await page.click("#r-next");
    await waitFor(async () => onTab("render"), { what: "Generate after Next" });
    assert.ok((await archiveFiles()).includes("beg-one.json"), "the recipes were built");
    assert.notEqual((await page.textContent("#r-count")).trim(), "", "the build is reported");

    await tab("recipes");
    await page.evaluate(() => { document.getElementById("r-count").textContent = ""; });
    await page.click("#r-next");
    await waitFor(async () => onTab("render"), { what: "Generate after the second Next" });
    assert.equal((await page.textContent("#r-count")).trim(), "", "unchanged preset: no rebuild");

    await tab("home");
    await page.fill("#o-seed", "another-seed-for-the-test");
    await page.evaluate(() => { document.getElementById("o-msg").textContent = ""; });
    await page.click("#o-save");
    await waitFor(async () => /beg-one\.json/.test(await page.textContent("#o-msg")), { what: "the preset save" });
    await tab("recipes");
    await page.evaluate(() => { document.getElementById("r-count").textContent = ""; });
    await page.click("#r-next");
    await waitFor(async () => onTab("render"), { what: "Generate after Next on a changed preset" });
    assert.notEqual((await page.textContent("#r-count")).trim(), "", "a changed preset rebuilds the recipes");
    const sync = (await studio.call("GET", "/api/archive/sync?file=beg-one.json")).json;
    assert.notEqual(sync.status, "stale", "the recipes match the preset again");
  });

  it("Generate: free practice switches to mock, the series engine switches back", async () => {
    await tab("render");
    assert.equal(await page.isVisible("#g-use-mock"), true);
    await page.click("#g-use-mock");
    assert.equal(await page.inputValue("#g-engine"), "mock");
    assert.equal(await page.getAttribute("#g-use-mock", "aria-pressed"), "true");
    await page.click("#g-use-real");
    assert.notEqual(await page.inputValue("#g-engine"), "mock");
    assert.equal(await page.getAttribute("#g-use-real", "aria-pressed"), "true");
  });

  it("Review: the unmarked frames become Keep in one click, the marks already set stay", async () => {
    await tab("base");
    await page.selectOption("#base-role", { index: 0 });
    await page.setInputFiles("#base-file", { name: "primary.png", mimeType: "image/png", buffer: createMockPng({ seed: 11, title: "primary" }) });
    await waitFor(async () => !(await page.isDisabled("#base-upload")), { what: "upload button" });
    await page.click("#base-upload");
    await waitFor(async () => {
      const r = await studio.call("GET", "/api/base/list");
      return r.json?.files?.some?.((f) => f.primary) || null;
    }, { what: "primary base on the server" });

    await tab("render");
    await page.click("#g-use-mock");
    await page.fill("#g-pilot", "3");
    await page.click("#g-estimate");
    await waitFor(async () => !(await page.isDisabled("#g-run")), { what: "the run button after the estimate" });
    await page.click("#g-run");
    await waitFor(async () => (await page.$$("#g-thumbs img")).length === 3, { what: "3 mock frames" });

    await tab("gallery");
    const dir = await waitFor(async () => (await page.inputValue("#v-dir")) || null, { what: "the set in Review" });
    await waitFor(async () => (await page.$$("#v-grid img")).length === 3, { what: "3 frames in Review" });
    await studio.call("POST", "/api/marks", { body: { dir, edition: 2, mark: "redo" } });
    // reopen the set so the page shows the redo mark
    await page.$eval("#v-dir", (el) => el.dispatchEvent(new Event("change", { bubbles: true })));
    await waitFor(async () => /\(2\)/.test(await page.textContent("#v-keep-rest")), { what: "the keep-rest count" });
    await page.click("#v-keep-rest");
    await waitFor(async () => /Позначено/.test(await page.textContent("#v-redo-status")), { what: "the keep-rest result" });
    const marks = (await studio.call("GET", `/api/marks?dir=${encodeURIComponent(dir)}`)).json.marks;
    assert.equal(marks["1"], "keep");
    assert.equal(marks["3"], "keep");
    assert.equal(marks["2"], "redo", "a mark already set is kept");
    assert.equal(await page.isDisabled("#v-keep-rest"), true, "nothing left to mark");
  });

  it("no page errors", () => assert.deepEqual(pageErrors, []));
});
