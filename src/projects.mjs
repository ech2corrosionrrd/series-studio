/**
 * Projects: every collection is its own project that can be saved and reopened for editing.
 *
 * A project is a preset the user created (its archive and sets follow it). The first PROJECTS_FREE projects of a
 * wallet are free; each further one costs PROJECT_EXTRA_CREDITS once, and the project then stays for good. Only
 * CREATING a project beyond the limit is charged or blocked: existing projects always open and edit.
 *
 * The registry lives next to the workspace (`workspace/projects.json`). Template presets seeded into every user's
 * folder (abstract-series, demo-series, pfp-portrait …) are NOT projects until the user saves one under their own id.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeJsonAtomic } from "./fs-safe.mjs";
import { pruneTrash } from "./trash.mjs";

export const PROJECTS_FREE_DEFAULT = 3;
export const PROJECT_EXTRA_CREDITS_DEFAULT = 30;

const intEnv = (v, def) => {
  const n = Number.parseInt(String(v ?? "").trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : def;
};

export function projectsConfig(env = process.env) {
  return {
    free: intEnv(env.PROJECTS_FREE, PROJECTS_FREE_DEFAULT),
    extraCredits: intEnv(env.PROJECT_EXTRA_CREDITS, PROJECT_EXTRA_CREDITS_DEFAULT),
  };
}

const registryPath = (paths) => join(paths.workspace, "projects.json");

/**
 * Small files that every request reads (the registry, the active project) are parsed once and reused while the file
 * on disk is unchanged. The signature (mtime + size) is one cheap stat instead of a read and a JSON parse, and a write
 * by this process refreshes the entry, so a changed file is never served stale.
 */
