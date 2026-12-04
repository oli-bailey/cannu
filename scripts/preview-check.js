// Checks previews.js: the address listener's prefixes, Referer and cookie
// redirects, header rewrites and WebSockets, and subdomain routing. Two tiny
// apps stand in for tasks and a fake repo.js lists them.
// Run: node scripts/preview-check.js
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const listen = (srv) => new Promise((ok) => srv.listen(0, "127.0.0.1", () => ok(srv.address().port)));

// A task's app: absolute paths everywhere, a redirect, a cookie and a WebSocket.
function app(name) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end(`<!doctype html><html><head><link rel="stylesheet" href="/style.css"></head><body>${name}</body></html>`); }
    if (u.pathname === "/style.css") { res.writeHead(200, { "content-type": "text/css" }); return res.end(`/* ${name} */`); }
    if (u.pathname === "/echo") { let b = ""; req.on("data", (c) => (b += c)); return req.on("end", () => res.end(`${req.method} ${b}`)); }
    if (u.pathname === "/login") { res.writeHead(302, { location: "/me", "set-cookie": `sid=${name}; Path=/; Domain=localhost` }); return res.end(); }
    if (u.pathname === "/abs") { res.writeHead(302, { location: `http://localhost:${srv.address().port}/me?x=1` }); return res.end(); }
    if (u.pathname === "/hdr") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify(req.headers)); }
    res.writeHead(404); res.end();
  });
  srv.on("upgrade", (req, socket) => {
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const msg = Buffer.from(`${name} ${req.url}`);
    socket.end(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
  });
  return srv;
}

const a1 = await listen(app("one")), a2 = await listen(app("two"));
const deadSrv = http.createServer(), dead = await listen(deadSrv);
deadSrv.close(); // a port with nothing on it
const tasks = [
  { slug: "t1", title: "Task one", port: a1, worktree: true, appUp: true },
  { slug: "t2", title: "Task two", port: a2, worktree: true, appUp: true },
  { slug: "t3", title: "Task three", port: dead, worktree: true, appUp: false },
];
const fakeRepo = await listen(http.createServer((req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(tasks)); }));

// Config first: lib.js reads it on import.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cannu-preview-"));
const P = await new Promise((ok) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => ok(p)); }); });
fs.writeFileSync(path.join(tmp, "config.json"), JSON.stringify({ port: 1, internalPort: fakeRepo, stateDir: path.join(tmp, "local"), repos: [{ repo: tmp, name: "demo" }], preview: { mode: "address", port: P, domain: "cannu.test" } }));
process.env.CANNU_CONFIG = path.join(tmp, "config.json");
const { listenAddress, subdomainOf, subdomain, subdomainUpgrade, INSTANCE } = await import("../previews.js");
const { crossSite, previewEnv } = await import("../lib.js");
listenAddress(["127.0.0.1"]);
const S = await listen(http.createServer((req, res) => { const s = subdomainOf(req); s ? subdomain(req, res, s) : (res.writeHead(404), res.end()); })
  .on("upgrade", (req, socket, head) => { const s = subdomainOf(req); s ? subdomainUpgrade(req, socket, head, s) : socket.destroy(); }));
await new Promise((ok) => setTimeout(ok, 100));

const get = (port, p, headers = {}, method = "GET", body = "") => new Promise((ok, no) => {
  const r = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => { let b = ""; res.on("data", (c) => (b += c)); res.on("end", () => ok({ status: res.statusCode, h: res.headers, body: b })); });
  r.on("error", no); r.end(body);
});
const pub = `http://127.0.0.1:${P}`;

