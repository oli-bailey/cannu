// Checks an agent turn that fails shows on its card and leaves the board up:
// one that isn't logged in, and one cut off by a usage limit. A failed turn
// once took repo.js down, which no syntax check can see. Runs a real Cannu in
// a temp folder with a stand-in `claude`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";

// The stand-in claude is a shell script, which Windows wouldn't find.
if (process.platform === "win32") { console.log("turns skipped on Windows"); process.exit(0); }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cannu-turn-"));
const repo = path.join(tmp, "demo"), bin = path.join(tmp, "bin"), said = path.join(tmp, "said");
fs.mkdirSync(repo); fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, "claude"), `#!/bin/sh\ncat >/dev/null\ncat "${said}"\nexit 1\n`, { mode: 0o755 });
fs.writeFileSync(path.join(repo, "cannu.json"), "{}\n");
const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...a], { cwd: repo });
git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "init");

const freePort = () => new Promise((res) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => res(port)); }); });
const port = await freePort(), internalPort = await freePort(), preview = await freePort();
const config = path.join(tmp, "config.json");
fs.writeFileSync(config, JSON.stringify({ port, internalPort, stateDir: path.join(tmp, "local"), preview: { port: preview }, repos: [{ repo, name: "demo" }] }));
const env = { ...process.env, HOME: tmp, PATH: bin + path.delimiter + process.env.PATH, CANNU_CONFIG: config, CANNU_BIND_ADDRESS: "127.0.0.1" };
for (const k of ["CANNU_REPO", "CANNU_URL", "PORT", "HOST", "BASE_PATH"]) delete env[k];
const server = spawn(process.execPath, [path.join(import.meta.dirname, "..", "server.js")], { env, stdio: "ignore" });

const url = `http://127.0.0.1:${port}/r/demo/api/features`;
const until = async (what, fn) => {
  for (const end = Date.now() + 15e3; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) { const x = await fn().catch(() => null); if (x) return x; }
  throw new Error(`Timed out waiting for ${what}`);
};
const list = async () => { const x = await (await fetch(url)).json(); return Array.isArray(x) && x; };

try {
  await until("the board", list);
  for (const [title, result, state] of [["login", "Not logged in · Please run /login", "error"], ["limit", "You've hit your usage limit", "limited"]]) {
    fs.writeFileSync(said, JSON.stringify({ type: "result", is_error: true, result }));
    await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title, prompt: "x" }) });
    const f = await until(`${title} to be ${state}`, async () => (await list()).find((x) => x.slug === title && x.st?.state === state));
    assert.equal(f.st.lastReply, result);
    // Its recorded prompts (hook.js writes them) aren't work, so there's nothing to merge.
    const notes = path.join(f.dir, "notes", "features", f.slug);
    fs.mkdirSync(notes, { recursive: true }); fs.writeFileSync(path.join(notes, "prompts.md"), "x\n");
    const m = await (await fetch(`${url}/${f.slug}/merge`, { method: "POST", body: "{}" })).json();
    assert.match(m.msg, /^Nothing to ship/);
  }
  console.log("turns ok");
} finally {
  server.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(tmp, { recursive: true, force: true });
}
