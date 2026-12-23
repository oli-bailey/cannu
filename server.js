#!/usr/bin/env node
// Cannu: one board for every repo. Starts a repo.js per repo listed in
// config.json, each on its own internal port, and serves the page in front of
// them. /r/<name>/api/... goes to that repo's repo.js. A repo that crashes or
// hangs only takes its own board down, and comes back on its own.
// Node built-ins only. Run: node server.js
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { META, CONFIG, LOCAL, all, repos, repoEntry, watchUsage, planUsage, previewSettings, crossSite } from "./lib.js";
import { INSTANCE, ping, subdomainOf, subdomain, subdomainUpgrade, listenAddress, closeAddress } from "./previews.js";
const usageTimer = watchUsage();
// Set when this server.js was started by an earlier one that restarted (see
// restart below). Taken out of the environment so repo.js, apps and agents,
// and a preview copy of Cannu among them, don't inherit it.
const KEPT = process.env.CANNU_KEEPER === "1";
delete process.env.CANNU_KEEPER;

const PORT = all.port || 4000;
const LOGS = LOCAL;
fs.mkdirSync(LOGS, { recursive: true });

// If Cannu was started from inside a Claude Code session, drop the variables
// that would make every agent a child of that session.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDE(CODE$|_CODE_|_PID$|_EFFORT$)/.test(k)));

const kids = new Map(); // name -> { proc, since }
function start(r) {
  const log = fs.openSync(path.join(LOGS, `${r.name}.log`), "a");
  const proc = spawn(process.execPath, [path.join(META, "repo.js")], { env: { ...env, CANNU_REPO: r.name, CANNU_PORT: String(r.port) }, stdio: ["ignore", log, log], windowsHide: true });
  fs.closeSync(log);
  kids.set(r.name, { proc, since: Date.now() });
  proc.on("exit", (code) => {
    if (kids.get(r.name)?.proc !== proc) return;
    // Restart, but not in a tight loop if it dies at once (a bad cannu.json).
    const quick = Date.now() - kids.get(r.name).since < 5000;
    console.log(`${r.name} stopped (${code}), restarting${quick ? " in 30s" : ""}`);
    setTimeout(() => start(r), quick ? 30e3 : 500);
  });
}
for (const r of repos) {
  if (!fs.existsSync(path.join(r.dir, ".git"))) { console.log(`${r.name}: ${r.dir} isn't a git repo, skipped`); continue; }
  start(r);
}
const quit = () => { for (const k of kids.values()) k.proc.kill(); process.exit(0); };
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, quit);

function proxy(req, res, r, rest) {
  const up = http.request({ host: "127.0.0.1", port: r.port, path: rest, method: req.method, headers: req.headers }, (u) => { res.writeHead(u.statusCode, u.headers); u.pipe(res); });
  up.on("error", () => { if (!res.headersSent) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ msg: `${r.name} is starting or has stopped. Its log is ${path.join(LOGS, r.name + ".log")}.` })); } });
  req.pipe(up);
}

