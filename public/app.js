const $ = s => document.querySelector(s);
const el = {
  scanBtn: $("#scanBtn"), status: $("#status"), stats: $("#stats"), panel: $("#panel"), groups: $("#groups"),
  filter: $("#filter"), sort: $("#sort"), csv: $("#csvBtn"), tools: $("#tools"), selbar: $("#selbar"),
  title: $("#panelTitle"), sub: $("#resultSub"), trashCount: $("#trashCount")
};

const PRESETS = {
  video: { label: "Video", exts: [".mkv", ".mp4", ".avi", ".mov", ".m4v", ".wmv", ".mpg", ".mpeg", ".ts", ".m2ts", ".webm", ".flv"] },
  meta: { label: "Ondertitels & metadata", exts: [".nfo", ".srt", ".sub", ".idx", ".ass", ".ssa", ".vtt", ".txt", ".xml", ".jpg", ".jpeg", ".png"] }
};

const state = {
  view: "results",
  results: null,                     // { scanPath, mode, groups, stats }
  trash: null,                       // { items: [...], totalBytes }
  filters: { results: new Set(), trash: new Set() },
  query: { results: "", trash: "" },
  requireAll: true,                  // resultaten: groepen moeten ALLE gekozen extensies bevatten
  selected: new Set(),
  sizes: new Map(),                  // id -> bytes, voor de selectiebalk
  visibleIds: [],
  lastClicked: null,
  busy: false
};

