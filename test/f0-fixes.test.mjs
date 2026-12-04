/**
 * Regression tests for Wave F0 (P0) fixes from docs/FIX-PLAN.md:
 *   F0-1: TMA fail-closed auth, B2B quota enforcement, STAGING_KEY purged in prod
 *   F0-3: POST /api/compose rejects invalid/negative limit (400 bad_limit)
 *   F0-4: IRYS_MAX_PRICE_SOL validation & RPC/network mismatch guard
 *   F0-5: Atomic streaming writeZipToFile (STORE for PNG, DEFLATE for JSON)
 *   F0-6: computeRarity percentages in [0..100], not 100x inflated
 *   F0-7: buildDeployKit contiguous Solana asset indices & image extension/MIME
 *   F0-8: DEPLOY.txt devnet flags (--devnet, --rpc), single mplx cm create, deployed step
 *   F0-9: arweave-upload devnet/mainnet isolation, retry 429, extra properties.files, dryRun price, duplicate keys
 *   F0-11: selectBundleRecipes excludes redo-marked frames under onlyKeep fallback
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";

import { computeRarity } from "../src/rarity.mjs";
import { buildDeployKit } from "../src/deploy-kit.mjs";
import { uploadBundle } from "../src/arweave-upload.mjs";
import { selectBundleRecipes } from "../src/export-bundle.mjs";
import { writeZipToFile } from "../src/kit-zip.mjs";
import { parseMaxPriceSol, estimateIrysUpload } from "../src/storage.mjs";
import { createMockPng } from "../src/mock-image.mjs";

function cleanDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch { /* ignore Windows temp lock on exit */ }
}

function httpCall(port, method, path, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const req = request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
          ...headers,
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch { /* not json */ }
          resolve({ status: res.statusCode, headers: res.headers, json, text });
        });
      },
    );
    req.on("error", reject);
    if (data) req.write(data);
    req.end();
  });
}

