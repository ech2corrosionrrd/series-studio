// Missing set, template, trait pack or preset is a 404, not a 500; POST /api/marks writes only to an existing set
// and stores only "keep" / "redo" (it used to create an empty set folder and keep any string).
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { startStudio } from "./helpers/studio-server.mjs";

let s;
before(async () => {
  s = await startStudio({ mode: "public" });
  await s.signIn();
});
after(async () => { await s?.stop(); });

describe("not found is 404", () => {
  for (const path of ["/api/set?dir=nope", "/api/templates/nope", "/api/trait-packs/nope", "/api/preset?file=nope.json"]) {
    test(path, async () => {
      const r = await s.call("GET", path);
      assert.equal(r.status, 404, r.text);
    });
  }
});

describe("POST /api/marks", () => {
  test("a set that does not exist is 404 and no folder appears", async () => {
    const r = await s.call("POST", "/api/marks", { body: { dir: "brand-new-set", edition: 1, mark: "keep" } });
    assert.equal(r.status, 404, r.text);
    const sets = await s.call("GET", "/api/sets");
    assert.ok(!sets.json.sets.some((x) => x.dir === "brand-new-set"), "no phantom set");
  });

  test("only keep / redo are stored", async () => {
    await s.call("GET", "/api/sets"); // creates the wallet's folder under users/
    const users = readdirSync(join(s.dir, "users"));
    assert.equal(users.length, 1, "one signed-in wallet");
    // a fresh wallet has no projects yet, so its sets live in users/<wallet>/out
    mkdirSync(join(s.dir, "users", users[0], "out", "real-set"), { recursive: true });

    const bad = await s.call("POST", "/api/marks", { body: { dir: "real-set", edition: 1, mark: "whatever" } });
    assert.equal(bad.status, 400, bad.text);
    const badEdition = await s.call("POST", "/api/marks", { body: { dir: "real-set", edition: "x", mark: "keep" } });
    assert.equal(badEdition.status, 400, badEdition.text);

    const ok = await s.call("POST", "/api/marks", { body: { dir: "real-set", edition: 2, mark: "redo" } });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(ok.json.marks, { 2: "redo" });

    const whole = await s.call("POST", "/api/marks", { body: { dir: "real-set", marks: { 1: "keep", 2: "junk", x: "keep", 3: "redo" } } });
    assert.equal(whole.status, 200, whole.text);
    assert.deepEqual(whole.json.marks, { 1: "keep", 3: "redo" });
  });
});
