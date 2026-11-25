const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3523);
const SCAN_ROOT = path.resolve(process.env.SCAN_ROOT || "/scan");
const TRASH_DIR_NAME = ".duplicate-finder-trash";
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function safeResolve(relativePath = "") {
  const clean = String(relativePath).replace(/\\/g, "/").replace(/^\/+/, "");
  const target = path.resolve(SCAN_ROOT, clean);
  if (target !== SCAN_ROOT && !target.startsWith(SCAN_ROOT + path.sep)) throw new Error("Pad ligt buiten de toegestane scan-root.");
  return target;
}
function readablePath(fullPath) { return path.relative(SCAN_ROOT, fullPath).split(path.sep).join("/"); }
function stemOf(filename) { const ext = path.extname(filename); return filename.slice(0, filename.length - ext.length).toLocaleLowerCase(); }
function extOf(filename) { return path.extname(filename).toLocaleLowerCase() || "(geen extensie)"; }
function getMountRoot(relativePath) {
  const firstSegment = String(relativePath).split(/[\\/]/).filter(Boolean)[0];
  if (!firstSegment) throw new Error("Kan mountmap niet bepalen voor dit bestand.");
  const mountRoot = safeResolve(firstSegment);
  if (!fs.existsSync(mountRoot) || !fs.statSync(mountRoot).isDirectory()) throw new Error("Mountmap bestaat niet.");
  return mountRoot;
}
function trashFolderFor(relativePath) { return path.join(getMountRoot(relativePath), TRASH_DIR_NAME); }
function walk(dir, found, stats) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { stats.skipped++; return; }
  for (const entry of entries) {
    if (entry.name === TRASH_DIR_NAME) continue;
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) { stats.skipped++; continue; }
    if (entry.isDirectory()) walk(full, found, stats);
    else if (entry.isFile()) {
      try { const s = fs.statSync(full); found.push({ name: entry.name, stem: stemOf(entry.name), ext: extOf(entry.name), path: readablePath(full), size: s.size, mtime: s.mtime.toISOString() }); stats.files++; }
      catch { stats.skipped++; }
    }
  }
}
function formatGroup(files) {
  const extensions = [...new Set(files.map(f => f.ext))];
  return { key: files[0].stem, name: files[0].name.replace(/\.[^.]+$/, ""), files, count: files.length, extensions, totalBytes: files.reduce((sum, f) => sum + f.size, 0), differentExtensions: extensions.length > 1 };
}
function loadTrashRecords(trashDir) {
  if (!fs.existsSync(trashDir)) return [];
  return fs.readdirSync(trashDir, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith(".json")).flatMap(e => {
    try { return [JSON.parse(fs.readFileSync(path.join(trashDir, e.name), "utf8"))]; } catch { return []; }
  });
}
app.get("/api/info", (_req, res) => res.json({ scanRoot: "/scan", appVersion: "1.1.0", trash: true }));
app.post("/api/scan", (req, res) => {
  try {
    const subPath = req.body?.path ?? ""; const target = safeResolve(subPath);
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return res.status(400).json({ error: "Scanpad bestaat niet of is geen map." });
    const files = []; const stats = { files: 0, skipped: 0 }; walk(target, files, stats);
    const map = new Map();
    for (const file of files) { if (!map.has(file.stem)) map.set(file.stem, []); map.get(file.stem).push(file); }
    const mode = req.body?.mode === "all" ? "all" : "different";
    const groups = [...map.values()].filter(items => items.length > 1).map(formatGroup).filter(group => mode === "all" || group.differentExtensions).sort((a,b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
    res.json({ scanPath: subPath || "/", mode, groups, stats: { ...stats, groups: groups.length, duplicateFiles: groups.reduce((n,g)=>n+g.count,0), duplicateBytes: groups.reduce((n,g)=>n+g.totalBytes,0) } });
  } catch (e) { res.status(400).json({ error: e.message || "Scan mislukt." }); }
});
app.post("/api/delete", (req, res) => {
  try {
    const relativeFile = req.body?.file;
    if (!relativeFile || typeof relativeFile !== "string") return res.status(400).json({ error: "Bestandspad ontbreekt." });
    const source = safeResolve(relativeFile);
    if (!fs.existsSync(source)) return res.status(404).json({ error: "Bestand bestaat niet meer." });
    const lstat = fs.lstatSync(source);
    if (!lstat.isFile() || lstat.isSymbolicLink()) return res.status(400).json({ error: "Alleen gewone bestanden kunnen naar de prullenbak." });
    const trashDir = trashFolderFor(relativeFile);
    fs.mkdirSync(trashDir, { recursive: true });
    const token = `${Date.now()}-${crypto.randomBytes(5).toString("hex")}`;
    const storedName = `${token}--${path.basename(source)}`;
    const dest = path.join(trashDir, storedName);
    // Same-mount rename to hidden trash; files are not permanently deleted.
    fs.renameSync(source, dest);
    const record = { id: token, originalPath: relativeFile, storedName, size: lstat.size, trashedAt: new Date().toISOString(), trashMount: path.relative(SCAN_ROOT, path.dirname(trashDir)).split(path.sep).join("/") };
    fs.writeFileSync(path.join(trashDir, `${token}.json`), JSON.stringify(record, null, 2), { flag: "wx" });
    res.json({ ok: true, movedToTrash: relativeFile, trashId: token });
  } catch (e) { res.status(400).json({ error: e.message || "Verplaatsen naar prullenbak mislukt." }); }
});
app.get("/api/trash", (_req, res) => {
  try {
    const mounts = fs.readdirSync(SCAN_ROOT, { withFileTypes: true }).filter(e => e.isDirectory() && !e.isSymbolicLink());
    const records = mounts.flatMap(m => loadTrashRecords(path.join(SCAN_ROOT, m.name, TRASH_DIR_NAME))).sort((a,b)=>b.trashedAt.localeCompare(a.trashedAt));
    res.json({ records });
  } catch (e) { res.status(400).json({ error: e.message || "Prullenbak ophalen mislukt." }); }
});
app.post("/api/restore", (req, res) => {
  try {
    const id = String(req.body?.id || ""); if (!/^\d+-[a-f0-9]+$/.test(id)) return res.status(400).json({ error: "Ongeldig prullenbak-ID." });
    const mounts = fs.readdirSync(SCAN_ROOT, { withFileTypes: true }).filter(e => e.isDirectory() && !e.isSymbolicLink());
    for (const mount of mounts) {
      const td = path.join(SCAN_ROOT, mount.name, TRASH_DIR_NAME), meta = path.join(td, `${id}.json`);
      if (!fs.existsSync(meta)) continue;
      const record = JSON.parse(fs.readFileSync(meta, "utf8")); const src = path.join(td, record.storedName); const dest = safeResolve(record.originalPath);
      if (!fs.existsSync(src)) return res.status(404).json({ error: "Het bestand in de prullenbak is niet gevonden." });
      if (fs.existsSync(dest)) return res.status(409).json({ error: "Restore kan niet: er bestaat al een bestand op de oorspronkelijke locatie. Verplaats of hernoem dat eerst." });
      fs.mkdirSync(path.dirname(dest), { recursive: true }); fs.renameSync(src, dest); fs.unlinkSync(meta);
      res.json({ ok: true, restored: record.originalPath }); return;
    }
    res.status(404).json({ error: "Bestand niet gevonden in prullenbak." });
  } catch (e) { res.status(400).json({ error: e.message || "Herstellen mislukt." }); }
});
app.post("/api/trash/permanent", (req, res) => {
  try {
    const id = String(req.body?.id || ""); if (!/^\d+-[a-f0-9]+$/.test(id)) return res.status(400).json({ error: "Ongeldig prullenbak-ID." });
    const mounts = fs.readdirSync(SCAN_ROOT, { withFileTypes: true }).filter(e => e.isDirectory() && !e.isSymbolicLink());
    for (const mount of mounts) {
      const td = path.join(SCAN_ROOT, mount.name, TRASH_DIR_NAME), meta = path.join(td, `${id}.json`);
      if (!fs.existsSync(meta)) continue;
      const record = JSON.parse(fs.readFileSync(meta, "utf8")); const target = path.join(td, record.storedName);
      if (fs.existsSync(target)) fs.unlinkSync(target); fs.unlinkSync(meta);
      res.json({ ok: true, permanentlyDeleted: record.originalPath }); return;
    }
    res.status(404).json({ error: "Bestand niet gevonden in prullenbak." });
  } catch (e) { res.status(400).json({ error: e.message || "Definitief verwijderen mislukt." }); }
});
app.get("/api/browse", (req, res) => {
  try { const target = safeResolve(req.query.path || ""); if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return res.status(400).json({ error: "Map niet gevonden." });
    const dirs = fs.readdirSync(target, { withFileTypes: true }).filter(d => d.isDirectory() && !d.isSymbolicLink() && d.name !== TRASH_DIR_NAME).map(d=>d.name).sort((a,b)=>a.localeCompare(b,undefined,{numeric:true}));
    res.json({ path:req.query.path||"", dirs });
  } catch(e) { res.status(400).json({ error:e.message }); }
});
app.listen(PORT, "0.0.0.0", () => console.log(`Duplicate Finder listening on ${PORT}; scan root ${SCAN_ROOT}`));
