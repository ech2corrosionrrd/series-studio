/**
 * Overview tab and the presets / templates strip.
 * Moved out of app.js without a change in behaviour (docs/QUALITY-REVIEW.md, item 6). The module graph is circular on purpose:
 * every import is a function or a binding that is only used after all modules have loaded.
 */
import { fmtNum } from "./format.js";
import { applyTips, getLocale, t } from "./i18n.js";
import { $, api, showTab, state, tipAttr } from "./app.js";
import { fillConstructor, syncCtorFromOverview } from "./app-options.js";
import { refreshWaves } from "./app-recipes.js";

/* ---------- Overview ---------- */
export function renderSteps() {
  const el = $("steps");
  if (!el) return;
  const hasBase = !!state.health?.base?.exists || (state.baseFiles && state.baseFiles.length > 0);
  // Shipped templates (pfp-portrait and the rest) are in state.presets before the author saves anything.
  // A checkmark means a project they actually saved.
  const hasOwnProject = (state.projectFiles?.size || 0) > 0;
  const hasArchive = state.archives.length > 0 || state.recipes.length > 0;
  const hasFrames = Boolean(state.lastSet) || (state.galleryImages && state.galleryImages.length > 0) || ($("v-dir")?.options?.length || 0) > 0;
  const hasMarks = Object.keys(state.galleryMarks || {}).length > 0;
  const hasExport = Boolean($("x-download") && !$("x-download").hidden);
  const hasDeploy = Boolean($("d-download") && !$("d-download").hidden);
  const hasMarket = Boolean($("m-download") && !$("m-download").hidden);
  const steps = [
    { tab: "home", title: t("home.step.home"), desc: t("home.step.home.desc"), done: hasOwnProject },
    { tab: "base", title: t("home.step.base"), desc: t("home.step.base.desc"), done: hasBase },
    { tab: "ctor", title: t("home.step.ctor"), desc: t("home.step.ctor.desc"), done: hasOwnProject },
    { tab: "recipes", title: t("home.step.recipes"), desc: t("home.step.recipes.desc"), done: hasArchive },
    { tab: "render", title: t("home.step.render"), desc: t("home.step.render.desc"), done: hasFrames },
    { tab: "gallery", title: t("home.step.gallery"), desc: t("home.step.gallery.desc"), done: hasMarks },
    { tab: "export", title: t("home.step.export"), desc: t("home.step.export.desc"), done: hasExport },
    { tab: "deploy", title: t("nav.deploy"), desc: t("path.deploy"), done: hasDeploy },
    { tab: "market", title: t("nav.market"), desc: t("path.market"), done: hasMarket },
  ];
  let nextSet = false;
  el.innerHTML = "";
  for (const s of steps) {
    const li = document.createElement("li");
    if (s.done) li.classList.add("done");
    else if (!nextSet) {
      li.classList.add("next");
      nextSet = true;
    }
    li.innerHTML = `<b>${escapeHtml(s.title)}</b><span>${escapeHtml(s.desc)}</span>`;
    li.addEventListener("click", () => showTab(s.tab));
    el.appendChild(li);
  }
}

