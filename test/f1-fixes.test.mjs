/**
 * Regression tests for Wave F1 (P1) fixes from docs/FIX-PLAN.md:
 *   F1-1: deploy-kit embeds archive.json; release-init preserves Genesis N+1 without presets/
 *   F1-2: series hidden keeps custom hidden.json unless --force; uploadBundle includeHidden; direct reveal in validateRelease
 *   F1-3: series guards accepts allowlist.json; verifyRelease checks Core allowlist group guards & v3 allowlist
 *   F1-5: sendInstructions prepends ComputeBudget priority fee
 *   F1-6: export-bundle uses includedEditions.length in configs & profile-accurate release-guide; ordinalsbot release-config
 *   F1-7: non-PNG image extensions in export-bundle metadata/manifest & zeroIndexed creation/<displayEd>.json
 *   F1-8: doctor handles string errors & invalid base image; CLI triage isolates provider keys & writes triage.json
 *   F1-9: CLI parseOpts rejects unknown/missing/NaN flags; engines marks mock READY; notify --message
 *   F1-10: dataset resolves lineWho & replaces {who}; png-fit fit:"cover" center-crops without stretching
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import JSZip from "jszip";
import { ComputeBudgetProgram, Keypair } from "@solana/web3.js";

import { buildDeployKit } from "../src/deploy-kit.mjs";
import { uploadBundle } from "../src/arweave-upload.mjs";
import { revealItemsFromCache } from "../src/reveal.mjs";
import { validateRelease, releaseFromArchive } from "../src/release-config.mjs";
import { sendInstructions, planCoreMint } from "../src/core-flow.mjs";
import { buildBundleZip } from "../src/export-bundle.mjs";
import { buildReleaseGuide } from "../src/deploy.mjs";
import { buildDatasetCaptions } from "../src/dataset.mjs";
import { encodeRgbaPng, resizePng } from "../src/png-fit.mjs";
import { decodePngRgba } from "../src/dupes.mjs";
import { runDoctorDiagnostics, formatDoctorReport } from "../src/doctor.mjs";
import { createMockPng } from "../src/mock-image.mjs";

const CLI = resolve("bin/series.mjs");
const CREATOR = "So11111111111111111111111111111111111111112";
const WALLET_A = Keypair.generate().publicKey.toBase58();
const WALLET_B = Keypair.generate().publicKey.toBase58();

function cleanDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch { /* ignore Windows temp lock */ }
}

function runCli(args, { cwd = process.cwd(), env = {} } = {}) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
}

describe("F1-1: Deploy Kit embeds archive.json and release-init preserves Genesis N+1", () => {
  test("unpacked deploy kit works with series release-init without presets/ and keeps Genesis size", () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f1-1-"));
    try {
      const png = createMockPng({ width: 16, height: 16 });
      const archive = {
        presetId: "gen-kit",
        presetName: "Gen Kit",
        size: 3,
        genesis: true,
        recipes: [
          { edition: 0, genesis: true, traits: { Edition: "Genesis" } },
          { edition: 1, traits: { hat: "Cap" } },
          { edition: 2, traits: { hat: "Crown" } },
        ],
      };
      const items = archive.recipes.map((recipe) => ({ edition: recipe.edition, recipe, buffer: png, ext: "png" }));
      const kit = buildDeployKit({
        archive,
        preset: { id: "gen-kit", name: "Gen Kit", symbol: "GNK", genesis: true },
        items,
        opts: { chain: "solana", symbol: "GNK", allowlist: `${WALLET_A}\n${WALLET_B}` },
        env: {},
      });
      assert.ok(kit.files["archive.json"], "archive.json must be embedded in deploy kit");
      for (const [rel, content] of Object.entries(kit.files)) {
        const abs = join(dir, rel);
        mkdirSync(resolve(abs, ".."), { recursive: true });
        writeFileSync(abs, content);
      }

      // Run release-init with no preset directory present, using the preset filename from UI
      const r = runCli(["release-init", "gen-kit.json", "-o", "release.json", "--creator", CREATOR, "--price", "0.2"], { cwd: dir });
      assert.equal(r.status, 0, r.stderr);
      const rel = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"));
      assert.equal(rel.size, 3, "Genesis supply N+1 must be preserved");
      assert.equal(rel.symbol, "GNK");

      // F1-3: series guards --allowlist allowlist.json (the JSON emitted by deploy-kit) must succeed!
      const g = runCli(["guards", "release.json", "--allowlist", "allowlist.json", "-o", "guard-config.json"], { cwd: dir });
      assert.equal(g.status, 0, g.stderr);
      const gc = JSON.parse(readFileSync(join(dir, "guard-config.json"), "utf8"));
      assert.equal(gc.groups?.[0]?.label, "wl");
      assert.ok(gc.groups?.[0]?.guards?.allowList?.merkleRoot);
    } finally {
      cleanDir(dir);
    }
  });
});

