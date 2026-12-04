/**
 * URI prefixes and Arweave (Irys) upload for Series Lab.
 * `calculateDeterministicCid` is a local CIDv0 stand-in for tests and dry-run;
 * it is not an Arweave manifest id.
 */

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * Base58 alphabet (Bitcoin standard).
 */
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

function encodeBase58(buffer) {
  const digits = [0];
  for (let i = 0; i < buffer.length; i++) {
    for (let j = 0; j < digits.length; j++) digits[j] <<= 8;
    digits[0] += buffer[i];
    let carry = 0;
    for (let j = 0; j < digits.length; ++j) {
      digits[j] += carry;
      carry = (digits[j] / 58) | 0;
      digits[j] %= 58;
    }
    while (carry) {
      digits.push(carry % 58);
      carry = (carry / 58) | 0;
    }
  }
  for (let i = 0; i < buffer.length && buffer[i] === 0; i++) digits.push(0);
  return digits.reverse().map((digit) => BASE58_ALPHABET[digit]).join("");
}

/**
 * Deterministic calculation of simulated IPFS CIDv0 (Qm...) using SHA-256 multihash.
 * @param {Buffer|string} input
 * @returns {string}
 */
export function calculateDeterministicCid(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(String(input || ""), "utf8");
  const sha256 = createHash("sha256").update(buf).digest();
  // IPFS Multihash header: 0x12 (sha2-256) + 0x20 (32 bytes length)
  const multihash = Buffer.concat([Buffer.from([0x12, 0x20]), sha256]);
  return encodeBase58(multihash);
}

/**
 * Format image URI given an edition, an optional prefix, and an extension.
 * @param {number|string} edition
 * @param {string} [prefix] - e.g. "ipfs://QmX...", "ar://tx...", "https://..."
 * @param {string} [ext='.png']
 * @returns {string}
 */
export function buildImageUri(edition, prefix = "", ext = ".png") {
  const ed = String(edition);
  const extension = ext.startsWith(".") ? ext : `.${ext}`;
  const filename = `${ed}${extension}`;

  if (!prefix || !String(prefix).trim()) {
    return filename;
  }

  const rawPrefix = String(prefix).trim();

  // If prefix contains explicit {edition} or {filename} placeholder
  if (rawPrefix.includes("{filename}")) {
    return rawPrefix.replace(/\{filename\}/g, filename);
  }
  if (rawPrefix.includes("{edition}")) {
    return rawPrefix.replace(/\{edition\}/g, ed);
  }

  // Ensure trailing slash if it doesn't end with one or a query/param separator
  const cleanPrefix = rawPrefix.endsWith("/") || rawPrefix.endsWith("=") || rawPrefix.endsWith("?")
    ? rawPrefix
    : `${rawPrefix}/`;

  return `${cleanPrefix}${filename}`;
}

/**
 * Check Arweave / Irys credentials availability.
 * @param {object} [env=process.env]
 * @returns {{ irys: { present: boolean } }}
 */
export function checkStorageStatus(env = process.env) {
  return { irys: { present: Boolean(env.IRYS_PRIVATE_KEY && String(env.IRYS_PRIVATE_KEY).trim()) } };
}

/** Image files of a set directory in numeric edition order. */
export function listSetImages(dir) {
  return readdirSync(dir)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort((a, b) => {
      const na = Number(a.match(/^(\d+)/)?.[1] || 0);
      const nb = Number(b.match(/^(\d+)/)?.[1] || 0);
      return na - nb || a.localeCompare(b);
    });
}

/**
 * Irys networks. Mainnet is the default and the only one the server button uses. Devnet is for rehearsals of the release
 * path with free test SOL: uploads are paid in devnet SOL and kept only for a limited time (not permanent storage).
 */
export const IRYS_NETWORKS = Object.freeze({
  mainnet: { gateway: "https://gateway.irys.xyz", rpc: "https://api.mainnet-beta.solana.com" },
  devnet: { gateway: "https://devnet.irys.xyz", rpc: "https://api.devnet.solana.com" },
});

