// Existing Wylth users, from Customer Success's SRM Master File (.xlsx).
// - Server: reads the "Master File_New" sheet (else "Master File"): ARN, partner, Sales RM, SRMs, PE RM, Status
//   (Approved / Inactive / Rejected), OB Date (= user since), City, State, Platform. Kept in the panel store under
//   "srmbase". It gets there two ways: the admin uploads the file in the "Existing users" tab, or, when
//   TRACKER_CONTAINER_SAS_URL is set, the file SRM_BLOB (default "SRM Master File.xlsx") in that container is picked
//   up whenever it changes (checked at most every 10 minutes).
// - Contacts: the admin sees every partner's phone and email. Everyone else sees them only for the 3 longest-standing
//   Approved users of each city (the references RMs may share with prospects). The server strips the rest.
// - Page: an "Existing users" tab (status / city / state / RM filters, city top 3 with contacts, by-city table, CSV),
//   plus a "Wylth status" chip row and Wylth status / User since / Years with us columns in the panel's Sold list.
import { unzip, colIndex, unxml, normArn } from "./pe-tracker.js";
import { loadPanel } from "./leadviews.js";

const KEY = "srmbase";
const BLOB_TTL = 10 * 60 * 1000;
const MAX_UPLOAD = 15 * 1024 * 1024;
export const TOP_N = 3;
let mem = { at: 0, data: null, blobAt: 0 };

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (headers, name) => String((headers && (headers.get ? headers.get(name) : headers[name])) || "");
const txt = v => String(v ?? "").replace(/\s+/g, " ").trim();
const low = s => txt(s).toLowerCase();