describe("F1-2: Hidden reveal non-clobber, includeHidden upload, direct reveal config", () => {
  test("uploadBundle with includeHidden uploads hidden.png+hidden.json, returns hiddenUri, and revealItemsFromCache ignores hidden", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f1-2-"));
    try {
      const assets = join(dir, "assets");
      mkdirSync(assets);
      const png = createMockPng({ width: 16, height: 16 });
      writeFileSync(join(assets, "0.png"), png);
      writeFileSync(join(assets, "0.json"), JSON.stringify({ name: "Item #0", image: "0.png" }));
      writeFileSync(join(dir, "hidden.png"), png);
      writeFileSync(join(dir, "hidden.json"), JSON.stringify({ name: "Custom Mystery #", description: "My custom copy", image: "hidden.png" }));

      let seq = 0;
      const res = await uploadBundle({
        bundleDir: dir,
        key: "fake-key",
        network: "devnet",
        includeHidden: true,
        retryDelayMs: 1,
        createUploader: async () => ({
          utils: { fromAtomic: (n) => Number(n) / 1e9, toAtomic: (s) => Math.ceil(s * 1e9) },
          getPrice: async () => 1000,
          getLoadedBalance: async () => 1e9,
          fund: async () => {},
          upload: async () => ({ id: `htx-${++seq}` }),
        }),
      });
      assert.match(res.hiddenUri || "", /^https:\/\/devnet\.irys\.xyz\/htx-/);
      const cache = JSON.parse(readFileSync(join(dir, "cache.json"), "utf8"));
      assert.equal(cache.items.hidden.metadata_link, res.hiddenUri);

      const revealItems = revealItemsFromCache(cache);
      assert.equal(revealItems.length, 1);
      assert.equal(revealItems[0].name, "Item #0");

      // series hidden must NOT overwrite custom hidden.json unless --force
      const h1 = runCli(["hidden", dir, "--uri", res.hiddenUri]);
      assert.equal(h1.status, 0, h1.stderr);
      const kept = JSON.parse(readFileSync(join(dir, "hidden.json"), "utf8"));
      assert.equal(kept.description, "My custom copy", "custom hidden.json must not be clobbered");

      // Direct hidden-settings.json object must be accepted by validateRelease without needing enabled:true
      const hs = JSON.parse(readFileSync(join(dir, "hidden-settings.json"), "utf8"));
      const rel = {
        ...releaseFromArchive({ size: 1 }, { name: "H", symbol: "H" }, { creator: CREATOR, price: 0.1 }),
        reveal: hs,
      };
      assert.deepEqual(validateRelease(rel).errors, []);
    } finally {
      cleanDir(dir);
    }
  });
});

