// Runs the Wylth Sales Panel (the same code that ran on Cloudflare Workers) on Azure Functions.
// - store: a Cloudflare-KV-compatible store on Azure Blob Storage (get, getWithMetadata, put with expiry, delete)
// - handle: turns an Azure HTTP request into a web Request for the panel and back, with gzip
// - sync: the 5-minute lead snapshot sync, plus an optional mirror of the old Cloudflare data during the move
import zlib from "node:zlib";
import { timingSafeEqual } from "node:crypto";
import worker from "./worker.js";
import { msLogin, msCallback, sessionForEmail } from "./ms-auth.js";
import { peLookup } from "./pe-tracker.js";
import { syncDistributors } from "./distributors.js";
import { conversionRoute } from "./conversion.js";
import { mobileRoute, MOBILE_HEAD } from "./mobile.js";
import { leadViewsRoute, assignSync } from "./leadviews.js";
import { clientBaseRoute } from "./clientbase.js";
import { contactFixRoute } from "./contactfix.js";
import { linkGroupRoute } from "./linkgroup.js";
import { freshLeadsRoute } from "./freshleads.js";
import { leadStatusRoute } from "./leadstatus.js";
import { mapGuardRoute, guardAction } from "./mapguard.js";
import { loadPanel } from "./leadviews.js";
import { callPerfRoute } from "./callperf.js";
import { payLinkRoute } from "./paylink.js";
import { quoteNoteRoute, saveQuoteNote } from "./quotenote.js";
import { prepResubmit, injectPageJs } from "./otassist.js";

export function blobStore(container) {
  const name = k => encodeURIComponent(k);
  const ready = container.createIfNotExists().catch(() => null);
  async function read(key) {
    await ready;
    const b = container.getBlockBlobClient(name(key));
    try {
      const props = await b.getProperties(), md = props.metadata || {};
      if (md.exp && Number(md.exp) < Date.now()) { await b.deleteIfExists().catch(() => null); return null; }
      const buf = await b.downloadToBuffer();
      return { buf, meta: md.meta ? JSON.parse(Buffer.from(md.meta, "base64").toString("utf8")) : null };
    } catch (e) { if (e && (e.statusCode === 404 || e.code === "BlobNotFound")) return null; throw e; }
  }
  const as = (buf, type) => type === "json" ? JSON.parse(buf.toString("utf8")) : type === "arrayBuffer" ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) : buf.toString("utf8");
  return {
    async get(key, type) { const r = await read(key); return r ? as(r.buf, type) : null; },
    async getWithMetadata(key, type) { const r = await read(key); return r ? { value: as(r.buf, type), metadata: r.meta } : { value: null, metadata: null }; },
    async put(key, value, opts = {}) {
      await ready;
      const body = typeof value === "string" ? Buffer.from(value, "utf8") : Buffer.from(value instanceof ArrayBuffer ? new Uint8Array(value) : value);
      const metadata = {};
      if (opts.expirationTtl) metadata.exp = String(Date.now() + opts.expirationTtl * 1000);
      if (opts.expiration) metadata.exp = String(opts.expiration * 1000);
      if (opts.metadata) metadata.meta = Buffer.from(JSON.stringify(opts.metadata)).toString("base64");
      await container.getBlockBlobClient(name(key)).uploadData(body, { metadata });
    },
    async delete(key) { await ready; await container.getBlockBlobClient(name(key)).deleteIfExists(); },
    async keys() { await ready; const out = []; for await (const b of container.listBlobsFlat()) out.push(decodeURIComponent(b.name)); return out; }
  };
}

export function makeEnv(store) {
  const env = Object.assign({}, process.env, { PANEL_KV: store, SNAP_STEP: process.env.SNAP_STEP || "100" });
  env.PE_LOOKUP = arn => peLookup(env, arn); // Partner Engagement tracker in Azure Blob → RM mapping by ARN
  return env;
}