/* ---------- helpers ---------- */
function bytes(n) { if (n < 1024) return `${n} B`; const u = ["KB", "MB", "GB", "TB"]; let i = -1; do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1); return `${n.toFixed(n >= 10 ? 1 : 2)} ${u[i]}`; }
function esc(v) { return String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
function setStatus(msg, err = false) { el.status.textContent = msg; el.status.className = "status" + (err ? " error" : ""); }
let toastTimer;
function notify(msg, err = false) {
  setStatus(msg, err);
  let t = $("#toast"); if (!t) { t = document.createElement("div"); t.id = "toast"; document.body.appendChild(t); }
  t.textContent = msg; t.className = "toast" + (err ? " error" : ""); clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), err ? 12000 : 5000);
}
function statCard(label, value) { return `<div class="stat"><strong>${value}</strong><span>${label}</span></div>`; }
function extOfName(name) { const i = name.lastIndexOf("."); return i > 0 ? name.slice(i).toLocaleLowerCase() : "(geen extensie)"; }
function baseName(p) { return p.split("/").pop(); }
function fmtDate(iso) { return new Date(iso).toLocaleDateString(); }
async function api(url, body) {
  const opts = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Fout (${res.status})`);
  return data;
}
function summarize(data, doneText) {
  let msg = `${data.okCount} bestand(en) ${doneText}.`;
  if (data.failCount) { const first = data.results.find(r => !r.ok); msg += ` ${data.failCount} mislukt: ${first.error}`; }
  return msg;
}
async function guarded(fn) {
  if (state.busy) return;
  state.busy = true; document.body.classList.add("busy");
  try { await fn(); } catch (e) { notify(e.message, true); } finally { state.busy = false; document.body.classList.remove("busy"); }
}

/* ---------- data ---------- */
function reindex() {
  state.sizes = new Map();
  if (state.results) for (const g of state.results.groups) for (const f of g.files) state.sizes.set(f.path, f.size);
  if (state.trash) for (const t of state.trash.items) state.sizes.set(t.id, t.size);
}
async function loadTrash() {
  const data = await api("/api/trash");
  state.trash = {
    totalBytes: data.totalBytes,
    items: data.records.map(r => ({ id: r.id, path: r.originalPath, name: baseName(r.originalPath), ext: extOfName(baseName(r.originalPath)), size: r.size || 0, date: r.trashedAt }))
  };
  el.trashCount.textContent = state.trash.items.length;
  reindex();
}
function recomputeResults() {
  const r = state.results;
  r.groups = r.groups.filter(g => g.count > 1 && (r.mode === "all" || g.differentExtensions));
  r.stats.groups = r.groups.length;
  r.stats.duplicateFiles = r.groups.reduce((n, g) => n + g.count, 0);
  r.stats.duplicateBytes = r.groups.reduce((n, g) => n + g.totalBytes, 0);
}
function removeFromResults(paths) {
  const r = state.results; if (!r || !paths.size) return;
  r.stats.files = Math.max(0, r.stats.files - paths.size);
  r.groups = r.groups.map(g => {
    const files = g.files.filter(f => !paths.has(f.path));
    if (files.length === g.files.length) return g;
    const extensions = [...new Set(files.map(f => f.ext))];
    return { ...g, files, count: files.length, extensions, totalBytes: files.reduce((s, f) => s + f.size, 0), differentExtensions: extensions.length > 1 };
  });
  recomputeResults(); reindex();
}

/* ---------- zichtbare items (filter) ---------- */
function visibleGroups() {
  const q = state.query.results.trim().toLocaleLowerCase(), exts = state.filters.results;
  const rows = [];
  for (const g of state.results.groups) {
    if (state.requireAll && exts.size > 1 && ![...exts].every(x => g.extensions.includes(x))) continue;
    const nameHit = !q || g.name.toLocaleLowerCase().includes(q);
    const files = g.files.filter(f => (!exts.size || exts.has(f.ext)) && (nameHit || f.path.toLocaleLowerCase().includes(q)));
    if (files.length) rows.push({ g, files });
  }
  const sort = el.sort.value;
  if (sort === "size") rows.sort((a, b) => b.g.totalBytes - a.g.totalBytes);
  else if (sort === "count") rows.sort((a, b) => b.g.count - a.g.count || a.g.key.localeCompare(b.g.key, undefined, { numeric: true }));
  return rows;
}
function visibleTrash() {
  const q = state.query.trash.trim().toLocaleLowerCase(), exts = state.filters.trash;
  return state.trash.items.filter(t => (!exts.size || exts.has(t.ext)) && (!q || t.path.toLocaleLowerCase().includes(q)));
}

/* ---------- extensie-chips + gereedschap ---------- */
function toolsHtml(extCounts, selectLabel) {
  const exts = state.filters[state.view];
  const sorted = [...extCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const chips = sorted.map(([ext, n]) => `<button class="chip${exts.has(ext) ? " on" : ""}" data-ext="${esc(ext)}">${esc(ext)} <small>${n}</small></button>`).join("");
  const presets = Object.entries(PRESETS).map(([k, p]) => `<button class="chip preset" data-preset="${k}">${esc(p.label)}</button>`).join("");
  const reset = exts.size ? `<button class="chip preset" data-preset="reset">Toon alles</button>` : "";
  const isRes = state.view === "results";
  const modeRow = isRes ? `<div class="toolrow"><span class="toollabel">Toon groepen</span><div class="seg"><button class="${state.requireAll ? "on" : ""}" data-mode="all">met alle gekozen extensies</button><button class="${state.requireAll ? "" : "on"}" data-mode="any">met één van de gekozen</button></div>${exts.size > 1 ? `<span class="muted">${state.requireAll ? "Alleen groepen waar " + [...exts].join(" én ") + " samen voorkomen" : "Alle groepen met minstens één van deze extensies"}</span>` : '<span class="muted">Kies 2 of meer extensies, bv. .mp4 en .mkv</span>'}</div>` : "";
  const pick = isRes ? `<div class="toolrow"><span class="toollabel">Snel kiezen</span><button class="secondary small" data-tool="smallest">Kleinste per groep</button><button class="secondary small" data-tool="largest">Grootste per groep</button>${[...exts].map(x => `<button class="secondary small" data-tool="selectext" data-pickext="${esc(x)}">Alle ${esc(x)}</button>`).join("")}</div>` : "";
  const trashOnly = state.view === "trash" ? `<button class="danger-outline" data-tool="empty">Prullenbak legen</button>` : "";
  return `<div class="toolrow"><span class="toollabel">Extensies</span>${chips || '<span class="muted">geen bestanden</span>'}</div>${modeRow}
    <div class="toolrow"><span class="toollabel">Voorinstelling</span>${presets}${reset}</div>${pick}
    <div class="toolrow"><span class="spacer"></span>
    <button class="secondary small" data-tool="selectvisible">${selectLabel}</button><button class="secondary small" data-tool="clear">Selectie wissen</button>${trashOnly}</div>`;
}

/* ---------- renderen ---------- */
function render() {
  const isResults = state.view === "results";
  el.stats.classList.toggle("hidden", !(isResults && state.results));
  el.panel.classList.toggle("hidden", isResults ? !state.results : !state.trash);
  el.sort.classList.toggle("hidden", !isResults); el.csv.classList.toggle("hidden", !isResults);
  el.title.textContent = isResults ? "Resultaten" : "Prullenbak";
  if (isResults && state.results) renderResults(); else if (!isResults && state.trash) renderTrash();
  pruneSelection(); syncSelection();
}
function renderResults() {
  const r = state.results, rows = visibleGroups();
  el.stats.innerHTML = statCard("Bestanden gescand", r.stats.files.toLocaleString()) + statCard("Dubbele groepen", r.stats.groups.toLocaleString()) + statCard("Bestanden in groepen", r.stats.duplicateFiles.toLocaleString()) + statCard("Totale groepsgrootte", bytes(r.stats.duplicateBytes));
  const shownFiles = rows.reduce((n, x) => n + x.files.length, 0);
  el.sub.textContent = `Scan: /scan/${r.scanPath === "/" ? "" : r.scanPath} · ${rows.length} van ${r.groups.length} groepen · ${shownFiles} bestanden zichtbaar`;
  const counts = new Map();
  for (const g of r.groups) for (const f of g.files) counts.set(f.ext, (counts.get(f.ext) || 0) + 1);
  el.tools.innerHTML = toolsHtml(counts, "Selecteer zichtbare");
  state.visibleIds = rows.flatMap(x => x.files.map(f => f.path));
  if (!rows.length) { el.groups.innerHTML = '<div class="empty">Geen groepen die aan je filter voldoen.</div>'; return; }
  el.groups.innerHTML = rows.map(({ g, files }) => `<div class="group"><div class="grouphead"><input type="checkbox" class="chk" data-groupchk title="Selecteer deze groep"><span class="groupname">${esc(g.name)}</span><span class="tag">${files.length === g.count ? g.count + " bestanden" : files.length + " van " + g.count}</span><span class="tag">${esc(g.extensions.join(" · "))}</span><span class="groupmeta">${bytes(g.totalBytes)}</span></div>
    <table class="filelist"><thead><tr><th class="c"></th><th>Bestand / locatie</th><th>Extensie</th><th class="size">Grootte</th><th>Gewijzigd</th><th>Actie</th></tr></thead><tbody>${files.map(f => `<tr><td class="c"><input type="checkbox" class="chk" data-sel data-id="${esc(f.path)}"></td><td><strong>${esc(f.name)}</strong><br><span class="filepath">${esc(f.path)}</span></td><td><span class="ext">${esc(f.ext)}</span></td><td class="size">${bytes(f.size)}</td><td class="date">${fmtDate(f.mtime)}</td><td><button class="trash-btn" data-act="trash" data-id="${esc(f.path)}">Naar prullenbak</button></td></tr>`).join("")}</tbody></table></div>`).join("");
}
function renderTrash() {
  const t = state.trash, items = visibleTrash();
  el.sub.textContent = `${t.items.length} bestand(en) · ${bytes(t.totalBytes)} in de prullenbak${items.length !== t.items.length ? ` · ${items.length} zichtbaar` : ""}. Terugzetten overschrijft nooit een bestaand bestand.`;
  const counts = new Map();
  for (const i of t.items) counts.set(i.ext, (counts.get(i.ext) || 0) + 1);
  el.tools.innerHTML = toolsHtml(counts, "Selecteer zichtbare");
  state.visibleIds = items.map(i => i.id);
  if (!t.items.length) { el.groups.innerHTML = '<div class="empty">De prullenbak is leeg.</div>'; return; }
  if (!items.length) { el.groups.innerHTML = '<div class="empty">Geen bestanden die aan je filter voldoen.</div>'; return; }
  el.groups.innerHTML = `<div class="trash-list">${items.map(i => `<div class="trash-item"><input type="checkbox" class="chk" data-sel data-id="${esc(i.id)}"><div class="trash-info"><strong>${esc(i.path)}</strong><span><span class="ext">${esc(i.ext)}</span> ${bytes(i.size)} · verwijderd op ${new Date(i.date).toLocaleString()}</span></div><div class="trash-actions"><button class="restore-btn" data-act="restore" data-id="${esc(i.id)}">Terugzetten</button><button class="purge-btn" data-act="purge" data-id="${esc(i.id)}">Definitief verwijderen</button></div></div>`).join("")}</div>`;
}

/* ---------- selectie ---------- */
function pruneSelection() { const v = new Set(state.visibleIds); state.selected = new Set([...state.selected].filter(id => v.has(id))); }
function syncSelection() {
  for (const c of el.groups.querySelectorAll("input[data-sel]")) c.checked = state.selected.has(c.dataset.id);
  for (const g of el.groups.querySelectorAll(".group")) {
    const boxes = [...g.querySelectorAll("input[data-sel]")], n = boxes.filter(b => b.checked).length, gc = g.querySelector("[data-groupchk]");
    gc.checked = n > 0 && n === boxes.length; gc.indeterminate = n > 0 && n < boxes.length;
  }
  const n = state.selected.size;
  el.selbar.classList.toggle("hidden", n === 0);
  if (!n) return;
  const total = [...state.selected].reduce((s, id) => s + (state.sizes.get(id) || 0), 0);
  const actions = state.view === "results"
    ? `<button class="danger" data-bulk="trash">Naar prullenbak</button>`
    : `<button class="restore-solid" data-bulk="restore">Terugzetten</button><button class="danger" data-bulk="purge">Definitief verwijderen</button>`;
  el.selbar.innerHTML = `<span><strong>${n}</strong> geselecteerd · ${bytes(total)}</span>${actions}<button class="ghost" data-bulk="clear">Wissen</button>`;
}

/* ---------- acties ---------- */
async function trashFiles(files) {
  const total = files.reduce((s, f) => s + (state.sizes.get(f) || 0), 0);
  const msg = files.length === 1
    ? `Dit bestand wordt naar de prullenbak verplaatst (niet definitief verwijderd).\n\n${files[0]}\n\nDoorgaan?`
    : `${files.length} bestanden (${bytes(total)}) worden naar de prullenbak verplaatst. Je kunt ze daar terugzetten.\n\nDoorgaan?`;
  if (!confirm(msg)) return;
  await guarded(async () => {
    setStatus("Verplaatsen naar prullenbak…");
    const data = await api("/api/delete-batch", { files });
    removeFromResults(new Set(data.results.filter(r => r.ok).map(r => r.file)));
    state.selected = new Set(data.results.filter(r => !r.ok).map(r => r.file)); await loadTrash(); render();
    notify(summarize(data, "naar de prullenbak verplaatst"), data.failCount > 0);
  });
}
async function restoreItems(ids) {
  if (ids.length > 1 && !confirm(`${ids.length} bestanden terugzetten naar hun oorspronkelijke locatie?`)) return;
  await guarded(async () => {
    const data = await api("/api/trash/restore-batch", { ids });
    state.selected = new Set(data.results.filter(r => !r.ok).map(r => r.id)); await loadTrash(); render();
    notify(summarize(data, "teruggezet") + (data.okCount ? " Scan opnieuw om ze weer in de resultaten te zien." : ""), data.failCount > 0);
  });
}
async function purgeItems(ids) {
  const total = ids.reduce((s, id) => s + (state.sizes.get(id) || 0), 0);
  if (!confirm(`${ids.length} bestand(en) (${bytes(total)}) worden DEFINITIEF verwijderd. Dit kan niet ongedaan worden gemaakt.\n\nZeker weten?`)) return;
  await guarded(async () => {
    const data = await api("/api/trash/permanent-batch", { ids });
    state.selected = new Set(data.results.filter(r => !r.ok).map(r => r.id)); await loadTrash(); render();
    notify(summarize(data, "definitief verwijderd"), data.failCount > 0);
  });
}
async function emptyTrash() {
  const t = state.trash; if (!t.items.length) return;
  if (!confirm(`De hele prullenbak legen? ${t.items.length} bestand(en) (${bytes(t.totalBytes)}) worden DEFINITIEF verwijderd.\n\nDit kan niet ongedaan worden gemaakt.`)) return;
  await guarded(async () => {
    const data = await api("/api/trash/empty", {});
    state.selected.clear(); await loadTrash(); render();
    notify(summarize(data, "definitief verwijderd"), data.failCount > 0);
  });
}
function csvExport() {
  if (!state.results) return;
  const rows = [["Groep", "Bestandsnaam", "Extensie", "Pad", "Bytes", "Gewijzigd"]];
  for (const { g, files } of visibleGroups()) for (const f of files) rows.push([g.name, f.name, f.ext, f.path, f.size, f.mtime]);
  const csv = rows.map(row => row.map(v => `"${String(v).replaceAll('"', '""')}"`).join(",")).join("\r\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["\ufeff" + csv], { type: "text/csv;charset=utf-8" })); a.download = "duplicate-finder-results.csv"; a.click(); URL.revokeObjectURL(a.href);
}