const isRepo = (dir) => { try { return fs.existsSync(path.join(dir, ".git")); } catch { return false; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
// Repos the page can offer in Add repo: git folders next to the ones already
// listed (their parent folders, one level down), that aren't listed yet. With
// none listed there's nothing to offer: Cannu doesn't go looking around.
function found() {
  const out = new Map();
  for (const parent of new Set(repos.map((r) => path.dirname(r.dir)))) {
    let names = []; try { names = fs.readdirSync(parent); } catch {}
    for (const n of names) {
      const dir = path.join(parent, n);
      if (isRepo(dir) && !repos.some((r) => same(r.dir, dir))) out.set(dir.toLowerCase(), { name: n, dir });
    }
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const cleanDir = (dir) => path.resolve(String(dir || "").trim().replace(/^["']|["']$/g, ""));
// The name is in addresses and folder names, so keep it plain.
const plainName = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
// Native folder dialog of the OS the server runs on (it's your own machine). "" = cancelled or none available.
// Windows: the modern Explorer-style dialog (IFileOpenDialog, pick-folders mode), not the old tree FolderBrowserDialog.
const WIN_PICK = `
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
[ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")] class FOD {}
[ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IItem { void B(); void P(); void N(uint s, [MarshalAs(UnmanagedType.LPWStr)] out string n); }
[ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFD { [PreserveSig] int Show(IntPtr h); void a(); void b(); void c(); void d(); void e(); void SetOptions(uint o); void f(); void g(); void h(); void i(); void j(); void k(); void l(); void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string t); void m(); void n(); void GetResult(out IItem r); }
public static class Pick { [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow(); public static string Run() { var d = (IFD)new FOD(); d.SetOptions(0x20 | 0x40); d.SetTitle("Choose a folder"); int rc = d.Show(GetForegroundWindow()); if (rc != 0) return ""; IItem r; d.GetResult(out r); string p; r.N(0x80058000, out p); return p; } }
'@
[Pick]::Run()`;
function browseDir() {
  const [cmd, ...args] = process.platform === "win32"
    ? ["powershell", "-NoProfile", "-STA", "-EncodedCommand", Buffer.from(WIN_PICK, "utf16le").toString("base64")]
    : process.platform === "darwin" ? ["osascript", "-e", "POSIX path of (choose folder)"]
    : ["zenity", "--file-selection", "--directory"];
  try { return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 300000 }).trim().replace(/(.)\/$/, "$1"); }
  // No picker here (Docker, a server). Any other failure is a cancel.
  catch (e) { if (e.code === "ENOENT") throw new Error("There's no folder picker on the machine Cannu runs on. Type the folder's path."); return ""; }
}
const gitIn = (dir, ...args) => { try { return execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true }).trim(); } catch { return ""; } };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };

// SQLite databases in data/, which a preview would otherwise start without.
// repo.js copies these with VACUUM INTO, so a live one copies safely.
const sqliteFiles = (dir) => { try { return fs.readdirSync(path.join(dir, "data")).filter((n) => /\.(db|sqlite3?)$/.test(n) && fs.statSync(path.join(dir, "data", n)).isFile()).sort().map((n) => `data/${n}`); } catch { return []; } };

// What Add repo shows for a folder: its cannu.json if it has one, otherwise a
// guess from what's in it, for the person to check before saving.
function inspect(dir) {
  dir = cleanDir(dir);
  if (!isRepo(dir)) return { ok: false, msg: "Not a git repo (no .git folder in it)." };
  const has = (f) => fs.existsSync(path.join(dir, f));
  const own = readJson(path.join(dir, "cannu.json"));
  // Cannu commits on its main branch and puts worktrees next to it, which a live container built from this folder wouldn't want.
  const live = ["compose.yml", "compose.yaml", "docker-compose.yml", "docker-compose.yaml", "Dockerfile"].some(has) ? "This folder has a compose file or Dockerfile, so a live container may build from it. Cannu creates worktrees next to it and commits on its main branch." : "";
  // Worktrees only get committed files. An empty new repo is fine: there's nothing to miss.
  const bare = !gitIn(dir, "rev-parse", "--verify", "-q", "HEAD") && gitIn(dir, "status", "--porcelain") ? "This repo has no commits yet, and tasks only get committed files. Commit your files before starting a task." : "";
  const warn = [bare, live].filter(Boolean).join(" ");
  const base = { warn, name: plainName(path.basename(dir)) || "repo", dir, listed: repos.some((r) => same(r.dir, dir)), hasConfig: !!own };
  if (own) return { ok: true, ...base, config: own };
  const pm = has("pnpm-lock.yaml") ? "pnpm" : has("yarn.lock") ? "yarn" : has("bun.lock") || has("bun.lockb") ? "bun" : "npm";
  const runner = has("mise.toml") ? "mise exec -- " : "";
  const scripts = readJson(path.join(dir, "package.json"))?.scripts || {};
  // With no lockfile, npm install would write one: an untracked file that then blocks Check and merge.
  const install = !has("package.json") ? "" : { pnpm: "pnpm install --frozen-lockfile", yarn: "yarn install --frozen-lockfile", bun: "bun install", npm: has("package-lock.json") ? "npm ci" : "npm install --no-package-lock" }[pm];
  const run = (s) => `${runner}${pm} run ${s}`;
  return { ok: true, ...base, config: {
    main: gitIn(dir, "symbolic-ref", "--short", "HEAD") || "main",
    setup: [...(runner ? ["mise trust -q mise.toml"] : []), ...(install ? [runner + install] : [])],
    copy: [...(has(".env") ? [".env"] : []), ...sqliteFiles(dir)],
    app: scripts.start ? run("start") : scripts.dev ? run("dev") : has("server.js") ? "node server.js" : "",
    seed: [],
    check: scripts.check ? run("check") : scripts.test ? run("test") : "",
    commitNotes: true,
  } };
}

// Writes the form's settings into the repo's cannu.json, keeping anything
// else already there (agent defaults, notes folder), and commits just that
// file if the repo is on its main branch. Says what it did.
const FORM = ["main", "setup", "copy", "app", "seed", "check", "commitNotes"];
function writeRepoConfig(dir, settings) {
  const file = path.join(dir, "cannu.json");
  const before = readJson(file) || {};
  const next = { ...before };
  for (const k of FORM) if (k in settings) next[k] = settings[k];
  // Leave out what's only the default, so the file says what's special here.
  // check stays even when empty: "" means no check, not the package's script.
  const DEF = { main: "main", setup: [], copy: [], app: "", seed: [], commitNotes: true };
  for (const [k, v] of Object.entries(DEF)) if (JSON.stringify(next[k]) === JSON.stringify(v)) delete next[k];
  if (JSON.stringify(next) === JSON.stringify(before)) return "";
  fs.writeFileSync(file, JSON.stringify(next, null, 2) + "\n");
  if (gitIn(dir, "branch", "--show-current") !== (next.main || "main")) return " Saved cannu.json in it, not committed because it isn't on its main branch.";
  // The repo's own identity, else the last commit's author, as repo.js does.
  const who = (gitIn(dir, "log", "-1", "--format=%an|%ae") || "Cannu|cannu@localhost").split("|");
  const id = ["-c", `user.name=${gitIn(dir, "config", "user.name") || who[0]}`, "-c", `user.email=${gitIn(dir, "config", "user.email") || who[1]}`];
  gitIn(dir, "add", "--", "cannu.json");
  gitIn(dir, ...id, "commit", "-q", "-m", "Cannu: how to set up, run and check this repo", "--", "cannu.json");
  return !gitIn(dir, "status", "--porcelain", "--", "cannu.json") ? " Saved and committed its cannu.json." : " Saved cannu.json in it, but couldn't commit it.";
}

// Adds a repo to config.json and starts its Cannu, without a restart.
function addRepo(dir, wanted, settings) {
  dir = cleanDir(dir);
  if (!isRepo(dir)) return { ok: false, msg: `${dir} isn't a git repo (no .git folder in it).` };
  if (repos.some((r) => same(r.dir, dir))) return { ok: false, msg: "That repo is already listed." };
  const base = plainName(wanted || path.basename(dir)) || "repo";
  let name = base;
  for (let n = 2; repos.some((r) => r.name === name); n++) name = `${base}-${n}`;
  const note = settings ? writeRepoConfig(dir, settings) : "";
  const raw = readJson(CONFIG) || {};
  raw.repos ||= raw.repo ? [{ repo: raw.repo }] : [];
  delete raw.repo;
  // Ports clear of every running repo, and the feature ports kept in config
  // so they stay put when other repos are removed.
  const r = repoEntry({ repo: dir, name }, raw.repos.length);
  while (repos.some((x) => x.port === r.port)) r.port++;
  while (repos.some((x) => x.firstFeaturePort === r.firstFeaturePort)) r.firstFeaturePort += 100;
  raw.repos.push({ repo: path.relative(path.dirname(CONFIG), dir).replaceAll(path.sep, "/") || ".", name, firstFeaturePort: r.firstFeaturePort });
  fs.writeFileSync(CONFIG, JSON.stringify(raw, null, 2) + "\n");
  repos.push(r);
  start(r);
  return { ok: true, name, msg: `Added ${name}.${note}` };
}

// Repo settings: the same form as Add repo, for one already listed. Copy,
// setup and seed are read when a task's folder is made, so they apply to new
// tasks only. Main and commitNotes are read once when its repo.js starts, so
// a change to those restarts it, unless an agent is mid-turn.
async function saveRepoSettings(dir, settings) {
  dir = cleanDir(dir);
  const r = repos.find((x) => same(x.dir, dir));
  if (!r) return { ok: false, msg: "That repo isn't listed." };
  if (!settings || typeof settings !== "object") return { ok: false, msg: "Nothing to save." };
  const note = writeRepoConfig(dir, Object.fromEntries(FORM.filter((k) => k in settings).map((k) => [k, settings[k]])));
  if (!note) return { ok: true, msg: "Nothing changed." };
  let later = "";
  if (("main" in settings || "commitNotes" in settings) && kids.has(r.name)) {
    if ((await features(r)).some(busyFeature)) later = " The main branch and notes setting take effect when its board next restarts, since an agent is working now.";
    else kids.get(r.name).proc.kill(); // start()'s exit handler brings it back
  }
  return { ok: true, msg: note.trim() + later };
}

const features = (r) => fetch(`http://127.0.0.1:${r.port}/api/features`).then((x) => x.json()).catch(() => []);
const busyFeature = (f) => f.settingUp || ["working", "needs-you", "stuck"].includes(f.live?.state);

// Takes a repo off the board. Nothing on disk is deleted: the repo, its
// worktrees, its notes and Cannu's own state for it all stay, so adding it
// back picks up where it was.
async function removeRepo(name) {
  const r = repos.find((x) => x.name === name);
  if (!r) return { ok: false, msg: "No repo by that name." };
  if (kids.has(name)) {
    const list = await features(r);
    const busy = list.filter(busyFeature);
    if (busy.length) return { ok: false, msg: `An agent is still working in ${name} (${busy.map((f) => f.title).join(", ")}). Let it finish first.` };
    // Its previews would otherwise keep running with nothing to stop them.
    for (const f of list.filter((x) => x.appUp)) await fetch(`http://127.0.0.1:${r.port}/api/features/${f.slug}/appstop`, { method: "POST", body: "{}" }).catch(() => {});
    const k = kids.get(name);
    kids.delete(name); // first, so its exit isn't taken as a crash to restart
    k.proc.kill();
  }
  const raw = readJson(CONFIG) || {};
  raw.repos = (raw.repos || []).filter((x) => !same(path.resolve(path.dirname(CONFIG), x.repo), r.dir));
  fs.writeFileSync(CONFIG, JSON.stringify(raw, null, 2) + "\n");
  repos.splice(repos.indexOf(r), 1);
  return { ok: true, msg: `Removed ${name} from Cannu. Nothing on disk was deleted.` };
}
// The Previews popup: how a browser reaches a task's app. Saved under
// "preview" in config.json. A change to the mode changes what apps and agents
// are given (lib.js previewEnv), so each repo.js restarts to rewrite its
// agents' settings; running apps get it when next started.
function savePreview(b) {
  const raw = readJson(CONFIG) || {};
  const before = JSON.stringify(previewSettings());
  const mode = ["auto", "port", "address", "subdomain"].includes(b.mode) ? b.mode : "auto";
  const port = Number(b.port) || 0;
  if (port && (port < 1024 || port > 65535 || port === PORT || repos.some((r) => r.port === port))) return { ok: false, msg: `Port ${port} is taken or out of range. Pick another, or leave it empty for ${PORT + 50}.` };
  const domain = String(b.domain || "").trim().toLowerCase().replace(/^\*?\.|\.$/g, "").replace(/^https?:\/\//, "");
  if (mode === "subdomain" && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return { ok: false, msg: "Subdomains need a domain, such as cannu.example.com." };
  const address = String(b.address || "").trim().replace(/\/+$/, "");
  if (address && !/^https?:\/\/[^/]+$/.test(address)) return { ok: false, msg: "The preview address is a scheme and host, such as https://cannu-preview.example.com, with no path." };
  raw.preview = Object.fromEntries(Object.entries({ mode, address, domain, port }).filter(([k, v]) => v && !(k === "mode" && v === "auto")));
  if (!Object.keys(raw.preview).length) delete raw.preview;
  fs.writeFileSync(CONFIG, JSON.stringify(raw, null, 2) + "\n");
  listenAddress(hosts);
  const after = previewSettings();
  if (JSON.stringify({ ...JSON.parse(before), address: 0, domain: 0 }) !== JSON.stringify({ ...after, address: 0, domain: 0 })) for (const k of kids.values()) k.proc.kill();
  return { ok: true, ...previewInfo() };
}
const previewInfo = () => ({ ...previewSettings(), instance: INSTANCE, cannuPort: PORT });

// Settings → General's Restart backend: every repo.js stops and a fresh
// server.js starts from the code on disk, so a change merged into Cannu itself
// takes effect without going to a terminal. Apps, terminal sessions and
// background turns are detached and keep running, but a turn going right now
// loses its reply on the card, so busy agents are named first and need force.
// This process can't swap itself for the new one and keep its PID, and the PID
// is what's watched (PID 1 in Docker, where exiting restarts the container and
// ends every agent with it; a terminal; a service). So the first restart turns
// it into a bare keeper that only runs the new server.js; that one, and each
// after it, exits with RESTART and the keeper starts it again.
const RESTART = 75;
const BOOT = Date.now(); // the page waits for this to change
let restarting = false;
const listeners = [];
async function restart(force) {
  if (restarting) return { ok: true, msg: "Already restarting." };
  if (!force) {
    const busy = [];
    for (const r of repos.filter((x) => kids.has(x.name))) for (const f of (await features(r)).filter(busyFeature)) busy.push(`${f.title} (${r.name})`);
    if (busy.length) return { ok: false, busy, msg: `${busy.length === 1 ? "An agent is" : "Agents are"} working: ${busy.join(", ")}. They keep running, but a turn going now loses its reply on the card.` };
  }
  // Code that doesn't parse would leave Cannu down with nothing to restart it from here.
  for (const f of ["server.js", "repo.js", "lib.js", "previews.js"]) {
    try { execFileSync(process.execPath, ["--check", path.join(META, f)], { stdio: "pipe" }); }
    catch (e) { return { ok: false, msg: `Not restarted: ${f} doesn't parse.\n${String(e.stderr || e.message).trim()}` }; }
  }
  restarting = true;
  setTimeout(stopAndRestart, 200); // after this answer has gone out
  return { ok: true, boot: BOOT, msg: "Restarting." };
}
async function stopAndRestart() {
  console.log("Restarting");
  const procs = [...kids.values()].map((k) => k.proc);
  kids.clear(); // first, so their exits aren't taken as crashes to restart
  await Promise.all(procs.map((p) => new Promise((res) => {
    if (p.exitCode !== null || p.signalCode) return res();
    p.once("exit", res); p.kill();
    setTimeout(() => { p.kill("SIGKILL"); res(); }, 5000);
  })));
  if (KEPT) process.exit(RESTART);
  clearInterval(usageTimer);
  await Promise.all([closeAddress(), ...listeners.map((s) => new Promise((res) => { s.close(() => res()); s.closeAllConnections(); }))]);
  for (const sig of ["SIGINT", "SIGTERM"]) process.off(sig, quit);
  let child;
  const run = () => {
    child = spawn(process.execPath, [...process.execArgv, ...process.argv.slice(1)], { stdio: "inherit", env: { ...process.env, CANNU_KEEPER: "1" }, windowsHide: true });
    child.on("exit", (code, sig) => (code === RESTART ? run() : process.exit(code ?? (sig ? 1 : 0))));
  };
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
  run();
}
const readBody = (req) => new Promise((res) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { res(JSON.parse(b || "{}")); } catch { res({}); } }); });
const json = (res, obj) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };

