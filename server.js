const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const app = express();
const PORT = Number(process.env.PORT || 3523);
const SCAN_ROOT = path.resolve(process.env.SCAN_ROOT || "/scan");
const TRASH_DIR_NAME = ".duplicate-finder-trash";
const MAX_BATCH = 5000;
const ID_RE = /^\d+-[a-f0-9]+$/;
const VERSION = require("./package.json").version;

app.use(express.json({ limit: "5mb" }));
app.use(express.static(path.join(__dirname, "public"), { setHeaders: res => res.setHeader("Cache-Control", "no-cache") }));

/* ---------- helpers ---------- */
function explainError(e) {
  if (e && e.status) return e.message;                       // eigen, al leesbare fout
  const who = `${process.getuid()}:${process.getgid()}`;
  if (e?.code === "EACCES" || e?.code === "EPERM")
    return `Geen schrijfrechten (${e.code}) bij ${e.syscall || "bewerking"}${e.path ? " " + readablePath(e.path) : ""}. De container draait als ${who}. Controleer eigenaar/ACL van dit pad.`;
  if (e?.code === "EROFS") return "De map is alleen-lezen gemount. Verwijder ':ro' bij het volume in docker-compose.";
  if (e?.code === "ENOENT") return "Bestand of map bestaat niet (meer).";
  if (e?.code === "ENOSPC") return "Geen vrije ruimte meer op het volume.";
  return e?.message || "Er ging iets mis.";
}
function describe(p) {
  try { const st = fs.lstatSync(p); return `/${readablePath(p)} (eigenaar ${st.uid}:${st.gid}, rechten ${(st.mode & 0o7777).toString(8)})`; }
  catch { return `/${readablePath(p)} (niet leesbaar)`; }
}
function dirProblem(dir) {
  try { fs.accessSync(dir, fs.constants.W_OK | fs.constants.X_OK); return null; }
  catch {
    let owner = "";
    try { const st = fs.statSync(dir); owner = `, eigenaar ${st.uid}:${st.gid}, rechten ${(st.mode & 0o777).toString(8)}`; } catch {}
    return `Geen schrijfrechten in de map /${readablePath(dir) || ""} (container draait als ${process.getuid()}:${process.getgid()}${owner}). Geef die gebruiker Lezen+Schrijven op deze map (DSM: Eigenschappen > Machtiging, met "toepassen op submappen") of pas de eigenaar aan met chown.`;
  }
}
function moveFile(src, dest) {
  try { fs.renameSync(src, dest); }
  catch (e) {
    if (e.code !== "EXDEV") throw e;                          // ander volume: kopiëren + wissen
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL); fs.unlinkSync(src);
  }
}
function fail(message, status = 400) { return Object.assign(new Error(message), { status }); }
function safeResolve(relativePath = "") {
  const clean = String(relativePath).replace(/\\/g, "/").replace(/^\/+/, "");
  const target = path.resolve(SCAN_ROOT, clean);
  if (target !== SCAN_ROOT && !target.startsWith(SCAN_ROOT + path.sep)) throw fail("Pad ligt buiten de toegestane scan-root.");
  return target;
}
function readablePath(fullPath) { return path.relative(SCAN_ROOT, fullPath).split(path.sep).join("/"); }
function stemOf(filename) { const ext = path.extname(filename); return filename.slice(0, filename.length - ext.length).toLocaleLowerCase(); }
function extOf(filename) { return path.extname(filename).toLocaleLowerCase() || "(geen extensie)"; }
function getMountRoot(relativePath) {
  const firstSegment = String(relativePath).split(/[\\/]/).filter(Boolean)[0];
  if (!firstSegment) throw fail("Kan mountmap niet bepalen voor dit bestand.");
  const mountRoot = safeResolve(firstSegment);
  if (!fs.existsSync(mountRoot) || !fs.statSync(mountRoot).isDirectory()) throw fail("Mountmap bestaat niet.");
  return mountRoot;
}
function trashFolderFor(relativePath) { return path.join(getMountRoot(relativePath), TRASH_DIR_NAME); }
function mountDirs() {
  return fs.readdirSync(SCAN_ROOT, { withFileTypes: true }).filter(e => e.isDirectory() && !e.isSymbolicLink());
}

/* ---------- scan ---------- */
function walk(dir, found, stats) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { stats.skipped++; return; }
  for (const entry of entries) {
    if (entry.name === TRASH_DIR_NAME) continue;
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
    files, count: files.length, extensions,
    totalBytes: files.reduce((sum, f) => sum + f.size, 0),
    differentExtensions: extensions.length > 1
  };
}