/* ---------- views ---------- */
async function setView(view) {
  state.view = view; state.selected.clear(); state.lastClicked = null;
  for (const t of document.querySelectorAll(".tab")) t.classList.toggle("active", t.dataset.view === view);
  el.filter.value = state.query[view];
  if (view === "trash") { setStatus("Prullenbak wordt geladen…"); try { await loadTrash(); setStatus(""); } catch (e) { setStatus(e.message, true); } }
  render();
}
async function scan() {
  el.scanBtn.disabled = true; el.scanBtn.textContent = "Scannen…"; setStatus("Bestanden worden gescand. Bij grote mappen kan dit even duren.");
  try {
    const data = await api("/api/scan", { path: $("#scanPath").value.trim(), mode: $("#mode").value });
    state.results = data; state.filters.results = new Set(); state.selected.clear(); reindex();
    if (state.view !== "results") await setView("results"); else render();
    setStatus(`Scan voltooid. ${data.stats.files.toLocaleString()} bestanden doorzocht; ${data.stats.skipped} items overgeslagen (bijvoorbeeld onleesbare mappen of symlinks).`);
  } catch (e) { setStatus(e.message, true); }
  finally { el.scanBtn.disabled = false; el.scanBtn.textContent = "Scan starten"; }
}

/* ---------- events ---------- */
el.scanBtn.addEventListener("click", scan);
el.csv.addEventListener("click", csvExport);
el.sort.addEventListener("change", () => state.results && render());
let filterTimer;
el.filter.addEventListener("input", () => { state.query[state.view] = el.filter.value; clearTimeout(filterTimer); filterTimer = setTimeout(render, 150); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && state.selected.size && !e.target.matches("input[type=text],input:not([type])")) { state.selected.clear(); syncSelection(); } });
document.querySelector(".tabs").addEventListener("click", e => { const t = e.target.closest(".tab"); if (t && t.dataset.view !== state.view) setView(t.dataset.view); });