const handler = async (req, res) => {
  const url = new URL(req.url, "http://x");
  // Answered on any host, so the Previews popup can test a proxy before saving.
  if (url.pathname === "/__cannu/ping") return ping(res, "cannu");
  const sub = subdomainOf(req);
  if (sub) return subdomain(req, res, sub);
  if (crossSite(req)) { res.writeHead(403, { "content-type": "application/json" }); return res.end(JSON.stringify({ msg: "Cross-site request refused." })); }
  if (url.pathname === "/" || url.pathname === "/index.html") {
    // no-cache: a browser kept showing an old page after an update.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" });
    return res.end(fs.readFileSync(path.join(META, "index.html")));
  }
  if (url.pathname === "/logo.svg") {
    res.writeHead(200, { "content-type": "image/svg+xml", "cache-control": "max-age=3600" });
    return res.end(fs.readFileSync(path.join(META, "logo.svg")));
  }
  // iOS ignores the SVG for home-screen icons and also asks for this path itself.
  if (url.pathname === "/apple-touch-icon.png" || url.pathname === "/apple-touch-icon-precomposed.png") {
    res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600" });
    return res.end(fs.readFileSync(path.join(META, "apple-touch-icon.png")));
  }
  if (url.pathname === "/logo-metal.png") {
    res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600" });
    return res.end(fs.readFileSync(path.join(META, "logo-metal.png")));
  }
  // The syntax highlighter for the Changes view, loaded when that first opens.
  if (url.pathname === "/vendor/highlight.min.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "max-age=86400" });
    return res.end(fs.readFileSync(path.join(META, "vendor/highlight.min.js")));
  }
  // Claude plan usage for the rings: one account for every repo, so served here.
  if (url.pathname === "/api/usage") return json(res, planUsage());
  if (url.pathname === "/api/preview" && req.method === "POST") return json(res, savePreview(await readBody(req)));
  if (url.pathname === "/api/preview") return json(res, previewInfo());
  if (url.pathname === "/api/restart" && req.method === "GET") return json(res, { boot: BOOT });
  if (url.pathname === "/api/restart" && req.method === "POST") return json(res, await restart(!!(await readBody(req)).force));
  if (url.pathname === "/api/repos/browse" && req.method === "POST") { try { return json(res, { dir: browseDir() }); } catch (e) { return json(res, { msg: e.message }); } }
  if (url.pathname === "/api/repos/found") return json(res, found());
  if (url.pathname === "/api/repos/inspect") return json(res, inspect(url.searchParams.get("dir")));
  if (url.pathname === "/api/repos/remove" && req.method === "POST") return json(res, await removeRepo((await readBody(req)).name));
  if (url.pathname === "/api/repos/settings" && req.method === "POST") {
    const b = await readBody(req);
    return json(res, await saveRepoSettings(b.dir, b.settings));
  }
  if (url.pathname === "/api/repos" && req.method === "POST") {
    const b = await readBody(req);
    return json(res, addRepo(b.dir, b.name, b.settings));
  }
  if (url.pathname === "/api/repos") return json(res, repos.filter((r) => kids.has(r.name)).map((r) => ({ name: r.name, dir: r.dir })));
  const m = url.pathname.match(/^\/r\/([^/]+)(\/.*)$/);
  const r = m && repos.find((x) => x.name === decodeURIComponent(m[1]));
  if (r && kids.has(r.name)) return proxy(req, res, r, m[2] + url.search);
  // The old single-repo address (/api/...), which older CLAUDE.md files tell
  // agents to curl, goes to the first repo.
  if (url.pathname.startsWith("/api/") && repos[0] && kids.has(repos[0].name)) return proxy(req, res, repos[0], url.pathname + url.search);
  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ msg: "Not found" }));
};

// Cannu has no login, and it can start agents that run commands, so it only
// listens where it's told: localhost by default. "host" can be a list, such
// as localhost plus a Tailscale address. By default it listens on IPv6
// localhost too: browsers try "localhost" as ::1 first, and on Windows a
// refused ::1 cost every new connection about 200ms before falling back.
const hosts = process.env.CANNU_BIND_ADDRESS ? process.env.CANNU_BIND_ADDRESS.split(",").map((s) => s.trim()) : all.host ? [all.host].flat() : ["127.0.0.1", "::1"];
for (const h of hosts) listeners.push(http.createServer(handler)
  .on("upgrade", (req, socket, head) => { const sub = subdomainOf(req); sub ? subdomainUpgrade(req, socket, head, sub).catch(() => socket.destroy()) : socket.destroy(); })
  .on("error", (e) => console.log(`Couldn't listen on ${h}: ${e.code}`)).listen(PORT, h));
// Previews by address get a listener of their own, on the same addresses.
listenAddress(hosts);
console.log(`Cannu on http://localhost:${PORT} for ${repos.map((r) => r.name).join(", ")}`);
