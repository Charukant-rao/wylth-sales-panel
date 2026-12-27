// Existing Wylth users, from Customer Success's SRM Master File (.xlsx).
// - Server: reads the "Master File_New" sheet (else "Master File"): ARN, partner, Sales RM, SRMs, PE RM, Status
//   (Approved / Inactive / Rejected), OB Date (= user since), City, State, Platform. Kept in the panel store under
//   "srmbase". Every other filled column of the sheet is kept as well (r.x, labels in data.xcols).
//   It gets there two ways: the admin uploads the file in the Client directory tab, or, when
//   TRACKER_CONTAINER_SAS_URL is set, the file SRM_BLOB (default "SRM Master File.xlsx") in that container is picked
//   up whenever it changes (checked at most every 10 minutes).
// - Contacts: the admin sees every partner's phone and email. Everyone else sees them only for the 3 longest-standing
//   Approved users of each city (the references RMs may share with prospects). The server strips the rest.
//   Remarks are cleaned of phone numbers and emails for everyone but the admin.
// - Page: no tab of its own. It draws the panel's Client directory tab (window.CB_DIR_HTML): the SRM file merged with the
//   sold clients the panel already lists (by ARN), status cards, filters, the chosen city's top 3 with contacts, CSV.
//   The top search box filters it. With "View as" someone else, the admin sees what that person would see.
//   It also adds a "Wylth status" chip row and Wylth status / User since / Years with us columns to the Sold list.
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
export const cityName = v => /^(null|#n\/a|n\/a|na|-|0)$/i.test(txt(v)) ? "" : CITY_ALIAS[low(v)] || titleCase(v);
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
    // every other column of the file is kept too (product interest, platforms, apps, calling status, remarks...)
    const known = new Set(Object.values(C).filter(i => i >= 0)), xcol = [], used = {};
    rows[hi].forEach((raw, i) => {
      if (known.has(i)) return;
      let lab = txt(raw);
      if (/^\d{8}$/.test(lab)) lab = "Remarks " + lab.slice(0, 2) + "-" + lab.slice(2, 4) + "-" + lab.slice(4);
      else if (/^column\d*$/i.test(lab) || !lab) lab = "Remarks";
      else if (/^status$/i.test(lab)) lab = "FD calling status"; // the second Status column sits after FD Calling Date
      used[lab] = (used[lab] || 0) + 1;
      if (used[lab] > 1) lab += " (" + used[lab] + ")";
      xcol.push({ i, lab, date: /date/i.test(lab) && !/remark/i.test(lab) });
    });
    const xval = (v, date) => { if (date) { const d = excelDate(v); if (d) return d; } const s = txt(v); return /^(null|#n\/a|n\/a|-|0)$/i.test(s) ? "" : s.slice(0, 300); };
    const seen = new Set(), list = [];
    for (const r of rows.slice(hi + 1)) {
      if (!r) continue;
      const raw = txt(g(r, C.arn)), arn = normArn(raw);
      if (!arn || arn.length < 3 || seen.has(arn)) continue;
      seen.add(arn);
      list.push({ arn, code: /^arn/i.test(raw) ? raw.toUpperCase().replace(/\s+/g, "") : "ARN-" + arn, partner: txt(g(r, C.partner)).slice(0, 140), phone: phoneOf(g(r, C.mob)), email: "",
        salesRm: txt(g(r, C.salesRm)), priSrm: txt(g(r, C.pri)), secSrm: txt(g(r, C.sec)), peRm: txt(g(r, C.pe)), status: statusOf(g(r, C.status)),
        since: excelDate(g(r, C.ob)), city: cityName(g(r, C.city)), state: cityName(g(r, C.state)), platform: txt(g(r, C.platform)), arns: Number(g(r, C.narn)) || 0,
        x: Object.fromEntries(xcol.map(c => [c.lab, xval(g(r, c.i), c.date)]).filter(e => e[1])) });
    }
    const xcols = xcol.map(c => c.lab).filter(l => list.some(r => r.x[l]));
    if (list.length) return { sheet: sheet.name, rows: list, xcols };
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
  const { sheet, rows, xcols } = parsed;
  await addEmails(env, rows);
  const data = { file: file || "SRM Master File.xlsx", sheet, source: source || "upload", at: new Date().toISOString(), rows, xcols: xcols || [] };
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
// remarks typed by the CS team can hold a partner's number or email: only the admin sees those
export const hideContacts = s => String(s || "").replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email hidden]").replace(/\+?\d[\d\s-]{8,}\d/g, "[number hidden]");
export function viewRows(data, seeAll) {
  const rank = rankTop(data.rows);
  return data.rows.map(r => {
    const top = rank.get(r.arn) || 0, o = Object.assign({}, r, { top });
    if (!seeAll && !top) { o.phone = ""; o.email = ""; }
    if (!seeAll && r.x) o.x = Object.fromEntries(Object.entries(r.x).map(([k, v]) => [k, hideContacts(v)]));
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
      return out(200, { rows: viewRows(data, admin), admin, xcols: data.xcols || [], file: data.file, sheet: data.sheet, at: data.at, source: data.source, topN: TOP_N, today: new Date(Date.now() + 19800000).toISOString().slice(0, 10) });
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
  let token = "", checked = "", D = null, maps = null, sst = "all";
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
  // Sale date rule (Arpit, 25 Dec): a sold client found in the Client directory (SRM file, matched by ARN so every login
  // sees the same) takes its onboarding date there as the sale date. Payments keep their own dates.
  window.CB_SINCE = l => {
    if (!maps || !l) return "";
    const a = arnNo(l.arn), r = a && a.length >= 3 && maps.arn.get(a), d = r && r.since || "";
    return /^\d{4}-\d{2}-\d{2}$/.test(d) && d >= "2015-01-01" && d <= new Date().toISOString().slice(0, 10) ? d : "";
  };
  const applySince = () => { try { if (typeof saleFromPay === "function") panelLeads().forEach(l => { if (l.status === "sold") saleFromPay(l); }); } catch (e) { /* panel not ready */ } };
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
    D.loaded = Date.now(); build(); applySince(); mcache = null;
    if (!document.getElementById("cb-style")) { const s = style(); s.id = "cb-style"; document.head.append(s); }
    rerender();
  }
  function style() {
    return el("style", "", [
      ".cb-pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11px;font-weight:600;background:#eef1f4;color:#475569}.cb-Approved{background:#dcfce7;color:#166534}.cb-Inactive{background:#fef3c7;color:#92400e}.cb-Rejected{background:#fee2e2;color:#991b1b}",
      ".cb-dir .strip{margin-bottom:10px}.cb-dir .chip.cb-on{border-color:var(--accent);box-shadow:0 0 0 1px var(--accent);background:var(--soft)}",
      ".cb-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin:0 0 10px}.cb-filters label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:var(--muted)}.cb-filters select{max-width:13rem}",
      ".cb-top{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:10px;margin-top:8px}.cb-top>div{border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:10px;padding:10px 12px;background:#fbfefd}",
      ".cb-top .rk{font-size:11px;color:var(--accent);font-weight:700;text-transform:uppercase}.cb-top .nm{font-size:15px;font-weight:700;margin:2px 0}.cb-top a{color:var(--accent)}",
      ".cb-dir tr.cb-click{cursor:pointer}.cb-dir tr.cb-click:hover td{background:var(--soft)}.cb-dir .cb-chips{display:flex;gap:6px;flex-wrap:wrap;margin:8px 0 6px}"
    ].join(""));
  }

  // ---- the Client directory tab: SRM Master File + the sold clients the panel already lists, in one table ----
  const CITY_FIX = { "bangalore": "Bengaluru", "brihanmumbai": "Mumbai", "mumbai suburban": "Mumbai", "bombay": "Mumbai", "gurugram": "Gurgaon", "new delhi": "Delhi", "poona": "Pune", "baroda": "Vadodara" };
  const tc = v => { const s = String(v || "").replace(/\s+/g, " ").trim(); if (/^(null|#n\/a|n\/a|na|-|0)$/i.test(s)) return ""; return CITY_FIX[s.toLowerCase()] || s.toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase()); };
  const g = { dir: () => { try { return typeof DIR !== "undefined" && DIR && DIR.rows ? DIR : null; } catch (e) { return null; } },
    role: () => { try { return me().role; } catch (e) { return ""; } }, q: () => { try { return String(S.q || "").trim().toLowerCase(); } catch (e) { return ""; } } };
  // contacts for everyone only when the signed-in admin is not using "View as" someone else
  const seeAll = () => !!(D && D.admin) && g.role() === "admin";
  const manager = () => ["admin", "head", "lead"].includes(g.role());
  const dst = { status: "", city: "", state: "", rm: "", srm: "", plat: "", panel: "", src: "", sort: "partner", dir: 1, limit: 300, cols: false };
  let mcache = null, alertMsg = "", lastList = [];
  function merged() {
    const dir = g.dir(), key = (D && D.rows ? D.rows.length + ":" + D.loaded : "0") + "|" + (dir ? dir.rows.length + ":" + (dir.full ? 1 : 0) : "0");
    if (mcache && mcache.key === key) return mcache.rows;
    const out = (D && !D.empty ? D.rows : []).map(r => Object.assign({}, r, { src: "SRM file", soldOn: "", city: tc(r.city), state: tc(r.state) }));
    const by = new Map(out.map(r => [r.arn, r]));
    (dir ? dir.rows : []).forEach(d => {
      const a = arnNo(d.arn), r = a && by.get(a);
      if (r) {
        r.src = "SRM file + Sold list"; if (!r.soldOn) r.soldOn = r.since || d.date || "";
        ["phone", "email"].forEach(f => { if (!r[f] && d[f]) r[f] = d[f]; });
        if (!r.city && d.city) r.city = tc(d.city); if (!r.state && d.state) r.state = tc(d.state);
        return;
      }
      const o = { arn: a, code: a ? "ARN-" + a : "", partner: d.name || "", phone: d.phone || "", email: d.email || "", salesRm: d.salesRm || d.rm || "", priSrm: d.supRm || "", secSrm: "",
        peRm: d.engRm || "", status: NOT, since: "", city: tc(d.city), state: tc(d.state), platform: "", top: 0, x: {}, soldOn: d.date || "", src: d.src === "Support team" ? "Support team list" : "Sold list" };
      out.push(o); if (a) by.set(a, o);
    });
    mcache = { key, rows: out }; return out;
  }
  const opt = (val, list, all) => '<option value="">' + esc(all || "All") + "</option>" + list.map(x => { const v = Array.isArray(x) ? x[0] : x, t = Array.isArray(x) ? x[1] : x; return '<option value="' + esc(v) + '"' + (v === val ? " selected" : "") + ">" + esc(t) + "</option>"; }).join("");
  const sel = (k, label, list) => '<label>' + esc(label) + '<select data-cbdf="' + k + '" aria-label="' + esc(label) + '">' + opt(dst[k], list) + "</select></label>";
  // the admin using "View as" gets remarks the way that person would: numbers and emails hidden
  const xv = (r, c, all) => { const v = (r.x || {})[c] || ""; return all ? v : String(v).replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email hidden]").replace(/\+?\d[\d\s-]{8,}\d/g, "[number hidden]"); };
  const contactHtml = r => [r.phone ? '<a href="tel:' + esc(r.phone.replace(/\s/g, "")) + '">' + esc(r.phone) + "</a>" : "", r.email ? '<a href="mailto:' + esc(r.email) + '">' + esc(r.email) + "</a>" : ""].filter(Boolean).join(" \u00B7 ");
  function filteredRows() {
    const q = g.q(), all = seeAll(), hasLeads = panelLeads().length > 0;
    return merged().filter(r => (!dst.status || r.status === dst.status) && (!dst.city || r.city === dst.city) && (!dst.state || r.state === dst.state) && (!dst.rm || r.salesRm === dst.rm) &&
      (!dst.srm || r.priSrm === dst.srm) && (!dst.plat || r.platform === dst.plat) && (!dst.src || r.src === dst.src) && (!hasLeads || !dst.panel || panelOf(r) === dst.panel) &&
      (!q || [r.partner, r.code, r.arn, r.city, r.state, r.salesRm, r.priSrm, r.secSrm, r.peRm].concat(all ? [r.phone, r.email] : []).some(v => String(v || "").toLowerCase().includes(q))));
  }
  window.CB_DIR_HTML = function () {
    if (!D) { if (token) setTimeout(load, 0); return '<div class="tablebox"><div class="empty">Loading the client directory\u2026</div></div>'; }
    const rows = merged(), all = seeAll(), hasLeads = panelLeads().length > 0, dir = g.dir(), xcols = D.xcols || [];
    let h = '<div class="cb-dir">';
    // where the data comes from, uploads
    h += '<div class="sub" style="margin:0 0 10px">' + rows.length.toLocaleString("en-IN") + " clients: " + (D.empty ? "no SRM Master File loaded yet" : (D.rows.length.toLocaleString("en-IN") + " from " + esc(D.file) + " (loaded " + esc(new Date(D.at).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })) + ")")) +
      (dir ? ", plus " + (rows.length - (D.empty ? 0 : D.rows.length)).toLocaleString("en-IN") + " sold clients that are not in that file" : "") + ". " +
      (all ? "You can see every phone and email." : "Phone and email show only for the 3 longest-standing Approved users of the city you pick.") +
      ' <button class="btn small" data-dirreload>Refresh</button>' + (all ? ' <button class="btn small primary" data-cbdup>' + (D.empty ? "Upload SRM Master File" : "Upload a newer SRM Master File") + "</button>" : "") + "</div>";
    if (alertMsg) h += '<div class="banner">' + esc(alertMsg) + "</div>";
    if (all) h += '<details style="margin:0 0 10px"><summary class="sub" style="cursor:pointer">Support team sold-client list (admin)</summary><div class="sub" style="margin:6px 0">Excel or CSV with Client name, ARN, City, State and optionally Phone, Email, Sales RM, Support RM and Engagement RM. It replaces the last list.' + (dir && dir.sup ? " " + dir.sup + " clients in the current list." : "") + '</div><input type="file" id="upSup" accept=".xlsx,.xls,.csv" aria-label="Upload the support team sold client list"></details>';
    // status cards
    const cnt = s => rows.filter(r => r.status === s).length, cards = [["", "All clients", rows.length]].concat(STATUSES.concat(["Unknown", NOT]).filter(s => STATUSES.includes(s) || cnt(s)).map(s => [s, s === NOT ? "Not in SRM file" : s, cnt(s)]));
    h += '<div class="strip kp">' + cards.map(([k, t, n]) => '<button class="chip' + (dst.status === k ? " cb-on" : "") + '" data-cbdst="' + esc(k) + '" aria-pressed="' + (dst.status === k) + '"><span class="n">' + n.toLocaleString("en-IN") + '</span><span class="l">' + esc(t) + "</span></button>").join("") + "</div>";
    // filters (no search box here: the top search box filters this list)
    const uniq = f => [...new Set(rows.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const cc = {}; rows.forEach(r => { if (r.city && (!dst.status || r.status === dst.status)) cc[r.city] = (cc[r.city] || 0) + 1; });
    h += '<div class="cb-filters">' + sel("city", "City", Object.keys(cc).sort((a, b) => cc[b] - cc[a] || a.localeCompare(b)).map(c => [c, c + " (" + cc[c] + ")"])) + sel("state", "State", uniq(r => r.state)) + sel("rm", "Sales RM", uniq(r => r.salesRm)) +
      sel("srm", "Primary SRM", uniq(r => r.priSrm)) + sel("plat", "Platform", uniq(r => r.platform)) + sel("src", "Source", uniq(r => r.src)) + (hasLeads ? sel("panel", "Sales panel", Object.keys(PANEL).map(k => [k, PANEL[k]])) : "") +
      (xcols.length ? '<button class="btn small" data-cbdcols aria-pressed="' + dst.cols + '">' + (dst.cols ? "Hide the other SRM columns" : "Show all SRM columns (" + xcols.length + ")") + "</button>" : "") +
      '<button class="btn small" data-cbdcsv>Download CSV</button>' + (Object.keys(dst).some(k => ["status", "city", "state", "rm", "srm", "plat", "panel", "src"].includes(k) && dst[k]) ? '<button class="btn small" data-cbdclear>Clear filters</button>' : "") + "</div>";
    // the chosen city's references
    if (dst.city) {
      const tops = merged().filter(r => r.top && r.city === dst.city).sort((a, b) => a.top - b.top);
      h += '<div class="card" style="margin-bottom:12px"><h3>Longest-standing Wylth users in ' + esc(dst.city) + '</h3><div class="sub">Approved users with us the longest. You may share these as references with prospects in ' + esc(dst.city) + '.</div><div class="cb-top">' +
        (tops.length ? tops.map(r => '<div><div class="rk">#' + r.top + " \u00B7 with us " + esc(ageTxt(r.since)) + '</div><div class="nm">' + esc(r.partner) + '</div><div class="sub">' + esc(r.code) + " \u00B7 user since " + esc(dmy(r.since)) + (r.salesRm ? " \u00B7 Sales RM " + esc(r.salesRm) : "") + (r.priSrm ? " \u00B7 SRM " + esc(r.priSrm) : "") +
          '</div><div style="margin-top:6px">' + (r.phone || r.email ? contactHtml(r) : '<span class="sub">No phone or email on file</span>') + "</div></div>").join("") : '<div class="sub">No Approved users with a user-since date in ' + esc(dst.city) + ".</div>") + "</div></div>";
    } else {
      const by = {}; merged().filter(r => r.status === "Approved" && r.city).forEach(r => { (by[r.city] ||= []).push(r); });
      const list = Object.entries(by).map(([c, rs]) => ({ c, n: rs.length, st: rs[0].state, first: rs.find(r => r.top === 1) })).sort((a, b) => b.n - a.n).slice(0, 12);
      h += '<details class="card" style="margin-bottom:12px"><summary style="cursor:pointer"><strong>References for a prospect:</strong> <span class="sub">pick a city above (or here) to see its 3 longest-standing Approved users with phone and email.</span></summary><div class="tablebox" style="margin-top:8px"><table><thead><tr><th>City</th><th>State</th><th class="num">Approved users</th><th>Longest-standing user</th><th>User since</th></tr></thead><tbody>' +
        list.map(x => '<tr class="cb-click" data-cbdcity="' + esc(x.c) + '"><td>' + esc(x.c) + "</td><td>" + esc(x.st) + '</td><td class="num">' + x.n + "</td><td>" + esc(x.first ? x.first.partner : "") + "</td><td>" + esc(x.first ? dmy(x.first.since) : "") + "</td></tr>").join("") + "</tbody></table></div></details>";
    }
    // SRM file vs the sales panel
    if (hasLeads && !D.empty) {
      const base = filteredRows().filter(r => r.src !== "Sold list" && r.src !== "Support team list"), pc = { sold: 0, pipe: 0, none: 0 };
      base.forEach(r => { pc[panelOf(r)]++; });
      h += '<div class="sub" style="margin:0 0 8px">Of these ' + base.length.toLocaleString("en-IN") + " SRM-file partners: " + Object.keys(PANEL).map(k => '<a href="#" data-cbdpanel="' + k + '">' + esc(PANEL[k]) + " " + pc[k] + "</a>").join(" \u00B7 ") +
        (manager() ? "" : " (matched against your own leads)") + "</div>";
    }
    // the table
    let list = filteredRows();
    const K = { partner: r => r.partner, city: r => r.city, state: r => r.state, status: r => r.status, since: r => r.since || "9999", rm: r => r.salesRm, srm: r => r.priSrm, plat: r => r.platform, sold: r => r.soldOn || "", src: r => r.src };
    list = list.slice().sort((a, b) => dst.dir * String(K[dst.sort](a) || "").localeCompare(String(K[dst.sort](b) || "")) || String(a.partner).localeCompare(String(b.partner)));
    lastList = list;
    const xc = dst.cols ? xcols : [];
    const heads = [["Client", "partner"], ["ARN", ""], ["City", "city"], ["State", "state"], ["Wylth status", "status"], ["User since", "since"], ["With us", ""], ["Sales RM", "rm"], ["Primary SRM", "srm"], ["Secondary SRM", ""], ["Engagement RM", ""], ["Platform", "plat"], ["Sold on", "sold"], ["Source", "src"]]
      .concat(hasLeads ? [["Sales panel", ""]] : [], all ? [["Phone", ""], ["Email", ""]] : [], xc.map(c => [c, ""]));
    h += '<div class="gridbar"><span class="sub">' + list.length.toLocaleString("en-IN") + " of " + rows.length.toLocaleString("en-IN") + " shown. Type in the search box at the top to find a client, ARN or RM. Click a heading to sort. \u2605 = one of the city's 3 longest-standing Approved users.</span></div>";
    h += '<div class="tablebox full"><table><thead><tr>' + heads.map(([t, k]) => "<th>" + (k ? '<button class="hsort" data-cbdsort="' + k + '"' + (dst.sort === k ? ' aria-sort="' + (dst.dir > 0 ? "ascending" : "descending") + '"' : "") + ">" + esc(t) + '<span class="ar">' + (dst.sort === k ? (dst.dir > 0 ? "\u25B2" : "\u25BC") : "\u2195") + "</span></button>" : esc(t)) + "</th>").join("") + "</tr></thead><tbody>";
    h += list.slice(0, dst.limit).map(r => {
      let lc = "";
      if (hasLeads) { const l = leadOf(r); lc = "<td>" + (!l ? '<span class="sub">' + (manager() ? "Not in panel" : "\u2014") + "</span>" : '<a href="#" data-cbdlead="' + esc(l.id) + '" style="color:' + (l.status === "sold" ? "#166534" : "#92400e") + '">' + esc((STAGE[l.status] || l.status) + (l.status === "sold" && l.sold && l.sold.date ? " \u00B7 " + dmy(l.sold.date) : "")) + "</a>") + "</td>"; }
      return "<tr><td><strong>" + esc(r.partner) + "</strong>" + (r.top ? " \u2605" : "") + '</td><td class="mono">' + esc(r.code) + "</td><td>" + esc(r.city) + "</td><td>" + esc(r.state) + "</td><td>" + pill(r.status === NOT ? "Not in SRM file" : r.status) + '</td><td class="mono">' + esc(dmy(r.since)) +
        "</td><td>" + esc(ageTxt(r.since)) + "</td><td>" + esc(r.salesRm) + "</td><td>" + esc(r.priSrm) + "</td><td>" + esc(r.secSrm) + "</td><td>" + esc(r.peRm) + "</td><td>" + esc(r.platform) + '</td><td class="mono">' + esc(r.soldOn ? dmy(r.soldOn) : "") + "</td><td>" + esc(r.src) + "</td>" + lc +
        (all ? '<td class="mono">' + esc(r.phone || "") + "</td><td>" + esc(r.email || "") + "</td>" : "") + xc.map(c => { const v = xv(r, c, all); return '<td title="' + esc(v) + '">' + esc(v) + "</td>"; }).join("") + "</tr>";
    }).join("") + (list.length ? "" : '<tr><td colspan="' + heads.length + '"><div class="empty">No client matches these filters.</div></td></tr>') + "</tbody></table>" +
      (list.length > dst.limit ? '<button class="more" data-cbdmore>Show ' + Math.min(500, list.length - dst.limit) + " more of " + (list.length - dst.limit).toLocaleString("en-IN") + " remaining</button>" : "") + "</div></div>";
    return h;
  };
  function csvDownload() {
    const all = seeAll(), hasLeads = panelLeads().length > 0, xcols = D.xcols || [];
    const q = v => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const heads = ["Client", "ARN", "City", "State", "Wylth status", "User since", "Years with us", "Sales RM", "Primary SRM", "Secondary SRM", "Engagement RM", "Platform", "Sold on", "Source", "City top 3"].concat(hasLeads ? ["Sales panel"] : [], ["Phone", "Email"], xcols);
    const body = lastList.map(r => [r.partner, r.code, r.city, r.state, r.status, r.since, years(r.since), r.salesRm, r.priSrm, r.secSrm, r.peRm, r.platform, r.soldOn, r.src, r.top || ""]
      .concat(hasLeads ? [PANEL[panelOf(r)]] : [], all || r.top ? [r.phone, r.email] : ["", ""], xcols.map(c => xv(r, c, all))));
    const blob = new Blob(["\ufeff" + [heads, ...body].map(r => r.map(q).join(",")).join("\n")], { type: "text/csv" });
    const a = el("a"); a.href = URL.createObjectURL(blob); a.download = "wylth-client-directory.csv"; document.body.append(a); a.click(); a.remove();
  }
  function upload() {
    const f = el("input"); f.type = "file"; f.accept = ".xlsx";
    f.onchange = async () => {
      const file = f.files && f.files[0]; if (!file) return;
      alertMsg = "Reading " + file.name + "\u2026"; rerender();
      try {
        const j = await api("/api/clientbase/upload", { method: "POST", body: await file.arrayBuffer(), headers: { "X-File-Name": encodeURIComponent(file.name), "content-type": "application/octet-stream" } });
        alertMsg = j.rows + " partners loaded from sheet \u201C" + j.sheet + "\u201D (" + Object.entries(j.byStatus).map(([k, v]) => k + " " + v).join(", ") + "; " + j.withEmail + " with an email from the AMFI list).";
        D = await api("/api/clientbase/list"); D.loaded = Date.now(); build(); applySince(); mcache = null;
      } catch (e) { alertMsg = "Upload failed: " + e.message; }
      rerender();
    };
    f.click();
  }
  document.addEventListener("click", e => {
    const t = e.target.closest && e.target.closest("[data-cbdst],[data-cbdsort],[data-cbdmore],[data-cbdcols],[data-cbdcsv],[data-cbdup],[data-cbdcity],[data-cbdlead],[data-cbdpanel],[data-cbdclear]");
    if (!t) return;
    const d = t.dataset; e.preventDefault();
    if ("cbdst" in d) { dst.status = d.cbdst; dst.limit = 300; }
    else if (d.cbdsort) { dst.dir = dst.sort === d.cbdsort ? -dst.dir : 1; dst.sort = d.cbdsort; }
    else if ("cbdmore" in d) dst.limit += 500;
    else if ("cbdcols" in d) dst.cols = !dst.cols;
    else if ("cbdcsv" in d) return csvDownload();
    else if ("cbdup" in d) return upload();
    else if (d.cbdcity) { dst.city = d.cbdcity; dst.limit = 300; }
    else if (d.cbdpanel) { dst.panel = d.cbdpanel; dst.limit = 300; }
    else if ("cbdclear" in d) { ["status", "city", "state", "rm", "srm", "plat", "panel", "src"].forEach(k => { dst[k] = ""; }); dst.limit = 300; }
    else if (d.cbdlead) { try { openLead(d.cbdlead); } catch (x) { /* panel not ready */ } return; }
    rerender();
  });
  document.addEventListener("change", e => {
    const t = e.target; if (!t || !t.dataset || !t.dataset.cbdf) return;
    dst[t.dataset.cbdf] = t.value; dst.limit = 300; rerender();
  });
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