/* ---------- trash ---------- */
function loadTrashRecords(trashDir) {
  if (!fs.existsSync(trashDir)) return [];
  return fs.readdirSync(trashDir, { withFileTypes: true }).filter(e => e.isFile() && e.name.endsWith(".json")).flatMap(e => {
    try { return [JSON.parse(fs.readFileSync(path.join(trashDir, e.name), "utf8"))]; } catch { return []; }
  });
}
function allTrashRecords() {
  return mountDirs().flatMap(m => loadTrashRecords(path.join(SCAN_ROOT, m.name, TRASH_DIR_NAME)))
    .sort((a, b) => b.trashedAt.localeCompare(a.trashedAt));
}
function findTrash(id) {
  if (!ID_RE.test(String(id))) throw fail("Ongeldig prullenbak-ID.");
  for (const mount of mountDirs()) {
    const td = path.join(SCAN_ROOT, mount.name, TRASH_DIR_NAME);
    const meta = path.join(td, `${id}.json`);
    if (!fs.existsSync(meta)) continue;
    return { td, meta, record: JSON.parse(fs.readFileSync(meta, "utf8")) };
  }
  throw fail("Bestand niet gevonden in prullenbak.", 404);
}
function moveToTrash(relativeFile) {
  if (!relativeFile || typeof relativeFile !== "string") throw fail("Bestandspad ontbreekt.");
  if (relativeFile.split(/[\\/]/).includes(TRASH_DIR_NAME)) throw fail("Bestand zit al in de prullenbak.");
  const source = safeResolve(relativeFile);
  let lstat;
  try { lstat = fs.lstatSync(source); } catch { throw fail("Bestand bestaat niet meer.", 404); }
  if (!lstat.isFile() || lstat.isSymbolicLink()) throw fail("Alleen gewone bestanden kunnen naar de prullenbak.");
  const trashDir = trashFolderFor(relativeFile);
  const srcProblem = dirProblem(path.dirname(source));
  if (srcProblem) throw fail(srcProblem, 403);
  try { fs.mkdirSync(trashDir, { recursive: true }); }
  catch (e) { if (e.code === "EACCES" || e.code === "EPERM") throw fail(dirProblem(path.dirname(trashDir)) || explainError(e), 403); throw e; }
  const trashProblem = dirProblem(trashDir);
  if (trashProblem) throw fail(trashProblem, 403);
  const token = `${Date.now()}-${crypto.randomBytes(5).toString("hex")}`;
  const storedName = `${token}--${path.basename(source)}`;
  const meta = path.join(trashDir, `${token}.json`);
  const record = {
    id: token, originalPath: relativeFile, storedName, size: lstat.size,
    trashedAt: new Date().toISOString(),
    trashMount: path.relative(SCAN_ROOT, path.dirname(trashDir)).split(path.sep).join("/")
  };
  // Metadata eerst, dan verplaatsen: een mislukte move laat nooit een weesbestand achter.
  fs.writeFileSync(meta, JSON.stringify(record, null, 2), { flag: "wx" });
  try { moveFile(source, path.join(trashDir, storedName)); }
  catch (e) {
    try { fs.unlinkSync(meta); } catch {}
    if (e.code === "EACCES" || e.code === "EPERM")
      throw fail(`Verplaatsen geweigerd (${e.code}) ondanks schrijfrechten op de mappen. Waarschijnlijk blokkeert een Synology-ACL of sticky bit. Bestand: ${describe(source)}; map: ${describe(path.dirname(source))}; prullenbak: ${describe(trashDir)}; container draait als ${process.getuid()}:${process.getgid()}.`, 403);
    throw e;
  }
  return record;
}
function restoreFromTrash(id) {
  const { td, meta, record } = findTrash(id);
  const src = path.join(td, record.storedName);
  const dest = safeResolve(record.originalPath);
  if (!fs.existsSync(src)) throw fail("Het bestand in de prullenbak is niet gevonden.", 404);
  if (fs.existsSync(dest)) throw fail("Er bestaat al een bestand op de oorspronkelijke locatie. Verplaats of hernoem dat eerst.", 409);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  moveFile(src, dest);
  fs.unlinkSync(meta);
  return record;
}
function purgeFromTrash(id) {
  const { td, meta, record } = findTrash(id);
  const target = path.join(td, record.storedName);
  if (fs.existsSync(target)) fs.unlinkSync(target);
  fs.unlinkSync(meta);
  return record;
}