describe("F1-5: Priority fee instruction on sendInstructions", () => {
  test("prepends ComputeBudgetProgram.setComputeUnitPrice when priorityFeeMicroLamports > 0", async () => {
    const minter = Keypair.generate();
    const asset = Keypair.generate();
    const rel = {
      ...releaseFromArchive({ size: 5 }, { name: "P", symbol: "P" }, { creator: CREATOR, price: 0.1 }),
      deployed: {
        candyMachine: Keypair.generate().publicKey.toBase58(),
        candyGuard: Keypair.generate().publicKey.toBase58(),
        collection: Keypair.generate().publicKey.toBase58(),
      },
    };
    const plan = planCoreMint({ release: rel, minter: minter.publicKey.toBase58(), asset: asset.publicKey.toBase58(), index: 0 });
    let capturedTx = null;
    await sendInstructions({
      instructions: plan.instructions,
      signers: [minter, asset],
      rpcUrl: "https://api.devnet.solana.com",
      priorityFeeMicroLamports: 25_000,
      sendImpl: async ({ transaction }) => {
        capturedTx = transaction;
        return "sig-test";
      },
    });
    assert.ok(capturedTx);
    assert.equal(capturedTx.instructions[0].programId.toBase58(), ComputeBudgetProgram.programId.toBase58());
    assert.equal(capturedTx.instructions.length, plan.instructions.length + 1);
  });
});

describe("F1-6 & F1-7: Export bundle effective supply, real extensions, zeroIndexed creation files & release-guide", () => {
  test("configs use includedEditions.length, JPG keeps .jpg in metadata/manifest, creation uses displayEd, and Ordinals guide omits EVM/Solana configs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f1-67-"));
    try {
      const setDir = join(dir, "set");
      const bundlesDir = join(dir, "bundles");
      mkdirSync(setDir);
      // Fake JPEG bytes (SOI + APP0 + EOI)
      const jpgBuf = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
      writeFileSync(join(setDir, "1.jpg"), jpgBuf);
      writeFileSync(join(setDir, "2.png"), createMockPng({ width: 16, height: 16 }));

      const archive = {
        presetId: "subset",
        size: 10,
        recipes: [
          { edition: 1, traits: { hat: "Cap" } },
          { edition: 2, traits: { hat: "Crown" } },
          { edition: 3, traits: { hat: "Beanie" } },
        ],
      };
      const res = await buildBundleZip({
        archive,
        preset: { id: "subset", name: "Subset" },
        setDir,
        bundlesDir,
        marks: { 1: "keep" },
        opts: { profile: "magiceden", zeroIndexed: true, onlyKeep: true, aiMark: false },
      });
      assert.equal(res.count, 1);

      const zip = await JSZip.loadAsync(readFileSync(join(bundlesDir, res.file)));
      const cmCfg = JSON.parse(await zip.file("cm-config.json").async("string"));
      assert.equal(cmCfg.itemsAvailable, 1, "cm-config.json must reflect included count, not archive.size=10");

      const meta0 = JSON.parse(await zip.file("metadata/0.json").async("string"));
      assert.equal(meta0.image, "0.jpg");
      assert.equal(meta0.properties.files[0].type, "image/jpeg");

      const manifest = await zip.file("manifest.csv").async("string");
      assert.match(manifest, /0\.jpg/);

      assert.ok(zip.file("creation/0.json"), "creation/ must follow displayEd (0.json under zeroIndexed)");
      assert.equal(zip.file("creation/1.json"), null);

      const ordGuide = buildReleaseGuide("en", { size: 1 }, { profile: "ordinalsbot" });
      assert.doesNotMatch(ordGuide, /cm-config\.json/);
      assert.doesNotMatch(ordGuide, /thirdweb\.json/);
    } finally {
      cleanDir(dir);
    }
  });
});

