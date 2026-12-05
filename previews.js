// Previews for a browser that can't reach a task's port, such as Cannu on a
// server behind a reverse proxy. The Previews popup picks how, saved under
// "preview" in config.json (lib.js previewSettings):
//
// - port: the browser opens host:port itself. Nothing here runs for it.
// - subdomain: <slug>--<repo>.<domain> reaches Cannu's own port (a wildcard
//   proxy host), and server.js hands it to subdomain() by its Host header.
//   The app sits at the root of its own origin, so nothing about it changes.
// - address: a second listener on preview.port (address()), with each task
//   under /<repo>/<slug>/. The prefix is removed before a request reaches the
//   app. Apps that use absolute paths (/style.css, fetch("/api")) still work:
//   such a request carries a Referer from inside a task's prefix, so it's
//   redirected there, and without one it goes to the task last opened (a
//   cookie). Redirects and cookie paths from the app are rewritten to match,
//   and HTML gets a small script (SHIM) for what sends no Referer: WebSocket,
//   EventSource and pushState.
//
// Both proxy modes are a different origin from Cannu's page, so a preview's
// scripts can't read Cannu or call its API (server.js also refuses
// cross-origin writes). The app is asked for with Host localhost:<port>, and
// Origin and Referer are rewritten to match, because dev servers (Vite) and
// form CSRF checks (SvelteKit) refuse hosts they don't know.
import http from "node:http";
import crypto from "node:crypto";
import { repos, previewSettings } from "./lib.js";

// Lets the Test button tell this Cannu from anything else answering there.
export const INSTANCE = crypto.randomBytes(6).toString("hex");
const COOKIE = "cannu_preview";