describe("F0-1: TMA auth fail-closed, B2B quota, STAGING_KEY purged in prod", () => {
  test("STAGING_KEY is purged and rejected when NODE_ENV=production", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f0-prod-"));
    try {
      const dbPath = join(dir, "users.db");
      const runSub = (extraEnv, code) =>
        new Promise((resolve, reject) => {
          const child = spawn(process.execPath, ["--input-type=module", "-e", code], {
            env: { ...process.env, USERS_DB_PATH: dbPath, SERIES_DATA_DIR: dir, ...extraEnv },
            stdio: ["ignore", "pipe", "pipe"],
          });
          let out = "";
          let err = "";
          child.stdout.on("data", (d) => (out += d));
          child.stderr.on("data", (d) => (err += d));
          child.on("exit", (c) => (c === 0 ? resolve(out.trim()) : reject(new Error(err || `exit ${c}`))));
        });

      const devOut = await runSub(
        { NODE_ENV: "development", APP_ENV: "", ENVIRONMENT: "" },
        `import { verifyB2bKey } from "./src/platform/partners.mjs";
         console.log(JSON.stringify(verifyB2bKey("b2b_test_key_w3ir_2026")));`,
      );
      assert.equal(JSON.parse(devOut)?.active, true);

      const prodOut = await runSub(
        { NODE_ENV: "production", APP_ENV: "", ENVIRONMENT: "" },
        `import { verifyB2bKey } from "./src/platform/partners.mjs";
         console.log(JSON.stringify(verifyB2bKey("b2b_test_key_w3ir_2026")));`,
      );
      assert.equal(JSON.parse(prodOut), null, "STAGING_KEY must be purged in production");
    } finally {
      cleanDir(dir);
    }
  });

  test("POST /api/v1/generate/tma fails closed (401) when no TMA/GREMLIN keys are configured and enforces B2B quota", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f0-tma-"));
    const port = 5900 + Math.floor(Math.random() * 200);
    const dbPath = join(dir, "users.db");
    const env = {
      ...process.env,
      SERIES_MODE: "public",
      SERIES_DATA_DIR: dir,
      SERIES_KEYS_FILE: join(dir, "no-keys.env"),
      SERIES_PLATFORM_ENV: "",
      USERS_DB_PATH: dbPath,
      AUTH_SESSION_SECRET: "f0-secret",
      AUTH_COOKIE_INSECURE: "1",
      HOST: "127.0.0.1",
      PORT: String(port),
      OFFLINE: "1",
      TMA_API_KEY: "",
      GREMLIN_API_KEY: "",
      W3IR_B2B_KEYS: "",
      REPLICATE_API_TOKEN: "f0-dummy-token",
      HOLDER_SYNC_INTERVAL_SECONDS: "0",
      FULFILLMENT_RECONCILE_INTERVAL_SECONDS: "0",
      NODE_ENV: "production",
    };
    const server = spawn(process.execPath, ["server/index.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("server did not start")), 15_000);
        server.stdout.on("data", (d) => {
          if (String(d).includes("Series Lab Studio")) { clearTimeout(timer); resolve(); }
        });
        server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
      });

      const unauth = await httpCall(port, "POST", "/api/v1/generate/tma", {
        body: { prompt: "test", count: 1 },
      });
      assert.equal(unauth.status, 401);

      const staging = await httpCall(port, "POST", "/api/v1/generate/tma", {
        headers: { "X-W3IR-B2B-Key": "b2b_test_key_w3ir_2026" },
        body: { prompt: "test", count: 1 },
      });
      assert.equal(staging.status, 401);

      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(dbPath);
      db.prepare("INSERT INTO b2b_keys (api_key, client_name, quota, used, active, created_at) VALUES (?, ?, 1, 0, 1, ?)")
        .run("b2b_f0_quota_key", "F0 Test", new Date().toISOString());
      db.close();

      const over = await httpCall(port, "POST", "/api/v1/generate/tma", {
        headers: { "X-W3IR-B2B-Key": "b2b_f0_quota_key" },
        body: { prompt: "test", count: 2 },
      });
      assert.equal(over.status, 402);
      assert.match(String(over.json?.detail || over.json?.error || ""), /quota exceeded/i);
    } finally {
      server.kill("SIGTERM");
      await new Promise((r) => server.once("exit", r));
      cleanDir(dir);
    }
  });
});

describe("F0-3: POST /api/compose validates limit", () => {
  test("rejects negative, zero, and non-integer limit with 400 bad_limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f0-compose-"));
    const port = 6100 + Math.floor(Math.random() * 200);
    const env = {
      ...process.env,
      SERIES_MODE: "local",
      SERIES_DATA_DIR: dir,
      SERIES_KEYS_FILE: join(dir, "no-keys.env"),
      HOST: "127.0.0.1",
      PORT: String(port),
      OFFLINE: "1",
    };
    const server = spawn(process.execPath, ["server/index.mjs"], { env, stdio: ["ignore", "pipe", "pipe"] });
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("server did not start")), 15_000);
        server.stdout.on("data", (d) => {
          if (String(d).includes("Series Lab Studio")) { clearTimeout(timer); resolve(); }
        });
        server.on("exit", (c) => reject(new Error(`server exited ${c}`)));
      });

      for (const badLimit of [-1, 0, 1.5, "abc"]) {
        const r = await httpCall(port, "POST", "/api/compose", {
          body: { archive: "dummy.json", limit: badLimit },
        });
        assert.equal(r.status, 400, `limit=${badLimit} must return 400`);
        assert.equal(r.json?.code, "bad_limit");
      }
    } finally {
      server.kill("SIGTERM");
      await new Promise((r) => server.once("exit", r));
      cleanDir(dir);
    }
  });
});