// Daily call scorecard pushed in by the report job: POST /api/feed/scorecard with header X-Feed-Key (app setting SCORECARD_FEED_KEY).
// Body: { date, reps:[...], feedback:[...] }. It runs as the GHL user named by SCORECARD_ADMIN_EMAIL (must be a panel admin).
const jsonOut = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: Buffer.from(JSON.stringify(o)) });
async function scorecardFeed(env, u, headers, bodyBuf) {
  const key = env.SCORECARD_FEED_KEY || "", got = String((headers.get ? headers.get("x-feed-key") : headers["x-feed-key"]) || "");
  const a = Buffer.from(got), b = Buffer.from(key);
  if (key.length < 16 || a.length !== b.length || !timingSafeEqual(a, b)) return jsonOut(401, { error: "Bad or missing feed key." });
  let body; try { body = JSON.parse(bodyBuf.toString("utf8")); } catch { return jsonOut(400, { error: "Send JSON." }); }
  const tok = await sessionForEmail(env, "sales", env.SCORECARD_ADMIN_EMAIL).catch(() => null);
  if (!tok) return jsonOut(500, { error: "SCORECARD_ADMIN_EMAIL is not set or does not match a GHL user." });
  const r = await worker.fetch(new Request(u.origin + "/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify({ ...body, action: "scorecard" }) }), env, { waitUntil() {}, passThroughOnException() {} });
  return { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: Buffer.from(await r.arrayBuffer()) };
}

const ZIP = /json|text|javascript|svg/;
// leads for the mapping guard: the panel's own snapshot as the signed-in user, kept 2 minutes
let mapCache = { t: 0, tok: "", v: null };
async function mapCtx(env, u, headers, rmId) {
  const tok = (headers.get ? headers.get("x-panel-session") : headers["x-panel-session"]) || "";
  if (!mapCache.v || mapCache.tok !== tok || Date.now() - mapCache.t > 120000) {
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    const p = await loadPanel(panelFetch, tok, true);
    mapCache = { t: Date.now(), tok, v: { users: p.first.users || [], leads: (p.leads || []).map(l => ({ id: l.id, cid: l.cid, rm: l.rm || "", arn: l.arn || "", name: l.name || "" })) } };
  }
  return { rmName: ((mapCache.v.users.find(x => x.id === rmId)) || {}).name || "", leads: mapCache.v.leads };
}

export async function handle(env, method, url, headers, bodyBuf) {
  const u = new URL(url);
  const asset = mobileRoute(method, u.pathname); if (asset) return asset;
  if (u.pathname === "/__mirror") return mirrorRoute(env);
  if (u.pathname === "/auth/ms/login" && method === "GET") return msLogin(env, u);
  if (u.pathname === "/auth/ms/callback" && method === "GET") return msCallback(env, u, headers);
  if (u.pathname === "/__health") { // counts and times only, no panel data
    const m = await env.PANEL_KV.get("snap:v1", "json").catch(() => null), b = await env.PANEL_KV.get("snapb:v1", "text").catch(() => null);
    let prog = null; if (b) { try { const x = JSON.parse(b); prog = { rows: (x.rows || []).length, pipeline: (x.pi || 0) + "/" + ((x.pls || []).length) }; } catch { prog = "unreadable"; } }
    const dg = await env.PANEL_KV.get("snapdiag", "json").catch(() => null);
    const ms = await env.PANEL_KV.get("mfdsrc", "json").catch(() => null);
    const o = { ok: true, now: new Date().toISOString(), snapshot: m ? { leads: m.n, syncedAt: new Date(m.at).toISOString(), fullBuild: m.full } : null, building: !!b, progress: prog, lastSync: dg ? Object.assign({}, dg, { at: new Date(dg.at).toISOString() }) : null, mirroring: !!env.MIGRATE_FROM, lastMirror: lastMirror ? new Date(lastMirror).toISOString() : null,
      distributorList: ms ? { file: ms.blob, arns: ms.rows || 0, importedAt: ms.at ? new Date(ms.at).toISOString() : null, importing: !!(ms.busy && Date.now() - ms.busy < 15 * 60 * 1000), error: ms.error || null } : null };
    return { status: 200, headers: { "content-type": "application/json", "cache-control": "no-store" }, body: Buffer.from(JSON.stringify(o)) };
  }
  if (u.pathname === "/api/feed/scorecard" && method === "POST") return scorecardFeed(env, u, headers, bodyBuf);
  if (u.pathname === "/conversion.js" || u.pathname === "/api/conversion" || u.pathname.startsWith("/api/conversion/")) { // Lead conversion page
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    return zip(headers, await conversionRoute(env, u, method, headers, bodyBuf, panelFetch));
  }
  if (u.pathname === "/leadviews.js" || u.pathname.startsWith("/api/leadviews/")) { // New assigned and Sold ↔ Leads views
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    return zip(headers, await leadViewsRoute(env, u, method, headers, panelFetch));
  }
  if (u.pathname === "/clientbase.js" || u.pathname.startsWith("/api/clientbase/")) { // Existing users (SRM Master File) tab and Sold list status filter
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    return zip(headers, await clientBaseRoute(env, u, method, headers, bodyBuf, panelFetch));
  }
  if (u.pathname === "/contactfix.js" || u.pathname.startsWith("/api/contactfix/")) { // CRM contact search, number held by another contact, remove a cross-sell
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    return zip(headers, await contactFixRoute(env, u, method, headers, bodyBuf, panelFetch));
  }
  { const mg = mapGuardRoute(u, method); if (mg) return zip(headers, mg); } // city / bulk mapping skips free clients worked in the last 2 months
  { const ls = leadStatusRoute(u, method); if (ls) return zip(headers, ls); } // one Lead status = panel status + GHL stage, kept in step
  { const fl = freshLeadsRoute(u, method); if (fl) return zip(headers, fl); } // new leads show up without a reload; "Assigned to you, not worked yet"
  if (u.pathname === "/linkgroup.js" || u.pathname.startsWith("/api/linkgroup/")) { // Linked ARNs (one client, several ARNs), unlink / make main, phones and emails
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    return zip(headers, await linkGroupRoute(env, u, method, headers, bodyBuf, panelFetch));
  }
  if (u.pathname === "/callperf.js" || u.pathname.startsWith("/api/callperf/")) { // Call analysis: month / since start / RM performance, and the RM's incentive
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    return zip(headers, await callPerfRoute(env, u, method, headers, bodyBuf, panelFetch));
  }
  if (u.pathname === "/paylink.js" || u.pathname === "/api/paylink" || u.pathname.startsWith("/api/paylink/")) { // payment link: set once, copy / email from the lead page
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    return zip(headers, await payLinkRoute(env, u, method, headers, bodyBuf, panelFetch));
  }
  if (u.pathname === "/quotenote.js" || u.pathname === "/api/quotenote") { // quotation comments for the client, latest-5 revisions, windows keep their place
    const panelFetch = (path, opts) => worker.fetch(new Request(u.origin + path, opts), env, { waitUntil() {}, passThroughOnException() {} });
    const qn = await quoteNoteRoute(env, u, method, headers, bodyBuf, panelFetch); if (qn) return zip(headers, qn);
  }
  // quotation comments: kept per lead and revision once the quotation is made (they go into the quotation email)
  let qnote = null;
  if (method === "POST" && u.pathname === "/api/action" && bodyBuf && bodyBuf.length && /"action"\s*:\s*"quote"/.test(bodyBuf.toString("utf8"))) {
    try { const a = JSON.parse(bodyBuf.toString("utf8")); if (a.action === "quote" && a.meta && typeof a.meta.cnote === "string") qnote = { id: a.id, t: a.meta.cnote }; } catch { /* not JSON */ }
  }
  // city / bulk mapping: leave out free clients worked in the last 2 months, or marked Not interested by the same RM
  let skipped = null;
  if (method === "POST" && u.pathname === "/api/action" && bodyBuf && bodyBuf.length && /"action"\s*:\s*"(assignmany|citybatch)"/.test(bodyBuf.toString("utf8"))) {
    try {
      const a = JSON.parse(bodyBuf.toString("utf8")), rmId = String(a.rm || a.to || "");
      const g = await guardAction(env, a, await mapCtx(env, u, headers, rmId));
      if (g) {
        skipped = g.skipped;
        if ((g.body.ids && !g.body.ids.length) || (g.body.arns && !g.body.arns.length)) return zip(headers, { status: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ ok: true, done: [], held: [], failed: [], skipped })) });
        bodyBuf = Buffer.from(JSON.stringify(g.body));
      }
    } catch (e) { console.error("mapguard", e && e.message); }
  }
  // onboarding form submitted again while it is still going through the steps: the steps start again from desk creation
  let undoResubmit = null;
  if (method === "POST" && u.pathname.startsWith("/onboard/")) { try { undoResubmit = await prepResubmit(env, u, method, bodyBuf); } catch (e) { console.error("otassist", e && e.message); } }
  const init = { method, headers };
  if (!["GET", "HEAD"].includes(method) && bodyBuf && bodyBuf.length) init.body = bodyBuf;
  if (skipped) { const h = new Headers(headers); h.delete("content-length"); init.headers = h; }
  const r = await worker.fetch(new Request(url, init), env, { waitUntil() {}, passThroughOnException() {} });
  let body = Buffer.from(await r.arrayBuffer());
  if (undoResubmit && !r.ok) { try { await undoResubmit(); } catch (e) { console.error("otassist undo", e && e.message); } }
  if (qnote && r.ok) { try { const j = JSON.parse(body.toString("utf8")); if (j && j.quote && j.quote.rev) await saveQuoteNote(env, qnote.id, j.quote.rev, qnote.t, j.quote.by); } catch (e) { console.error("quotenote", e && e.message); } }
  if (skipped && r.ok) { try { const j = JSON.parse(body.toString("utf8")); j.skipped = skipped; body = Buffer.from(JSON.stringify(j)); } catch { /* not JSON */ } }
  const out = {}; r.headers.forEach((v, k) => { out[k] = v; });
  // the Sales Panel page also gets the phone app tags, and loads the Lead conversion and New assigned scripts (before the panel's own scripts)
  if (method === "GET" && u.pathname === "/" && r.status === 200 && /text\/html/.test(out["content-type"] || "")) {
    body = Buffer.from(body.toString("utf8").replace(/^(\s*<!doctype[^>]*>)?/i, m => m + MOBILE_HEAD + '<script src="/conversion.js"></script><script src="/leadviews.js"></script><script src="/clientbase.js"></script><script src="/contactfix.js"></script><script src="/linkgroup.js"></script><script src="/freshleads.js"></script><script src="/leadstatus.js"></script><script src="/mapguard.js"></script><script src="/callperf.js"></script><script src="/paylink.js"></script><script src="/quotenote.js"></script>'));
    delete out["content-length"];
  }
  // team status page: "Your name" offers the team's people
  if (u.pathname.startsWith("/otu/") && /text\/html/.test(out["content-type"] || "")) { let otRec = null; try { const id = (u.pathname.match(/^\/otu\/([A-Za-z0-9_-]+)\./) || [])[1]; otRec = id ? JSON.parse((await env.PANEL_KV.get("ot:" + id)) || "null") : null; } catch { otRec = null; } body = Buffer.from(injectPageJs(body.toString("utf8"), otRec)); delete out["content-length"]; }
  return zip(headers, { status: r.status, headers: out, body });
}

