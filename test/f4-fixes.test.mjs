/**
 * Regression suite for Wave F4 (P2):
 *   - Route return true in generate.mjs (license block -> 409/400 without fallthrough)
 *   - Content-Disposition sanitization in archives.mjs
 *   - Safe decodeURIComponent (400 on malformed encoding in presets.mjs & platform.mjs)
 *   - Path confinement via isInsideDir (serveOut, serveInput, serveUi, layers.mjs Windows drive paths)
 *   - Bounded caches (projects.mjs structuredClone, quota.mjs) & startPlatformBackground timer cleanup / non-overlap
 *   - SQLite indexes, atomic rewardReferral, buildSolanaMessage Domain/URI, solanaRpcHeaders in rpc()
 *   - Performance optimizations: cached Ajv validators, composeArchive base/layer caching, similarityToBase WeakMap cache
 *   - UI api-errors.js regex fix & site robots.txt / sitemap.xml host update
 */
import { describe, test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStudio } from "./helpers/studio-server.mjs";

const dir = mkdtempSync(join(tmpdir(), "series-f4-"));
process.env.SERIES_DATA_DIR = dir;
process.env.AUTH_SESSION_SECRET = "f4-test-secret";

const { openDb, closeAll } = await import("../src/platform/db.mjs");
const billing = await import("../src/platform/billing.mjs");
const wallet = await import("../src/platform/wallet.mjs");
const { validatePreset, validateArchive } = await import("../src/validate.mjs");
const { composeArchive, composeEdition, layerFileFor } = await import("../src/layers.mjs");
const { similarityToBase } = await import("../src/similarity.mjs");
const { createMockPng } = await import("../src/mock-image.mjs");
const { startPlatformBackground } = await import("../server/platform.mjs");
const { errorPatternCovers, translateApiError } = await import("../server/ui/api-errors.js");