// ---------- xlsx ----------
function sheetRows(buf, pick) {
  const meta = unzip(buf, n => n === "xl/workbook.xml" || n === "xl/_rels/workbook.xml.rels" || n === "xl/sharedStrings.xml");
  const wb = meta["xl/workbook.xml"] || "", rels = meta["xl/_rels/workbook.xml.rels"] || "";
  const sheets = [...wb.matchAll(/<sheet\b[^>]*>/g)].map(m => ({ name: unxml((m[0].match(/\bname="([^"]*)"/) || [])[1] || ""), rid: (m[0].match(/\br:id="([^"]*)"/) || [])[1] }));
  if (!sheets.length) throw new HttpError(400, "That file has no sheets.");
  const ss = [...(meta["xl/sharedStrings.xml"] || "").matchAll(/<si>([\s\S]*?)<\/si>/g)].map(m => unxml([...m[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join("")));
  const read = sheet => {
    const relTag = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map(m => m[0]).find(t => t.includes('Id="' + sheet.rid + '"')) || "";
    let target = (relTag.match(/\bTarget="([^"]*)"/) || [])[1] || "";
    if (!target) return [];
    target = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
    const xml = unzip(buf, n => n === target)[target] || "", rows = [];
    for (const rm of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const attrs = cm[1], body = cm[2] || "", ref = (attrs.match(/\br="([A-Z]+\d+)"/) || [])[1];
        if (!ref) continue;
        const i = colIndex(ref); if (i > 60) continue;
        const type = (attrs.match(/\bt="([^"]*)"/) || [])[1], v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        cells[i] = type === "s" ? ss[+v] : type === "inlineStr" ? unxml([...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map(t => t[1]).join("")) : type === "str" || type === "e" ? unxml(v || "") : v != null ? Number(v) : "";
      }
      rows.push(cells);
    }
    return rows;
  };
  return { sheets, read, pick: pick(sheets) };
}

// Excel day number or text (dd/mm/yyyy, dd-mm-yyyy, yyyy-mm-dd) → yyyy-mm-dd
export function excelDate(v) {
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 864e5).toISOString().slice(0, 10);
  const s = txt(v);
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[1] + "-" + m[2] + "-" + m[3];
  m = s.match(/^(\d{1,2})[\/.-](\d{1,2})[\/.-](\d{4})/); if (m) return m[3] + "-" + m[2].padStart(2, "0") + "-" + m[1].padStart(2, "0");
  return "";
}
const statusOf = v => { const s = low(v); return !s ? "Unknown" : s.charAt(0).toUpperCase() + s.slice(1); };
const titleCase = v => txt(v).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
// one name per city, so its top 3 are counted together
const CITY_ALIAS = { "bangalore": "Bengaluru", "brihanmumbai": "Mumbai", "mumbai suburban": "Mumbai", "mumbai surbrban": "Mumbai", "bombay": "Mumbai", "gurugram": "Gurgaon", "new delhi": "Delhi", "poona": "Pune", "baroda": "Vadodara" };
export const cityName = v => CITY_ALIAS[low(v)] || titleCase(v);
const phoneOf = v => { const d = String(typeof v === "number" ? Math.trunc(v) : v ?? "").replace(/\D/g, ""); return d.length >= 10 ? "+91 " + d.slice(-10) : ""; };

export function parseSrmMaster(buf) {
  const { read, pick, sheets } = sheetRows(buf, ss => ss.find(s => /^master file_new$/i.test(s.name.trim())) || ss.find(s => /^master file$/i.test(s.name.trim())) || null);
  const tryOrder = pick ? [pick] : sheets;
  for (const sheet of tryOrder) {
    const rows = read(sheet);
    const hi = rows.findIndex(r => r && r.some(c => /^(arn codes?|broker ?code)$/i.test(txt(c))) && r.some(c => /^pri srm$/i.test(txt(c))));
    if (hi < 0) continue;
    const h = rows[hi].map(low), col = (...names) => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
    const C = { arn: col("arn codes", "arn code", "brokercode", "broker code"), partner: col("partner name"), mob: col("mob no", "mobile"), salesRm: col("sales rm"),
      pri: col("pri srm"), sec: col("sec srm"), pe: col("pe rm"), status: col("status"), ob: col("ob date"), city: col("city"), state: col("state"), platform: col("platform"), narn: col("# arn") };
    const g = (r, i) => (i >= 0 ? r[i] : "");
    const seen = new Set(), list = [];
    for (const r of rows.slice(hi + 1)) {
      if (!r) continue;
      const raw = txt(g(r, C.arn)), arn = normArn(raw);
      if (!arn || arn.length < 3 || seen.has(arn)) continue;
      seen.add(arn);
      list.push({ arn, code: /^arn/i.test(raw) ? raw.toUpperCase().replace(/\s+/g, "") : "ARN-" + arn, partner: txt(g(r, C.partner)).slice(0, 140), phone: phoneOf(g(r, C.mob)), email: "",
        salesRm: txt(g(r, C.salesRm)), priSrm: txt(g(r, C.pri)), secSrm: txt(g(r, C.sec)), peRm: txt(g(r, C.pe)), status: statusOf(g(r, C.status)),
        since: excelDate(g(r, C.ob)), city: cityName(g(r, C.city)), state: cityName(g(r, C.state)), platform: txt(g(r, C.platform)), arns: Number(g(r, C.narn)) || 0 });
    }
    if (list.length) return { sheet: sheet.name, rows: list };
  }
  throw new HttpError(400, "No sheet with ARN Codes / Pri SRM columns was found. Upload the SRM Master File.");
}

// Partner emails are not in the SRM file: take them from the AMFI distributor list the panel already keeps (mfd:00…mfd:99).
async function addEmails(env, rows) {
  const by = {};
  rows.forEach(r => (by[r.arn.slice(-2).padStart(2, "0")] ||= []).push(r));
  await Promise.all(Object.entries(by).map(async ([bk, rs]) => {
    const m = await env.PANEL_KV.get("mfd:" + bk, "json").catch(() => null);
    if (!m) return;
    rs.forEach(r => { const x = m[r.arn]; if (x && x.email && !r.email) r.email = String(x.email).toLowerCase(); });
  }));
}

export async function importSrm(env, buf, file, source) {
  if (!buf || buf.length < 100) throw new HttpError(400, "Choose the SRM Master File (.xlsx).");
  let parsed;
  try { parsed = parseSrmMaster(buf); } catch (e) { throw e.status ? e : new HttpError(400, "That is not the SRM Master File (.xlsx): " + (e.message || e)); }
  const { sheet, rows } = parsed;
  await addEmails(env, rows);
  const data = { file: file || "SRM Master File.xlsx", sheet, source: source || "upload", at: new Date().toISOString(), rows };
  await env.PANEL_KV.put(KEY, JSON.stringify(data));
  mem = { at: Date.now(), data, blobAt: mem.blobAt };
  return data;
}

async function fromBlob(env, fetchImpl) {
  const sas = env.TRACKER_CONTAINER_SAS_URL;
  if (!sas || Date.now() - mem.blobAt < BLOB_TTL) return;
  mem.blobAt = Date.now();
  try {
    const u = new URL(sas);
    u.pathname = u.pathname.replace(/\/+$/, "") + "/" + encodeURIComponent(env.SRM_BLOB || "SRM Master File.xlsx");
    const r = await fetchImpl(u);
    if (!r.ok) return; // no file there: the admin upload is used
    const stamp = r.headers.get("etag") || r.headers.get("last-modified") || "";
    if (stamp && mem.data && mem.data.blobStamp === stamp) return;
    const data = await importSrm(env, Buffer.from(await r.arrayBuffer()), env.SRM_BLOB || "SRM Master File.xlsx", "blob");
    if (stamp) { data.blobStamp = stamp; await env.PANEL_KV.put(KEY, JSON.stringify(data)); }
  } catch (e) { console.error("srm_blob", e && e.message); }
}

export async function loadSrm(env, fetchImpl = fetch) {
  if (!mem.data || Date.now() - mem.at > 60000) mem = { at: Date.now(), data: await env.PANEL_KV.get(KEY, "json").catch(() => null), blobAt: mem.blobAt };
  await fromBlob(env, fetchImpl);
  return mem.data;
}

// rank 1..3 = the longest-standing Approved users of each city (oldest OB date first)
export function rankTop(rows, n = TOP_N) {
  const by = {};
  rows.filter(r => r.status === "Approved" && r.since && r.city).forEach(r => (by[r.city.toLowerCase()] ||= []).push(r));
  const rank = new Map();
  Object.values(by).forEach(list => list.sort((a, b) => a.since.localeCompare(b.since) || a.partner.localeCompare(b.partner)).slice(0, n).forEach((r, i) => rank.set(r.arn, i + 1)));
  return rank;
}
export function viewRows(data, seeAll) {
  const rank = rankTop(data.rows);
  return data.rows.map(r => {
    const top = rank.get(r.arn) || 0, o = Object.assign({}, r, { top });
    if (!seeAll && !top) { o.phone = ""; o.email = ""; }
    return o;
  });
}

export async function clientBaseRoute(env, u, method, headers, bodyBuf, panelFetch, fetchImpl = fetch) {
  if (u.pathname === "/clientbase.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  try {
    const token = header(headers, "x-panel-session");
    const { first } = await loadPanel(panelFetch, token, false);
    const admin = first.me.role === "admin";
    if (u.pathname === "/api/clientbase/list" && method === "GET") {
      const data = await loadSrm(env, fetchImpl);
      if (!data) return out(200, { rows: [], empty: true, admin, today: new Date(Date.now() + 19800000).toISOString().slice(0, 10) });
      return out(200, { rows: viewRows(data, admin), admin, file: data.file, sheet: data.sheet, at: data.at, source: data.source, topN: TOP_N, today: new Date(Date.now() + 19800000).toISOString().slice(0, 10) });
    }
    if (u.pathname === "/api/clientbase/upload" && method === "POST") {
      if (!admin) throw new HttpError(403, "Only the admin can upload the SRM Master File.");
      if (bodyBuf && bodyBuf.length > MAX_UPLOAD) throw new HttpError(413, "That file is too big.");
      const name = decodeURIComponent(header(headers, "x-file-name") || "SRM Master File.xlsx").slice(0, 120);
      const data = await importSrm(env, bodyBuf, name, "upload");
      const c = {}; data.rows.forEach(r => { c[r.status] = (c[r.status] || 0) + 1; });
      return out(200, { ok: true, rows: data.rows.length, sheet: data.sheet, byStatus: c, withEmail: data.rows.filter(r => r.email).length });
    }
    return out(404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error("clientbase_error", e && e.message);
    return out(e.status || 500, { error: e.status ? e.message : "Something went wrong." });
  }
}

export const _resetForTests = () => { mem = { at: 0, data: null, blobAt: 0 }; };

// ---------- page ----------
function clientMain() {
  const realFetch = window.fetch.bind(window);
  let token = "", checked = "", D = null, view = null, tab = null, maps = null, sst = "all";
  const st = { status: "Approved", city: "", state: "", rm: "", q: "", panel: "", sort: "since", dir: 1, limit: 300 };
  window.fetch = function (input, init) {
    try {
      const h = new Headers((init && init.headers) || (input && input.headers) || {}).get("x-panel-session");
      if (h) { token = h; if (checked !== h) { checked = h; setTimeout(load, 0); } }
    } catch (e) { /* never get in the panel's way */ }
    return realFetch(input, init);
  };
  const api = async (path, opts) => {
    const r = await realFetch(path, Object.assign({}, opts, { headers: Object.assign({ "X-Panel-Session": token }, (opts && opts.headers) || {}) }));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
    return j;
  };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const dmy = d => d ? new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }) : "";
  const today = () => (D && D.today) || new Date().toISOString().slice(0, 10);
  const months = d => { if (!d) return -1; const a = d.split("-").map(Number), b = today().split("-").map(Number); return Math.max(0, (b[0] - a[0]) * 12 + (b[1] - a[1]) - (b[2] < a[2] ? 1 : 0)); };
  const ageTxt = d => { const m = months(d); return m < 0 ? "" : m < 12 ? m + " mo" : Math.floor(m / 12) + " yr" + (m % 12 ? " " + (m % 12) + " mo" : ""); };
  const years = d => { const m = months(d); return m < 0 ? 0 : Math.round(m / 12 * 10) / 10; };
  const STATUSES = ["Approved", "Inactive", "Rejected"], NOT = "Not in SRM file";

  // ---- matching panel leads to the SRM file: ARN first, then phone ----
  const arnNo = a => { const m = String(a || "").match(/[0-9]+/g); return m ? m.reduce((x, y) => y.length > x.length ? y : x).replace(/^0+/, "") : ""; };
  const ph10 = p => { const d = String(p || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
  function build() {
    maps = { arn: new Map(), phone: new Map() };
    (D && D.rows || []).forEach(r => { maps.arn.set(r.arn, r); });
    (D && D.rows || []).forEach(r => { const p = ph10(r.phone); if (p && !maps.phone.has(p)) maps.phone.set(p, r); });
  }
  const recOf = l => { if (!maps || !l) return null; const a = arnNo(l.arn); return (a && a.length >= 3 && maps.arn.get(a)) || (D.admin && maps.phone.get(ph10(l.phone))) || null; };
  const statusOfLead = l => { const r = recOf(l); return r ? r.status : NOT; };
  const pill = s => '<span class="cb-pill cb-' + esc(String(s).split(" ")[0]) + '">' + esc(s) + "</span>";

  // ---- the other way round: where each SRM partner sits in the sales panel (Sold list / pipeline / not there) ----
  const STAGE = { fresh: "Fresh prospect", follow: "Follow-up", cold: "Cold follow-up", demo: "Demo done", quote: "Quotation sent", final: "Final stage", sold: "Sold", lost: "Lost" };
  const PANEL = { sold: "In Sold list", pipe: "In pipeline, not marked sold", none: "Not in the sales panel" };
  let lix = null, lixN = -1;
  const panelLeads = () => { try { return typeof leads !== "undefined" && Array.isArray(leads) ? leads : []; } catch (e) { return []; } };
  function leadIndex() {
    const L = panelLeads(); if (lix && lixN === L.length) return lix;
    lixN = L.length; lix = { arn: new Map(), phone: new Map() };
    const put = (m, k, l) => { if (!k) return; const o = m.get(k); if (!o || (o.status !== "sold" && l.status === "sold")) m.set(k, l); };
    L.forEach(l => { const a = arnNo(l.arn); if (a && a.length >= 3) put(lix.arn, a, l); put(lix.phone, ph10(l.phone), l); });
    return lix;
  }
  const leadOf = r => { const x = leadIndex(), a = r.arn && x.arn.get(r.arn), p = x.phone.get(ph10(r.phone)); return (a && a.status === "sold" && a) || (p && p.status === "sold" && p) || a || p || null; };
  const panelOf = r => { const l = leadOf(r); return !l ? "none" : l.status === "sold" ? "sold" : "pipe"; };
  window.CB_PANEL_OF = panelOf;

  // ---- hooks used by the panel's Sold list ----
  window.CB_SOLD_SPECS = () => !D || D.empty ? [] : [
    { k: "wst", label: "Wylth status", t: "enum", get: l => statusOfLead(l), opts: () => STATUSES.concat(["Unknown", NOT]), cell: l => "<td>" + pill(statusOfLead(l)) + "</td>" },
    { k: "wsince", label: "User since", get: l => { const r = recOf(l); return r && r.since ? dmy(r.since) : ""; }, sk: l => { const r = recOf(l); return r && r.since || ""; }, cell: l => { const r = recOf(l); return '<td class="mono">' + (r && r.since ? esc(dmy(r.since)) : "") + "</td>"; } },
    { k: "wage", label: "Years with us", t: "num", num: true, get: l => { const r = recOf(l); return r && r.since ? years(r.since) : 0; }, cell: l => { const r = recOf(l); return '<td class="num">' + (r && r.since ? esc(ageTxt(r.since)) : "") + "</td>"; } }
  ];
  window.CB_SOLD_KEEP = l => sst === "all" || !D || D.empty || statusOfLead(l) === sst;
  window.CB_SOLD_BAR = all => {
    if (!D || D.empty) return "";
    const c = {}; (all || []).forEach(l => { const s = statusOfLead(l); c[s] = (c[s] || 0) + 1; });
    const b = (k, t) => '<button class="btn small" data-cbsst="' + esc(k) + '" aria-pressed="' + (sst === k) + '"' + (sst === k ? ' style="background:var(--accent);color:var(--accent-ink);border-color:var(--accent)"' : "") + ">" + esc(t) + "</button>";
    return '<div class="gridbar" style="margin:0 0 8px;flex-wrap:wrap;gap:6px;align-items:center"><strong>Wylth status:</strong>' + b("all", "All (" + (all || []).length + ")") +
      STATUSES.concat(["Unknown", NOT]).filter(s => c[s] || STATUSES.includes(s)).map(s => b(s, s + " (" + (c[s] || 0) + ")")).join("") +
      '<span class="sub">From the SRM Master File. Only Approved users are live on Wylth and can be shared as references.</span></div>';
  };
  document.addEventListener("click", e => {
    const b = e.target.closest && e.target.closest("[data-cbsst]");
    if (!b) return;
    e.preventDefault(); e.stopPropagation(); sst = b.dataset.cbsst; rerender();
  }, true);
  // redraw the panel's current view: its render() when it is global, else re-click the Sold list's chosen month chip
  const rerender = () => {
    try {
      if (typeof window.render === "function") return window.render();
      const m = document.querySelector('[data-smchip][aria-pressed="true"]'); if (m) m.click();
    } catch (e) { /* the panel redraws itself on the next change */ }
  };

  async function load() {
    try { D = await api("/api/clientbase/list"); } catch (e) { return; }
    build();
    if (!document.getElementById("cb-style")) { const s = style(); s.id = "cb-style"; document.head.append(s); }
    install(); rerender();
    if (!load.watch) {
      load.watch = true; let busy = false;
      new MutationObserver(() => { if (busy) return; busy = true; requestAnimationFrame(() => { try { install(); } finally { busy = false; } }); })
        .observe(document.body, { childList: true, subtree: true });
    }
  }
  function style() {
    return el("style", "", [
      ".cb-tab{cursor:pointer}",
      ".cb-view{position:fixed;left:0;right:0;bottom:0;z-index:9400;overflow:auto;background:#f7f9fb;color:#1f2937;font:13px system-ui,sans-serif;padding:16px 20px}",
      ".cb-view h2{font-size:19px;margin:0}.cb-view h3{font-size:14px;margin:0 0 8px}",
      ".cb-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:space-between;margin-bottom:12px}",
      ".cb-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px}.cb-filters label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#6b7280}",
      ".cb-view select,.cb-view input,.cb-view button{font:inherit;padding:6px 9px;border:1px solid #d5dbe3;border-radius:8px;background:#fff;color:#1f2937}",
      ".cb-view button{cursor:pointer}.cb-view button.pri{background:#0e9f8e;border-color:#0e9f8e;color:#fff}",
      ".cb-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:12px}",
      ".cb-card{background:#fff;border:1px solid #e3e8ee;border-radius:10px;padding:12px 14px;margin-bottom:12px;overflow-x:auto}",
      ".cb-kpis .cb-card{margin:0;border-top:3px solid #94a3b8;cursor:pointer}.cb-kpis .on{outline:2px solid #0e9f8e}.cb-kpis .Approved{border-top-color:#16a34a}.cb-kpis .Inactive{border-top-color:#d97706}.cb-kpis .Rejected{border-top-color:#dc2626}.cb-num{font-size:22px;font-weight:700;margin-top:4px}",
      ".cb-muted{color:#6b7280}.cb-view table{border-collapse:collapse;width:100%}",
      ".cb-view th,.cb-view td{text-align:left;white-space:nowrap;padding:6px 9px;border-bottom:1px solid #eef1f4}.cb-view th{color:#6b7280;font-size:11px;text-transform:uppercase;cursor:pointer;user-select:none}",
      ".cb-view .r{text-align:right}.cb-click{cursor:pointer}.cb-click:hover{background:#eefaf8}",
      ".cb-pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11px;font-weight:600;background:#eef1f4;color:#475569}.cb-Approved{background:#dcfce7;color:#166534}.cb-Inactive{background:#fef3c7;color:#92400e}.cb-Rejected{background:#fee2e2;color:#991b1b}",
      ".cb-top{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px}.cb-top>div{border:1px solid #e3e8ee;border-left:4px solid #0e9f8e;border-radius:10px;padding:10px 12px;background:#fbfefd}",
      ".cb-top .rk{font-size:11px;color:#0e9f8e;font-weight:700;text-transform:uppercase}.cb-top .nm{font-size:15px;font-weight:700;margin:2px 0}.cb-top a{color:#0b7f71}"
    ].join(""));
  }
  const tabBar = () => document.getElementById("tabs") || document.querySelector('[role="tablist"]');
  function install() {
    const bar = tabBar();
    if (!bar || (tab && tab.isConnected && tab.parentNode === bar)) return;
    if (tab) tab.remove();
    const sample = bar.querySelector('[role="tab"]:not(.nv-tab):not(.cb-tab)');
    tab = el("button", (sample ? sample.className + " " : "") + "cb-tab", "Existing users");
    tab.type = "button"; tab.setAttribute("role", "tab"); tab.setAttribute("aria-selected", "false");
    tab.title = "Wylth's existing users from the SRM Master File: status, user since, and the longest-standing users per city";
    tab.onclick = e => { e.stopPropagation(); open(); };
    bar.append(tab);
    if (!bar.dataset.cbWatch) { bar.dataset.cbWatch = "1"; bar.addEventListener("click", e => { if (!e.target.closest || !e.target.closest(".cb-tab")) close(); }, true); }
  }
  function close() { if (view && view.style.display !== "none") { view.style.display = "none"; tab && tab.setAttribute("aria-selected", "false"); } }
  function place() { const bar = tabBar(), r = bar && bar.getBoundingClientRect(); view.style.top = (r && r.bottom > 0 && r.bottom < window.innerHeight / 2 ? Math.round(r.bottom) : 0) + "px"; }
  async function open() {
    if (!view) { view = el("div", "cb-view"); document.body.append(view); window.addEventListener("resize", () => view.style.display !== "none" && place()); }
    view.style.display = ""; place(); tab && tab.setAttribute("aria-selected", "true");
    if (!D || Date.now() - (D.loaded || 0) > 300e3) { view.replaceChildren(el("p", "cb-muted", "Loading…")); try { D = await api("/api/clientbase/list"); D.loaded = Date.now(); build(); } catch (e) { view.replaceChildren(el("p", "", e.message)); return; } }
    draw();
  }
  function select(label, opts, val, on, all) {
    const w = el("label", "", label), s = el("select");
    if (all !== false) { const o = el("option", "", all || "All"); o.value = ""; s.append(o); }
    opts.forEach(x => { const o = el("option", "", Array.isArray(x) ? x[1] : x); o.value = Array.isArray(x) ? x[0] : x; s.append(o); });
    s.value = val; s.onchange = () => on(s.value); w.append(s); return w;
  }
  function csv(name, heads, rows) {
    const q = v => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const blob = new Blob(["\ufeff" + [heads, ...rows].map(r => r.map(q).join(",")).join("\n")], { type: "text/csv" });
    const a = el("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  }
  function contact(r) {
    const w = el("span");
    if (r.phone) { const a = el("a", "", r.phone); a.href = "tel:" + r.phone.replace(/\s/g, ""); w.append(a); }
    if (r.phone && r.email) w.append(" · ");
    if (r.email) { const a = el("a", "", r.email); a.href = "mailto:" + r.email; w.append(a); }
    return w;
  }
  function upload() {
    const f = el("input"); f.type = "file"; f.accept = ".xlsx";
    f.onchange = async () => {
      const file = f.files && f.files[0]; if (!file) return;
      view.prepend(el("p", "cb-muted", "Reading " + file.name + "…"));
      try {
        const j = await api("/api/clientbase/upload", { method: "POST", body: await file.arrayBuffer(), headers: { "X-File-Name": encodeURIComponent(file.name), "content-type": "application/octet-stream" } });
        alertMsg = j.rows + " partners loaded from sheet \u201C" + j.sheet + "\u201D (" + Object.entries(j.byStatus).map(([k, v]) => k + " " + v).join(", ") + "; " + j.withEmail + " with an email from the AMFI list).";
        D = await api("/api/clientbase/list"); D.loaded = Date.now(); build(); draw(); rerender();
      } catch (e) { alertMsg = "Upload failed: " + e.message; draw(); }
    };
    f.click();
  }
  let alertMsg = "";
  function draw() {
    const top0 = view.scrollTop;
    view.replaceChildren();
    const bar = el("div", "cb-bar"), right = el("div"), back = el("button", "", "Back to panel");
    back.type = "button"; back.onclick = close;
    const title = el("div"); title.append(el("h2", "", "Existing Wylth users"), el("div", "cb-muted", D.empty ? "No SRM Master File loaded yet." : "From " + D.file + " (" + D.sheet + "), loaded " + new Date(D.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) + ". " + D.rows.length + " partners."));
    if (D.admin) { const u = el("button", "pri", D.empty ? "Upload SRM Master File" : "Upload a newer SRM Master File"); u.type = "button"; u.onclick = upload; right.append(u, " "); }
    right.append(back); bar.append(title, right); view.append(bar);
    if (alertMsg) { const p = el("p", "cb-card", alertMsg); view.append(p); }
    if (D.empty) { view.append(el("p", "", D.admin ? "Upload the SRM Master File (Customer Success → SRM Master File.xlsx) to fill this page and the Wylth status filter in Sold clients." : "The admin has not uploaded the SRM Master File yet.")); return; }
    const rows = D.rows;
    // status cards
    const kp = el("div", "cb-kpis"), cnt = s => rows.filter(r => r.status === s).length;
    [["", "All partners", rows.length]].concat(STATUSES.concat(rows.some(r => r.status === "Unknown") ? ["Unknown"] : []).map(s => [s, s, cnt(s)])).forEach(([k, t, n]) => {
      const d = el("div", "cb-card " + k + (st.status === k ? " on" : "")); d.append(el("div", "cb-muted", t), el("div", "cb-num", n.toLocaleString("en-IN")));
      d.onclick = () => { st.status = k; st.limit = 300; draw(); }; kp.append(d);
    });
    view.append(kp);
    // SRM vs Sold list: why the counts differ, and which partners to fix
    const hasLeads = panelLeads().length > 0;
    if (hasLeads) {
      const base = rows.filter(r => !st.status || r.status === st.status), pc = { sold: 0, pipe: 0, none: 0 };
      base.forEach(r => { pc[panelOf(r)]++; });
      const sc = el("div", "cb-card"), chips = el("div"); chips.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 6px";
      sc.append(el("h3", "", (st.status || "All") + " partners in the SRM file vs the sales panel"));
      [["", "All (" + base.length + ")"]].concat(Object.keys(PANEL).map(k => [k, PANEL[k] + " (" + pc[k] + ")"])).forEach(([k, t]) => {
        const b = el("button", st.panel === k ? "pri" : "", t); b.type = "button"; b.onclick = () => { st.panel = k; st.limit = 300; draw(); }; chips.append(b);
      });
      sc.append(chips, el("div", "cb-muted", D.admin
        ? "The Sold list shows only leads marked Sold in the sales pipeline. The SRM file holds every partner Customer Success has onboarded since 2022. \u201CIn pipeline\u201D partners are live on Wylth but their lead still sits in Follow-up, Demo or Quotation: open the lead and mark it sold with the real payment dates. \u201CNot in the sales panel\u201D partners were onboarded before the panel or outside it, so they never had a lead."
        : "Matched against your own leads only. \u201CIn pipeline\u201D partners are live on Wylth but your lead is not marked sold yet: open it and mark it sold with the real payment dates."));
      view.append(sc);
    }
    // filters
    const uniq = f => [...new Set(rows.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const cityCount = {}; rows.forEach(r => { if (r.city) cityCount[r.city] = (cityCount[r.city] || 0) + 1; });
    const fl = el("div", "cb-filters"), set = k => v => { st[k] = v; st.limit = 300; draw(); };
    fl.append(
      select("Status", STATUSES.concat(["Unknown"]), st.status, set("status")),
      select("City", Object.keys(cityCount).sort((a, b) => cityCount[b] - cityCount[a] || a.localeCompare(b)).map(c => [c, c + " (" + cityCount[c] + ")"]), st.city, set("city")),
      select("State", uniq(r => r.state), st.state, set("state")),
      select("Sales RM", uniq(r => r.salesRm), st.rm, set("rm")));
    if (hasLeads) fl.append(select("Sales panel", Object.keys(PANEL).map(k => [k, PANEL[k]]), st.panel, set("panel")));
    const sw = el("label", "", "Search"), si = el("input"); si.type = "search"; si.placeholder = "Partner, ARN, SRM"; si.value = st.q;
    let t = 0; si.oninput = () => { clearTimeout(t); t = setTimeout(() => { st.q = si.value; st.limit = 300; draw(); const n = view.querySelector('input[type="search"]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }, 300); };
    sw.append(si); fl.append(sw);
    const exp = el("button", "", "Download CSV"); exp.type = "button"; fl.append(exp);
    view.append(fl);
    // longest-standing users of the chosen city
    const topCard = el("div", "cb-card");
    if (st.city) {
      const tops = rows.filter(r => r.top && r.city === st.city).sort((a, b) => a.top - b.top);
      topCard.append(el("h3", "", "Longest-standing Wylth users in " + st.city), el("div", "cb-muted", "Approved users with us the longest. You may share these as references with prospects in " + st.city + "."));
      const g = el("div", "cb-top"); g.style.marginTop = "8px";
      tops.forEach(r => {
        const c = el("div"); c.append(el("div", "rk", "#" + r.top + " · with us " + ageTxt(r.since)), el("div", "nm", r.partner), el("div", "cb-muted", r.code + " · user since " + dmy(r.since) + (r.salesRm ? " · Sales RM " + r.salesRm : "") + (r.priSrm ? " · SRM " + r.priSrm : "")));
        const ct = el("div"); ct.style.marginTop = "6px"; ct.append(r.phone || r.email ? contact(r) : el("span", "cb-muted", "No phone or email on file")); c.append(ct); g.append(c);
      });
      if (!tops.length) g.append(el("div", "cb-muted", "No Approved users with a user-since date in " + st.city + "."));
      topCard.append(g);
    } else {
      topCard.append(el("h3", "", "Longest-standing users by city"), el("div", "cb-muted", "Pick a city (or click a row) to see its 3 longest-standing Approved users with their phone and email."));
      const by = {}; rows.filter(r => r.status === "Approved" && r.city).forEach(r => { (by[r.city] ||= []).push(r); });
      const list = Object.entries(by).map(([c, rs]) => ({ c, n: rs.length, state: rs[0].state, first: rs.filter(r => r.top === 1)[0] })).sort((a, b) => b.n - a.n).slice(0, 25);
      const tb = el("table"), hr = el("tr"); ["City", "State", "Approved users", "Longest-standing user", "User since"].forEach((h, i) => hr.append(el("th", i === 2 ? "r" : "", h))); tb.append(hr);
      list.forEach(x => { const tr = el("tr", "cb-click"); tr.onclick = () => { st.city = x.c; st.limit = 300; draw(); view.scrollTop = 0; };
        [x.c, x.state, x.n, x.first ? x.first.partner : "", x.first ? dmy(x.first.since) : ""].forEach((v, i) => tr.append(el("td", i === 2 ? "r" : "", String(v)))); tb.append(tr); });
      const sc = el("div"); sc.style.marginTop = "8px"; sc.append(tb); topCard.append(sc, el("div", "cb-muted", "Top 25 cities by Approved users. Use the City filter for the others."));
    }
    view.append(topCard);
    // full list
    const q = st.q.trim().toLowerCase();
    let list = rows.filter(r => (!st.status || r.status === st.status) && (!st.city || r.city === st.city) && (!st.state || r.state === st.state) && (!st.rm || r.salesRm === st.rm) && (!hasLeads || !st.panel || panelOf(r) === st.panel) &&
      (!q || [r.partner, r.code, r.arn, r.salesRm, r.priSrm, r.secSrm, r.peRm, r.city].some(v => String(v || "").toLowerCase().includes(q))));
    const K = { partner: r => r.partner, city: r => r.city, since: r => r.since || "9999", status: r => r.status, rm: r => r.salesRm, srm: r => r.priSrm };
    list = list.slice().sort((a, b) => st.dir * String(K[st.sort](a)).localeCompare(String(K[st.sort](b))));
    const showC = D.admin || list.some(r => r.phone || r.email);
    const heads = [["Partner", "partner"], ["ARN", ""], ["City", "city"], ["State", ""], ["Status", "status"], ["User since", "since"], ["With us", "since"], ["Sales RM", "rm"], ["Primary SRM", "srm"], ["Secondary SRM", ""], ["Platform", ""]].concat(hasLeads ? [["Sales panel", ""]] : [], showC ? [["Contact", ""]] : []);
    const c = el("div", "cb-card"); c.append(el("h3", "", list.length.toLocaleString("en-IN") + " partner" + (list.length === 1 ? "" : "s")));
    if (!D.admin) c.append(el("div", "cb-muted", "Phone and email show only for each city's 3 longest-standing Approved users."));
    const tb = el("table"), hr = el("tr");
    heads.forEach(([h, k]) => { const th = el("th", "", h + (k && st.sort === k && h !== "With us" ? (st.dir > 0 ? " ▲" : " ▼") : "")); if (k) th.onclick = () => { st.dir = st.sort === k ? -st.dir : 1; st.sort = k; draw(); }; hr.append(th); });
    tb.append(hr);
    list.slice(0, st.limit).forEach(r => {
      const tr = el("tr"), td = (v, cls) => { const x = el("td", cls || ""); if (v instanceof Node) x.append(v); else x.textContent = v == null ? "" : String(v); tr.append(x); };
      const p = el("span"); p.innerHTML = pill(r.status);
      td(r.partner + (r.top ? " ★" : "")); td(r.code); td(r.city); td(r.state); td(p); td(dmy(r.since)); td(ageTxt(r.since)); td(r.salesRm); td(r.priSrm); td(r.secSrm); td(r.platform);
      if (hasLeads) {
        const l = leadOf(r), w = el("span");
        if (!l) w.append(el("span", "cb-muted", D.admin ? "Not in panel" : "\u2014"));
        else {
          const a = el("a", "", (STAGE[l.status] || l.status) + (l.status === "sold" && l.sold && l.sold.date ? " \u00B7 " + dmy(l.sold.date) : ""));
          a.href = "#"; a.title = "Open this lead"; a.style.color = l.status === "sold" ? "#166534" : "#92400e";
          a.onclick = e => { e.preventDefault(); close(); try { openLead(l.id); } catch (x) { /* panel not ready */ } };
          w.append(a);
        }
        td(w);
      }
      if (showC) td(r.phone || r.email ? contact(r) : "");
      tb.append(tr);
    });
    const box = el("div"); box.style.overflowX = "auto"; box.append(tb); c.append(box);
    if (list.length > st.limit) { const more = el("button", "", "Show more (" + (list.length - st.limit) + " left)"); more.type = "button"; more.onclick = () => { st.limit += 500; draw(); }; c.append(more); }
    c.append(el("div", "cb-muted", "★ = one of the 3 longest-standing Approved users in that city."));
    view.append(c);
    exp.onclick = () => csv("wylth-existing-users.csv", ["Partner", "ARN", "City", "State", "Status", "User since", "Years with us", "Sales RM", "Primary SRM", "Secondary SRM", "PE RM", "Platform", "City top 3"].concat(hasLeads ? ["Sales panel", "Lead stage"] : [], showC ? ["Phone", "Email"] : []),
      list.map(r => { const l = hasLeads ? leadOf(r) : null; return [r.partner, r.code, r.city, r.state, r.status, r.since, years(r.since), r.salesRm, r.priSrm, r.secSrm, r.peRm, r.platform, r.top || ""]
        .concat(hasLeads ? [PANEL[panelOf(r)], l ? (STAGE[l.status] || l.status) : ""] : [], showC ? [r.phone, r.email] : []); }));
    view.scrollTop = top0;
  }
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