/** "devnet" | "mainnet" (empty = mainnet); anything else is an error, so a typo never reaches mainnet by accident. */
export function irysNetwork(value) {
  const v = String(value ?? "").trim().toLowerCase();
  if (!v) return "mainnet";
  if (!(v in IRYS_NETWORKS)) throw new Error(`unknown Irys network "${value}": use mainnet or devnet`);
  return v;
}

/** An RPC address that points at the other cluster than the network says is a mistake worth stopping on. */
export function assertRpcMatchesNetwork(rpcUrl, network) {
  const url = String(rpcUrl || "").toLowerCase();
  if (network === "devnet" && url && !/devnet/.test(url) && /mainnet/.test(url)) {
    throw new Error(`--devnet needs a devnet RPC, got ${rpcUrl}`);
  }
  if (network === "mainnet" && /devnet|testnet/.test(url)) {
    throw new Error(`a devnet RPC (${rpcUrl}) needs --devnet; refusing to upload to mainnet with it`);
  }
}

export async function createIrysUploader(privateKey, rpcUrl, network = "mainnet") {
  let Uploader;
  let Solana;
  try {
    ({ Uploader } = await import("@irys/upload"));
    ({ Solana } = await import("@irys/upload-solana"));
  } catch {
    throw new Error("Arweave upload needs optional packages: npm i @irys/upload @irys/upload-solana");
  }
  const builder = Uploader(Solana).withWallet(privateKey).withRpc(rpcUrl);
  return network === "devnet" ? builder.devnet() : builder.mainnet();
}

let irysFundChain = Promise.resolve();

function withIrysFundLock(fn) {
  const next = irysFundChain.then(fn, fn);
  irysFundChain = next.catch(() => {});
  return next;
}

export function parseMaxPriceSol(raw, fallback = 0.05) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`invalid IRYS_MAX_PRICE_SOL "${raw}": must be a positive number`);
  }
  return n;
}

/**
 * Price the upload, enforce the limit, and top the Irys balance up when short.
 * Shared by `uploadToIrys` (server button) and `uploadBundle` (CLI).
 * Serialized by an in-process mutex so concurrent uploads never double-fund.
 * @returns {Promise<number>} estimated price in SOL
 */
export async function ensureIrysFunds(irys, bytes, { fund = true, maxPriceSol, log = () => {} } = {}) {
  if (maxPriceSol !== undefined && (!Number.isFinite(maxPriceSol) || maxPriceSol <= 0)) {
    throw new Error(`invalid maxPriceSol "${maxPriceSol}": must be a positive number`);
  }
  return withIrysFundLock(async () => {
    await irys.ready?.();
    const price = Number(irys.utils.fromAtomic(await irys.getPrice(bytes)));
    log(`estimated cost: ${price.toFixed(6)} SOL`);
    if (maxPriceSol !== undefined && price > maxPriceSol) {
      throw new Error(`estimated cost ${price.toFixed(6)} SOL is above the limit ${maxPriceSol} SOL; nothing was uploaded`);
    }
    const balance = Number(irys.utils.fromAtomic(await irys.getLoadedBalance()));
    if (balance < price) {
      if (!fund) throw new Error(`Irys balance ${balance.toFixed(6)} SOL is below the estimate ${price.toFixed(6)} SOL`);
      const topUp = (price - balance) * 1.05;
      log(`funding Irys with ${topUp.toFixed(6)} SOL`);
      // Irys accepts whole atomic units only; round up so the top-up never falls short.
      const atomic = irys.utils.toAtomic(topUp);
      await irys.fund(typeof atomic.integerValue === "function" ? atomic.integerValue(2) : Math.ceil(atomic));
    }
    return price;
  });
}

/**
 * Estimate byte size and SOL cost of uploading a set folder to Irys (mainnet),
 * enforcing `maxPriceSol` and RPC cluster match before any funds move.
 */
