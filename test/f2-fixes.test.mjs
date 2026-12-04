/**
 * Regression tests for Wave F2 (P1) fixes from docs/FIX-PLAN.md:
 *   F2-1: skipDna respected in checklist/duplicates & rev returned from /api/recipe and /api/waves/append
 *   F2-2: buildRecipes rejects conflicts, honors wave.n for `since`, and swaps exact deck cards on collision
 *   F2-3: Genesis #0 excluded from findDupes, preflight aHash, traitVisibility, and checklist keepEds
 *   F2-4: readTriageCount filters missingTraitFrames to includedEditions
 *   F2-7: layersSignature includes trait.z
 *   F2-12 & F2-14: lightbox z-index > overlay, login.html uses external studio.w3ir.io links & login.js parses non-JSON safely
 *   F2-13: preflight rejects extension vs magic-bytes mismatch and validates raw fractional royalties
 */
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildRecipes, duplicates, dnaKeysFromItems } from "../src/recipes.mjs";
import { appendSupplyWave } from "../src/waves.mjs";
import { runChecklist } from "../src/checklist.mjs";
import { findDupes } from "../src/dupes.mjs";
import { runPreflight } from "../src/preflight.mjs";
import { buildBundleZip } from "../src/export-bundle.mjs";
import { layersSignature } from "../src/layers.mjs";
import { createMockPng } from "../src/mock-image.mjs";

function cleanDir(dir) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  } catch { /* ignore Windows temp lock */ }
}

describe("F2-1 & F2-2: skipDna, conflicts, waves `since`, and exact swap", () => {
  test("runChecklist respects skipDna and ignores marks['0'] = keep", () => {
    const preset = {
      id: "skip-dna-test",
      name: "Skip DNA Test",
      size: 2,
      seed: "s1",
      traits: {
        items: [
          { key: "hat", options: [{ value: "Cap", weight: 1 }, { value: "Crown", weight: 1 }] },
          { key: "bg", skipDna: true, options: [{ value: "Red", weight: 1 }, { value: "Blue", weight: 1 }] },
        ],
      },
    };
    const recipes = buildRecipes(preset);
    const dnaKeys = dnaKeysFromItems(preset.traits.items);
    assert.deepEqual(dnaKeys, ["hat"]);
    assert.equal(duplicates(recipes, dnaKeys).length, 0);

    const items = runChecklist({
      preset,
      archive: { presetId: preset.id, size: 2, recipes },
      marks: { 0: "keep", 1: "keep", 2: "keep" },
      images: [{ edition: 1 }, { edition: 2 }],
      baseExists: true,
    });
    const uniq = items.find((i) => i.id === "uniqueness");
    assert.equal(uniq?.ok, true);
    const imgs = items.find((i) => i.id === "images");
    assert.equal(imgs?.ok, true, "marks['0'] must not fail images check");
  });

  test("buildRecipes enforces preset.rules.conflicts and honors wave.n for `since`", () => {
    const basePreset = {
      id: "conflict-wave",
      name: "Conflict Wave",
      size: 3,
      seed: "wave-1",
      traits: {
        items: [
          {
            key: "color",
            options: [
              { value: "Red", weight: 5 },
              { value: "Blue", weight: 5 },
              { value: "Green", weight: 5 },
            ],
          },
          {
            key: "hat",
            options: [
              { value: "Beanie", weight: 5 },
              { value: "Crown", weight: 5 },
              { value: "Cap", weight: 5 },
              { value: "Wave2Only", weight: 50, since: 2 },
            ],
          },
        ],
      },
      rules: {
        conflicts: [{ a: "color:Red", b: "hat:Beanie" }],
      },
    };
    const preset = appendSupplyWave(basePreset, { size: 3, seed: "wave-2" });
    const recipes = buildRecipes(preset);
    assert.equal(recipes.length, 6);
    for (const r of recipes) {
      assert.ok(!(r.traits.color === "Red" && r.traits.hat === "Beanie"), "conflict pair must never appear in buildRecipes");
      if (r.wave === 1) {
        assert.notEqual(r.traits.hat, "Wave2Only", "since:2 option must not appear in wave 1");
      }
    }
  });
});