describe("F0-4: Storage safety guards", () => {
  test("parseMaxPriceSol rejects non-finite, zero, and negative values", () => {
    assert.equal(parseMaxPriceSol(undefined), 0.05);
    assert.equal(parseMaxPriceSol("0.25"), 0.25);
    assert.throws(() => parseMaxPriceSol("abc"), /IRYS_MAX_PRICE_SOL/);
    assert.throws(() => parseMaxPriceSol("0"), /IRYS_MAX_PRICE_SOL/);
    assert.throws(() => parseMaxPriceSol("-0.1"), /IRYS_MAX_PRICE_SOL/);
  });

  test("estimateIrysUpload rejects devnet RPC on mainnet", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f0-irys-"));
    try {
      writeFileSync(join(dir, "1.png"), createMockPng({ width: 16, height: 16 }));
      await assert.rejects(
        () => estimateIrysUpload({ dir, irysPrivateKey: "dummy", rpcUrl: "https://api.devnet.solana.com" }),
        /devnet/i,
      );
    } finally {
      cleanDir(dir);
    }
  });
});

describe("F0-5: Streaming ZIP writer", () => {
  test("writeZipToFile writes valid ZIP atomically with STORE for PNG", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f0-zip-"));
    try {
      const zip = new JSZip();
      const png = createMockPng({ width: 16, height: 16 });
      zip.file("1.png", png, { compression: "STORE" });
      zip.file("1.json", JSON.stringify({ name: "Test #1" }), { compression: "DEFLATE" });
      const out = join(dir, "out.zip");
      const bytes = await writeZipToFile(zip, out);
      assert.ok(bytes > 0);
      const parsed = await JSZip.loadAsync(readFileSync(out));
      assert.deepEqual(await parsed.file("1.png").async("nodebuffer"), png);
      assert.equal(JSON.parse(await parsed.file("1.json").async("string")).name, "Test #1");
    } finally {
      cleanDir(dir);
    }
  });
});

describe("F0-6: Rarity percentage scale", () => {
  test("computeRarity returns percentages in 0..100 range (not 100x inflated)", () => {
    const preset = {
      traits: {
        items: [
          {
            key: "hat",
            options: [
              { value: "Cap", weight: 50 },
              { value: "Crown", weight: 50 },
            ],
          },
        ],
      },
    };
    const recipes = [
      { edition: 1, traits: { hat: "Cap" } },
      { edition: 2, traits: { hat: "Crown" } },
    ];
    const report = computeRarity(preset, recipes);
    const hat = report.traits.find((t) => t.key === "hat");
    assert.ok(hat);
    assert.equal(hat.options.length, 2);
    for (const row of hat.options) {
      assert.equal(row.actualPct, 50);
      assert.equal(row.expectedPct, 50);
    }
    const sum = hat.options.reduce((s, r) => s + r.actualPct, 0);
    assert.equal(sum, 100);
  });
});