export async function estimateIrysUpload({
  dir,
  irysPrivateKey,
  rpcUrl = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
  createUploader = createIrysUploader,
  maxPriceSol,
}) {
  if (!dir || !existsSync(dir)) {
    throw new Error(`Directory not found: ${dir}`);
  }
  const files = listSetImages(dir);
  if (!files.length) {
    throw new Error(`No image files found to upload in: ${dir}`);
  }
  const privateKey = irysPrivateKey || process.env.IRYS_PRIVATE_KEY;
  if (!privateKey || !String(privateKey).trim()) {
    throw new Error("Irys credentials missing (IRYS_PRIVATE_KEY required in .env)");
  }
  const limitSol = maxPriceSol !== undefined ? parseMaxPriceSol(maxPriceSol) : parseMaxPriceSol(process.env.IRYS_MAX_PRICE_SOL, 0.05);
  assertRpcMatchesNetwork(rpcUrl, "mainnet");
  const irys = await createUploader(String(privateKey).trim(), rpcUrl);
  await irys.ready?.();
  const bytes = files.reduce((s, f) => s + statSync(join(dir, f)).size, 0);
  const priceSol = Number(irys.utils.fromAtomic(await irys.getPrice(bytes)));
  if (priceSol > limitSol) {
    throw new Error(`estimated cost ${priceSol.toFixed(6)} SOL is above the limit ${limitSol} SOL; nothing was uploaded`);
  }
  return { files, bytes, count: files.length, priceSol, maxPriceSol: limitSol, irys };
}

/**
 * Upload a local image set directory to Arweave using Irys.
 * Result is a folder manifest: `ar://<id>/<file>`.
 * @param {object} params
 * @param {string} params.dir - Absolute path to folder containing image files
 * @param {string} [params.irysPrivateKey]
 * @param {string} [params.rpcUrl]
 * @param {Function} [params.createUploader] - injectable `(key, rpcUrl) => Promise<uploader>` (tests)
 * @param {number} [params.maxPriceSol] - refuse above this estimate (default env IRYS_MAX_PRICE_SOL, 0.05)
 * @param {object} [params.uploader] - optional pre-created Irys uploader (avoids double init)
 * @returns {Promise<{ ok: boolean, arweaveId: string, arweaveUri: string, gatewayUrl: string, count: number, priceSol: number }>}
 */
export async function uploadToIrys({
  dir,
  irysPrivateKey,
  rpcUrl = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
  createUploader = createIrysUploader,
  maxPriceSol,
  uploader = null,
}) {
  if (!dir || !existsSync(dir)) {
    throw new Error(`Directory not found: ${dir}`);
  }

  const files = listSetImages(dir);
  if (!files.length) {
    throw new Error(`No image files found to upload in: ${dir}`);
  }

  const limitSol = maxPriceSol !== undefined ? parseMaxPriceSol(maxPriceSol) : parseMaxPriceSol(process.env.IRYS_MAX_PRICE_SOL, 0.05);
  let irys = uploader;
  if (!irys) {
    const privateKey = irysPrivateKey || process.env.IRYS_PRIVATE_KEY;
    if (!privateKey || !String(privateKey).trim()) {
      throw new Error("Irys credentials missing (IRYS_PRIVATE_KEY required in .env)");
    }
    assertRpcMatchesNetwork(rpcUrl, "mainnet");
    irys = await createUploader(String(privateKey).trim(), rpcUrl);
  }
  const bytes = files.reduce((s, f) => s + statSync(join(dir, f)).size, 0);
  const priceSol = await ensureIrysFunds(irys, bytes, { maxPriceSol: limitSol });
  // Set folders also hold marks.json and triage.json. Price and publish only the images.
  const stage = mkdtempSync(join(tmpdir(), "series-irys-"));
  try {
    for (const file of files) cpSync(join(dir, file), join(stage, file));
    const receipt = await irys.uploadFolder(stage, { keepDeleted: false });
    const id = receipt?.id;
    if (!id) {
      throw new Error("Irys upload failed: no manifest ID returned");
    }
    return {
      ok: true,
      arweaveId: id,
      arweaveUri: `ar://${id}/`,
      gatewayUrl: `https://gateway.irys.xyz/${id}/`,
      count: files.length,
      priceSol,
    };
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