/* ---------- batch ---------- */
function runBatch(items, keyName, fn) {
  if (!Array.isArray(items) || !items.length) throw fail("Geen items opgegeven.");
  if (items.length > MAX_BATCH) throw fail(`Maximaal ${MAX_BATCH} items per keer.`);
  const results = [...new Set(items)].map(item => {
    try { return { [keyName]: item, ok: true, ...fn(item) }; }
    catch (e) { return { [keyName]: item, ok: false, error: explainError(e) }; }
  });
  const okCount = results.filter(r => r.ok).length;
  return { results, okCount, failCount: results.length - okCount };
}
const send = (res, fn) => { try { res.json(fn()); } catch (e) { res.status(e.status || 400).json({ error: explainError(e) }); } };

/* ---------- routes ---------- */
app.get("/api/info", (_req, res) => send(res, () => {
  let mounts = [];
  try {
    mounts = mountDirs().map(m => {
      let writable = true;
      try { fs.accessSync(path.join(SCAN_ROOT, m.name), fs.constants.W_OK | fs.constants.X_OK); } catch { writable = false; }
      return { name: m.name, writable };
    });
  } catch {}
  return { scanRoot: "/scan", appVersion: VERSION, trash: true, uid: process.getuid(), gid: process.getgid(), mounts };
}));

app.post("/api/scan", (req, res) => send(res, () => {
  const subPath = req.body?.path ?? "";
  const target = safeResolve(subPath);
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw fail("Scanpad bestaat niet of is geen map.");
  const files = []; const stats = { files: 0, skipped: 0 }; walk(target, files, stats);
  const map = new Map();
  for (const file of files) { if (!map.has(file.stem)) map.set(file.stem, []); map.get(file.stem).push(file); }
  const mode = req.body?.mode === "all" ? "all" : "different";
  const groups = [...map.values()].filter(items => items.length > 1).map(formatGroup)
    .filter(group => mode === "all" || group.differentExtensions)
    .sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
  return { scanPath: subPath || "/", mode, groups, stats: { ...stats, groups: groups.length, duplicateFiles: groups.reduce((n, g) => n + g.count, 0), duplicateBytes: groups.reduce((n, g) => n + g.totalBytes, 0) } };
}));

// Naar prullenbak (één of meerdere bestanden)
app.post("/api/delete", (req, res) => send(res, () => {
  const record = moveToTrash(req.body?.file);
  return { ok: true, movedToTrash: record.originalPath, trashId: record.id };
}));
app.post("/api/delete-batch", (req, res) => send(res, () =>
  runBatch(req.body?.files, "file", file => ({ trashId: moveToTrash(file).id }))));

// Prullenbak
app.get("/api/trash", (_req, res) => send(res, () => {
  const records = allTrashRecords();
  return { records, totalBytes: records.reduce((n, r) => n + (r.size || 0), 0) };
}));
app.post("/api/restore", (req, res) => send(res, () => ({ ok: true, restored: restoreFromTrash(String(req.body?.id || "")).originalPath })));
app.post("/api/trash/permanent", (req, res) => send(res, () => ({ ok: true, permanentlyDeleted: purgeFromTrash(String(req.body?.id || "")).originalPath })));
app.post("/api/trash/restore-batch", (req, res) => send(res, () =>
  runBatch(req.body?.ids, "id", id => ({ path: restoreFromTrash(String(id)).originalPath }))));
app.post("/api/trash/permanent-batch", (req, res) => send(res, () =>
  runBatch(req.body?.ids, "id", id => ({ path: purgeFromTrash(String(id)).originalPath }))));
app.post("/api/trash/empty", (_req, res) => send(res, () => {
  const ids = allTrashRecords().map(r => r.id);
  if (!ids.length) return { results: [], okCount: 0, failCount: 0 };
  const out = { results: [], okCount: 0, failCount: 0 };
  for (let i = 0; i < ids.length; i += MAX_BATCH) {
    const part = runBatch(ids.slice(i, i + MAX_BATCH), "id", id => ({ path: purgeFromTrash(id).originalPath }));
    out.results.push(...part.results); out.okCount += part.okCount; out.failCount += part.failCount;
  }
  return out;
}));

app.get("/api/browse", (req, res) => send(res, () => {
  const target = safeResolve(req.query.path || "");
  if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) throw fail("Map niet gevonden.");
  const dirs = fs.readdirSync(target, { withFileTypes: true })
    .filter(d => d.isDirectory() && !d.isSymbolicLink() && d.name !== TRASH_DIR_NAME).map(d => d.name)
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  return { path: req.query.path || "", dirs };
}));

app.listen(PORT, "0.0.0.0", () => console.log(`Duplicate Finder listening on ${PORT}; scan root ${SCAN_ROOT}`));