describe("F0-7 & F0-8: Deploy Kit contiguous Solana indices & devnet guide", () => {
  const mkArchive = (editions) => ({
    presetId: "gap-test",
    presetName: "Gap Test",
    recipes: editions.map((ed) => ({
      edition: ed,
      ...(ed === 0 ? { genesis: true } : {}),
      traits: { hat: ed % 2 === 0 ? "Crown" : "Cap" },
    })),
  });

  test("F0-7: gapped editions [1, 3, 5] produce contiguous assets/0..2.json matching 0..2.<ext> and JPEG MIME", () => {
    const png = createMockPng({ width: 16, height: 16 });
    const archive = mkArchive([1, 3, 5]);
    const items = [
      { edition: 1, recipe: archive.recipes[0], buffer: png, ext: "png" },
      { edition: 3, recipe: archive.recipes[1], buffer: png, ext: "jpg" },
      { edition: 5, recipe: archive.recipes[2], buffer: png, ext: "png" },
    ];
    const kit = buildDeployKit({ archive, items, opts: { chain: "solana", symbol: "GAP", namePrefix: "Gap #" }, env: {} });

    const m0 = JSON.parse(kit.files["assets/0.json"]);
    const m1 = JSON.parse(kit.files["assets/1.json"]);
    const m2 = JSON.parse(kit.files["assets/2.json"]);

    assert.equal(m0.image, "0.png");
    assert.equal(m0.properties.files[0].type, "image/png");
    assert.ok(kit.files["assets/0.png"]);

    assert.equal(m1.image, "1.jpg");
    assert.equal(m1.properties.files[0].type, "image/jpeg");
    assert.ok(kit.files["assets/1.jpg"]);

    assert.equal(m2.image, "2.png");
    assert.ok(kit.files["assets/2.png"]);
  });

  test("F0-7: Genesis + gapped editions [0, 2, 5] produce assets/0..2.json matching 0..2.png", () => {
    const png = createMockPng({ width: 16, height: 16 });
    const archive = mkArchive([0, 2, 5]);
    const items = archive.recipes.map((recipe) => ({ edition: recipe.edition, recipe, buffer: png, ext: "png" }));
    const kit = buildDeployKit({ archive, items, opts: { chain: "solana", symbol: "GEN", namePrefix: "Gen #" }, env: {} });

    assert.equal(JSON.parse(kit.files["assets/0.json"]).image, "0.png");
    assert.equal(JSON.parse(kit.files["assets/1.json"]).image, "1.png");
    assert.equal(JSON.parse(kit.files["assets/2.json"]).image, "2.png");
  });

  test("F0-8: DEPLOY.txt includes --devnet on upload, --rpc devnet on verify/mint/reveal, single mplx cm create, and deployed step", () => {
    const png = createMockPng({ width: 16, height: 16 });
    const archive = mkArchive([1, 2]);
    const items = archive.recipes.map((recipe) => ({ edition: recipe.edition, recipe, buffer: png, ext: "png" }));

    const devKit = buildDeployKit({ archive, items, opts: { chain: "solana", rehearsal: "devnet" }, locale: "en", env: {} });
    const devGuide = devKit.files["DEPLOY.txt"];
    assert.match(devGuide, /series upload [^\n]+ --keypair [^\n]+ --devnet/);
    assert.match(devGuide, /series verify [^\n]+ --rpc https:\/\/api\.devnet\.solana\.com/);
    assert.match(devGuide, /series mint [^\n]+ --rpc https:\/\/api\.devnet\.solana\.com/);
    assert.match(devGuide, /series reveal [^\n]+ --rpc https:\/\/api\.devnet\.solana\.com/);
    assert.equal((devGuide.match(/mplx cm create --wizard/g) || []).length, 2, "once in devnet section and once in mainnet summary");
    assert.match(devGuide, /release\.json -> deployed/i);

    const mainKit = buildDeployKit({ archive, items, opts: { chain: "solana", rehearsal: "skip" }, locale: "en", env: {} });
    const mainGuide = mainKit.files["DEPLOY.txt"];
    assert.doesNotMatch(mainGuide, /--devnet/);
    assert.doesNotMatch(mainGuide, /api\.devnet\.solana\.com/);
    assert.match(mainGuide, /api\.mainnet-beta\.solana\.com/);
  });
});