function zip(headers, res) {
  let { status, headers: out, body } = res;
  const ae = (headers.get ? headers.get("accept-encoding") : headers["accept-encoding"]) || "";
  if (body.length > 1024 && /gzip/.test(ae) && ZIP.test(out["content-type"] || "") && !out["content-encoding"]) {
    body = zlib.gzipSync(body); out["content-encoding"] = "gzip"; out["vary"] = "Accept-Encoding";
  }
  return { status, headers: out, body };
}

// ---- moving from Cloudflare: copy the old store across until the GHL links are switched (setting MIGRATE_FROM) ----
async function exportSig(env, ts) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.GHL_SSO_KEY || ""), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const b = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode("export|" + ts)));
  return Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
let lastMirror = 0;
export async function mirror(env) {
  const from = (env.MIGRATE_FROM || "").replace(/\/+$/, ""); if (!from) return { skipped: true };
  const ts = Date.now(), r = await fetch(from + "/__export?ts=" + ts + "&sig=" + encodeURIComponent(await exportSig(env, ts)));
  if (!r.ok) throw new Error("export failed: " + r.status + " " + (await r.text()).slice(0, 200));
  const d = await r.json(), st = env.PANEL_KV, names = Object.keys(d.keys);
  for (const k of names) {
    const e = d.keys[k], opts = e.exp ? { expiration: e.exp } : {};
    if (e.b64 != null) await st.put(k, Buffer.from(e.b64, "base64"), Object.assign(opts, e.meta ? { metadata: e.meta } : {}));
    else await st.put(k, e.text, opts);
  }
  let removed = 0; const have = new Set(names);
  for (const k of await st.keys()) if (!k.startsWith("snap") && !have.has(k)) { await st.delete(k); removed++; }
  lastMirror = Date.now();
  return { copied: names.length, removed, at: new Date(d.at).toISOString() };
}
async function mirrorRoute(env) {
  const j = o => ({ status: 200, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify(o)) });
  if (!env.MIGRATE_FROM) return j({ skipped: "not moving" });
  if (Date.now() - lastMirror < 20000) return j({ skipped: "just ran", at: new Date(lastMirror).toISOString() });
  try { return j(await mirror(env)); } catch (e) { return { status: 502, headers: { "content-type": "application/json" }, body: Buffer.from(JSON.stringify({ error: e.message })) }; }
}

