/**
 * Resumable bundle upload to Arweave via Irys. Adapted from gremlin-nft
 * scripts/upload-arweave.mjs.
 *
 * For every item: image first, its link is written into the metadata JSON
 * (`image`, `properties.files`), then the JSON is uploaded. Progress goes into
 * a Sugar-shaped `cache.json` after each item, so an interrupted run continues
 * where it stopped. Before paying, the price is estimated against the balance.
 *
 * The signing key stays with the caller (local CLI). Nothing here reads env keys.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "./fs-safe.mjs";
import { IRYS_NETWORKS, assertRpcMatchesNetwork, createIrysUploader, ensureIrysFunds, irysNetwork } from "./storage.mjs";

const MIME = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif" };
const META_LINK_OVERHEAD_BYTES = 256;
const DATAITEM_OVERHEAD_BYTES = 1024; // Irys DataItem header/signature/tags overhead per uploaded file

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");
const linkFor = (network) => (id, ext) => `${IRYS_NETWORKS[network].gateway}/${id}${ext ? `?ext=${ext}` : ""}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isTransientUploadError(err) {
  const msg = String(err?.message || err);
  return /\b(429|500|502|503|504|520|522|524)\b|timeout|timed out|econnreset|etimedout|socket hang up|rate limit/i.test(msg);
}

function linkMatchesNetwork(url, network) {
  const s = String(url || "");
  if (!s) return false;
  const gateway = IRYS_NETWORKS[network].gateway;
  if (s.startsWith(`${gateway}/`)) return true;
  // Never treat devnet links as valid on mainnet (or vice versa).
  const other = network === "devnet" ? IRYS_NETWORKS.mainnet.gateway : IRYS_NETWORKS.devnet.gateway;
  if (s.startsWith(`${other}/`)) return false;
  return network === "mainnet";
}

function cacheImageMatches(cached, network, imageHash) {
  if (!cached?.image_link) return false;
  if (cached.network && cached.network !== network) return false;
  if (!linkMatchesNetwork(cached.image_link, network)) return false;
  if (cached.image_hash && imageHash && cached.image_hash !== imageHash) return false;
  return true;
}

function cacheItemDone(cached, network, imageHash) {
  if (!cacheImageMatches(cached, network, imageHash)) return false;
  if (!cached?.metadata_link) return false;
  return linkMatchesNetwork(cached.metadata_link, network);
}

async function uploadWithRetry(irys, buf, opts, { attempts = 4, retryDelayMs = 600 } = {}) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await irys.upload(buf, opts);
    } catch (e) {
      lastErr = e;
      if (!isTransientUploadError(e) || i === attempts - 1) throw e;
      if (retryDelayMs > 0) await sleep(retryDelayMs * 2 ** i);
    }
  }
  throw lastErr;
}

/** Solana keypair file (`[1,2,…]` JSON array) → secret key bytes. */
export function loadKeypairFile(path) {
  const arr = JSON.parse(readFileSync(path, "utf8"));
  if (!Array.isArray(arr) || arr.length !== 64 || arr.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error(`not a Solana keypair file (expected 64 bytes): ${path}`);
  }
  return Uint8Array.from(arr);
}

/** Where the files live: `<bundle>/assets` (deploy kit) or the folder itself. */
export function resolveAssetsDir(bundleDir) {
  const nested = join(bundleDir, "assets");
  return existsSync(nested) && statSync(nested).isDirectory() ? nested : bundleDir;
}