describe("F1-8 & F1-9: Doctor safety, triage provider isolation, and strict CLI parseOpts", () => {
  test("runDoctorDiagnostics handles invalid preset & corrupt base image cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f1-8-"));
    try {
      mkdirSync(join(dir, "presets"), { recursive: true });
      mkdirSync(join(dir, "input"), { recursive: true });
      writeFileSync(join(dir, "presets", "broken.json"), JSON.stringify({ id: "bad id!" }));
      writeFileSync(join(dir, "input", "primary.png"), Buffer.from("not-an-image"));

      const report = await runDoctorDiagnostics({ rootDir: dir, env: {} });
      assert.equal(report.ok, false);
      assert.equal(report.presets.errors.length, 1);
      assert.equal(report.baseImage.valid, false);
      const formatted = formatDoctorReport(report);
      assert.match(formatted, /Base Image: ✗ INVALID/);
    } finally {
      cleanDir(dir);
    }
  });

  test("parseOpts rejects unknown flags, swallowed flags, and non-numeric --max-price; engines marks mock READY", () => {
    const unknown = runCli(["build", "presets/demo.json", "--bogus-flag"]);
    assert.notEqual(unknown.status, 0);
    assert.match(unknown.stderr, /Unknown option: --bogus-flag/);

    const swallowed = runCli(["render", "presets/demo.json", "-e", "--dry-run"]);
    assert.notEqual(swallowed.status, 0);
    assert.match(swallowed.stderr, /Missing value for -e/);

    const badPrice = runCli(["upload", ".", "--max-price", "abc"]);
    assert.notEqual(badPrice.status, 0);
    assert.match(badPrice.stderr, /Invalid numeric value for --max-price/);

    const eng = runCli(["engines"]);
    assert.equal(eng.status, 0);
    const editSection = eng.stdout.split("Text-to-Image")[0];
    assert.match(editSection, /mock\s+\|\s+\$0\s+\|\s+✓ READY/);

    // Triage with --provider openai and only ANTHROPIC_API_KEY must fail instead of sending Anthropic key to OpenAI
    const setDir = mkdtempSync(join(tmpdir(), "series-f1-triage-"));
    try {
      writeFileSync(join(setDir, "1.png"), createMockPng({ width: 16, height: 16 }));
      const triErr = runCli(["triage", setDir, "--provider", "openai"], {
        env: { OPENAI_API_KEY: "", ANTHROPIC_API_KEY: "sk-ant-fake" },
      });
      assert.notEqual(triErr.status, 0);
      assert.match(triErr.stderr, /OPENAI_API_KEY/);

      // Heuristic triage writes triage.json
      const triOk = runCli(["triage", setDir, "--provider", "heuristic"]);
      assert.equal(triOk.status, 0, triOk.stderr);
      assert.ok(existsSync(join(setDir, "triage.json")));
      const saved = JSON.parse(readFileSync(join(setDir, "triage.json"), "utf8"));
      assert.equal(saved.results.length, 1);
    } finally {
      cleanDir(setDir);
    }
  });
});

describe("F1-10: Dataset lineWho substitution & aspect-preserving cover crop", () => {
  test("buildDatasetCaptions resolves lineWho from preset.lines and replaces {who}", () => {
    const preset = {
      lines: [{ id: "mage", who: "hooded cyber mage" }],
      promptTemplate: {
        keep: ["portrait of {who}", "neon lighting"],
        suffix: "highly detailed {who}",
      },
    };
    const recipes = [{ edition: 1, line: "mage", traits: { hat: "Crown" } }];
    const [cap] = buildDatasetCaptions(recipes, preset, {
      triggerWord: "ohwx",
      includeKeep: true,
      includeSuffix: true,
    });
    assert.ok(!cap.caption.includes("{who}"), `raw {who} leaked: ${cap.caption}`);
    assert.match(cap.caption, /hooded cyber mage/);
  });

  test("resizePng with fit:'cover' center-crops instead of squishing", () => {
    // 10x10 square: top 3 rows red, middle 4 rows green, bottom 3 rows blue.
    // Cropping to 10x4 banner with fit:'cover' must keep ONLY the green middle strip!
    const w = 10;
    const h = 10;
    const rgba = Buffer.alloc(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        if (y < 3) { rgba[i] = 255; rgba[i + 1] = 0; rgba[i + 2] = 0; }
        else if (y < 7) { rgba[i] = 0; rgba[i + 1] = 255; rgba[i + 2] = 0; }
        else { rgba[i] = 0; rgba[i + 1] = 0; rgba[i + 2] = 255; }
        rgba[i + 3] = 255;
      }
    }
    const src = encodeRgbaPng(w, h, rgba);
    const out = resizePng(src, 10, 4, { fit: "cover" });
    assert.equal(out.ok, true);
    const dec = decodePngRgba(out.buffer);
    assert.equal(dec.width, 10);
    assert.equal(dec.height, 4);
    // Top row of cropped banner should be green (middle of source), NOT red (top of source)
    assert.equal(dec.rgba[0], 0);
    assert.equal(dec.rgba[1], 255);
    assert.equal(dec.rgba[2], 0);
  });
});