const fileCache = new Map(); // path → { sig, value }
const MAX_FILE_CACHE = 2000;
/** How many times a cached file was really parsed (tests use it to prove that an unchanged file is not read again). */
export const fileCacheStats = { parses: 0 };
const fileSig = (p) => {
  try {
    const st = statSync(p);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
};
const setBoundedFileCache = (p, sig, value) => {
  if (fileCache.size >= MAX_FILE_CACHE && !fileCache.has(p)) {
    fileCache.delete(fileCache.keys().next().value);
  }
  fileCache.set(p, { sig, value: structuredClone(value) });
};
function readJsonCached(p) {
  const sig = fileSig(p);
  if (!sig) {
    fileCache.delete(p);
    return undefined; // no file
  }
  const hit = fileCache.get(p);
  if (hit?.sig === sig) return structuredClone(hit.value);
  let value;
  fileCacheStats.parses += 1;
  try {
    value = JSON.parse(readFileSync(p, "utf8"));
  } catch {
    fileCache.delete(p);
    return null; // unreadable or corrupt
  }
  setBoundedFileCache(p, sig, value);
  return structuredClone(value);
}
const rememberJson = (p, value) => {
  const sig = fileSig(p);
  if (sig) setBoundedFileCache(p, sig, value);
};
/** For tests and tools that edit the files behind the server's back. */
export const forgetProjectFiles = () => fileCache.clear();

function readRegistry(paths) {
  const data = readJsonCached(registryPath(paths));
  if (data === undefined || data === null) return null;
  return Array.isArray(data?.projects) ? [...data.projects] : [];
}

const backupPath = (paths) => `${registryPath(paths)}.bak`;

/** The previous good registry (written by saveProjects before every change), or null. */
function readBackup(paths) {
  try {
    const data = JSON.parse(readFileSync(backupPath(paths), "utf8"));
    return Array.isArray(data?.projects) ? data.projects : null;
  } catch {
    return null;
  }
}

/** Presets in the folder that are not templates, as free "imported" projects (the first-use and last-resort rebuild). */
function importedFromPresets(paths, templateFiles, skip = new Set()) {
  const list = [];
  if (!existsSync(paths.presets)) return list;
  for (const f of readdirSync(paths.presets).sort()) {
    if (!f.endsWith(".json") || templateFiles.has(f) || skip.has(f)) continue;
    let createdAt = null;
    try {
      createdAt = statSync(join(paths.presets, f)).mtime.toISOString();
    } catch {
      /* keep null */
    }
    list.push({ file: f, createdAt, paid: false, credits: 0, imported: true });
  }
  return list;
}

/**
 * The wallet's projects. On first use the registry is built from the presets already in the folder, except the
 * template files shipped with Series Lab (`templateFiles`), so existing users keep what they made and templates never count.
 *
 * A registry that is missing after it existed, or corrupt, is restored from the backup that every save leaves
 * (`projects.json.bak`), so paid projects keep their `paid` and `credits`. Presets the backup does not know are added as
 * imported (free) ones. Only when there is no backup either is the registry rebuilt from the presets alone, and then the
 * payment history is gone: that case is logged. A corrupt file is kept next to the registry as `projects.json.corrupt-<time>`.
 * @param {{ presets: string, workspace: string }} paths
 * @param {Set<string>} templateFiles file names of the shipped templates
 */
export function loadProjects(paths, templateFiles = new Set()) {
  let list = readRegistry(paths);
  if (list) return list;
  const file = registryPath(paths);
  const corrupt = existsSync(file);
  if (corrupt) {
    try {
      renameSync(file, `${file}.corrupt-${Date.now()}`);
    } catch {
      /* the registry is rewritten below either way */
    }
  }
  const backup = readBackup(paths);
  if (backup) {
    // a project deleted since the backup has no preset any more (it is in the trash): do not bring it back as a ghost
    const alive = backup.filter((p) => existsSync(join(paths.presets, p.file)));
    const known = new Set(alive.map((p) => p.file));
    list = [...alive, ...importedFromPresets(paths, templateFiles, known)];
    console.warn(`[projects] registry ${corrupt ? "was corrupt" : "was missing"} in ${paths.workspace}: restored ${alive.length} project(s) from the backup`);
  } else {
    list = importedFromPresets(paths, templateFiles);
    if (corrupt) {
      console.warn(`[projects] registry was corrupt in ${paths.workspace} and there is no backup: rebuilt ${list.length} project(s) from the presets, the paid flags are lost`);
    }
  }
  saveProjects(paths, list);
  return list;
}

export function saveProjects(paths, list) {
  mkdirSync(paths.workspace, { recursive: true });
  // keep the last good registry before replacing it (never copy a corrupt one over a good backup)
  if (readJsonCached(registryPath(paths))?.projects) {
    try {
      copyFileSync(registryPath(paths), backupPath(paths));
    } catch {
      /* a failed backup must not block the save */
    }
  }
  const doc = { projects: list };
  writeJsonAtomic(registryPath(paths), doc);
  rememberJson(registryPath(paths), JSON.parse(JSON.stringify(doc)));
}

export function isProject(list, file) {
  return list.some((p) => p.file === file);
}

/** Quota for the UI and for the gate: `needsCharge` is true when creating one more project costs credits. */
export function projectQuota(list, cfg = projectsConfig()) {
  const used = list.length;
  return {
    free: cfg.free,
    used,
    freeLeft: Math.max(0, cfg.free - used),
    extraCredits: cfg.extraCredits,
    needsCharge: used >= cfg.free && cfg.extraCredits > 0,
  };
}

/**
 * Decides what saving `file` means. Editing a known project is free; a new one is free within the limit and costs
 * `extraCredits` beyond it.
 * @returns {{ isNew: boolean, charge: number }}
 */
export function admitProject(list, file, cfg = projectsConfig()) {
  if (isProject(list, file)) return { isNew: false, charge: 0 };
  const q = projectQuota(list, cfg);
  return { isNew: true, charge: q.needsCharge ? q.extraCredits : 0 };
}

export function registerProject(paths, list, file, { charge = 0, now = new Date() } = {}) {
  if (isProject(list, file)) return list;
  const next = [...list, { file, createdAt: now.toISOString(), paid: charge > 0, credits: charge }];
  saveProjects(paths, next);
  return next;
}

/** Display rows: file, id, name, size, created, paid. Missing preset files are still listed (the project exists). */
export function describeProjects(paths, list) {
  return list.map((p) => {
    let name = p.file.replace(/\.json$/, "");
    let size = null;
    try {
      const preset = JSON.parse(readFileSync(join(paths.presets, p.file), "utf8"));
      name = preset.name || name;
      size = preset.size ?? null;
    } catch {
      /* the registry entry outlives a missing file */
    }
    return { file: p.file, id: p.file.replace(/\.json$/, ""), name, size, createdAt: p.createdAt, paid: Boolean(p.paid), credits: p.credits || 0 };
  });
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Assets per project (public mode)
 *
 *   <user>/presets/<id>.json            the project definition (user level, listed together)
 *   <user>/workspace/…                  workspace, registry, active project (user level)
 *   <user>/projects/<id>/input          the base image of THIS project
 *   <user>/projects/<id>/layers         PNG layers of THIS project
 *   <user>/projects/<id>/out            recipe archive, frame sets, bundles, the project's own trash
 *   <user>/trash-projects/<ts>-<id>/…   deleted projects (reversible): preset.json, project/ (assets), meta.json
 *
 * The server puts the active project's folders behind `P()`, so every route works on one project without knowing it.
 * ───────────────────────────────────────────────────────────────────────── */

export const projectIdOf = (file) => String(file || "").replace(/\.json$/, "");
const projectsDir = (user) => join(user.root, "projects");
const assetsMarker = (user) => join(projectsDir(user), ".assets-v1");
const deletedRoot = (user) => join(user.root, "trash-projects");
const activeFile = (user) => join(user.workspace, "active-project.json");

/** Folders of one project; everything not listed here stays at user level. */
export function projectPaths(user, file) {
  const dir = join(projectsDir(user), projectIdOf(file));
  return { ...user, input: join(dir, "input"), out: join(dir, "out"), layers: join(dir, "layers") };
}

export function ensureProjectDirs(paths) {
  for (const d of [paths.input, paths.out, paths.layers]) mkdirSync(d, { recursive: true });
}

export function readActiveProject(user) {
  const f = readJsonCached(activeFile(user))?.file;
  return typeof f === "string" ? f : null;
}

/**
 * Which project is active when none was ever opened explicitly: the series the workspace was last on, else the first.
 * (This decides which project adopts the assets the wallet had before projects owned them.)
 */
export function initialActiveProject(user, list) {
  try {
    const id = JSON.parse(readFileSync(join(user.workspace, "current.json"), "utf8"))?.presetId;
    const file = id ? `${id}.json` : "";
    if (file && isProject(list, file)) return file;
  } catch {
    /* no workspace yet */
  }
  return list[0]?.file || null;
}

export function writeActiveProject(user, file) {
  mkdirSync(user.workspace, { recursive: true });
  const doc = { file, at: new Date().toISOString() };
  writeJsonAtomic(activeFile(user), doc);
  rememberJson(activeFile(user), doc);
}

function moveEntry(src, dst) {
  mkdirSync(join(dst, ".."), { recursive: true });
  try {
    renameSync(src, dst);
  } catch (e) {
    if (e.code !== "EXDEV") throw e;
    cpSync(src, dst, { recursive: true });
    rmSync(src, { recursive: true, force: true });
  }
}

/**
 * Move one frame set (its folder, with marks, triage and shelved editions) from one project to another.
 * Nothing is copied or priced: the set simply changes owner. Refuses to overwrite a set of the same name.
 * @returns {{ set: string, from: string, to: string }}
 */
export function moveSetBetweenProjects(user, fromFile, toFile, setName) {
  const fail = (status, message) => Object.assign(new Error(message), { status });
  if (fromFile === toFile) throw fail(400, "source and target project are the same");
  if (!setName || setName.includes("..") || !/^[a-z0-9._-]+$/i.test(setName)) throw fail(400, "bad set name");
  const src = join(projectPaths(user, fromFile).out, setName);
  const dst = join(projectPaths(user, toFile).out, setName);
  if (!existsSync(src) || !statSync(src).isDirectory()) throw fail(404, "set not found");
  if (existsSync(dst)) throw fail(409, "target project already has a set with this name");
  moveEntry(src, dst);
  return { set: setName, from: fromFile, to: toFile };
}

/**
 * One-time move of the assets that were shared by the whole wallet into the projects:
 * recipe archives go to the project of the same name, everything else (base image, layers, frame sets, bundles,
 * trash) to the project that is active now. Safe to repeat: a marker is written last and moves skip what is gone.
 * @returns {{ moved: string[] } | null} null when it had already run
 */
export function adoptLegacyAssets(user, activeFileName, projectFileNames) {
  if (existsSync(assetsMarker(user))) return null;
  const moved = [];
  const active = projectPaths(user, activeFileName);
  ensureProjectDirs(active);
  const projectSet = new Set(projectFileNames);

  const take = (from, to) => {
    if (!existsSync(from)) return;
    if (existsSync(to)) return; // never overwrite
    moveEntry(from, to);
    moved.push(from.slice(user.root.length + 1));
  };

  // input/ and layers/ go to the active project
  for (const [legacy, target] of [[user.input, active.input], [user.layers, active.layers]]) {
    if (!existsSync(legacy)) continue;
    for (const name of readdirSync(legacy)) take(join(legacy, name), join(target, name));
  }
  // out/: archives by name, the rest to the active project
  if (existsSync(user.out)) {
    for (const name of readdirSync(user.out)) {
      const from = join(user.out, name);
      if (name.endsWith(".json") && projectSet.has(name)) {
        const owner = projectPaths(user, name);
        ensureProjectDirs(owner);
        take(from, join(owner.out, name));
      } else {
        take(from, join(active.out, name));
      }
    }
  }
  // trash items remember where files came from (relative to the user folder): point them at the project
  const trash = join(active.out, "trash");
  if (existsSync(trash)) {
    for (const id of readdirSync(trash)) {
      const meta = join(trash, id, "item.json");
      try {
        const item = JSON.parse(readFileSync(meta, "utf8"));
        const prefix = `projects/${projectIdOf(activeFileName)}/`;
        for (const f of item.files || []) {
          if (/^(out|input|layers)\//.test(f.from) && !f.from.startsWith(prefix)) f.from = `${prefix}${f.from}`;
        }
        writeJsonAtomic(meta, item);
      } catch {
        /* a broken trash item stays as it is */
      }
    }
  }
  mkdirSync(projectsDir(user), { recursive: true });
  writeFileSync(assetsMarker(user), JSON.stringify({ at: new Date().toISOString(), active: activeFileName, moved: moved.length }));
  return { moved };
}

/** Frames, sets and bytes of a project: shown in the "My projects" card. */
export function projectAssetStats(user, file) {
  const paths = projectPaths(user, file);
  const stats = { sets: 0, frames: 0, bytes: 0, hasBase: false };
  try {
    stats.hasBase = readdirSync(paths.input).some((f) => /^primary\.(png|jpe?g|webp)$/i.test(f));
  } catch {
    /* no base yet */
  }
  if (!existsSync(paths.out)) return stats;
  for (const name of readdirSync(paths.out)) {
    const dir = join(paths.out, name);
    let st;
    try {
      st = statSync(dir);
    } catch {
      continue;
    }
    if (!st.isDirectory() || name === "trash" || name === "bundles") continue;
    const frames = readdirSync(dir).filter((f) => /^\d+\.(png|jpe?g|webp)$/i.test(f));
    if (!frames.length) continue;
    stats.sets += 1;
    stats.frames += frames.length;
    for (const f of frames) {
      try {
        stats.bytes += statSync(join(dir, f)).size;
      } catch {
        /* ignore */
      }
    }
  }
  return stats;
}

/* deleted projects (reversible) */
const DELETED_ID = /^\d{8}T\d{6}-[a-z0-9-]+$/;

/**
 * Move a project to the trash: its preset, its recipe archive when it still lives in the shared `out/`, and its asset folder.
 * @returns {string} trash id
 */
export function trashProject(user, file, { now = new Date(), legacyArchive = null } = {}) {
  const slug = projectIdOf(file).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 24) || "p";
  const id = `${now.toISOString().replace(/[-:]/g, "").slice(0, 15)}-${slug}-${Math.random().toString(36).slice(2, 6)}`;
  const dir = join(deletedRoot(user), id);
  mkdirSync(dir, { recursive: true });
  const presetPath = join(user.presets, file);
  if (existsSync(presetPath)) moveEntry(presetPath, join(dir, "preset.json"));
  const assets = join(projectsDir(user), projectIdOf(file));
  if (existsSync(assets)) moveEntry(assets, join(dir, "project"));
  if (legacyArchive && existsSync(legacyArchive)) moveEntry(legacyArchive, join(dir, "archive.json"));
  writeJsonAtomic(join(dir, "meta.json"), { id, file, at: now.toISOString() });
  return id;
}

/**
 * Projects deleted before assets belonged to projects (file-level trash items with the reason `project:<file>`, written
 * into the then-shared or the active project's `out/trash`) become entries of the deleted-projects list, so they can be
 * restored from the card. Runs once per wallet (marker) and keeps the files; only the old trash item is removed.
 * @returns {string[]} converted project files
 */
export function convertLegacyProjectTrash(user) {
  const marker = join(projectsDir(user), ".project-trash-v1");
  if (existsSync(marker)) return [];
  const converted = [];
  const trashDirs = [join(user.out, "trash")];
  const root = projectsDir(user);
  if (existsSync(root)) {
    for (const id of readdirSync(root)) trashDirs.push(join(root, id, "out", "trash"));
  }
  for (const dir of trashDirs) {
    if (!existsSync(dir)) continue;
    for (const itemId of readdirSync(dir)) {
      const itemDir = join(dir, itemId);
      let item;
      try {
        item = JSON.parse(readFileSync(join(itemDir, "item.json"), "utf8"));
      } catch {
        continue;
      }
      const reason = String(item.reason || "");
      if (!reason.startsWith("project:")) continue;
      const file = reason.slice("project:".length);
      if (!/^[a-zA-Z0-9._-]+\.json$/.test(file) || file.includes("..")) continue;
      const target = join(deletedRoot(user), itemId);
      if (existsSync(target)) continue;
      mkdirSync(target, { recursive: true });
      for (const f of item.files || []) {
        const stored = join(itemDir, f.name);
        if (!existsSync(stored)) continue;
        if (f.from.endsWith(`presets/${file}`)) moveEntry(stored, join(target, "preset.json"));
        else if (f.from.endsWith(`out/${file}`)) moveEntry(stored, join(target, "archive.json"));
      }
      writeJsonAtomic(join(target, "meta.json"), { id: itemId, file, at: item.at || new Date().toISOString() });
      rmSync(itemDir, { recursive: true, force: true });
      converted.push(file);
    }
  }
  mkdirSync(root, { recursive: true });
  writeFileSync(marker, JSON.stringify({ at: new Date().toISOString(), converted }));
  return converted;
}

export function listDeletedProjects(user) {
  const root = deletedRoot(user);
  if (!existsSync(root)) return [];
  const out = [];
  for (const id of readdirSync(root)) {
    if (!DELETED_ID.test(id)) continue;
    try {
      const meta = JSON.parse(readFileSync(join(root, id, "meta.json"), "utf8"));
      out.push({ trashId: id, file: meta.file, at: meta.at });
    } catch {
      /* skip broken entries */
    }
  }
  return out.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/** How long the trash keeps things: SERIES_TRASH_DAYS (default 30); 0 or less means never purge. */
export function trashRetentionDays(env = process.env) {
  const n = Number(env.SERIES_TRASH_DAYS ?? 30);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Whole days left before a deleted project is purged, or null when the trash is kept for good. */
export function trashDaysLeft(at, days = trashRetentionDays(), now = new Date()) {
  if (!days) return null;
  const left = Date.parse(at) + days * 86_400_000 - now.getTime();
  return Number.isFinite(left) ? Math.max(0, Math.ceil(left / 86_400_000)) : null;
}

/** Delete a project from the trash for good (the caller has confirmed). */
export function purgeDeletedProject(user, trashId) {
  if (!DELETED_ID.test(String(trashId || ""))) throw Object.assign(new Error("bad trash id"), { status: 400 });
  if (!deletedProjectFile(user, trashId)) throw Object.assign(new Error("trash item is not a project"), { status: 404 });
  rmSync(join(deletedRoot(user), trashId), { recursive: true, force: true });
}

/**
 * Purge everything older than `days` from one wallet folder: deleted projects, the old shared `out/trash` and the
 * file trash that now lives inside every project (`projects/<id>/out/trash`).
 * @returns {number} items purged
 */
export function pruneWalletTrash(userRoot, days, now = new Date()) {
  if (!(days > 0)) return 0;
  const cutoff = now.getTime() - days * 86_400_000;
  let purged = 0;
  const user = { root: userRoot };
  for (const d of listDeletedProjects(user)) {
    if (Date.parse(d.at) < cutoff) {
      rmSync(join(deletedRoot(user), d.trashId), { recursive: true, force: true });
      purged += 1;
    }
  }
  const dirs = [join(userRoot, "out", "trash")];
  const projects = join(userRoot, "projects");
  if (existsSync(projects)) {
    for (const id of readdirSync(projects)) dirs.push(join(projects, id, "out", "trash"));
  }
  for (const dir of dirs) if (existsSync(dir)) purged += pruneTrash(dir, days, now).length;
  return purged;
}

/** Which project a deleted entry is (for the gate): its preset file name, or null when the id is unknown. */
export function deletedProjectFile(user, trashId) {
  return listDeletedProjects(user).find((d) => d.trashId === trashId)?.file || null;
}

/**
 * Put a deleted project back. Refuses (409) when a preset or an asset folder with that name exists now.
 * @returns {string} the preset file name
 */
export function restoreDeletedProject(user, trashId, { legacyArchiveTarget = null } = {}) {
  if (!DELETED_ID.test(String(trashId || ""))) throw Object.assign(new Error("bad trash id"), { status: 400 });
  const dir = join(deletedRoot(user), trashId);
  let meta;
  try {
    meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
  } catch {
    throw Object.assign(new Error("trash item is not a project"), { status: 404 });
  }
  const target = join(user.presets, meta.file);
  const assets = join(projectsDir(user), projectIdOf(meta.file));
  if (existsSync(target) || existsSync(assets)) {
    throw Object.assign(new Error("A project file with this name already exists: delete or rename it first."), { status: 409 });
  }
  if (existsSync(join(dir, "preset.json"))) moveEntry(join(dir, "preset.json"), target);
  if (existsSync(join(dir, "project"))) moveEntry(join(dir, "project"), assets);
  if (existsSync(join(dir, "archive.json"))) {
    moveEntry(join(dir, "archive.json"), legacyArchiveTarget || join(assets, "out", meta.file));
  }
  rmSync(dir, { recursive: true, force: true });
  return meta.file;
}