/** Items in numeric order + optional collection cover + optional hidden placeholder. Throws on missing JSON or duplicate keys. */
export function scanBundle(bundleDir, { includeHidden = false } = {}) {
  if (!existsSync(bundleDir)) throw new Error(`bundle not found: ${bundleDir}`);
  const dir = resolveAssetsDir(bundleDir);
  const files = readdirSync(dir);
  const items = [];
  const seenKeys = new Map();
  let collection = null;
  for (const f of files) {
    const m = f.match(/^(\d+|collection)\.(png|jpe?g|webp|gif)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase() === "collection" ? "-1" : String(Number(m[1]));
    if (seenKeys.has(key)) {
      throw new Error(`duplicate asset for key "${key}": ${seenKeys.get(key)} and ${f}`);
    }
    seenKeys.set(key, f);
    const json = `${m[1]}.json`;
    if (!files.includes(json)) throw new Error(`metadata missing for ${f}: expected ${json}`);
    const entry = { key, image: join(dir, f), json: join(dir, json), ext: m[2].toLowerCase() };
    if (key === "-1") collection = entry;
    else items.push(entry);
  }
  if (!items.length) throw new Error(`no numbered images (0.png, 1.png …) in ${dir}`);
  items.sort((a, b) => Number(a.key) - Number(b.key));
  const keys = items.map((i) => Number(i.key));
  const gaps = [];
  for (let n = keys[0]; n <= keys[keys.length - 1]; n++) if (!keys.includes(n)) gaps.push(n);

  let hidden = null;
  if (includeHidden) {
    for (const candidateDir of [bundleDir, dir]) {
      const cFiles = readdirSync(candidateDir);
      const hImg = cFiles.find((f) => /^hidden\.(png|jpe?g|webp|gif)$/i.test(f));
      if (hImg) {
        if (!cFiles.includes("hidden.json")) throw new Error(`metadata missing for ${hImg}: expected hidden.json`);
        const ext = hImg.slice(hImg.lastIndexOf(".") + 1).toLowerCase();
        hidden = { key: "hidden", image: join(candidateDir, hImg), json: join(candidateDir, "hidden.json"), ext };
        break;
      }
    }
  }
  return { dir, items, collection, hidden, gaps };
}

function emptyCache() {
  return { program: { candyMachine: "", candyGuard: "", candyMachineCreator: "", collectionMint: "" }, items: {} };
}

function loadCache(path) {
  if (!existsSync(path)) return emptyCache();
  try {
    const c = JSON.parse(readFileSync(path, "utf8"));
    return { ...c, program: c.program || emptyCache().program, items: c.items || {} };
  } catch {
    throw new Error(`cache.json is not valid JSON: ${path} (fix or delete it; uploaded items are listed there)`);
  }
}

/** Offline plan: what still needs uploading for `network` and how many bytes that is. */
export function planUpload(bundleDir, { network = "mainnet", includeHidden = false } = {}) {
  const net = irysNetwork(network);
  const scan = scanBundle(bundleDir, { includeHidden });
  const cache = loadCache(join(bundleDir, "cache.json"));
  const all = [
    ...(scan.collection ? [scan.collection] : []),
    ...scan.items,
    ...(scan.hidden ? [scan.hidden] : []),
  ];
  const todo = [];
  let bytes = 0;
  for (const e of all) {
    const cached = cache.items[e.key];
    const imgHash = cached ? sha256(readFileSync(e.image)) : null;
    if (cacheItemDone(cached, net, imgHash)) continue;
    const reuseImage = cacheImageMatches(cached, net, imgHash);
    todo.push(e);
    bytes +=
      (reuseImage ? 0 : statSync(e.image).size + DATAITEM_OVERHEAD_BYTES) +
      statSync(e.json).size +
      META_LINK_OVERHEAD_BYTES +
      DATAITEM_OVERHEAD_BYTES;
  }
  return { scan, cache, todo, bytes, total: all.length, uploaded: all.length - todo.length };
}

/**
 * @param {object} p
 * @param {string} p.bundleDir
 * @param {Uint8Array|string} [p.key] secret key; omit with dryRun
 * @param {string} [p.rpcUrl]
 * @param {"mainnet"|"devnet"} [p.network="mainnet"] devnet = rehearsal with test SOL, temporary storage, devnet links
 * @param {boolean} [p.dryRun] estimate only
 * @param {boolean} [p.fund=true] top the Irys balance up from the wallet when short
 * @param {number} [p.maxPriceSol] refuse when the estimate is above this
 * @param {number} [p.retryDelayMs=600] base backoff delay for transient upload retries
 * @param {(msg: string) => void} [p.log]
 * @param {Function} [p.createUploader] injectable `(key, rpcUrl, network) => Promise<uploader>`
 */
export async function uploadBundle({
  bundleDir,
  key,
  rpcUrl,
  network: networkName,
  includeHidden = false,
  dryRun = false,
  fund = true,
  maxPriceSol,
  retryDelayMs = 600,
  log = () => {},
  createUploader = createIrysUploader,
}) {
  const network = irysNetwork(networkName);
  rpcUrl = rpcUrl || IRYS_NETWORKS[network].rpc;
  assertRpcMatchesNetwork(rpcUrl, network);
  const link = linkFor(network);
  const plan = planUpload(bundleDir, { network, includeHidden });
  const { scan, cache, todo, bytes } = plan;
  if (scan.gaps.length) log(`warning: numbering has gaps: ${scan.gaps.slice(0, 10).join(", ")}${scan.gaps.length > 10 ? " …" : ""}`);
  log(`${plan.total} entries, ${plan.uploaded} already uploaded, ${todo.length} to upload (${(bytes / 1024 / 1024).toFixed(2)} MB)`);
  const result = {
    ok: true,
    dryRun,
    total: plan.total,
    alreadyUploaded: plan.uploaded,
    uploadedNow: 0,
    bytes,
    priceSol: null,
    cacheFile: join(bundleDir, "cache.json"),
    hiddenUri: cache.items.hidden?.metadata_link || null,
  };
  if (!todo.length) return result;
  if (dryRun) {
    if (key) {
      const irys = await createUploader(key, rpcUrl, network);
      await irys.ready?.();
      result.priceSol = Number(irys.utils.fromAtomic(await irys.getPrice(bytes)));
      log(`estimated cost: ${result.priceSol.toFixed(6)} SOL`);
      if (maxPriceSol !== undefined && (!Number.isFinite(maxPriceSol) || maxPriceSol <= 0)) {
        throw new Error(`invalid maxPriceSol "${maxPriceSol}": must be a positive number`);
      }
      if (maxPriceSol !== undefined && result.priceSol > maxPriceSol) {
        throw new Error(`estimated cost ${result.priceSol.toFixed(6)} SOL is above the limit ${maxPriceSol} SOL; nothing was uploaded`);
      }
    }
    return result;
  }
  if (!key) throw new Error("signing key required (keypair file); use dryRun to estimate without it");

  if (network === "devnet") log("devnet rehearsal: paid in devnet SOL, links point to devnet.irys.xyz and are not permanent");
  const irys = await createUploader(key, rpcUrl, network);
  result.priceSol = await ensureIrysFunds(irys, bytes, { fund, maxPriceSol, log });

  const save = () => writeJsonAtomic(result.cacheFile, cache);
  const todoSet = new Set(todo);
  const orderedAll = [
    ...(scan.collection ? [scan.collection] : []),
    ...scan.items,
    ...(scan.hidden ? [scan.hidden] : []),
  ];
  for (const e of orderedAll.filter((x) => todoSet.has(x))) {
    const png = readFileSync(e.image);
    const imgHash = sha256(png);
    const existing = cache.items[e.key];
    let imageLink;
    if (cacheImageMatches(existing, network, imgHash)) {
      imageLink = existing.image_link;
    } else {
      const imgTx = await uploadWithRetry(irys, png, { tags: [{ name: "Content-Type", value: MIME[e.ext] || "application/octet-stream" }] }, { retryDelayMs });
      imageLink = link(imgTx.id, e.ext);
      // Persist image_link immediately before uploading metadata so a metadata failure never double-pays for the image.
      cache.items[e.key] = {
        ...(existing || {}),
        network,
        image_hash: imgHash,
        image_link: imageLink,
        metadata_link: "",
        onChain: false,
      };
      save();
    }

    const meta = JSON.parse(readFileSync(e.json, "utf8"));
    const primaryType = MIME[e.ext] || "application/octet-stream";
    meta.image = imageLink;
    meta.properties = meta.properties || {};
    const prevFiles = Array.isArray(meta.properties.files) ? meta.properties.files : [];
    const extraFiles = prevFiles.filter((f, idx) => idx > 0 && f && f.uri && f.uri !== imageLink);
    meta.properties.files = [{ uri: imageLink, type: primaryType }, ...extraFiles];
    const metaBuf = Buffer.from(JSON.stringify(meta, null, 2), "utf8");
    const metaTx = await uploadWithRetry(irys, metaBuf, { tags: [{ name: "Content-Type", value: "application/json" }] }, { retryDelayMs });

    cache.items[e.key] = {
      name: meta.name || (e.key === "-1" ? "Collection" : e.key === "hidden" ? "Hidden" : `#${e.key}`),
      network,
      image_hash: imgHash,
      image_link: imageLink,
      metadata_hash: sha256(metaBuf),
      metadata_link: link(metaTx.id),
      onChain: false,
    };
    if (e.key === "hidden") result.hiddenUri = cache.items[e.key].metadata_link;
    save();
    result.uploadedNow++;
    log(`[${result.uploadedNow}/${todo.length}] ${cache.items[e.key].name} -> ${imageLink}`);
  }
  return result;
}
