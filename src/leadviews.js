// Two Sales Panel views that live beside worker.js and do not change it:
// 1. "New assigned": the inbound leads (social media and form submissions, not uploads) assigned to each RM, by month, split into Open / Won / Lost, with filters.
//    Each RM sees only their own; team leads see their team; admins and the sales head see everyone.
// 2. "Sold ↔ Leads": leads still in the lead list that match a Sold client on name, ARN, email and phone.
//    Admins, the sales head and team leads (their team only).
// Leads, roles and visibility all come from the panel's own /api/snap, called with the viewer's session, so nobody
// sees more here than in the panel. The 5-minute sync keeps an assignment log (who holds each lead, since when),
// because GHL does not keep an "assigned on" date.

import { formLeads, loadSubmissions } from "./conversion.js";

const LOG_KEY = "asglog";
const NEW_LEAD_WINDOW = 3 * 86400e3; // a lead first seen within 3 days of its creation counts as assigned when it was created
const MAX_PARTS = 32;
const MAX_PAIRS = 5000;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (headers, name) => String((headers && (headers.get ? headers.get(name) : headers[name])) || "");
const iso = t => { const d = new Date(t); return isNaN(d) ? "" : d.toISOString(); };
export const istDay = t => { const d = new Date(t); return isNaN(d) || !t ? "" : new Date(d.getTime() + 19800000).toISOString().slice(0, 10); };

