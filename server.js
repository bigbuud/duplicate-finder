const express = require("express");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = Number(process.env.PORT || 3523);
const SCAN_ROOT = path.resolve(process.env.SCAN_ROOT || "/scan");
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

function safeResolve(relativePath = "") {
  const clean = String(relativePath).replace(/\\/g, "/").replace(/^\/+/, "");
  const target = path.resolve(SCAN_ROOT, clean);
  if (target !== SCAN_ROOT && !target.startsWith(SCAN_ROOT + path.sep)) {
    throw new Error("Pad ligt buiten de toegestane scan-root.");
  }
  return target;
}
function readablePath(fullPath) {
  return path.relative(SCAN_ROOT, fullPath).split(path.sep).join("/");
}
function stemOf(filename) {
  const ext = path.extname(filename);
  return filename.slice(0, filename.length - ext.length).toLocaleLowerCase();
}
function extOf(filename) {
  return path.extname(filename).toLocaleLowerCase() || "(geen extensie)";
}
function walk(dir, found, stats) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { stats.skipped++; return; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) { stats.skipped++; continue; }
    if (entry.isDirectory()) walk(full, found, stats);
    else if (entry.isFile()) {
      try {
        const s = fs.statSync(full);
        found.push({ name: entry.name, stem: stemOf(entry.name), ext: extOf(entry.name), path: readablePath(full), size: s.size, mtime: s.mtime.toISOString() });
        stats.files++;
      } catch { stats.skipped++; }
    }
  }
}
function formatGroup(files) {
  const extensions = [...new Set(files.map(f => f.ext))];
  return {
    key: files[0].stem,
    name: files[0].name.replace(/\.[^.]+$/, ""),
    files,
    count: files.length,
    extensions,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    differentExtensions: extensions.length > 1
  };
}
app.get("/api/info", (_req, res) => res.json({ scanRoot: "/scan", appVersion: "1.0.0" }));
app.post("/api/scan", (req, res) => {
  try {
    const subPath = req.body?.path ?? "";
    const target = safeResolve(subPath);
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return res.status(400).json({ error: "Scanpad bestaat niet of is geen map." });
    const files = [];
    const stats = { files: 0, skipped: 0 };
    walk(target, files, stats);
    const map = new Map();
    for (const file of files) {
      if (!map.has(file.stem)) map.set(file.stem, []);
      map.get(file.stem).push(file);
    }
    const mode = req.body?.mode === "all" ? "all" : "different";
    const groups = [...map.values()]
      .filter(items => items.length > 1)
      .map(formatGroup)
      .filter(group => mode === "all" || group.differentExtensions)
      .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
    res.json({ scanPath: subPath || "/", mode, groups, stats: { ...stats, groups: groups.length, duplicateFiles: groups.reduce((n, g) => n + g.count, 0), duplicateBytes: groups.reduce((n, g) => n + g.totalBytes, 0) } });
  } catch (e) { res.status(400).json({ error: e.message || "Scan mislukt." }); }
});
app.post("/api/delete", (req, res) => {
  try {
    const relativeFile = req.body?.file;
    if (!relativeFile || typeof relativeFile !== "string") return res.status(400).json({ error: "Bestandspad ontbreekt." });
    const target = safeResolve(relativeFile);
    if (!fs.existsSync(target)) return res.status(404).json({ error: "Bestand bestaat niet meer." });
    const lstat = fs.lstatSync(target);
    if (!lstat.isFile() || lstat.isSymbolicLink()) return res.status(400).json({ error: "Alleen gewone bestanden kunnen worden verwijderd." });
    fs.unlinkSync(target);
    res.json({ ok: true, deleted: relativeFile });
  } catch (e) { res.status(400).json({ error: e.message || "Verwijderen mislukt." }); }
});
app.get("/api/browse", (req, res) => {
  try {
    const target = safeResolve(req.query.path || "");
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) return res.status(400).json({ error: "Map niet gevonden." });
    const dirs = fs.readdirSync(target, { withFileTypes: true })
      .filter(d => d.isDirectory() && !d.isSymbolicLink())
      .map(d => d.name)
      .sort((a,b) => a.localeCompare(b, undefined, { numeric: true }));
    res.json({ path: req.query.path || "", dirs });
  } catch (e) { res.status(400).json({ error: e.message }); }
});
app.listen(PORT, "0.0.0.0", () => console.log(`Duplicate Finder listening on ${PORT}; scan root ${SCAN_ROOT}`));