export function renderFacts() {
  const dl = $("facts");
  if (!dl) return;
  const p = state.presets[0];
  const arch = state.archives[0];
  const liveName = $("o-name")?.value?.trim() || p?.name;
  const liveId = $("o-id")?.value?.trim() || p?.id;
  const liveSize = $("o-size")?.value || p?.size;
  const liveSeed = $("o-seed")?.value?.trim() || p?.seed;
  const rows = [
    [t("home.fact.preset"), liveName || liveId ? `${liveName || "—"} (${liveId || p?.file || "—"})` : t("home.fact.none")],
    [t("home.fact.size"), liveSize ?? t("home.fact.none")],
    [t("home.fact.seed"), liveSeed || t("home.fact.none")],
    [t("home.fact.archive"), arch ? arch.file : state.archiveOut || t("home.fact.none")],
  ];
  dl.innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${escapeHtml(String(v))}</dd>`).join("");
}

export function renderCtorSummary() {
  const dl = $("ctor-summary");
  if (!dl) return;
  const rows = [
    [t("home.field.name"), $("o-name")?.value?.trim() || $("c-name")?.value?.trim() || "—"],
    [t("home.field.id"), $("o-id")?.value?.trim() || $("c-id")?.value?.trim() || "—"],
    [t("home.field.size"), $("o-size")?.value || $("c-size")?.value || "—"],
    [t("home.field.seed"), $("o-seed")?.value?.trim() || $("c-seed")?.value?.trim() || "—"],
    [t("home.field.engine"), $("o-engine")?.value || $("c-engine")?.value || "—"],
    [t("home.field.strength"), $("o-strength")?.value || $("c-strength")?.value || "—"],
  ];
  dl.innerHTML = rows.map(([k, v]) => `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(String(v))}</dd>`).join("");
}

export function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- Presets / templates ---------- */
export async function loadPresets() {
  const data = await api("/api/presets");
  state.presets = data.presets || [];
  fillPresetSelects();
}

export function fillPresetSelects() {
  for (const id of ["ctor-file", "r-preset"]) {
    const sel = $(id);
    if (!sel) continue;
    const cur = sel.value;
    sel.innerHTML = state.presets
      .map((p) => `<option value="${escapeHtml(p.file)}">${escapeHtml(p.name || p.id)} (${escapeHtml(p.file)})</option>`)
      .join("");
    if (cur && [...sel.options].some((o) => o.value === cur)) sel.value = cur;
  }
  refreshWaves();
}

export async function loadTemplates() {
  const data = await api("/api/templates");
  state.templates = data.templates || [];
  renderTemplates();
}

export function renderTemplates() {
  const grid = $("tpl-grid");
  if (!grid) return;
  grid.innerHTML = "";
  for (const tpl of state.templates) {
    const card = document.createElement("div");
    card.className = "tpl-card";
    const uk = getLocale() === "uk";
    const title = tpl.titleUk && uk ? tpl.titleUk : tpl.name;
    const blurb = (uk ? tpl.blurb : tpl.blurbEn || tpl.blurb) || tpl.id;
    card.innerHTML = `<b>${escapeHtml(title)}</b>
      <span class="tpl-blurb">${escapeHtml(blurb)}</span>
      <span class="muted small">${escapeHtml(tpl.id)} · ${escapeHtml(t("base.tpl.size", { n: fmtNum(tpl.size) }))}</span>
      <button type="button" class="btn small" data-id="${escapeHtml(tpl.id)}"${tipAttr("base.use")}>${escapeHtml(t("base.use"))}</button>`;
    card.querySelector("button").addEventListener("click", () => useTemplate(tpl.id));
    grid.appendChild(card);
  }
  applyTips(grid);
}

async function useTemplate(id) {
  const data = await api(`/api/templates/${encodeURIComponent(id)}`);
  const preset = data.preset;
  state.draftFull = preset;
  state.draftTraits = preset.traits;
  // The card promises that the name, id, seed and size stay as the author set them on the Overview: a template brings traits and a prompt only.
  const keep = ["o-name", "o-id", "o-seed", "o-size"].map((id) => [id, $(id)?.value ?? ""]);
  fillConstructor(preset);
  for (const [id, value] of keep) if ($(id) && value !== "") $(id).value = value;
  syncCtorFromOverview();
  if ($("o-id")) {
    delete $("o-id").dataset.touched;
    delete $("o-seed").dataset.touched;
  }
  showTab("ctor");
  if ($("ctor-msg")) {
    $("ctor-msg").textContent = `${t("ctor.msg.loaded")}: ${preset.id}`;
    $("ctor-msg").className = "small ok-msg";
  }
  renderFacts();
  renderCtorSummary();
  renderSteps();
}