// ---------- matching keys ----------
const HONORIFIC = /^(mr|mrs|ms|miss|dr|shri|smt|sri|ca|cs)\s+/;
export function nameKey(s) {
  let n = String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  for (let i = 0; i < 2; i++) n = n.replace(HONORIFIC, "");
  return n.length >= 3 ? n : "";
}
// the panel keeps the ARN in the opportunity name, which holds the person's name when there is no ARN
export function arnKey(s) {
  const a = String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^arn/, "");
  return /\d{3,}/.test(a) && a.length <= 12 ? a : "";
}
export const emailKey = s => { const e = String(s || "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : ""; };
export const phoneKey = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
export const FIELDS = ["name", "arn", "email", "phone"];
const keysOf = l => ({ name: nameKey(l.name), arn: arnKey(l.arn), email: emailKey(l.email), phone: phoneKey(l.phone) });

export const bucket = gs => gs === "won" ? "Won" : gs === "lost" || gs === "abandoned" ? "Lost" : "Open";
const isSold = l => l.gs === "won" || !!l.sold;

// ---------- assignment log (run by the 5-minute sync) ----------
// log.rows[id] = [owner, assignedAtISO, previousOwner, status, statusChangedAtISO]
async function snapshotRows(env) {
  const m = await env.PANEL_KV.get("snap:v1", "json");
  if (!m) return null;
  const parts = await Promise.all(Array.from({ length: MAX_PARTS }, (_, i) => env.PANEL_KV.get("snap:v1:" + i, "json")));
  const rows = parts.filter(Boolean).flatMap(p => Object.values(p)).filter(r => Array.isArray(r) && typeof r[0] === "string" && r[0]);
  return rows.length ? rows : null;
}
export function updateLog(log, rows, now = Date.now()) {
  const nowIso = new Date(now).toISOString(), first = !log || !log.rows;
  const next = first ? { v: 1, init: nowIso, rows: {} } : { ...log, rows: { ...log.rows } };
  let changed = first, assigned = 0;
  for (const r of rows) {
    const id = r[0], owner = String(r[6] || ""), status = String(r[3] || "open"), created = iso(r[8]);
    const statusAt = status === "open" ? "" : iso(r[9]) || nowIso;
    const old = next.rows[id];
    let row;
    if (!old) {
      const fresh = first || (created && now - Date.parse(created) < NEW_LEAD_WINDOW);
      row = [owner, owner ? (fresh && created ? created : nowIso) : "", "", status, statusAt];
      if (owner && !first) assigned++;
    } else if (old[0] !== owner) {
      row = [owner, owner ? nowIso : "", old[0], status, statusAt];
      if (owner) assigned++;
    } else if (old[3] !== status || (status !== "open" && old[4] !== statusAt)) {
      row = [old[0], old[1], old[2], status, statusAt];
    } else continue;
    next.rows[id] = row; changed = true;
  }
  // forget leads that left the snapshot, but only when the snapshot looks whole
  const ids = new Set(rows.map(r => r[0])), known = Object.keys(next.rows);
  if (!first && rows.length >= known.length * 0.5) for (const id of known) if (!ids.has(id)) { delete next.rows[id]; changed = true; }
  return { log: next, changed, assigned };
}
export async function assignSync(env, now = Date.now()) {
  const rows = await snapshotRows(env);
  if (!rows) return { skipped: "no snapshot yet" };
  const { log, changed, assigned } = updateLog(await env.PANEL_KV.get(LOG_KEY, "json"), rows, now);
  if (changed) await env.PANEL_KV.put(LOG_KEY, JSON.stringify(log));
  return { leads: rows.length, newlyAssigned: assigned, saved: changed };
}

// ---------- panel access ----------
async function panelSnap(panelFetch, token, part) {
  const r = await panelFetch("/api/snap?part=" + part, { headers: { "X-Panel-Session": token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status, j.error || "Could not read the panel data.");
  return j;
}
export async function loadPanel(panelFetch, token, all) {
  if (!token) throw new HttpError(401, "Open the panel from the GHL left menu to sign in.");
  const first = await panelSnap(panelFetch, token, 0);
  if (!first.me || !Array.isArray(first.leads)) throw new HttpError(503, "The panel is still loading leads. Try again in a few minutes.");
  const sales = (first.pipelines || []).some(p => /^wylth sales pipeline/i.test(p.name || ""));
  if (!sales) throw new HttpError(403, "These views are part of the Sales Panel.");
  const role = first.me.role, canMatch = ["admin", "head", "lead"].includes(role) || first.me.alsoHead === true;
  if (!all) return { first, canMatch };
  const rest = await Promise.all(Array.from({ length: Math.max(0, (Number(first.parts) || 1) - 1) }, (_, i) => panelSnap(panelFetch, token, i + 1)));
  return { first, canMatch, leads: [first, ...rest].flatMap(p => p.leads || []) };
}
function lookups(first) {
  const users = first.users || [], names = new Map(users.map(u => [u.id, u.name]));
  const stages = new Map(), pipes = new Map();
  (first.pipelines || []).forEach(p => { pipes.set(p.id, p.name); (p.stages || []).forEach(s => stages.set(s.id, s.name)); });
  const ownerOf = l => l.rm || l.own || "";
  return { users, name: id => (id && names.get(id)) || (id ? "Former user" : "Not assigned"), stages, pipes, ownerOf };
}

// ---------- New assigned ----------
// Only leads that came in from social media or a form count. A lead qualifies when its contact sent a GHL form
// (website forms, Meta / Instagram lead forms, the chat widget: the same list as Lead conversion), or when GHL's
// source on the opportunity names one of those channels. Excel / RM uploads, the MFD pool, AMFI Sync and CSV imports do not.
const UPLOADED = /upload|import|pool|amfi|csv|excel|sync/i;
const INBOUND = /facebook|instagram|\bmeta\b|\bfb\b|\big\b|social|form|client application|chat|widget|google ads|website|linkedin|whatsapp/i;
export function inboundSource(src) {
  const s = String(src || "");
  if (!s || UPLOADED.test(s) || !INBOUND.test(s)) return "";
  return /facebook|instagram|meta|\bfb\b|\big\b/i.test(s) ? "Meta Ads" : /google/i.test(s) ? "Google Ads" : /social|linkedin|whatsapp/i.test(s) ? "Social media" : "Web organic";
}
export function assignedRows(first, leads, log, forms, now = Date.now()) {
  const { name, stages, pipes, ownerOf } = lookups(first), me = first.me, rows = (log && log.rows) || {};
  const byCid = new Map(), byEmail = new Map(), byPhone = new Map();
  for (const f of forms || []) {
    if (f.cid && !byCid.has(f.cid)) byCid.set(f.cid, f);
    if (emailKey(f.email) && !byEmail.has(emailKey(f.email))) byEmail.set(emailKey(f.email), f);
    if (phoneKey(f.phone) && !byPhone.has(phoneKey(f.phone))) byPhone.set(phoneKey(f.phone), f);
  }
  const formOf = l => byCid.get(l.cid) || byEmail.get(emailKey(l.email)) || byPhone.get(phoneKey(l.phone));
  const mine = me.role === "rm" && !me.alsoHead ? leads.filter(l => ownerOf(l) === me.id || l.own === me.id) : leads;
  return mine.filter(l => ownerOf(l)).map(l => ({ l, f: formOf(l), s: inboundSource(l.src || l.source) })).filter(x => x.f || x.s).map(({ l, f, s }) => {
    const g = rows[l.id], created = l.ca || l.cat || "";
    const sameOwner = g && (g[0] === l.own || g[0] === ownerOf(l));
    const at = sameOwner && g[1] ? g[1] : created || new Date(now).toISOString();
    const b = bucket(l.gs || (l.sold ? "won" : "open"));
    const closed = b === "Won" ? (l.sold && l.sold.date) || (g && g[4]) || "" : b === "Lost" ? (g && g[4]) || "" : "";
    return {
      id: l.id, name: l.name || "", arn: arnKey(l.arn) ? String(l.arn) : "", phone: l.phone || "", email: l.email || "",
      city: l.city || "", state: l.stateName || l.state || "", source: f ? f.source : s, channel: f ? f.channel || "" : String(l.src || l.source || ""), came: f ? f.date : "",
      pipeline: pipes.get(l.pl) || "", stage: stages.get(l.st) || "", rm: name(ownerOf(l)), rmId: ownerOf(l),
      assigned: istDay(at), month: istDay(at).slice(0, 7), from: sameOwner && g[2] ? name(g[2]) : "", kind: sameOwner && g[2] ? "Reassigned" : "New",
      status: b, closed: istDay(closed) || String(closed).slice(0, 10), created: istDay(created) || String(l.cat || "").slice(0, 10),
      value: Number((l.sold && l.sold.upfront) || l.val) || 0, remark: String(l.remark || "").slice(0, 300)
    };
  });
}

// ---------- Sold ↔ Leads ----------
export function matchPairs(first, leads) {
  const { name, stages, ownerOf } = lookups(first);
  const sold = leads.filter(isSold), open = leads.filter(l => !isSold(l));
  const index = Object.fromEntries(FIELDS.map(f => [f, new Map()]));
  const soldKeys = sold.map(keysOf);
  sold.forEach((s, i) => FIELDS.forEach(f => { const k = soldKeys[i][f]; if (k) { const a = index[f].get(k) || []; a.push(i); index[f].set(k, a); } }));
  const pairs = []; let capped = false;
  for (const l of open) {
    const k = keysOf(l), hits = new Map();
    FIELDS.forEach(f => { if (k[f]) (index[f].get(k[f]) || []).forEach(i => hits.set(i, (hits.get(i) || []).concat(f))); });
    for (const [i, fields] of hits) {
      const s = sold[i];
      if (s.id === l.id) continue;
      if (pairs.length >= MAX_PAIRS) { capped = true; break; }
      pairs.push({
        fields, n: fields.length, sameContact: !!(l.cid && l.cid === s.cid),
        lead: { id: l.id, name: l.name || "", arn: arnKey(l.arn) ? l.arn : "", phone: l.phone || "", email: l.email || "", rm: name(ownerOf(l)), status: bucket(l.gs), stage: stages.get(l.st) || "", created: String(l.cat || "").slice(0, 10) },
        sold: { id: s.id, name: s.name || "", arn: arnKey(s.arn) ? s.arn : "", phone: s.phone || "", email: s.email || "", rm: name(ownerOf(s)), date: String((s.sold && s.sold.date) || "").slice(0, 10) }
      });
    }
    if (capped) break;
  }
  pairs.sort((a, b) => b.n - a.n || a.lead.name.localeCompare(b.lead.name));
  return { pairs, capped, soldCount: sold.length, leadCount: open.length };
}

// ---------- routes ----------
export async function leadViewsRoute(env, u, method, headers, panelFetch) {
  if (u.pathname === "/leadviews.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  try {
    if (method !== "GET") throw new HttpError(405, "Read only.");
    const token = header(headers, "x-panel-session");
    if (u.pathname === "/api/leadviews/access") {
      const { first, canMatch } = await loadPanel(panelFetch, token, false);
      return out(200, { ok: true, canMatch, role: first.me.role, me: first.me.id || "" });
    }
    if (u.pathname === "/api/leadviews/assigned") {
      const { first, leads } = await loadPanel(panelFetch, token, true);
      const log = await env.PANEL_KV.get(LOG_KEY, "json");
      let forms = null, formsNote = "";
      try { forms = formLeads(await loadSubmissions(env)); } catch (e) { formsNote = "Form submissions could not be read from GHL just now, so only GHL's lead source is used."; }
      const rows = assignedRows(first, leads, log, forms);
      const rmOnly = first.me.role === "rm" && !first.me.alsoHead;
      return out(200, { rows, rmOnly, formsNote, logSince: (log && log.init) || "", today: istDay(Date.now()), at: new Date().toISOString() });
    }
    if (u.pathname === "/api/leadviews/matches") {
      const { first, canMatch, leads } = await loadPanel(panelFetch, token, true);
      if (!canMatch) throw new HttpError(403, "Sold ↔ Leads is open to admins, the sales head and team leads.");
      return out(200, { ...matchPairs(first, leads), at: new Date().toISOString() });
    }
    return out(404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error("leadviews_error", e && e.message);
    return out(e.status || 500, { error: e.status ? e.message : "Something went wrong." });
  }
}

// ---------- page ----------
// Adds "New assigned" (and "Sold ↔ Leads" for admins, head and team leads) to the panel's tab bar. Each opens a view
// under the tab bar; clicking any of the panel's own tabs goes back. Without a tab bar it shows two small buttons instead.
function clientMain() {
  const realFetch = window.fetch.bind(window);
  let token = "", checked = "", acc = null, view = null, which = "", A = null, M = null, tabs = [];
  const st = { month: "", from: "", to: "", rm: "", status: "All", stage: "", source: "", pipeline: "", city: "", kind: "", q: "", sort: "assigned", dir: -1, limit: 300 };
  const ms = { level: 4, field: "", status: "", rm: "", q: "", limit: 300 };
  window.fetch = function (input, init) {
    try {
      const h = new Headers((init && init.headers) || (input && input.headers) || {}).get("x-panel-session");
      if (h) { token = h; if (checked !== h) { checked = h; setTimeout(check, 0); } }
    } catch (e) { /* never get in the panel's way */ }
    return realFetch(input, init);
  };
  const api = async path => {
    const r = await realFetch(path, { headers: { "X-Panel-Session": token } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
    return j;
  };
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  const monthName = m => m ? new Date(m + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : "";
  const inr = v => v ? "₹" + Math.round(Number(v)).toLocaleString("en-IN") : "";
  const pct = (a, b) => b ? Math.round(a / b * 1000) / 10 + "%" : "—";

  async function check() {
    try { acc = await api("/api/leadviews/access"); } catch (e) { return; }
    document.head.append(style());
    install(); count();
    let busy = false;
    new MutationObserver(() => { if (busy) return; busy = true; requestAnimationFrame(() => { try { install(); } finally { busy = false; } }); })
      .observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["style"] });
  }
  function style() {
    return el("style", "", [
      ".nv-tab{cursor:pointer}.nv-cta{display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin:0 0 10px}.nv-cta:empty{display:none}.nv-cta>button{margin:0!important;z-index:auto!important}"+
      // every main tab stays visible: the bar wraps to a second line instead of scrolling sideways
      "#tabs,.tabs{flex-wrap:wrap!important;overflow-x:visible!important;row-gap:2px}#tabs.nv-on>[role=tab][aria-selected=true]:not(.nv-tab){border-bottom-color:transparent!important;box-shadow:none!important;color:inherit!important}"+
      "@media (min-width:1000px){#strip{grid-template-columns:repeat(auto-fit,minmax(88px,1fr))!important}}",
      ".nv-view{position:fixed;left:0;right:0;bottom:0;z-index:9400;overflow:auto;background:#f7f9fb;color:#1f2937;font:13px system-ui,sans-serif;padding:16px 20px}",
      ".nv-view h2{font-size:19px;margin:0}.nv-view h3{font-size:14px;margin:0 0 8px}",
      ".nv-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:space-between;margin-bottom:12px}",
      ".nv-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:flex-end;margin-bottom:12px}.nv-filters label{display:flex;flex-direction:column;gap:3px;font-size:11px;color:#6b7280}",
      ".nv-view select,.nv-view input,.nv-view button{font:inherit;padding:6px 9px;border:1px solid #d5dbe3;border-radius:8px;background:#fff;color:#1f2937}",
      ".nv-seg{display:inline-flex;border:1px solid #d5dbe3;border-radius:8px;overflow:hidden}.nv-seg button{border:0;border-radius:0;border-right:1px solid #d5dbe3}.nv-seg button:last-child{border-right:0}.nv-seg .on{background:#0e9f8e;color:#fff}",
      ".nv-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:12px}",
      ".nv-card{background:#fff;border:1px solid #e3e8ee;border-radius:10px;padding:12px 14px;margin-bottom:12px;overflow-x:auto}",
      ".nv-kpis .nv-card{margin:0;border-top:3px solid #0e9f8e;cursor:pointer}.nv-kpis .won{border-top-color:#16a34a}.nv-kpis .lost{border-top-color:#dc2626}.nv-kpis .open{border-top-color:#3b6fd8}.nv-num{font-size:22px;font-weight:700;margin-top:4px}",
      ".nv-muted{color:#6b7280}.nv-view table{border-collapse:collapse;width:100%}",
      ".nv-view th,.nv-view td{text-align:left;white-space:nowrap;padding:6px 9px;border-bottom:1px solid #eef1f4}.nv-view th{color:#6b7280;font-size:11px;text-transform:uppercase;cursor:pointer;user-select:none}",
      ".nv-view .r{text-align:right}.nv-click{cursor:pointer}.nv-click:hover,.nv-picked{background:#eefaf8}",
      ".nv-pill{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11px;font-weight:600}.nv-Won{background:#dcfce7;color:#166534}.nv-Lost{background:#fee2e2;color:#991b1b}.nv-Open{background:#e0e7ff;color:#3730a3}",
      ".nv-chip{display:inline-block;margin-right:4px;padding:1px 6px;border-radius:6px;font-size:11px;background:#eef1f4}.nv-chip.y{background:#dcfce7;color:#166534}",
      ".nv-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px}"
    ].join(""));
  }
  function tabBar() { return document.getElementById("tabs") || document.querySelector('[role="tablist"]'); }
  // The panel's floating buttons (Claim by ARN, Updates, Fill missing cities, Import scorecard…) sit in a row at the
  // top right, under "View as" / "My profile", instead of along the bottom; their pop-up panels open under that row.
  let cta = null;
  const mine = e => e.closest && e.closest(".nv-view,.nv-cta,.lc-view");
  function ctas() {
    const top = document.querySelector(".topbar");
    if (!top) return;
    if (!cta || !cta.isConnected) { cta = el("div", "nv-cta"); top.after(cta); }
    for (const b of document.querySelectorAll("body > button")) {
      if (mine(b) || getComputedStyle(b).position !== "fixed") continue;
      b.dataset.nvCta = "1";
      ["position", "left", "right", "bottom", "top", "transform", "box-shadow"].forEach(k => b.style.removeProperty(k));
      b.style.setProperty("position", "static", "important"); b.style.setProperty("transform", "none", "important");
      if (/fill missing cities/i.test(b.textContent || "")) cta.append(b); else cta.prepend(b);
    }
    for (const d of document.querySelectorAll("body > div")) {
      if (mine(d) || d.classList.contains("nv-view") || d.dataset.nvPop === "1" || getComputedStyle(d).position !== "fixed" || !/bottom/.test(d.getAttribute("style") || "")) continue;
      d.dataset.nvPop = "1";
    }
    const r = cta.getBoundingClientRect(), y = Math.max(8, Math.round(r.bottom + 6));
    for (const d of document.querySelectorAll('[data-nv-pop="1"]')) {
      if (d.style.display === "none" || (d.style.getPropertyValue("top") === y + "px" && d.style.getPropertyValue("bottom") === "auto")) continue;
      [["bottom", "auto"], ["left", "auto"], ["right", "14px"], ["top", y + "px"]].forEach(([k, v]) => d.style.setProperty(k, v, "important"));
    }
  }
  // "New assigned" is a card at the end of the status row on Leads (a tab where there is no status row)
  let chipN = "";
  function chip() {
    const strip = document.getElementById("strip");
    if (!strip) return false;
    let c = strip.querySelector(".nv-chip-card");
    if (!c) {
      c = el("button", "chip nv-chip-card"); c.type = "button"; c.setAttribute("aria-pressed", "false");
      c.title = "Social media and form leads assigned this month (uploads left out). Click to see them by RM, won and lost.";
      const bar = el("span", "bar"); bar.style.setProperty("--c", "#0e9f8e"); bar.style.background = "#0e9f8e";
      c.append(bar, el("span", "n", chipN || "…"), el("span", "l", "New assigned"));
      c.onclick = e => { e.stopPropagation(); open("assigned"); };
      strip.append(c);
    } else if (c.querySelector(".n").textContent !== (chipN || "…")) c.querySelector(".n").textContent = chipN || "…";
    return true;
  }
  async function count() {
    try {
      A = await api("/api/leadviews/assigned"); A.loaded = Date.now();
      chipN = A.rows.filter(r => r.month === A.today.slice(0, 7)).length.toLocaleString("en-IN"); chip();
    } catch (e) { chipN = "—"; chip(); }
  }
  function install() {
    ctas();
    const strip = chip();
    const want = (strip ? [] : [["New assigned", "assigned"]]).concat(acc.canMatch ? [["Sold ↔ Leads", "matches"]] : []);
    const bar = tabBar();
    if (bar) {
      if (tabs.length === want.length && tabs.every(t => t.isConnected && t.parentNode === bar)) return;
      tabs.forEach(t => t.remove());
      const sample = bar.querySelector('[role="tab"]:not(.nv-tab)');
      tabs = want.map(([label, key]) => {
        const b = el("button", (sample ? sample.className + " " : "") + "nv-tab", label);
        b.type = "button"; b.setAttribute("role", "tab"); b.dataset.nv = key; b.setAttribute("aria-selected", String(which === key && !!view && view.style.display !== "none"));
        b.onclick = e => { e.stopPropagation(); open(key); };
        return b;
      });
      bar.append(...tabs);
      if (!bar.dataset.nvWatch) { bar.dataset.nvWatch = "1"; bar.addEventListener("click", e => { if (!e.target.closest || !e.target.closest(".nv-tab")) close(); }, true); }
    } else if (tabs.length !== want.length || (tabs[0] && !tabs[0].isConnected)) {
      tabs.forEach(t => t.remove());
      tabs = want.map(([label, key]) => { const b = el("button", "nv-tab", label); b.type = "button"; b.onclick = () => open(key); return b; });
      (cta || document.body).append(...tabs);
    }
  }
  function mark() { const on = !!view && view.style.display !== "none"; tabs.forEach(t => t.setAttribute("aria-selected", String(on && t.dataset.nv === which))); const bar = tabBar(); bar && bar.classList.toggle("nv-on", on); }
  function close() { if (view && view.style.display !== "none") { view.style.display = "none"; mark(); } }
  function place() {
    const bar = tabBar(), r = bar && bar.getBoundingClientRect();
    view.style.top = (r && r.bottom > 0 && r.bottom < window.innerHeight / 2 ? Math.round(r.bottom) : 0) + "px";
  }
  function head(title, extra) {
    const bar = el("div", "nv-bar"), right = el("div"), back = el("button", "", "Back to panel");
    back.type = "button"; back.onclick = close;
    if (extra) right.append(...extra, " ");
    right.append(back); bar.append(el("h2", "", title), right); return bar;
  }
  async function open(key) {
    if (!view) { view = el("div", "nv-view"); document.body.append(view); window.addEventListener("resize", () => view.style.display !== "none" && place()); }
    which = key; view.style.display = ""; place(); mark();
    const title = key === "assigned" ? "New assigned leads" : "Sold ↔ Leads";
    view.replaceChildren(head(title), el("p", "nv-muted", "Loading…"));
    try {
      if (key === "assigned") { if (!A || !A.loaded || Date.now() - A.loaded > 300e3) { A = await api("/api/leadviews/assigned"); A.loaded = Date.now(); } if (!st.month && !st.from) st.month = A.today.slice(0, 7); renderA(); }
      else { M = await api("/api/leadviews/matches"); renderM(); }
    } catch (e) { view.replaceChildren(head(title), el("p", "", e.message)); }
  }
  function select(label, opts, val, on, all) {
    const w = el("label", "", label), s = el("select");
    if (all !== false) { const o = el("option", "", all || "All"); o.value = ""; s.append(o); }
    opts.forEach(x => { const o = el("option", "", Array.isArray(x) ? x[1] : x); o.value = Array.isArray(x) ? x[0] : x; s.append(o); });
    s.value = val; s.onchange = () => on(s.value); w.append(s); return w;
  }
  function input(label, type, val, on, ph) {
    const w = el("label", "", label), i = el("input"); i.type = type; i.value = val; if (ph) i.placeholder = ph;
    let t = 0; i.oninput = () => { clearTimeout(t); t = setTimeout(() => on(i.value), type === "search" ? 250 : 0); };
    w.append(i); return w;
  }
  const uniq = (rows, f) => [...new Set(rows.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  function csv(name, heads, rows) {
    const q = v => { const s = String(v == null ? "" : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const blob = new Blob(["\ufeff" + [heads, ...rows].map(r => r.map(q).join(",")).join("\n")], { type: "text/csv" });
    const a = el("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove();
  }
  function table(card, heads, rows, opts) {
    opts = opts || {};
    const t = el("table"), tr = el("tr");
    heads.forEach((h, i) => {
      const th = el("th", (opts.num || []).includes(i) ? "r" : "", h + (opts.sortKeys && opts.sortKeys[i] === st.sort ? (st.dir > 0 ? " ▲" : " ▼") : ""));
      if (opts.sortKeys && opts.sortKeys[i]) th.onclick = () => { st.dir = st.sort === opts.sortKeys[i] ? -st.dir : 1; st.sort = opts.sortKeys[i]; renderA(); };
      tr.append(th);
    });
    t.append(tr);
    rows.forEach(r => {
      const row = el("tr");
      r.cells.forEach((v, i) => { const td = el("td", (opts.num || []).includes(i) ? "r" : ""); if (v instanceof Node) td.append(v); else td.textContent = v === "" || v == null ? "—" : String(v); row.append(td); });
      if (r.click) { row.className = "nv-click" + (r.picked ? " nv-picked" : ""); row.onclick = r.click; }
      t.append(row);
    });
    if (!rows.length) { const e = el("tr"), td = el("td", "nv-muted", opts.empty || "Nothing matches these filters."); td.colSpan = heads.length; e.append(td); t.append(e); }
    card.append(t);
  }
  const pill = s => el("span", "nv-pill nv-" + s, s);
  function card(title, note) { const c = el("div", "nv-card"); if (title) c.append(el("h3", "", title)); if (note) c.append(el("p", "nv-muted", note)); return c; }

  // ---- New assigned ----
  function filtered(...skip) {
    const q = st.q.trim().toLowerCase();
    return A.rows.filter(r =>
      (skip.includes("month") || (st.from || st.to ? (!st.from || r.assigned >= st.from) && (!st.to || r.assigned <= st.to) : !st.month || r.month === st.month)) &&
      (!st.rm || r.rmId === st.rm) && (skip.includes("status") || st.status === "All" || r.status === st.status) &&
      (!st.stage || r.stage === st.stage) && (!st.source || r.source === st.source) && (!st.pipeline || r.pipeline === st.pipeline) &&
      (!st.city || r.city === st.city) && (!st.kind || r.kind === st.kind) &&
      (!q || [r.name, r.arn, r.phone, r.email, r.city, r.channel, r.remark].some(v => String(v).toLowerCase().includes(q))));
  }
  function renderA() {
    const top = view.scrollTop, rows = A.rows, redraw = k => v => { st[k] = v; st.limit = 300; renderA(); };
    const exp = el("button", "", "Export CSV"); exp.type = "button";
    view.replaceChildren(head("New assigned leads", [exp]));
    const months = uniq(rows, r => r.month).reverse();
    const f = el("div", "nv-filters");
    f.append(select("Month assigned", months.map(m => [m, monthName(m)]), st.month, v => { st.month = v; st.from = st.to = ""; st.limit = 300; renderA(); }, "All months"),
      input("From", "date", st.from, v => { st.from = v; st.month = ""; renderA(); }), input("To", "date", st.to, v => { st.to = v; st.month = ""; renderA(); }));
    if (!A.rmOnly) f.append(select("RM", uniq(rows, r => r.rmId + "\u0001" + r.rm).map(x => x.split("\u0001")).sort((a, b) => a[1].localeCompare(b[1])), st.rm, redraw("rm"), "All RMs"));
    const seg = el("div", "nv-seg"), segW = el("label", "", "Result");
    ["All", "Open", "Won", "Lost"].forEach(s => { const b = el("button", s === st.status ? "on" : "", s); b.type = "button"; b.onclick = () => redraw("status")(s); seg.append(b); });
    segW.append(seg); f.append(segW);
    f.append(select("Stage", uniq(rows, r => r.stage), st.stage, redraw("stage")), select("Source", uniq(rows, r => r.source), st.source, redraw("source")));
    if (uniq(rows, r => r.pipeline).length > 1) f.append(select("Pipeline", uniq(rows, r => r.pipeline), st.pipeline, redraw("pipeline")));
    f.append(select("City", uniq(rows, r => r.city), st.city, redraw("city")), select("Assignment", ["New", "Reassigned"], st.kind, redraw("kind")),
      input("Search", "search", st.q, redraw("q"), "Name, ARN, phone, email, remark"));
    const clear = el("button", "", "Clear filters"); clear.type = "button";
    clear.onclick = () => { Object.assign(st, { month: A.today.slice(0, 7), from: "", to: "", rm: "", status: "All", stage: "", source: "", pipeline: "", city: "", kind: "", q: "", limit: 300 }); renderA(); };
    f.append(clear); view.append(f);

    const base = filtered("status"), cnt = s => base.filter(r => r.status === s).length;
    const won = cnt("Won"), lost = cnt("Lost"), openN = cnt("Open");
    view.append(el("p", "nv-muted", "Only leads that came in from social media or a form submission. Uploaded leads (Excel / RM uploads, MFD pool, AMFI Sync) are left out." + (A.formsNote ? " " + A.formsNote : "")));
    const kp = el("div", "nv-kpis");
    [["Assigned", base.length, "", "All"], ["Open", openN, "open", "Open"], ["Won", won, "won", "Won"], ["Lost", lost, "lost", "Lost"], ["Win rate (won ÷ closed)", pct(won, won + lost), "", ""], ["Conversion (won ÷ assigned)", pct(won, base.length), "", ""]].forEach(([k, v, c, s]) => {
      const d = el("div", "nv-card " + c); d.append(el("div", "nv-muted", k), el("div", "nv-num", String(v)));
      if (s) d.onclick = () => redraw("status")(s); kp.append(d);
    });
    view.append(kp);

    const grid = el("div", "nv-grid");
    if (!A.rmOnly) {
      const byRm = card("By RM", "Click an RM to see only their leads."), m = new Map();
      base.forEach(r => { const x = m.get(r.rmId) || { rm: r.rm, id: r.rmId, n: 0, Open: 0, Won: 0, Lost: 0 }; x.n++; x[r.status]++; m.set(r.rmId, x); });
      table(byRm, ["RM", "Assigned", "Open", "Won", "Lost", "Conversion"], [...m.values()].sort((a, b) => b.n - a.n).map(x => ({ cells: [x.rm, x.n, x.Open, x.Won, x.Lost, pct(x.Won, x.n)], picked: st.rm === x.id, click: () => redraw("rm")(st.rm === x.id ? "" : x.id) })), { num: [1, 2, 3, 4, 5] });
      grid.append(byRm);
    }
    const byM = card("Month by month", "Same filters, every month. Click a month to open it."), mm = new Map();
    filtered("month", "status").forEach(r => { const x = mm.get(r.month) || { n: 0, Open: 0, Won: 0, Lost: 0 }; x.n++; x[r.status]++; mm.set(r.month, x); });
    table(byM, ["Month", "Assigned", "Open", "Won", "Lost", "Conversion"], [...mm.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([k, x]) => ({ cells: [monthName(k), x.n, x.Open, x.Won, x.Lost, pct(x.Won, x.n)], picked: st.month === k, click: () => { st.month = k; st.from = st.to = ""; renderA(); } })), { num: [1, 2, 3, 4, 5] });
    grid.append(byM); view.append(grid);

    const list = filtered(), key = st.sort, dir = st.dir;
    list.sort((a, b) => (typeof a[key] === "number" ? a[key] - b[key] : String(a[key]).localeCompare(String(b[key]))) * dir || b.assigned.localeCompare(a.assigned));
    const heads = ["Name", "ARN", "Mobile", "Email", "City", "Source", "Came in via", "Form date", "Stage", "RM", "Assigned on", "Reassigned from", "Result", "Won / lost on", "Value"];
    const keys = ["name", "arn", "phone", "email", "city", "source", "channel", "came", "stage", "rm", "assigned", "from", "status", "closed", "value"];
    const c = card("Leads (" + list.length + ")", A.logSince ? "Assigned on: the day the lead reached this RM. Leads assigned before " + new Date(A.logSince).toLocaleDateString("en-GB") + " show the day the lead was created." : "");
    table(c, heads, list.slice(0, st.limit).map(r => ({ cells: [r.name, r.arn, r.phone, r.email, r.city, r.source, r.channel, r.came, r.stage, r.rm, r.assigned, r.from, pill(r.status), r.closed, inr(r.value)] })), { num: [14], sortKeys: keys });
    if (list.length > st.limit) { const more = el("button", "", "Show more (" + (list.length - st.limit) + " left)"); more.type = "button"; more.onclick = () => { st.limit += 500; renderA(); }; c.append(more); }
    view.append(c);
    exp.onclick = () => csv("new-assigned-leads.csv", heads.concat("Pipeline", "Assignment", "Created", "Remark"), list.map(r => keys.map(k => r[k]).concat(r.pipeline, r.kind, r.created, r.remark)));
    view.scrollTop = top;
  }

  // ---- Sold ↔ Leads ----
  function renderM() {
    const top = view.scrollTop, redraw = k => v => { ms[k] = v; ms.limit = 300; renderM(); };
    const exp = el("button", "", "Export CSV"); exp.type = "button";
    view.replaceChildren(head("Sold ↔ Leads", [exp]));
    view.append(el("p", "nv-muted", "Leads still in the lead list (open or lost) that look like a client already in the Sold list. Compared on name, ARN, email and phone (last 10 digits). Blank values never count as a match."));
    const f = el("div", "nv-filters");
    f.append(select("Match", [["4", "All 4 match"], ["3", "3 or more"], ["2", "2 or more"], ["1", "Any 1"]], String(ms.level), v => redraw("level")(Number(v)), false),
      select("Must match on", [["name", "Name"], ["arn", "ARN"], ["email", "Email"], ["phone", "Phone"]], ms.field, redraw("field"), "Any field"),
      select("Lead status", ["Open", "Lost"], ms.status, redraw("status"), "Open and lost"),
      select("Lead RM", uniq(M.pairs, p => p.lead.rm), ms.rm, redraw("rm"), "All RMs"),
      input("Search", "search", ms.q, redraw("q"), "Name, ARN, phone, email"));
    view.append(f);
    const q = ms.q.trim().toLowerCase();
    const list = M.pairs.filter(p => p.n >= ms.level && (!ms.field || p.fields.includes(ms.field)) && (!ms.status || p.lead.status === ms.status) && (!ms.rm || p.lead.rm === ms.rm) &&
      (!q || [p.lead.name, p.lead.arn, p.lead.phone, p.lead.email, p.sold.name, p.sold.arn].some(v => String(v).toLowerCase().includes(q))));
    const kp = el("div", "nv-kpis");
    [[4, "All 4 match"], [3, "3 of 4"], [2, "2 of 4"], [1, "1 of 4"]].forEach(([n, k]) => {
      const d = el("div", "nv-card" + (n === 4 ? " won" : "")); d.append(el("div", "nv-muted", k), el("div", "nv-num", String(M.pairs.filter(p => p.n === n).length)));
      d.onclick = () => redraw("level")(n); kp.append(d);
    });
    const s = el("div", "nv-card"); s.append(el("div", "nv-muted", "Compared"), el("div", "nv-num", String(M.leadCount)), el("div", "nv-muted", "leads with " + M.soldCount + " sold")); kp.append(s);
    view.append(kp);
    if (M.capped) view.append(el("p", "", "Showing the first 5,000 matches only. Pick 'All 4 match' or a narrower filter."));
    const chips = p => { const w = el("span"); ["name", "arn", "email", "phone"].forEach(x => w.append(el("span", "nv-chip" + (p.fields.includes(x) ? " y" : ""), (p.fields.includes(x) ? "✓ " : "✗ ") + x.toUpperCase()))); if (p.sameContact) w.append(el("span", "nv-chip", "same contact")); return w; };
    const c = card("Matches (" + list.length + ")");
    const heads = ["Matched", "Lead name", "Lead ARN", "Lead phone", "Lead email", "Lead RM", "Status", "Stage", "Sold client", "Sold ARN", "Sold phone", "Sold email", "Sold by", "Sold on"];
    table(c, heads, list.slice(0, ms.limit).map(p => ({ cells: [chips(p), p.lead.name, p.lead.arn, p.lead.phone, p.lead.email, p.lead.rm, pill(p.lead.status), p.lead.stage, p.sold.name, p.sold.arn, p.sold.phone, p.sold.email, p.sold.rm, p.sold.date] })), { empty: "No leads match a sold client at this level." });
    if (list.length > ms.limit) { const more = el("button", "", "Show more (" + (list.length - ms.limit) + " left)"); more.type = "button"; more.onclick = () => { ms.limit += 500; renderM(); }; c.append(more); }
    view.append(c);
    exp.onclick = () => csv("sold-vs-leads.csv", ["Matched fields", "Match count"].concat(heads.slice(1)), list.map(p => [p.fields.join(" + "), p.n, p.lead.name, p.lead.arn, p.lead.phone, p.lead.email, p.lead.rm, p.lead.status, p.lead.stage, p.sold.name, p.sold.arn, p.sold.phone, p.sold.email, p.sold.rm, p.sold.date]));
    view.scrollTop = top;
  }
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