// Each repo's features, for slug -> port. Short cache: a page load asks for
// dozens of files at once.
const cache = new Map();
async function features(r) {
  const c = cache.get(r.name);
  if (c && Date.now() - c.at < 1500) return c.list;
  const list = await fetch(`http://127.0.0.1:${r.port}/api/features`).then((x) => x.json()).catch(() => []);
  cache.set(r.name, { at: Date.now(), list: Array.isArray(list) ? list : [] });
  return cache.get(r.name).list;
}
async function find(repo, slug) {
  const r = repos.find((x) => x.name === repo);
  const f = r && (await features(r)).find((x) => x.slug === slug && x.worktree);
  return f ? { repo, slug, title: f.title, port: f.port } : null;
}
async function running() {
  const out = [];
  for (const r of repos) for (const f of await features(r)) if (f.appUp) out.push({ repo: r.name, slug: f.slug, title: f.title });
  return out;
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const page = (res, code, title, body) => {
  res.writeHead(code, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><title>${esc(title)}</title><body style="font:15px/1.5 system-ui;max-width:560px;margin:40px auto;padding:0 20px"><h2 style="font-weight:600">${esc(title)}</h2>${body}</body>`);
};
export function ping(res, via) {
  res.writeHead(200, { "content-type": "application/json", "access-control-allow-origin": "*", "cache-control": "no-store" });
  res.end(JSON.stringify({ cannu: true, instance: INSTANCE, via }));
}

const proto = (req) => String(req.headers["x-forwarded-proto"] || (req.socket.encrypted ? "https" : "http")).split(",")[0].trim();
const publicOrigin = (req) => `${proto(req)}://${req.headers.host}`;
const withPrefix = (p, prefix) => (!prefix || p === prefix || p.startsWith(prefix + "/") ? p : prefix + p);
const isLocal = (u, port) => ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) && Number(u.port || 80) === port;

// What the app is sent: its own host, and Origin and Referer as if the
// browser were on localhost:<port> with no prefix.
function upstreamHeaders(req, t, prefix, inject) {
  const h = { ...req.headers, host: `localhost:${t.port}`, "x-forwarded-host": req.headers.host, "x-forwarded-proto": proto(req) };
  if (prefix) h["x-forwarded-prefix"] = prefix;
  const pub = publicOrigin(req), local = `http://localhost:${t.port}`;
  if (h.origin === pub) h.origin = local;
  if (h.referer?.startsWith(pub + "/")) {
    const p = h.referer.slice(pub.length);
    h.referer = local + (prefix && p.startsWith(prefix) ? p.slice(prefix.length) || "/" : p);
  }
  if (h.cookie) {
    h.cookie = h.cookie.split(/;\s*/).filter((c) => !c.startsWith(COOKIE + "=")).join("; ");
    if (!h.cookie) delete h.cookie;
  }
  if (inject) delete h["accept-encoding"]; // HTML has to come back uncompressed to add the shim
  return h;
}

// Redirects and cookies from the app, made to fit where the browser is.
function downstreamHeaders(req, u, t, prefix) {
  const h = { ...u.headers };
  if (h.location) {
    const loc = h.location;
    if (loc.startsWith("/") && !loc.startsWith("//")) h.location = withPrefix(loc, prefix);
    else try {
      const x = new URL(loc);
      if (isLocal(x, t.port)) h.location = publicOrigin(req) + withPrefix(x.pathname, prefix) + x.search + x.hash;
    } catch {}
  }
  if (h["set-cookie"]) h["set-cookie"] = h["set-cookie"].map((c) => {
    c = c.replace(/;\s*domain=[^;]*/i, ""); // Domain=localhost would be dropped by the browser
    return prefix ? c.replace(/(;\s*path=)([^;]*)/i, (m, k, p) => k + withPrefix(p.trim() || "/", prefix)) : c;
  });
  return h;
}

function forward(req, res, t, rest, prefix, cookie) {
  const inject = !!prefix;
  const up = http.request({ host: "127.0.0.1", port: t.port, path: rest, method: req.method, headers: upstreamHeaders(req, t, prefix, inject) }, (u) => {
    const h = downstreamHeaders(req, u, t, prefix);
    if (cookie) h["set-cookie"] = [...(h["set-cookie"] || []), cookie];
    const html = inject && /text\/html/i.test(h["content-type"] || "") && req.method !== "HEAD" && ![204, 304].includes(u.statusCode);
    if (!html) { res.writeHead(u.statusCode, h); return u.pipe(res); }
    const parts = [];
    u.on("data", (c) => parts.push(c));
    u.on("end", () => {
      const tag = `<script src="/__cannu/shim.js?b=${encodeURIComponent(prefix)}"></script>`;
      let s = Buffer.concat(parts).toString("utf8");
      const at = s.match(/<head[^>]*>/i) || s.match(/<html[^>]*>/i);
      s = at ? s.slice(0, at.index + at[0].length) + tag + s.slice(at.index + at[0].length) : tag + s;
      delete h["content-length"];
      delete h["transfer-encoding"];
      h["content-length"] = Buffer.byteLength(s);
      res.writeHead(u.statusCode, h);
      res.end(s);
    });
  });
  up.on("error", () => {
    if (res.headersSent) return res.destroy();
    page(res, 502, `${t.title} isn't running`, `<p>Nothing is answering on its port. Start it with Preview on its card in Cannu, then reload this page.</p>`);
  });
  req.pipe(up);
}

// WebSockets (hot reload, live updates): the same rewrites, then the two
// sockets are joined.
function forwardUpgrade(req, socket, head, t, rest, prefix) {
  const up = http.request({ host: "127.0.0.1", port: t.port, path: rest, method: req.method, headers: upstreamHeaders(req, t, prefix, false) });
  up.on("upgrade", (u, us, uhead) => {
    const lines = [];
    for (let i = 0; i < u.rawHeaders.length; i += 2) lines.push(`${u.rawHeaders[i]}: ${u.rawHeaders[i + 1]}`);
    socket.write(`HTTP/1.1 ${u.statusCode} ${u.statusMessage}\r\n${lines.join("\r\n")}\r\n\r\n`);
    if (uhead?.length) socket.write(uhead);
    if (head?.length) us.write(head);
    us.on("error", () => socket.destroy());
    socket.on("error", () => us.destroy());
    us.pipe(socket).pipe(us);
  });
  up.on("response", (u) => { socket.end(`HTTP/1.1 ${u.statusCode} ${u.statusMessage}\r\n\r\n`); u.resume(); });
  up.on("error", () => socket.destroy());
  up.end();
}

// ---------- subdomain ----------

// <slug>--<repo>.<domain> -> { repo, slug }, or null when the host isn't one.
export function subdomainOf(req) {
  const { domain } = previewSettings();
  const host = String(req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
  if (!domain || !host.endsWith("." + domain)) return null;
  const label = host.slice(0, -domain.length - 1), i = label.lastIndexOf("--");
  return !label.includes(".") && i > 0 ? { slug: label.slice(0, i), repo: label.slice(i + 2) } : null;
}
export async function subdomain(req, res, s) {
  const t = await find(s.repo, s.slug);
  if (!t) return page(res, 404, "No such task", `<p>No task <code>${esc(s.slug)}</code> in <code>${esc(s.repo)}</code>.</p>`);
  forward(req, res, t, req.url, "");
}
export async function subdomainUpgrade(req, socket, head, s) {
  const t = await find(s.repo, s.slug);
  if (!t) return socket.destroy();
  forwardUpgrade(req, socket, head, t, req.url, "");
}

// ---------- address ----------

// /<repo>/<slug>/... -> the task and the rest of the path, if it's one.
async function fromPath(p) {
  const m = p.match(/^\/([^/]+)\/([^/]+)(\/.*)?$/);
  if (!m) return null;
  const t = await find(decodeURIComponent(m[1]), decodeURIComponent(m[2]));
  return t && { t, prefix: `/${m[1]}/${m[2]}`, rest: m[3] };
}
const cookieOf = (req) => (String(req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`)) || [])[1];
// Whose request is this, when its path isn't under a prefix: the page it came
// from, else the task last opened in this browser.
async function owner(req) {
  try {
    const r = new URL(req.headers.referer);
    if (r.host === req.headers.host) { const hit = await fromPath(r.pathname); if (hit) return hit; }
  } catch {}
  const c = cookieOf(req);
  return c ? fromPath("/" + decodeURIComponent(c) + "/") : null;
}

async function address(req, res) {
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/__cannu/ping") return ping(res, "address");
  if (url.pathname === "/__cannu/shim.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "max-age=300" });
    return res.end(SHIM);
  }
  const hit = await fromPath(url.pathname);
  if (hit) {
    if (!hit.rest) { res.writeHead(308, { location: hit.prefix + "/" + url.search }); return res.end(); }
    // The cookie names the task for requests that arrive with no Referer.
    return forward(req, res, hit.t, hit.rest + url.search, hit.prefix, `${COOKIE}=${encodeURIComponent(hit.prefix.slice(1))}; Path=/; HttpOnly; SameSite=Lax`);
  }
  const o = await owner(req);
  if (o) {
    // 307 keeps the method and body, so a POST to /api arrives as a POST.
    res.writeHead(307, { location: o.prefix + url.pathname + url.search, "cache-control": "no-store", vary: "referer, cookie" });
    return res.end();
  }
  const list = await running();
  page(res, 404, "Cannu previews", list.length
    ? `<p>Running now:</p><ul>${list.map((x) => `<li><a href="/${encodeURIComponent(x.repo)}/${encodeURIComponent(x.slug)}/">${esc(x.title)}</a> <small style="color:#888">${esc(x.repo)}</small></li>`).join("")}</ul>`
    : `<p>No task's app is running. Press Preview on a card in Cannu.</p>`);
}
async function addressUpgrade(req, socket, head) {
  const url = new URL(req.url, "http://x");
  const hit = (await fromPath(url.pathname)) || (await owner(req).then((o) => o && { ...o, rest: url.pathname }));
  if (!hit) return socket.destroy();
  forwardUpgrade(req, socket, head, hit.t, (hit.rest || "/") + url.search, hit.prefix);
}

// The address listener, on the same addresses as Cannu itself. Restarted when
// its port changes in the Previews popup.
let servers = [], listening = 0;
export function listenAddress(hosts) {
  const { port } = previewSettings();
  if (port === listening) return;
  for (const s of servers) s.close();
  servers = hosts.map((h) => http.createServer((req, res) => address(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); }))
    .on("upgrade", (req, socket, head) => addressUpgrade(req, socket, head).catch(() => socket.destroy()))
    .on("error", (e) => console.log(`Previews couldn't listen on ${h}:${port}: ${e.code}`))
    .listen(port, h));
  listening = port;
}
// For a restart: the new server.js listens on the same port.
export const closeAddress = () => Promise.all(servers.map((s) => new Promise((res) => { s.close(() => res()); s.closeAllConnections(); })));

// Runs first in every HTML page of an address preview. Absolute same-origin
// URLs get the task's prefix in what can be patched: fetch, XHR, WebSocket,
// EventSource, sendBeacon, window.open and the history API. Navigations,
// forms and element src/href need nothing: they send a Referer, which the
// listener redirects by.
const SHIM = `(() => {
  const B = new URL(document.currentScript.src).searchParams.get("b");
  if (!B || window.__cannuShim) return;
  window.__cannuShim = B;
  const fix = (u) => {
    if (u == null || typeof u === "object" && !(u instanceof URL)) return u;
    try {
      const x = new URL(String(u), location.href);
      const ws = x.protocol === "ws:" || x.protocol === "wss:";
      if ((ws ? x.host !== location.host : x.origin !== location.origin) || x.pathname === B || x.pathname.startsWith(B + "/") || x.pathname.startsWith("/__cannu/")) return u;
      x.pathname = B + x.pathname;
      return x.href;
    } catch { return u; }
  };
  const f = window.fetch;
  window.fetch = function (i, o) {
    if (i instanceof Request) { const u = fix(i.url); return f.call(this, u === i.url ? i : new Request(u, i), o); }
    return f.call(this, fix(i), o);
  };
  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { return open.call(this, m, fix(u), ...r); };
  for (const k of ["WebSocket", "EventSource"]) if (window[k]) window[k] = new Proxy(window[k], { construct: (T, [u, ...r]) => new T(fix(u), ...r) });
  for (const k of ["pushState", "replaceState"]) { const h = history[k]; history[k] = function (s, t, u) { return h.call(this, s, t, u == null ? u : fix(u)); }; }
  if (navigator.sendBeacon) { const b = navigator.sendBeacon.bind(navigator); navigator.sendBeacon = (u, d) => b(fix(u), d); }
  const w = window.open; window.open = function (u, ...r) { return w.call(this, u == null ? u : fix(u), ...r); };
})();
`;