export async function sync(env, log) {
  if (env.MIGRATE_FROM) { try { log("mirror", await mirror(env)); } catch (e) { log("mirror failed", e.message); } }
  const t0 = Date.now(); let mErr = null;
  if (env.MIGRATE_FROM) { /* mirror result already logged above */ }
  try { log("snapshot", await worker.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil() {} })); } catch (e) { mErr = String(e && e.message || e).slice(0, 300); }
  const dg = await env.PANEL_KV.get("snapdiag", "json").catch(() => null);
  if (mErr) await env.PANEL_KV.put("snapdiag", JSON.stringify({ at: Date.now(), ok: false, err: mErr, ms: Date.now() - t0 }));
  else if (!dg || dg.at < t0) await env.PANEL_KV.put("snapdiag", JSON.stringify({ at: Date.now(), ok: true, ms: Date.now() - t0 }));
  // who holds each lead and since when, for the New assigned view
  try { const a = await assignSync(env); if (a.newlyAssigned) log("assignments", a); } catch (e) { log("assignment log failed", e.message); }
  // AMFI Distributor List in Azure Blob → MFD list; only does work when the file has changed
  try { const d = await syncDistributors(env, log); if (!d.unchanged) log("distributors", d); } catch (e) { log("distributor import failed", e.message); }
}
