// storage: moved out of server/index.mjs without a change in behaviour (docs/QUALITY-REVIEW.md, step 2 of the split plan).
// `handleStorageRoutes` answers true when it handled the request, otherwise the caller carries on with its own routes.
// What lives inside the studio process (the current project's folders, the wallet, the stage charges) arrives in `ctx`.
import { checkStorageStatus, estimateIrysUpload, uploadToIrys } from "../../src/storage.mjs";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { loadKeys } from "../../src/keys.mjs";
import { isAdmin } from "../../src/platform/ops.mjs";
import { rateLimit } from "../../src/platform/ratelimit.mjs";
import { creditsForUsd } from "../../src/platform/stage-pricing.mjs";
import { readBody, send as sendResponse } from "../http.mjs";

const SOL_USD_FLOOR = 200; // Conservative SOL/USD fallback when DEPLOY_SOL_USD is unset so operator SOL is never underpriced.

export async function handleStorageRoutes(ctx) {
  const { req, res, url, pathname, P, PUBLIC_MODE, chargeStage, currentWallet, refundStage, safeSetName } = ctx;
  const send = (...a) => {
    sendResponse(...a);
    return true;
  };

  if (pathname === "/api/storage/status" && req.method === "GET") {
    if (PUBLIC_MODE && !isAdmin(currentWallet())) return send(res, 403, { error: "admin only" });
    rateLimit(req, "storage_status", 30);
    loadKeys();
    return send(res, 200, checkStorageStatus(process.env));
  }

  if (pathname === "/api/storage/pin" && req.method === "POST") {
    rateLimit(req, "storage_pin", Math.max(1, Number.parseInt(process.env.STORAGE_PIN_RATE_LIMIT || "5", 10) || 5));
    loadKeys();
    const body = await readBody(req);
    const dir = safeSetName(body.dir || body.set);
    if (!dir) return send(res, 400, { error: "dir required" });
    const setDir = join(P().out, dir);
    if (!existsSync(setDir) || !statSync(setDir).isDirectory()) {
      return send(res, 404, { error: `set not found: ${dir}` });
    }
    const est = await estimateIrysUpload({ dir: setDir });
    const solUsd = Math.max(SOL_USD_FLOOR, Number(process.env.DEPLOY_SOL_USD || 0) || 0);
    const dynamicCredits = creditsForUsd(est.priceSol * solUsd * 1.25);
    const paid = chargeStage("archive", { storage: true, zip: false, minCredits: dynamicCredits });
    let result;
    try {
      result = await uploadToIrys({
        dir: setDir,
        uploader: est.irys,
        maxPriceSol: est.maxPriceSol,
      });
    } catch (e) {
      refundStage(paid);
      throw e;
    }
    if (result && result.ok === false) refundStage(paid);
    return send(res, 200, { ...result, quote: paid.quote, chargedCredits: paid.charge?.amount || 0 });
  }

  return false;
}