el.tools.addEventListener("click", e => {
  const chip = e.target.closest("[data-ext]");
  if (chip) { const s = state.filters[state.view]; s.has(chip.dataset.ext) ? s.delete(chip.dataset.ext) : s.add(chip.dataset.ext); render(); return; }
  const preset = e.target.closest("[data-preset]");
  if (preset) {
    const key = preset.dataset.preset, present = new Set([...el.tools.querySelectorAll("[data-ext]")].map(c => c.dataset.ext));
    state.filters[state.view] = key === "reset" ? new Set() : new Set(PRESETS[key].exts.filter(x => present.has(x)));
    render(); return;
  }
  const mode = e.target.closest("[data-mode]");
  if (mode) { state.requireAll = mode.dataset.mode === "all"; render(); return; }
  const tool = e.target.closest("[data-tool]");
  if (!tool) return;
  if (tool.dataset.tool === "smallest" || tool.dataset.tool === "largest") {
    state.selected = new Set();
    for (const { files } of visibleGroups()) {
      if (files.length < 2) continue;
      const pickFile = files.reduce((a, b) => (tool.dataset.tool === "smallest" ? b.size < a.size : b.size > a.size) ? b : a);
      state.selected.add(pickFile.path);
    }
    syncSelection();
  }
  else if (tool.dataset.tool === "selectext") { state.selected = new Set(state.visibleIds.filter(id => extOfName(baseName(id)) === tool.dataset.pickext)); syncSelection(); }
  else if (tool.dataset.tool === "selectvisible") { state.visibleIds.forEach(id => state.selected.add(id)); syncSelection(); }
  else if (tool.dataset.tool === "clear") { state.selected.clear(); syncSelection(); }
  else if (tool.dataset.tool === "empty") emptyTrash();
});