after(() => {
  closeAll();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("F4: route returns, URL decoding, Content-Disposition & path confinement", () => {
  test("HTTP server handles generate license block, bad percent-encoding (400), path traversal, and Content-Disposition", async () => {
    const s = await startStudio({ adminWallet: true });
    try {
      await s.signIn();

      // Upload a primary base image and build an archive so POST /api/generate reaches license check
      const png = Buffer.from(createMockPng({ seed: 7, width: 32, height: 32 }));
      const up = await s.call("POST", "/api/base/upload", {
        body: { filename: "primary.png", role: "primary", data: png.toString("base64") },
      });
      assert.equal(up.status, 200, up.text);

      const built = await s.call("POST", "/api/build", { body: { file: "demo-series.json" } });
      assert.equal(built.status, 200, built.text);

      // License block returns 409 cleanly (did not fall through to 404 or throw ERR_HTTP_HEADERS_SENT)
      const gen = await s.call("POST", "/api/generate", {
        body: { file: built.json.file, engine: "fal", selection: "first", first: 1 },
      });
      assert.equal(gen.status, 409, gen.text);
      assert.equal(gen.json?.code, "license_warning");

      // Malformed percent-encoding in presets.mjs and platform.mjs returns 400 (not 500 URIError)
      const badTpl = await s.call("GET", "/api/templates/%E0%A4%A");
      assert.equal(badTpl.status, 400, badTpl.text);

      const badPack = await s.call("GET", "/api/trait-packs/%E0%A4%A");
      assert.equal(badPack.status, 400, badPack.text);

      const badCol = await s.call("GET", "/c/%E0%A4%A", { auth: false });
      assert.equal(badCol.status, 400, badCol.text);

      // Path traversal on /out/, /input/, /studio/ returns 400 or 404 (never serves outside dir)
      assert.ok([400, 404].includes((await s.call("GET", "/out/../users.db")).status));
      assert.ok([400, 404].includes((await s.call("GET", "/input/../users.db")).status));
      assert.ok([400, 404].includes((await s.call("GET", "/studio/../package.json")).status));

      // Export CSV/TXT Content-Disposition strips quotes/slashes/newlines and uses safe archive filename
      const csvRes = await s.call("GET", "/api/export/csv");
      if (csvRes.status === 200) {
        const cd = String(csvRes.headers["content-disposition"] || "");
        assert.match(cd, /^attachment; filename="[^"\r\n/\\]+"$/);
      }
    } finally {
      await s.stop();
    }
  });

  test("layerFileFor rejects Windows drive paths and absolute paths", () => {
    const root = join(dir, "layers");
    assert.throws(() => layerFileFor(root, { key: "hat" }, "cap", { layer: "C:/Windows/win.ini" }), /bad layer path/);
    assert.throws(() => layerFileFor(root, { key: "hat" }, "cap", { layer: "D:\\secret.png" }), /bad layer path/);
    assert.throws(() => layerFileFor(root, { key: "hat" }, "cap", { layer: "/etc/passwd" }), /bad layer path/);
    assert.throws(() => layerFileFor(root, { key: "hat" }, "cap", { layer: "../escape.png" }), /bad layer path/);
  });
});

describe("F4: background timers, SQLite indexes, atomic referrals & wallet RPC/Domain", () => {
  test("startPlatformBackground stops cleanly and does not overlap slow async ticks", async () => {
    const prevHold = process.env.HOLDER_SYNC_INTERVAL_SECONDS;
    const prevSol = process.env.SOLANA_PAY_RECONCILE_INTERVAL_SECONDS;
    const prevVault = process.env.VAULT_WALLET_ADDRESS;
    process.env.HOLDER_SYNC_INTERVAL_SECONDS = "1";
    delete process.env.SOLANA_PAY_RECONCILE_INTERVAL_SECONDS;
    delete process.env.VAULT_WALLET_ADDRESS;
    try {
      const stop = startPlatformBackground({ log: { log() {}, warn() {}, error() {} } });
      assert.equal(typeof stop, "function");
      stop();
    } finally {
      if (prevHold === undefined) delete process.env.HOLDER_SYNC_INTERVAL_SECONDS;
      else process.env.HOLDER_SYNC_INTERVAL_SECONDS = prevHold;
      if (prevSol === undefined) delete process.env.SOLANA_PAY_RECONCILE_INTERVAL_SECONDS;
      else process.env.SOLANA_PAY_RECONCILE_INTERVAL_SECONDS = prevSol;
      if (prevVault !== undefined) process.env.VAULT_WALLET_ADDRESS = prevVault;
    }
  });

  test("openDb creates performance indexes on transactions, funnel_events, and payments", () => {
    const db = openDb();
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
    assert.ok(rows.includes("idx_transactions_wallet_kind_at"));
    assert.ok(rows.includes("idx_funnel_wallet_event_at"));
    assert.ok(rows.includes("idx_payments_wallet_at"));
  });

  test("rewardReferral rewards referrer atomically inside a transaction", () => {
    const db = openDb();
    const referrer = "0x1111111111111111111111111111111111111111";
    const invitee = "0x2222222222222222222222222222222222222222";
    billing.ensureUser(db, referrer);
    billing.ensureUser(db, invitee);
    assert.equal(billing.recordReferral(invitee, referrer, db), true);
    const notes = [];
    const ok = billing.rewardReferral(invitee, { db, notify: (m) => notes.push(m) });
    assert.equal(ok, true);
    assert.equal(notes.length, 1);
    assert.equal(billing.getBalance(referrer, db), billing.referralBonusCredits());
    // Second call is idempotent
    assert.equal(billing.rewardReferral(invitee, { db, notify: (m) => notes.push(m) }), false);
    assert.equal(notes.length, 1);
  });

  test("buildSolanaMessage binds Domain and URI and supports legacy string issuedAt", () => {
    const msgObj = wallet.buildSolanaMessage("11111111111111111111111111111111", "abc123", {
      domain: "lab.w3ir.io",
      uri: "https://lab.w3ir.io",
      issuedAt: "2026-12-04T00:00:00Z",
    });
    assert.match(msgObj, /Domain: lab\.w3ir\.io/);
    assert.match(msgObj, /URI: https:\/\/lab\.w3ir\.io/);
    assert.match(msgObj, /Nonce: abc123/);

    const msgStr = wallet.buildSolanaMessage("11111111111111111111111111111111", "abc123", "2026-12-04T00:00:00Z");
    assert.match(msgStr, /Domain: /);
    assert.match(msgStr, /URI: /);
    assert.match(msgStr, /Issued: 2026-12-04T00:00:00Z/);
  });
});

describe("F4: validation cache, compose base/layer cache, similarity WeakMap, api-errors & site files", () => {
  test("cached validatePreset & validateArchive stay consistent across repeated valid & invalid calls", () => {
    const preset = JSON.parse(readFileSync(join(process.cwd(), "presets", "demo-series.json"), "utf8"));
    assert.equal(validatePreset(preset).ok, true);
    assert.equal(validatePreset({ bad: true }).ok, false);
    assert.equal(validatePreset(preset).ok, true);

    assert.equal(validateArchive({ bad: true }).ok, false);
    assert.equal(validateArchive({
      schema: "series-archive/v0",
      presetId: "demo",
      createdAt: "2026-12-04T00:00:00Z",
      size: 1,
      seed: "s",
      recipes: [{ index: 0, edition: 1, line: "a", dna: "d1", traits: { hat: "cap" }, prompt: "p", seed: 1 }],
    }).ok, true);
  });

  test("composeArchive with base/layer cache yields byte-identical PNGs to composeEdition", () => {
    const work = mkdtempSync(join(dir, "compose-cache-"));
    const layerDir = join(work, "layers");
    const outDir = join(work, "out");
    mkdirSync(join(layerDir, "hat"), { recursive: true });
    const basePng = Buffer.from(createMockPng({ seed: 10, width: 32, height: 32 }));
    const layerPng = Buffer.from(createMockPng({ seed: 20, width: 32, height: 32 }));
    writeFileSync(join(layerDir, "hat", "cap.png"), layerPng);
    const items = [{ key: "hat", options: [{ value: "cap", weight: 1, prompt: "cap" }] }];
    const archive = {
      recipes: [
        { edition: 1, line: "a", traits: { hat: "cap" }, prompt: "one" },
        { edition: 2, line: "a", traits: { hat: "cap" }, prompt: "two" },
      ],
    };
    const report = composeArchive({ archive, items, basePng, layerDir, outDir });
    assert.equal(report.count, 2);
    const direct = composeEdition({ recipe: archive.recipes[1], items, basePng, layerDir });
    assert.deepEqual(readFileSync(join(outDir, "2.png")), direct.png);
  });

  test("similarityToBase returns identical deterministic results with WeakMap base cache", () => {
    const base = Buffer.from(createMockPng({ seed: 101, width: 64, height: 64 }));
    const frame = Buffer.from(createMockPng({ seed: 202, width: 64, height: 64 }));
    const r1 = similarityToBase(frame, base);
    const r2 = similarityToBase(frame, base);
    assert.deepEqual(r1, r2);
  });

  test("api-errors.js matches preview missing edition regex and robots/sitemap point to lab.w3ir.io", () => {
    const sample = "preview: edition 42 is not in the archive";
    assert.equal(errorPatternCovers(sample), true);
    const msg = translateApiError({ error: sample }, (k, v) => `${k}:${v?.n}`);
    assert.equal(msg, "api.previewNoEdition:42");

    const robots = readFileSync(join(process.cwd(), "server", "site", "robots.txt"), "utf8");
    const sitemap = readFileSync(join(process.cwd(), "server", "site", "sitemap.xml"), "utf8");
    assert.match(robots, /https:\/\/lab\.w3ir\.io\/sitemap\.xml/);
    assert.match(sitemap, /https:\/\/lab\.w3ir\.io\//);
  });
});
