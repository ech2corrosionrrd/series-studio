/**
 * Regression suite for Wave F3 (P1):
 * F3-1: Security perimeter, decompression bombs, CSRF on /auth/*, admin gates, quotas, GDPR erase.
 * F3-2: USDC solpay pagination/tx/cooldown, Genesis holder Sybil mint-level guard, vision/triage refunds, AI adapters, economy.
 * F3-3: Backups, Caddy HTTPS redirect, Docker/Sharp check, CI workflow, test harness isolation.
 * F3-4: Documentation & locale accuracy.
 */
import { describe, test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createMockPng } from "../src/mock-image.mjs";
import { startStudio } from "./helpers/studio-server.mjs";

const dir = mkdtempSync(join(tmpdir(), "series-f3-"));
process.env.SERIES_DATA_DIR = dir;
process.env.AUTH_SESSION_SECRET = "f3-test-secret";

const { openDb, closeAll, tx } = await import("../src/platform/db.mjs");
const { NonceStore } = await import("../src/platform/session.mjs");
const { allowRequest, clientIp, resetRateLimits } = await import("../src/platform/ratelimit.mjs");
const { decodePngRgba } = await import("../src/dupes.mjs");
const { inspectBundleZip } = await import("../src/platform/partners.mjs");
const { publishCollection, deleteWalletCollections, loadCollection } = await import("../src/platform/site.mjs");
const solpay = await import("../src/platform/solpay.mjs");
const holders = await import("../src/platform/holders.mjs");
const billing = await import("../src/platform/billing.mjs");
const { apiUsdPerOp, estimatedApiCostUsd } = await import("../src/platform/margin.mjs");
const { ENGINES, withRetry } = await import("../src/engines.mjs");
const { testEngineConnection } = await import("../src/connectors.mjs");

