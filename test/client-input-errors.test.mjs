// User mistakes must be 4xx with a stable message. In public mode a bare `throw new Error`
// becomes 500 "Internal Server Error" and is logged as a server fault.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createMockPng } from "../src/mock-image.mjs";
import { startStudio } from "./helpers/studio-server.mjs";

let s;
before(async () => {
  s = await startStudio({ mode: "public" });
  await s.signIn();
});
after(async () => { await s?.stop(); });

function walletOut() {
  const users = readdirSync(join(s.dir, "users"));
  assert.equal(users.length, 1);
  return join(s.dir, "users", users[0], "out");
}

describe("client mistakes are 4xx", () => {
  test("a base upload that is not png/jpg/webp is 400", async () => {
    const r = await s.call("POST", "/api/base/upload", { body: { filename: "note.gif", data: "aaaa", role: "extra" } });
    assert.equal(r.status, 400, r.text);
    assert.match(r.text, /image must be png\/jpg\/webp/);
  });

  test("making a missing file primary, or deleting it, is 404", async () => {
    const primary = await s.call("POST", "/api/base/primary", { body: { file: "no-such.png" } });
    assert.equal(primary.status, 404, primary.text);
    assert.match(primary.text, /image not found/);
    const del = await s.call("POST", "/api/base/delete", { body: { file: "no-such.png" } });
    assert.equal(del.status, 404, del.text);
    assert.match(del.text, /image not found/);
  });

  test("generate without a primary base is 400, not a server error", async () => {
    const r = await s.call("POST", "/api/generate", { body: {} });
    assert.equal(r.status, 400, r.text);
    assert.match(r.text, /primary base image/);
  });

  test("with a primary base, a blank prompt is 400 and a missing archive is 404", async () => {
    const png = Buffer.from(createMockPng({ width: 32, height: 32, seed: 3 }));
    const up = await s.call("POST", "/api/base/upload", {
      body: { filename: "primary.png", data: png.toString("base64"), role: "primary" },
    });
    assert.equal(up.status, 200, up.text);

    const blank = await s.call("POST", "/api/generate", { body: { prompt: "   " } });
    assert.equal(blank.status, 400, blank.text);
    assert.match(blank.text, /prompt required/);

    const noArchive = await s.call("POST", "/api/generate", { body: {} });
    assert.equal(noArchive.status, 404, noArchive.text);
    assert.match(noArchive.text, /no archives/);
  });

  test("a missing set is 404 on read, triage and export", async () => {
    for (const path of ["/api/marks?dir=no-such-set", "/api/quality?dir=no-such-set", "/api/similarity?dir=no-such-set"]) {
      const r = await s.call("GET", path);
      assert.equal(r.status, 404, `${path} ${r.text}`);
      assert.match(r.text, /set not found/);
    }
    const triage = await s.call("POST", "/api/qa/triage", { body: { dir: "no-such-set" } });
    assert.equal(triage.status, 404, triage.text);

    const out = walletOut();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "not-a-dir"), "x");
    writeFileSync(join(out, "mini.json"), JSON.stringify({
      recipes: [{ edition: 1, prompt: "p", traits: { hat: "cap" } }],
    }));
    const file = await s.call("GET", "/api/similarity?dir=not-a-dir");
    assert.equal(file.status, 404, file.text);

    const zip = await s.call("POST", "/api/export/bundle", { body: { archive: "mini.json", set: "no-such-set" } });
    assert.equal(zip.status, 404, zip.text);
    assert.match(zip.text, /set not found/);
  });

  test("an unknown selection mode is 400", async () => {
    const out = walletOut();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "mini.json"), JSON.stringify({
      recipes: [{ edition: 1, prompt: "p", traits: { hat: "cap" } }],
    }));
    const r = await s.call("POST", "/api/estimate", { body: { file: "mini.json", mode: "sideways" } });
    assert.equal(r.status, 400, r.text);
    assert.match(r.text, /unknown mode: sideways/);
  });
});