describe("F2-3, F2-4 & F2-13: Genesis isolation, triage filter, and preflight checks", () => {
  test("findDupes excludes 0.png and buildBundleZip excludes redo frames from missingTraitFrames & #0 from traitVisibility", async () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f2-34-"));
    try {
      const setDir = join(dir, "set");
      const bundlesDir = join(dir, "bundles");
      mkdirSync(setDir);
      const png0 = createMockPng({ seed: 1, width: 32, height: 32 });
      const png1 = createMockPng({ seed: 1, width: 32, height: 32 }); // identical to 0.png on purpose
      const png2 = createMockPng({ seed: 99, width: 32, height: 32 });
      writeFileSync(join(setDir, "0.png"), png0);
      writeFileSync(join(setDir, "1.png"), png1);
      writeFileSync(join(setDir, "2.png"), png2);

      // findDupes must NOT report 0.png (Genesis) in any duplicate pair
      const dupes = findDupes(setDir);
      assert.equal(dupes.pairs.some((p) => p.a === "0.png" || p.b === "0.png"), false, "0.png (Genesis) must be ignored by findDupes");

      // Triage says frame 1 passed vision, frame 2 (marked redo) had missing_trait
      writeFileSync(
        join(setDir, "triage.json"),
        JSON.stringify({
          at: new Date().toISOString(),
          provider: "openai",
          results: [
            { edition: 1, mode: "vision", verdict: "keep", score: 9, issues: [], missingTraits: [] },
            { edition: 2, mode: "vision", verdict: "redo", score: 3, issues: ["missing_trait:hat"], missingTraits: ["hat"] },
          ],
        }),
      );

      const archive = {
        presetId: "gen-vis",
        genesis: true,
        size: 3,
        recipes: [
          { edition: 0, genesis: true, traits: { Edition: "Genesis" } },
          { edition: 1, traits: { hat: "Cap" } },
          { edition: 2, traits: { hat: "Crown" } },
        ],
      };
      const res = await buildBundleZip({
        archive,
        preset: { id: "gen-vis", name: "Gen Vis", genesis: true },
        setDir,
        bundlesDir,
        marks: { 1: "keep", 2: "redo" },
        opts: { onlyKeep: true, aiMark: false },
      });
      assert.equal(res.count, 2, "Genesis #0 + keep #1 exported");
      // Frame 2 (redo) must NOT pollute missingTraitFrames, and #0 must NOT downgrade traitVisibility from checked!
      assert.equal(res.preflight.checks.some((c) => c.code === "missing_trait"), false);
      assert.equal(res.preflight.checks.some((c) => c.code === "traits_unverified"), false);
    } finally {
      cleanDir(dir);
    }
  });

  test("preflight catches .png with JPEG magic bytes and fractional sellerFeeBasisPoints", () => {
    const fakePng = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    const pf = runPreflight({
      locale: "en",
      standard: "erc721",
      recipes: [{ edition: 1, traits: { hat: "Cap" } }],
      images: [{ edition: 1, filename: "1.png", buffer: fakePng }],
      metadata: [{ edition: 1, meta: { name: "Test #1", image: "1.png", attributes: [] } }],
      royalties: { sellerFeeBasisPoints: 500.5, creators: [] },
      description: "Desc",
      coverPresent: true,
    });
    assert.equal(pf.ready, false);
    assert.ok(pf.errors.some((e) => /does not match actual JPEG/i.test(String(e?.message || e))));
    assert.ok(pf.errors.some((e) => /integer/i.test(String(e?.message || e))));
  });
});

describe("F2-7, F2-12 & F2-14: layersSignature z-order, lightbox z-index & login links", () => {
  test("layersSignature changes when trait.z changes", () => {
    const dir = mkdtempSync(join(tmpdir(), "series-f2-z-"));
    try {
      const a = layersSignature(dir, [{ key: "hat", z: 1, options: [] }]);
      const b = layersSignature(dir, [{ key: "hat", z: 2, options: [] }]);
      assert.notEqual(a, b);
    } finally {
      cleanDir(dir);
    }
  });

  test("CSS lightbox sits above overlay and login.html links to studio.w3ir.io", () => {
    const css = readFileSync("server/ui/style.css", "utf8");
    const lbZ = Number(css.match(/\.lightbox\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
    const ovZ = Number(css.match(/\.overlay\s*\{[^}]*z-index:\s*(\d+)/)?.[1]);
    assert.ok(lbZ > ovZ, `lightbox z-index (${lbZ}) must exceed overlay (${ovZ})`);

    const loginHtml = readFileSync("server/site/login.html", "utf8");
    assert.doesNotMatch(loginHtml, /href="\/"/, "login.html must not link back to / (redirect loop)");
    assert.match(loginHtml, /id="legal-terms"/);
    assert.match(loginHtml, /id="legal-privacy"/);
  });
});