describe("F0-9: Arweave upload safety & cache integrity", () => {
  function mkBundleDir(withAnim = false) {
    const dir = mkdtempSync(join(tmpdir(), "series-f0-arw-"));
    const png = createMockPng({ width: 16, height: 16 });
    writeFileSync(join(dir, "1.png"), png);
    const meta = {
      name: "Test #1",
      image: "1.png",
      ...(withAnim ? { animation_url: "https://example.com/1.mp4" } : {}),
      properties: {
        files: [
          { uri: "1.png", type: "image/png" },
          ...(withAnim ? [{ uri: "https://example.com/1.mp4", type: "video/mp4" }] : []),
        ],
      },
    };
    writeFileSync(join(dir, "1.json"), JSON.stringify(meta, null, 2));
    return dir;
  }

  function mockIrys(uploadFn, priceAtomic = 1000) {
    return {
      utils: {
        fromAtomic: (n) => Number(n) / 1e9,
        toAtomic: (sol) => Math.ceil(sol * 1e9),
      },
      getPrice: async () => priceAtomic,
      getLoadedBalance: async () => 1e9,
      fund: async () => {},
      upload: uploadFn,
    };
  }

  test("devnet cache is never reused on mainnet, retries transient 429, and preserves extra properties.files", async () => {
    const dir = mkBundleDir(true);
    try {
      let seq = 0;
      await uploadBundle({
        bundleDir: dir,
        key: "fake-key",
        network: "devnet",
        retryDelayMs: 5,
        createUploader: async () => mockIrys(async () => ({ id: `devtx-${++seq}` })),
      });
      const devCache = JSON.parse(readFileSync(join(dir, "cache.json"), "utf8"));
      assert.equal(devCache.items["1"].network, "devnet");
      assert.match(devCache.items["1"].image_link, /devnet\.irys\.xyz/);

      let attempts = 0;
      const uploadedMeta = [];
      const res = await uploadBundle({
        bundleDir: dir,
        key: "fake-key",
        network: "mainnet",
        retryDelayMs: 5,
        createUploader: async () =>
          mockIrys(async (buf, opts) => {
            attempts++;
            if (attempts === 1) throw new Error("HTTP 429 Too Many Requests");
            const ct = opts?.tags?.find((t) => t.name === "Content-Type")?.value;
            if (ct === "application/json") uploadedMeta.push(JSON.parse(Buffer.from(buf).toString("utf8")));
            return { id: `maintx-${++seq}` };
          }),
      });
      assert.equal(res.uploadedNow, 1, "mainnet must re-upload instead of reusing devnet cache");
      assert.ok(attempts >= 3, "transient 429 must have been retried");

      assert.equal(uploadedMeta.length, 1);
      const updatedMeta = uploadedMeta[0];
      assert.match(updatedMeta.image, /^https:\/\/gateway\.irys\.xyz\/maintx-/);
      assert.equal(updatedMeta.properties.files.length, 2, "extra video file must be preserved");
      assert.equal(updatedMeta.properties.files[1].type, "video/mp4");
    } finally {
      cleanDir(dir);
    }
  });

  test("dryRun with key computes price without uploading and duplicate stems fail", async () => {
    const dir = mkBundleDir(false);
    try {
      let uploadCalled = false;
      const dry = await uploadBundle({
        bundleDir: dir,
        key: "fake-key",
        dryRun: true,
        createUploader: async () =>
          mockIrys(async () => {
            uploadCalled = true;
            return { id: "x" };
          }, 500_000),
      });
      assert.equal(dry.dryRun, true);
      assert.equal(uploadCalled, false);
      assert.equal(dry.priceSol, 0.0005);

      writeFileSync(join(dir, "01.jpg"), Buffer.from("fake"));
      writeFileSync(join(dir, "01.json"), JSON.stringify({ name: "Dup #1", image: "01.jpg" }));
      await assert.rejects(() => uploadBundle({ bundleDir: dir, dryRun: true }), /duplicate/i);
    } finally {
      cleanDir(dir);
    }
  });
});

describe("F0-11: onlyKeep fallback never includes redo-marked frames", () => {
  test("excludes redo frames when no keep marks exist", () => {
    const recipes = [1, 2, 3].map((edition) => ({ edition }));
    const images = new Set([1, 2, 3]);

    const mixed = selectBundleRecipes(recipes, { 2: "redo" }, true, images);
    assert.equal(mixed.error, null);
    assert.deepEqual(mixed.recipes.map((r) => r.edition), [1, 3]);

    const allRedo = selectBundleRecipes(recipes, { 1: "redo", 2: "redo", 3: "redo" }, true, images);
    assert.ok(allRedo.error, "all-redo set must fail under onlyKeep");
    assert.equal(allRedo.recipes.length, 0);
  });
});