after(() => {
  closeAll();
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

describe("F3-1: security perimeter, bombs, CSRF, admin gates, quotas & GDPR", () => {
  test("NonceStore evicts oldest entries at maxSize cap", () => {
    const store = new NonceStore(300, 3);
    store.issue("n1", "0x0000000000000000000000000000000000000001", "m1", 10);
    store.issue("n2", "0x0000000000000000000000000000000000000002", "m2", 11);
    store.issue("n3", "0x0000000000000000000000000000000000000003", "m3", 12);
    store.issue("n4", "0x0000000000000000000000000000000000000004", "m4", 13);
    assert.equal(store.data.size, 3);
    assert.equal(store.consume("n1", 14), null, "oldest nonce evicted");
    assert.ok(store.consume("n4", 14), "newest nonce kept");
  });

  test("clientIp ignores CF-Connecting-IP unless TRUST_CLOUDFLARE=1", () => {
    resetRateLimits();
    const saved = process.env.TRUST_CLOUDFLARE;
    try {
      delete process.env.TRUST_CLOUDFLARE;
      assert.equal(clientIp({ headers: { "cf-connecting-ip": "5.5.5.5" }, socket: { remoteAddress: "127.0.0.1" } }), "127.0.0.1");
      process.env.TRUST_CLOUDFLARE = "1";
      assert.equal(clientIp({ headers: { "cf-connecting-ip": "5.5.5.5" }, socket: { remoteAddress: "127.0.0.1" } }), "5.5.5.5");
    } finally {
      if (saved === undefined) delete process.env.TRUST_CLOUDFLARE;
      else process.env.TRUST_CLOUDFLARE = saved;
    }
    assert.equal(allowRequest("f3-key", 1, 60), true);
  });

  test("decodePngRgba rejects oversized dimensions (PNG bomb)", () => {
    const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdrData = Buffer.alloc(13);
    ihdrData.writeUInt32BE(20_000, 0);
    ihdrData.writeUInt32BE(20_000, 4);
    ihdrData[8] = 8; // bitDepth
    ihdrData[9] = 6; // RGBA
    const ihdr = Buffer.concat([Buffer.from([0, 0, 0, 13]), Buffer.from("IHDR"), ihdrData, Buffer.alloc(4)]);
    const idatPayload = deflateSync(Buffer.alloc(16));
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(idatPayload.length, 0);
    const idat = Buffer.concat([lenBuf, Buffer.from("IDAT"), idatPayload, Buffer.alloc(4)]);
    const iend = Buffer.concat([Buffer.alloc(4), Buffer.from("IEND"), Buffer.alloc(4)]);
    const fakeBomb = Buffer.concat([pngSig, ihdr, idat, iend]);
    assert.throws(() => decodePngRgba(fakeBomb), /png too large/);
  });

  test("publishCollection enforces per-wallet collection cap and deleteWalletCollections removes owner's pages", () => {
    const prevMax = process.env.PUBLIC_MAX_COLLECTIONS_PER_WALLET;
    process.env.PUBLIC_MAX_COLLECTIONS_PER_WALLET = "2";
    const owner = "0xaa00000000000000000000000000000000000001";
    const other = "0xbb00000000000000000000000000000000000002";
    const png = Buffer.from(createMockPng({ seed: 1, width: 16, height: 16 }));
    try {
      const s1 = publishCollection("Col One", [{ name: "1.png", bytes: png }], { wallet: owner });
      const s2 = publishCollection("Col Two", [{ name: "1.png", bytes: png }], { wallet: owner });
      const sOther = publishCollection("Other Col", [{ name: "1.png", bytes: png }], { wallet: other });
      assert.throws(
        () => publishCollection("Col Three", [{ name: "1.png", bytes: png }], { wallet: owner }),
        (e) => e.status === 413 && e.extra?.code === "publish_quota",
      );
      assert.equal(deleteWalletCollections(owner), 2);
      assert.equal(loadCollection(s1), null);
      assert.equal(loadCollection(s2), null);
      assert.ok(loadCollection(sOther), "other wallet's published collection untouched");
      deleteWalletCollections(other);
    } finally {
      if (prevMax === undefined) delete process.env.PUBLIC_MAX_COLLECTIONS_PER_WALLET;
      else process.env.PUBLIC_MAX_COLLECTIONS_PER_WALLET = prevMax;
    }
  });

  test("server enforces /auth CSRF, base upload magic bytes, admin gates, 1 MB body cap, and GDPR cookie clear", async () => {
    const s = await startStudio({ adminWallet: false });
    try {
      // Cross-origin POST to /auth/logout must be blocked with 403
      const csrfLogout = await s.call("POST", "/auth/logout", {
        auth: false,
        headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(csrfLogout.status, 403, csrfLogout.text);

      // Missing Content-Type on POST /auth/logout must be blocked with 403
      const noCtLogout = await s.call("POST", "/auth/logout", { auth: false });
      assert.equal(noCtLogout.status, 403, noCtLogout.text);

      await s.signIn();

      // Admin-only diagnostic routes refuse normal wallet with 403
      assert.equal((await s.call("GET", "/api/doctor")).status, 403);
      assert.equal((await s.call("POST", "/api/engines/test", { body: { engine: "mock" } })).status, 403);
      assert.equal((await s.call("GET", "/api/storage/status")).status, 403);

      // /api/base/upload rejects non-image payloads even with .png filename
      const badImg = await s.call("POST", "/api/base/upload", {
        body: { filename: "primary.png", role: "primary", data: Buffer.from("<html>not a png image at all</html>").toString("base64") },
      });
      assert.equal(badImg.status, 400, badImg.text);

      // /api/workspace rejects payloads > 1 MB with 413
      const hugeBody = JSON.stringify({ overview: { note: "x".repeat(1_100_000) } });
      const bigWs = await s.call("POST", "/api/workspace", { body: hugeBody });
      assert.equal(bigWs.status, 413, bigWs.text);

      // GDPR delete-data clears session cookie
      const del = await s.call("POST", "/api/account/delete-data", { body: { confirm: "DELETE" } });
      assert.equal(del.status, 200, del.text);
      const setCookie = String(del.headers["set-cookie"] || "");
      assert.match(setCookie, /w3ir_session=;\s*Max-Age=0/);
    } finally {
      await s.stop();
    }
  });
});

describe("F3-2: USDC solpay, holders Sybil guard, engines, billing & margin", () => {
  const RECIPIENT = "63u6SDZckvzcJhC4V5yJn6bZ15qx1iM8c6iB3Z9xD1tn";
  const ATA = "RecipientAtaF3Test11111111111111111111111111";
  const solEnv = { SOLANA_PAY_RECIPIENT: RECIPIENT, SOLANA_PAY_ORDER_DAYS: "7" };

  test("solpay paginates via before, settles 2 transfers in one tx with sol:sig:ixIdx, skips caching blockTime=0", async () => {
    const db = openDb();
    const w1 = "0xf300000000000000000000000000000000000001";
    const w2 = "0xf300000000000000000000000000000000000002";
    const o1 = solpay.createSolOrder(w1, "start", { db, env: solEnv });
    const o2 = solpay.createSolOrder(w2, "start", { db, env: solEnv });
    const t0 = Math.floor(Date.now() / 1000);

    // Build 40 dummy recent sigs on page 1 + batchSig on page 2 to verify pagination via `before`
    const page1 = Array.from({ length: 40 }, (_, i) => ({ signature: `filler-${i}`, err: { Custom: 1 }, blockTime: t0 + 100 - i }));
    const page2 = [
      { signature: "unindexedSig", err: null, blockTime: 0 },
      { signature: "batchSig", err: null, blockTime: t0 + 10 },
    ];
    let unindexedCalls = 0;
    const beforeSeen = [];
    const rpc = async (_url, method, params) => {
      if (method === "getTokenAccountsByOwner") return { result: { value: [{ pubkey: ATA }] } };
      if (method === "getSignaturesForAddress") {
        beforeSeen.push(params[1]?.before ?? null);
        return { result: params[1]?.before ? page2 : page1 };
      }
      if (method === "getTransaction") {
        if (params[0] === "unindexedSig") {
          unindexedCalls += 1;
          return { result: { blockTime: 0, meta: { err: null, innerInstructions: [] }, transaction: { message: { instructions: [] } } } };
        }
        if (params[0] === "batchSig") {
          return {
            result: {
              blockTime: t0 + 10,
              meta: { err: null, innerInstructions: [] },
              transaction: {
                message: {
                  instructions: [
                    { program: "spl-token", parsed: { type: "transferChecked", info: { source: "s1", destination: ATA, mint: solpay.USDC_MINT, tokenAmount: { amount: String(o1.amount_micro) } } } },
                    { program: "spl-token", parsed: { type: "transferChecked", info: { source: "s2", destination: ATA, mint: solpay.USDC_MINT, tokenAmount: { amount: String(o2.amount_micro) } } } },
                  ],
                },
              },
            },
          };
        }
      }
      throw new Error(`unexpected ${method}`);
    };

    const res = await solpay.checkSolOrders({ db, env: solEnv, fetchImpl: rpc });
    assert.deepEqual(beforeSeen, [null, "filler-39"], "paginated with before=<last sig>");
    assert.equal(res.credited.length, 2, "both transfers in one tx settled");
    assert.ok(db.prepare("SELECT 1 FROM payments WHERE tx_id = 'sol:batchSig:0'").get());
    assert.ok(db.prepare("SELECT 1 FROM payments WHERE tx_id = 'sol:batchSig:1'").get());

    // unindexedSig (blockTime === 0) must NOT be cached, so a second check re-fetches it
    const o3 = solpay.createSolOrder("0xf300000000000000000000000000000000000003", "start", { db, env: solEnv });
    assert.ok(o3.amount_micro !== o1.amount_micro && o3.amount_micro !== o2.amount_micro, "cooldown prevents reusing recently paid amount_micro");
    await solpay.checkSolOrders({ db, env: solEnv, fetchImpl: rpc });
    assert.equal(unindexedCalls, 2, "blockTime=0 tx was not cached");
  });

  test("holders.mjs blocks Sybil reuse of the same Genesis mint across two wallets", async () => {
    const db = openDb();
    const mintFile = join(dir, "genesis_mints.json");
    const mintAddr = "GenesisMint11111111111111111111111111111111";
    writeFileSync(mintFile, JSON.stringify({ mints: [mintAddr] }), "utf8");
    const prevFile = process.env.GENESIS_MINTS_FILE;
    process.env.GENESIS_MINTS_FILE = mintFile;
    const wA = "7EcDhSYGxXyscszYEp35KHN8vvw3svAuLKTzXwCFLtV";
    const wB = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
    const fakeRpc = async () => ({
      json: async () => ({
        result: {
          value: [{ account: { data: { parsed: { info: { mint: mintAddr, tokenAmount: { decimals: 0, amount: "1" } } } } } }],
        },
      }),
    });
    try {
      const first = await holders.claim(wA, { db, fetchImpl: fakeRpc });
      assert.equal(first.granted, true);
      assert.equal(first.count, 1);

      // Transfer same NFT to wallet B → eligibility and claim must both refuse
      const eligB = await holders.eligibility(wB, { db, fetchImpl: fakeRpc });
      assert.equal(eligB.claimable_credits, 0);
      assert.equal(eligB.already, true);
      const second = await holders.claim(wB, { db, fetchImpl: fakeRpc });
      assert.equal(second.granted, false);
      assert.equal(second.reason, "already");
    } finally {
      if (prevFile === undefined) delete process.env.GENESIS_MINTS_FILE;
      else process.env.GENESIS_MINTS_FILE = prevFile;
    }
  });

  test("billing.mjs sets welcomed: false when denied and default referral bonus is 25; margin excludes project & stage:*", async () => {
    const db = openDb();
    const denied = await billing.completeWalletSignIn("0xf300000000000000000000000000000000000099", {
      db,
      balanceCheck: async () => ({ ok: false, message: "empty" }),
    });
    assert.equal(denied.welcomed, false);
    assert.equal(denied.denied, true);
    assert.equal(denied.balance, 0);
    assert.equal(billing.referralBonusCredits(), 25);

    assert.equal(apiUsdPerOp("project", 30), 0);
    assert.equal(apiUsdPerOp("stage:archive", 2), 0);
    assert.equal(apiUsdPerOp("stage:compose", 1), 0);
    assert.equal(
      estimatedApiCostUsd([
        { engine: "project", count: 5, credits_spent: 150 },
        { engine: "stage:deploy_kit", count: 3, credits_spent: 6 },
      ]),
      0,
    );
  });

  test("pollinations does not leak Authorization header to third-party download URL & withRetry skips noRetry download failures", async () => {
    const seenAuth = [];
    let genCalls = 0;
    const mockFetch = async (url, init = {}) => {
      if (String(url).includes("gen.pollinations.ai")) {
        genCalls += 1;
        return {
          ok: true,
          headers: { get: () => "application/json" },
          json: async () => ({ data: [{ url: "https://cdn.thirdparty.example/out.png" }] }),
        };
      }
      seenAuth.push(init.headers?.Authorization || null);
      return { ok: false, status: 503, text: async () => "cdn hiccup" };
    };

    await assert.rejects(
      () => withRetry(
        () => ENGINES.pollinations.generate(
          { prompt: "test", image: Buffer.from(createMockPng({ seed: 1, width: 16, height: 16 })), mime: "image/png", seed: 1, strength: 0.5 },
          { fetch: mockFetch, env: { POLLINATIONS_API_KEY: "secret-key" } },
        ),
        { tries: 3 },
      ),
      /Pollinations download/,
    );
    assert.equal(genCalls, 1, "outer withRetry did NOT re-trigger paid generation on download failure");
    assert.ok(seenAuth.every((h) => h === null), "Authorization header was NOT leaked to third-party CDN");
  });

  test("testEngineConnection treats fal 401/403 as offline and supports runware & pollinations", async () => {
    const r401 = await testEngineConnection("fal", { FAL_KEY: "bad" }, async () => ({ status: 401 }));
    assert.equal(r401.online, false);
    const r403 = await testEngineConnection("fal", { FAL_KEY: "bad" }, async () => ({ status: 403 }));
    assert.equal(r403.online, false);
    const rw = await testEngineConnection("runware", { RUNWARE_API_KEY: "rw-ok" }, async () => ({ ok: true, status: 200 }));
    assert.equal(rw.online, true);
    const pol = await testEngineConnection("pollinations", { POLLINATIONS_API_KEY: "p-ok" }, async () => ({ ok: true, status: 200 }));
    assert.equal(pol.online, true);
  });

  test("nested tx(db, fn) uses SAVEPOINT cleanly", () => {
    const db = openDb();
    const out = tx(db, () => tx(db, () => 42));
    assert.equal(out, 42);
  });
});

describe("F3-3 & F3-4: DevOps scripts, CI workflow, and docs/locale accuracy", () => {
  test("backup.sh, Caddyfile.staging, phase3.sh, docker-compose.yml, Dockerfile and CI workflow match F3-3", () => {
    const backup = readFileSync("deploy/series-lab/backup.sh", "utf8");
    assert.match(backup, /find "\$DEST\/hourly" -mindepth 1 -maxdepth 1 -type d/);
    assert.match(backup, /-iter 200000/);
    assert.match(backup, /--exclude='\*\/trash'/);

    const caddy = readFileSync("deploy/series-lab/Caddyfile.staging", "utf8");
    assert.match(caddy, /http:\/\/lab\.w3ir\.io[\s\S]*redir https:\/\/lab\.w3ir\.io\{uri\} 301/);

    const phase3 = readFileSync("deploy/series-lab/phase3.sh", "utf8");
    assert.match(phase3, /http:\/\/\$SERVICE_HOST[\s\S]*redir https:\/\/\$SERVICE_HOST\{uri\} 301/);

    const compose = readFileSync("deploy/series-lab/docker-compose.yml", "utf8");
    assert.match(compose, /container_name:\s*serieslab\b/);

    const dockerfile = readFileSync("Dockerfile", "utf8");
    assert.match(dockerfile, /import\('sharp'\)/);
    assert.ok(dockerfile.indexOf("RUN npm ci") < dockerfile.indexOf("COPY REVISION*"), "COPY REVISION* is after npm ci");

    const ci = readFileSync(".github/workflows/ci.yml", "utf8");
    assert.match(ci, /npm run ci/);
  });

  test("F3-4 index.html pilot default, uk.js grammar, and RELEASE.md Core order", () => {
    const html = readFileSync("server/ui/index.html", "utf8");
    assert.match(html, /id="g-pilot"[^>]*value="5"/);
    const uk = readFileSync("server/ui/locales/uk.js", "utf8");
    assert.match(uk, /"api\.addrMismatch": "Адреса не збігається з одноразовим кодом\."/);
    const rel = readFileSync("docs/RELEASE.md", "utf8");
    assert.match(rel, /series hidden → series guards → deploy/);
  });
});