el.selbar.addEventListener("click", e => {
  const b = e.target.closest("[data-bulk]"); if (!b) return;
  const ids = [...state.selected];
  if (b.dataset.bulk === "clear") { state.selected.clear(); syncSelection(); }
  else if (b.dataset.bulk === "trash") trashFiles(ids);
  else if (b.dataset.bulk === "restore") restoreItems(ids);
  else if (b.dataset.bulk === "purge") purgeItems(ids);
});

el.groups.addEventListener("click", e => {
  const chk = e.target.closest("input[data-sel]");
  if (chk) {
    const id = chk.dataset.id;
    if (e.shiftKey && state.lastClicked && state.lastClicked !== id) {
      const a = state.visibleIds.indexOf(state.lastClicked), b = state.visibleIds.indexOf(id);
      if (a > -1 && b > -1) for (let i = Math.min(a, b); i <= Math.max(a, b); i++) chk.checked ? state.selected.add(state.visibleIds[i]) : state.selected.delete(state.visibleIds[i]);
    } else chk.checked ? state.selected.add(id) : state.selected.delete(id);
    state.lastClicked = id; syncSelection(); return;
  }
  const gchk = e.target.closest("input[data-groupchk]");
  if (gchk) { for (const b of gchk.closest(".group").querySelectorAll("input[data-sel]")) gchk.checked ? state.selected.add(b.dataset.id) : state.selected.delete(b.dataset.id); syncSelection(); return; }
  const btn = e.target.closest("button[data-act]");
  if (!btn) return;
  const id = btn.dataset.id;
  if (btn.dataset.act === "trash") trashFiles([id]);
  else if (btn.dataset.act === "restore") restoreItems([id]);
  else if (btn.dataset.act === "purge") purgeItems([id]);
});

loadTrash().catch(() => {});
api("/api/info").then(info => {
  $("#version").textContent = `v${info.appVersion}`;
  const bad = info.mounts.filter(m => !m.writable).map(m => m.name);
  if (bad.length) notify(`Let op: de container (gebruiker ${info.uid}:${info.gid}) mag niet schrijven in: ${bad.join(", ")}. Verplaatsen naar de prullenbak zal falen. Zet in docker-compose 'user: "UID:GID"' op de eigenaar van je bestanden.`, true);
}).catch(() => {});