// Address mode.
let r = await get(P, "/demo/t1");
assert.equal(r.status, 308); assert.equal(r.h.location, "/demo/t1/");
r = await get(P, "/demo/t1/");
assert.equal(r.status, 200);
assert.match(r.body, /<head><script src="\/__cannu\/shim\.js\?b=%2Fdemo%2Ft1"><\/script><link/);
assert.match(r.body, /one/);
assert.equal(Number(r.h["content-length"]), Buffer.byteLength(r.body));
assert.ok(r.h["set-cookie"].some((c) => c.startsWith("cannu_preview=demo%2Ft1;")), "last-opened cookie");
r = await get(P, "/style.css", { referer: `${pub}/demo/t2/` });
assert.equal(r.status, 307); assert.equal(r.h.location, "/demo/t2/style.css", "absolute path follows its Referer");
r = await get(P, "/echo?q=1", { referer: `${pub}/demo/t1/page` }, "POST", "hi");
assert.equal(r.status, 307); assert.equal(r.h.location, "/demo/t1/echo?q=1");
r = await get(P, "/demo/t1/echo", {}, "POST", "hi");
assert.equal(r.body, "POST hi");
r = await get(P, "/style.css", { cookie: "cannu_preview=demo%2Ft2" });
assert.equal(r.h.location, "/demo/t2/style.css", "no Referer: the last-opened task");
r = await get(P, "/style.css", { referer: `${pub}/demo/t1/`, cookie: "cannu_preview=demo%2Ft2" });
assert.equal(r.h.location, "/demo/t1/style.css", "Referer wins over the cookie");
r = await get(P, "/demo/t1/login");
assert.equal(r.h.location, "/demo/t1/me");
assert.ok(r.h["set-cookie"].includes("sid=one; Path=/demo/t1/"), "cookie path moved under the prefix, Domain dropped: " + r.h["set-cookie"]);
r = await get(P, "/demo/t1/abs");
assert.equal(r.h.location, `${pub}/demo/t1/me?x=1`, "absolute localhost redirect");
r = await get(P, "/demo/t1/hdr", { origin: pub, referer: `${pub}/demo/t1/x`, cookie: "cannu_preview=demo%2Ft1; a=b" });
const h = JSON.parse(r.body);
assert.equal(h.host, `localhost:${a1}`); assert.equal(h.origin, `http://localhost:${a1}`); assert.equal(h.referer, `http://localhost:${a1}/x`);
assert.equal(h.cookie, "a=b"); assert.equal(h["x-forwarded-prefix"], "/demo/t1"); assert.equal(h["x-forwarded-host"], `127.0.0.1:${P}`);
r = await get(P, "/");
assert.equal(r.status, 404); assert.match(r.body, /Task one/); assert.match(r.body, /Task two/); assert.doesNotMatch(r.body, /Task three/);
r = await get(P, "/demo/t3/");
assert.equal(r.status, 502, "app not running");
r = await get(P, "/nope/t1/x", {});
assert.equal(r.status, 404);
r = await get(P, "/__cannu/ping");
assert.equal(JSON.parse(r.body).instance, INSTANCE); assert.equal(JSON.parse(r.body).via, "address");
r = await get(P, "/__cannu/shim.js");
assert.match(r.body, /__cannuShim/);
const ws = (url, opts) => new Promise((ok, no) => { const w = new WebSocket(url, opts); w.onmessage = (e) => { ok(String(e.data)); w.close(); }; w.onerror = () => no(new Error("ws failed " + url)); });
assert.equal(await ws(`ws://127.0.0.1:${P}/demo/t2/ws?a=1`), "two /ws?a=1", "WebSocket under a prefix");

// Subdomain mode.
r = await get(S, "/", { host: "t1--demo.cannu.test" });
assert.equal(r.status, 200); assert.match(r.body, /one/); assert.doesNotMatch(r.body, /__cannu/, "no shim on a subdomain");
r = await get(S, "/login", { host: "t2--demo.cannu.test" });
assert.equal(r.h.location, "/me"); assert.ok(r.h["set-cookie"].includes("sid=two; Path=/"));
r = await get(S, "/abs", { host: "t1--demo.cannu.test" });
assert.equal(r.h.location, "http://t1--demo.cannu.test/me?x=1");
r = await get(S, "/hdr", { host: "t1--demo.cannu.test", origin: "http://t1--demo.cannu.test", "x-forwarded-proto": "https" });
assert.equal(JSON.parse(r.body).host, `localhost:${a1}`);
assert.equal(JSON.parse(r.body).origin, `http://t1--demo.cannu.test`, "Origin only rewritten when it matches the public origin");
r = await get(S, "/hdr", { host: "t1--demo.cannu.test", origin: "https://t1--demo.cannu.test", "x-forwarded-proto": "https" });
assert.equal(JSON.parse(r.body).origin, `http://localhost:${a1}`);
r = await get(S, "/", { host: "zz--demo.cannu.test" });
assert.equal(r.status, 404);
r = await get(S, "/", { host: "cannu.test" });
assert.equal(r.status, 404, "the domain itself isn't a preview");
// A browser's WebSocket can't be given a Host, so this one is by hand.
const wsHost = (port, p, host) => new Promise((ok, no) => {
  const q = http.request({ host: "127.0.0.1", port, path: p, headers: { host, connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": crypto.randomBytes(16).toString("base64") } });
  q.on("upgrade", (res, socket, head) => { let b = head; socket.on("data", (c) => (b = Buffer.concat([b, c]))); socket.on("end", () => ok(b.subarray(2).toString())); });
  q.on("error", no); q.end();
});
assert.equal(await wsHost(S, "/hmr", "t2--demo.cannu.test"), "two /hmr", "WebSocket on a subdomain");

// Cross-site writes and what apps are given.
assert.equal(crossSite({ method: "POST", headers: { host: "a:1", origin: "http://a:1" } }), false);
assert.equal(crossSite({ method: "POST", headers: { host: "a:1", origin: "http://evil.test" } }), true);
assert.equal(crossSite({ method: "POST", headers: { host: "a:1" } }), false, "curl sends no Origin");
assert.equal(crossSite({ method: "GET", headers: { host: "a:1", origin: "http://evil.test" } }), false);
assert.deepEqual(previewEnv({ slug: "t1" }), { HOST: "127.0.0.1", BASE_PATH: "/demo/t1", APP_URL: `http://127.0.0.1:${P}/demo/t1` });

fs.rmSync(tmp, { recursive: true, force: true });
console.log("previews ok");
process.exit(0);
