// Lead conversion page inside the Sales Panel: which Web, Meta and Google Ads form leads became Sold clients.
// Lives beside worker.js and does not change it. Sold data, roles and sign-in all come from the panel's own /api/snap,
// called with the viewer's session. Only admins and the sales head can open it. Ad spend is entered by admins and by people an admin has added;
// those people see campaign names and spend only, never leads or sales.

const GHL = "https://services.leadconnectorhq.com";
const GST = 0.18;
const SOURCES = ["Web organic", "Meta Ads", "Google Ads"];
const AD_SOURCES = ["Meta Ads", "Google Ads"];
const LEADS_FROM = "2026-10-01";      // form lead data starts in Oct 2026
const SALES_FROM = "2026-11";         // Oct 2026 Sold rows came from the bulk import, so they are not matched
const SKIP_FORMS = new Set(["euIzTNr1VCd7oiXKAH7L"]); // SIF Partner Interest Poll
const ARN_FIELD = "syixr2a9E3pAZNYrGraK";
const SPEND_KEY = "convspend";
const EDITORS_KEY = "convspenders";   // panel user ids who may enter ad spend without being an admin

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (headers, name) => String((headers && (headers.get ? headers.get(name) : headers[name])) || "");

// ---------- panel access ----------
async function panelSnap(panelFetch, token, part) {
  const r = await panelFetch("/api/snap?part=" + part, { headers: { "X-Panel-Session": token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new HttpError(r.status, j.error || "Could not read the panel data.");
  return j;
}
async function access(env, panelFetch, token) {
  if (!token) throw new HttpError(401, "Open the panel from the GHL left menu to sign in.");
  const first = await panelSnap(panelFetch, token, 0);
  if (!first.me || !Array.isArray(first.leads)) throw new HttpError(503, "The panel is still loading leads. Try again in a few minutes.");
  const sales = (first.pipelines || []).some(p => /^wylth sales pipeline/i.test(p.name || ""));
  const full = ["admin", "head"].includes(first.me.role) || first.me.alsoHead === true;
  const canEditSpend = first.me.role === "admin" || (await readEditors(env)).includes(first.me.id);
  if (!sales || !(full || canEditSpend)) throw new HttpError(403, "Lead conversion is open to admins and the sales head only.");
  return { first, full, canEditSpend, admin: first.me.role === "admin" };
}

// ---------- GHL form leads ----------
async function ghlGet(env, path, query) {
  const u = new URL(GHL + path);
  Object.entries(query || {}).forEach(([k, v]) => u.searchParams.set(k, String(v)));
  const r = await fetch(u, { headers: { Authorization: "Bearer " + env.GHL_API_TOKEN, Version: "2021-07-28", Accept: "application/json" } });
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) throw new HttpError(502, "GHL refused to share form submissions. Add the View Forms (forms.readonly) scope to the panel's GHL token.");
    throw new HttpError(502, "GHL request failed (" + r.status + ").");
  }
  return r.json();
}
const istDay = t => { const d = new Date(t); return isNaN(d) ? "" : new Date(d.getTime() + 19800000).toISOString().slice(0, 10); };
const norm = s => String(s || "").trim().toLowerCase();
const phone10 = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };

export function classify(sub) {
  const o = sub.others || {}, ed = o.eventData || {}, a = o.lastAttributionSource || ed.attributionSource || {}, up = ed.url_params || {};
  const utm = norm(up.utm_source || a.utmSource || a.utm_source);
  const campaign = String(a.campaign || a.utm_campaign || a.utmCampaign || up.utm_campaign || "").slice(0, 120);
  if (up.gclid || a.gclid) return { source: "Google Ads", channel: campaign || "Google Ads" };
  if (String(sub.formId).startsWith("fb-") || up.fbclid || a.fbclid || ["facebook", "fb", "ig", "instagram", "meta"].includes(utm)) return { source: "Meta Ads", channel: campaign || "Meta Ads" };
  const via = String(ed.source || a.sessionSource || "");
  const channel = /organic search/i.test(via) ? "Organic search" : /direct/i.test(via) ? "Direct" : via || "Direct";
  return { source: "Web organic", channel: String(sub.formId).startsWith("cwf-") ? channel + " (website widget)" : channel };
}

// one lead per contact: their first form since LEADS_FROM
export function formLeads(submissions) {
  const by = new Map();
  for (const s of submissions.slice().sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))) {
    if (SKIP_FORMS.has(s.formId)) continue;
    const o = s.others || {}, name = s.name || o.full_name || [o.first_name, o.last_name].filter(Boolean).join(" ");
    const email = norm(s.email || o.email), phone = String(o.phone || s.phone || "");
    if (/\btest(ing)?\b/i.test(name + " " + email) || /@example\.|@test\./.test(email)) continue;
    const key = s.contactId || email || phone10(phone);
    if (!key || by.has(key)) continue;
    const date = istDay(s.createdAt);
    if (date < LEADS_FROM) continue;
    by.set(key, { cid: s.contactId || "", name, email, phone, arn: String(o[ARN_FIELD] || ""), date, at: s.createdAt, month: date.slice(0, 7), ...classify(s) });
  }
  return [...by.values()];
}

let FORMS_MEMO = { at: 0, v: null };
export async function loadSubmissions(env) {
  if (FORMS_MEMO.v && Date.now() - FORMS_MEMO.at < 300e3 && !env.NO_MEMO) return FORMS_MEMO.v;
  const all = [], end = new Date(Date.now() + 2 * 86400e3).toISOString().slice(0, 10);
  for (let page = 1; page <= 80; page++) {
    const d = await ghlGet(env, "/forms/submissions", { locationId: env.GHL_LOCATION_ID, limit: 100, page, startAt: LEADS_FROM, endAt: end });
    all.push(...(d.submissions || []));
    if (!d.meta || !d.meta.nextPage) break;
  }
  FORMS_MEMO = { at: Date.now(), v: all };
  return all;
}

// ---------- sales ----------
const round = n => Math.round(n * 100) / 100;
// value before GST: the latest live quotation (after its discount), else the upfront amount without GST
export function baseOf(quotes, upfront) {
  const q = [].concat(quotes || []).filter(x => x && !x.cancelled && Array.isArray(x.items)).pop();
  if (q) {
    const sub = q.items.reduce((a, i) => a + (Number(i.yearly) || 0) * (Number(i.qty) || 0), 0);
    if (sub > 0) return round(sub - Math.max(0, Math.min(Number(q.disc) || 0, sub)));
  }
  return Math.round((Number(upfront) || 0) / (1 + GST));
}

// what became of a form lead in the panel: Sold, Lost, Open (with its call status) or Not in panel
const STATUS_NAME = { fresh: "Fresh", follow: "Follow-up", hot: "Hot", cold: "Cold", booked: "Demo booked", demo: "Demo done", quote: "Quotation sent", sold: "Sold" };
export function outcomeOf(c) {
  if (!c) return { outcome: "Not in panel", status: "", next: "", sale_date: "", remark: "" };
  const remark = String(c.remark || "").replace(/\s+/g, " ").trim().slice(0, 160);
  if (c.sold || c.gs === "won") return { outcome: "Sold", status: "Sold", next: "", sale_date: String((c.sold && c.sold.date) || "").slice(0, 10), remark };
  if (c.gs === "lost" || c.gs === "abandoned") return { outcome: "Lost", status: c.gs === "lost" ? "Lost" : "Abandoned", next: "", sale_date: "", remark };
  const s = String(c.status || "");
  return { outcome: "Open", status: c.qno ? "Quotation sent" : STATUS_NAME[s] || (s ? s[0].toUpperCase() + s.slice(1) : "Open"), next: String(c.next || "").slice(0, 10), sale_date: "", remark };
}

export function build(leads, snapLeads, quotes, pays, users, stages) {
  const userName = new Map(users.map(u => [u.id, u.name]));
  const byCid = new Map(), byEmail = new Map(), byPhone = new Map();
  for (const l of leads) {
    if (l.cid) byCid.set(l.cid, l);
    if (l.email) byEmail.set(l.email, l);
    if (phone10(l.phone)) byPhone.set(phone10(l.phone), l);
  }
  const match = c => byCid.get(c.cid) || byEmail.get(norm(c.email)) || byPhone.get(phone10(c.phone));
  const card = new Map(), soldByMonth = {}, conv = new Map();
  for (const c of snapLeads) {
    const lead = match(c);
    if (lead && !card.has(lead)) card.set(lead, c);
    if (!c.sold) continue;
    const saleDate = String(c.sold.date || "").slice(0, 10), month = saleDate.slice(0, 7);
    if (!month) continue;
    soldByMonth[month] = (soldByMonth[month] || 0) + 1;
    if (!lead || month < SALES_FROM || lead.date > saleDate) continue;
    const upfront = Number(c.sold.upfront) || 0, p = (pays || {})[c.id];
    const key = month + "|" + (lead.cid || lead.email || lead.phone);
    const row = conv.get(key) || { sale_month: month, client: c.name || lead.name, source: lead.source, channel: lead.channel, type: "", cid: lead.cid, lead_at: lead.at, lead_date: lead.date, sale_date: saleDate, rm: userName.get(c.own) || "Not assigned", base_amount: 0, received: 0 };
    // sales figure = amount received with the 18% GST taken out (Arpit, 22 Dec 2026)
    const rec = p && p.paid != null ? Number(p.paid) || 0 : upfront;
    row.base_amount = round(row.base_amount + Math.round(rec / (1 + GST)));
    row.received = round(row.received + rec);
    if (saleDate < row.sale_date) row.sale_date = saleDate;
    conv.set(key, row);
  }
  const conversions = [...conv.values()].map(r => ({ ...r, days_to_convert: Math.round((Date.parse(r.sale_date) - Date.parse(r.lead_date)) / 86400e3) }));
  const rows = leads.map(l => {
    const c = card.get(l);
    return { month: l.month, name: l.name, arn: l.arn || (c && c.arn) || "", phone: l.phone, email: l.email, lead_date: l.date, source: l.source, channel: l.channel, rm: (c && userName.get(c.own)) || "Not assigned", card_stage: (c && stages.get(c.st)) || "", ...outcomeOf(c) };
  });
  return { leads: rows, conversions, sold: soldByMonth, rms: users.filter(u => u.active !== false && ["rm", "lead"].includes(u.role)).map(u => u.name) };
}

async function markNewOrExisting(env, conversions) {
  await Promise.all(conversions.map(async r => {
    if (r.cid) try {
      const d = await ghlGet(env, "/contacts/" + encodeURIComponent(r.cid));
      const added = Date.parse((d.contact || d).dateAdded);
      if (added) r.type = Math.abs(Date.parse(r.lead_at) - added) < 3600e3 ? "New lead" : "Existing contact";
    } catch { /* the column stays blank */ }
    delete r.cid; delete r.lead_at;
  }));
}

// ---------- ad spend ----------
async function readEditors(env) { const r = await env.PANEL_KV.get(EDITORS_KEY, "json"); return Array.isArray(r) ? r : []; }
// what an admin needs to choose who may enter spend
async function editorInfo(env, users) {
  return { editors: await readEditors(env), people: users.filter(u => u.active !== false && u.role !== "admin").map(u => ({ id: u.id, name: u.name })) };
}
// campaign names to pick from; form leads are only used for their campaign names here
async function campaignNames(env, spend) {
  let fromForms = [];
  try { fromForms = formLeads(await loadSubmissions(env)).filter(l => l.source !== "Web organic").map(l => l.channel); }
  catch (e) { if (!e.status) throw e; } // spend can still be entered while forms can't be read
  return [...new Set([...spend.map(x => x.campaign), ...fromForms])];
}
async function readSpend(env) { const r = await env.PANEL_KV.get(SPEND_KEY, "json"); return Array.isArray(r) ? r : []; }
export function cleanSpend(b) {
  const month = String(b.month || ""), platform = String(b.platform || ""), campaign = String(b.campaign || "").trim().slice(0, 120), spend = Number(b.spend || 0);
  if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, "Pick a month.");
  if (!AD_SOURCES.includes(platform)) throw new HttpError(400, "Pick Meta Ads or Google Ads.");
  if (!campaign) throw new HttpError(400, "Enter the campaign name.");
  if (!(spend >= 0 && spend <= 1e8)) throw new HttpError(400, "Enter the spend in rupees.");
  return { month, platform, campaign, spend: round(spend) };
}

// Figures for the Performance tab, worked out exactly like the Lead conversion page (which is the source of truth):
// form leads once per person by IST month of their first form, sales from those leads by sale month, amounts incl. GST.
// Counts and amounts only, keyed by panel user id; leads with no RM go under "none". An RM gets only their own row.
export function perfSummary(data, users, me) {
  const idOf = new Map(users.map(u => [u.name, u.id]));
  const months = {}, seen = new Set();
  const slot = (m, rm) => {
    const id = rm === "Not assigned" ? "none" : idOf.get(rm) || "none";
    const mo = months[m] || (months[m] = {});
    return mo[id] || (mo[id] = { leads: 0, bySource: Object.fromEntries(SOURCES.map(s => [s, 0])), sold: 0, bought: 0, received: 0, base: 0 });
  };
  for (const l of data.leads) { const s = slot(l.month, l.rm); s.leads++; s.bySource[l.source]++; }
  for (const c of data.conversions) {
    const s = slot(c.sale_month, c.rm); s.sold++; s.received = round(s.received + c.received); s.base = round(s.base + c.base_amount);
    const k = c.client + "|" + c.lead_date; // bought: each converted lead once, in its lead month
    if (!seen.has(k)) { seen.add(k); slot(c.lead_date.slice(0, 7), c.rm).bought++; }
  }
  if (me && me.role === "rm") for (const m of Object.keys(months)) months[m] = months[m][me.id] ? { [me.id]: months[m][me.id] } : {};
  return { months, sources: SOURCES, sales_from: SALES_FROM, leads_from: LEADS_FROM.slice(0, 7) };
}

async function snapAll(panelFetch, token, first) {
  const rest = await Promise.all(Array.from({ length: Math.max(0, (Number(first.parts) || 1) - 1) }, (_, i) => panelSnap(panelFetch, token, i + 1)));
  return [first, ...rest].flatMap(p => p.leads || []);
}

export async function conversionRoute(env, u, method, headers, bodyBuf, panelFetch) {
  if (u.pathname === "/conversion.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  try {
    const token = header(headers, "x-panel-session");
    if (u.pathname === "/api/conversion/perf" && method === "GET") {
      if (!token) throw new HttpError(401, "Open the panel from the GHL left menu to sign in.");
      const first = await panelSnap(panelFetch, token, 0);
      if (!first.me || !Array.isArray(first.leads)) throw new HttpError(503, "The panel is still loading leads. Try again in a few minutes.");
      const users = first.users || [];
      const data = build(formLeads(await loadSubmissions(env)), await snapAll(panelFetch, token, first), first.quotes, first.pays, users, new Map());
      return out(200, perfSummary(data, users, first.me));
    }
    const { first, full, canEditSpend, admin } = await access(env, panelFetch, token);
    const json = () => { try { return JSON.parse(bodyBuf.toString("utf8")); } catch { throw new HttpError(400, "Send JSON."); } };
    if (u.pathname === "/api/conversion/access" && method === "GET") return out(200, { ok: true, full });
    if (u.pathname === "/api/conversion/spend" && method === "GET") {
      const spend = await readSpend(env);
      return out(200, { spend, campaigns: await campaignNames(env, spend), canEditSpend, ...(admin ? await editorInfo(env, first.users || []) : {}) });
    }
    if (u.pathname === "/api/conversion/spend" && method === "POST") {
      if (!canEditSpend) throw new HttpError(403, "You can't enter ad spend. Ask an admin to add you.");
      const row = cleanSpend(json());
      const rows = (await readSpend(env)).filter(x => !(x.month === row.month && x.platform === row.platform && x.campaign === row.campaign));
      if (row.spend > 0) rows.push(row);
      await env.PANEL_KV.put(SPEND_KEY, JSON.stringify(rows));
      return out(200, { ok: true, spend: rows });
    }
    if (u.pathname === "/api/conversion/editors" && method === "POST") {
      if (!admin) throw new HttpError(403, "Only admins can choose who enters ad spend.");
      const b = json(), id = String(b.id || "");
      if (b.allow && !(first.users || []).some(x => x.id === id)) throw new HttpError(400, "Pick a panel user.");
      const list = (await readEditors(env)).filter(x => x !== id);
      if (b.allow) list.push(id);
      await env.PANEL_KV.put(EDITORS_KEY, JSON.stringify(list));
      return out(200, { ok: true, editors: list });
    }
    if (!full) throw new HttpError(403, "You can enter ad spend only.");
    if (u.pathname === "/api/conversion" && method === "GET") {
      const snapLeads = await snapAll(panelFetch, token, first);
      const stages = new Map((first.pipelines || []).flatMap(p => (p.stages || []).map(s => [s.id, s.name])));
      const data = build(formLeads(await loadSubmissions(env)), snapLeads, first.quotes, first.pays, first.users || [], stages);
      await markNewOrExisting(env, data.conversions);
      return out(200, { ...data, spend: await readSpend(env), canEditSpend, ...(admin ? await editorInfo(env, first.users || []) : {}), sources: SOURCES, sales_from: SALES_FROM, at: new Date().toISOString() });
    }
    return out(404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error("conversion_error", e && e.message);
    return out(e.status || 500, { error: e.status ? e.message : "Something went wrong." });
  }
}

// ---------- page ----------
// Added to the Sales Panel page. It reuses the session the panel already sends. For admins, the head and spend editors it adds
// a "Lead conversion" (or "Ad spend") sub-tab under Performance: it sets window.LC_OK, and the panel's conv view calls LC_MOUNT.
function clientMain() {
  const realFetch = window.fetch.bind(window);
  // Shown as the "Lead conversion" sub-tab under Performance (no floating button). The panel draws <div id="lcHost"> and calls LC_MOUNT.
  let token = "", checked = "", full = false, ready = false, overlay = null, data = null, loading = false, month = "", rmPick = "", outPick = "", allMonths = false;
  window.fetch = function (input, init) {
    try {
      const h = new Headers((init && init.headers) || (input && input.headers) || {}).get("x-panel-session");
      if (h) { token = h; if (checked !== h) { checked = h; setTimeout(check, 0); } }
    } catch (e) { /* never get in the panel's way */ }
    return realFetch(input, init);
  };
  const api = async (path, init) => {
    const r = await realFetch(path, Object.assign({}, init, { headers: { "X-Panel-Session": token, "Content-Type": "application/json" } }));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
    return j;
  };
  async function check() {
    try { full = (await api("/api/conversion/access")).full; } catch (e) { return; }
    window.LC_FULL = full;
    if (ready) return;
    ready = true;
    document.head.append(style());
    window.LC_OK = true;
    try { if (typeof window.render === "function") window.render(); } catch (e) { /* the tab shows on the panel's next redraw */ }
  }
  window.LC_MOUNT = function () {
    const host = document.getElementById("lcHost");
    if (!host || !ready) return;
    overlay = host; overlay.className = "lc-view lc-inline";
    if (data && !loading) { try { full && data.leads ? render() : renderSpend(); } catch (e) { open(); } }
    else if (!loading) open();
  };
  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function style() {
    return el("style", "", [
      ".lc-view{color:#1f2937;font:13px system-ui,sans-serif;padding:4px 0 20px}",
      ".lc-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-bottom:8px}.lc-tag{display:inline-block;padding:1px 8px;border-radius:10px;font-size:11px;font-weight:600}",
      ".lc-Sold{background:#d9f5ef;color:#066b5e}.lc-Open{background:#e6eefc;color:#274f9e}.lc-Lost{background:#fde8e8;color:#9b1c1c}.lc-Not{background:#eef1f4;color:#4b5563}",
      ".lc-view td.lc-wrap{white-space:normal;min-width:220px;max-width:360px}",
      ".lc-view h2{font-size:20px;margin:0}.lc-view h3{font-size:14px;margin:0 0 8px}",
      ".lc-bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;justify-content:space-between;margin-bottom:14px}",
      ".lc-view select,.lc-view input,.lc-view button{font:inherit;padding:6px 10px;border:1px solid #d5dbe3;border-radius:8px;background:#fff;color:inherit}",
      ".lc-kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:14px}",
      ".lc-card{background:#fff;border:1px solid #e3e8ee;border-radius:10px;padding:14px;margin-bottom:14px;overflow-x:auto}",
      ".lc-kpis .lc-card{margin:0;border-top:3px solid #0e9f8e}.lc-num{font-size:22px;font-weight:700;margin-top:4px}",
      ".lc-muted{color:#6b7280}.lc-view table{border-collapse:collapse;width:100%}",
      ".lc-view th,.lc-view td{text-align:left;white-space:nowrap;padding:6px 10px;border-bottom:1px solid #eef1f4}.lc-view th{color:#6b7280;font-size:11px;text-transform:uppercase}",
      ".lc-key{display:flex;gap:16px}.lc-key span{padding-left:6px}.lc-chart{display:flex;gap:28px;margin-top:12px;align-items:flex-end}.lc-group{text-align:center}.lc-set{display:flex;gap:4px;align-items:flex-end;justify-content:center}.lc-col{display:flex;flex-direction:column;align-items:center;font-size:11px}.lc-col i{display:block;width:22px;border-radius:3px 3px 0 0}",
      ".lc-view .r{text-align:right}.lc-click{cursor:pointer}.lc-click:hover,.lc-picked{background:#eefaf8}"
    ].join(""));
  }
  const inr = v => "₹" + Math.round(Number(v) || 0).toLocaleString("en-IN");
  const monthName = m => m ? new Date(m + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }) : "";
  const sum = (a, f) => a.reduce((t, x) => t + (Number(f(x)) || 0), 0);
  const pct = (a, b) => b ? (a / b * 100).toFixed(1) + "%" : "—";
  const roi = (sales, spend) => spend ? Math.round((sales - spend) / spend * 100).toLocaleString("en-IN") + "%" : "—";
  function table(card, heads, rows, numeric, onRow, picked) {
    const t = el("table"), head = el("tr");
    heads.forEach((h, i) => head.append(el("th", numeric.includes(i) ? "r" : "", h)));
    t.append(head);
    rows.forEach((row, n) => {
      const tr = el("tr");
      row.forEach((v, i) => tr.append(el("td", numeric.includes(i) ? "r" : "", v === "" || v == null ? "—" : String(v))));
      if (onRow) { tr.className = "lc-click" + (picked === row[0] ? " lc-picked" : ""); tr.onclick = () => onRow(row, n); }
      t.append(tr);
    });
    if (!rows.length) { const tr = el("tr"), td = el("td", "lc-muted", month === "all" ? "Nothing yet." : "Nothing for this month yet."); td.colSpan = heads.length; tr.append(td); t.append(tr); }
    card.append(t);
  }
  function card(title, note) { const c = el("div", "lc-card"); c.append(el("h3", "", title)); if (note) c.append(el("p", "lc-muted", note)); overlay.append(c); return c; }

  async function open() {
    if (!overlay) return;
    loading = true;
    overlay.replaceChildren(header(), el("p", "lc-muted", full ? "Loading leads and sales…" : "Loading ad spend…"));
    try {
      if (!full) return await openSpend();
      try { data = await api("/api/conversion"); loading = false; host() && render(); }
      catch (e) { await openSpend(e.message); }
    } finally { loading = false; }
  }
  // the panel redraws its page now and then; always draw into the current host
  const host = () => { const h = document.getElementById("lcHost"); if (h && h !== overlay) { overlay = h; overlay.className = "lc-view lc-inline"; } return h; };
  // the spend screen: for people who only enter spend, and for admins while the full view can't load
  async function openSpend(problem) {
    try { data = await api("/api/conversion/spend"); loading = false; host() && renderSpend(problem); }
    catch (e) { host() && overlay.replaceChildren(header(), el("p", "", problem || e.message)); }
  }
  function renderSpend(problem) {
    host();
    overlay.replaceChildren(header());
    if (problem) overlay.append(el("p", "", problem));
    const list = card("Ad spend entered", "Amounts before GST.");
    table(list, ["Month", "Platform", "Campaign", "Spend"], data.spend.slice().sort((a, b) => b.month.localeCompare(a.month) || a.campaign.localeCompare(b.campaign)).map(s => [monthName(s.month), s.platform, s.campaign, inr(s.spend)]), [3]);
    if (data.canEditSpend) list.append(spendForm(data.campaigns, () => renderSpend(problem)));
    if (data.editors) editorsCard(() => renderSpend(problem));
  }
  function editorsCard(redraw) {
    const c = card("Who else can enter ad spend", "Admins always can. People added here see campaign names and spend only, not leads or sales."), row = el("div"), pick = el("select"), add = el("button", "", "Add"), msg = el("span", "lc-muted");
    const save = async (id, allow) => {
      msg.textContent = "Saving…";
      try { data.editors = (await api("/api/conversion/editors", { method: "POST", body: JSON.stringify({ id, allow }) })).editors; redraw(); }
      catch (e) { msg.textContent = e.message; }
    };
    data.editors.forEach(id => {
      const person = data.people.find(p => p.id === id), line = el("p", "", (person ? person.name : "Former user") + " "), remove = el("button", "", "Remove");
      remove.type = "button"; remove.onclick = () => save(id, false); line.append(remove); c.append(line);
    });
    data.people.filter(p => !data.editors.includes(p.id)).sort((a, b) => a.name.localeCompare(b.name)).forEach(p => { const o = el("option", "", p.name); o.value = p.id; pick.append(o); });
    add.type = "button"; add.onclick = () => pick.value && save(pick.value, true);
    row.append(pick, " ", add, " ", msg); c.append(row);
  }
  function header(extra) {
    const bar = el("div", "lc-bar"), right = el("div"), again = el("button", "", "Refresh");
    again.type = "button"; again.onclick = () => { data = null; open(); };
    if (extra) right.append(extra, " ");
    right.append(again);
    bar.append(el("h2", "", full ? "Lead conversion" : "Ad spend"), right);
    return bar;
  }
  function render() {
    const months = [...new Set(data.leads.map(l => l.month))].sort().reverse();
    if (month !== "all" && !months.includes(month)) month = months[0] || "";
    const all = month === "all", inPeriod = m => all || m === month;
    const pick = el("select");
    pick.setAttribute("aria-label", "Month");
    [["all", "All months"], ...months.map(m => [m, monthName(m)])].forEach(([v, t]) => { const o = el("option", "", t); o.value = v; pick.append(o); });
    pick.value = month;
    pick.onchange = () => { month = pick.value; render(); };
    host();
    const top = window.scrollY;
    overlay.replaceChildren(header(pick));

    // a client sold in two months has a row in each; count each client once
    const clients = rows => new Set(rows.map(c => c.client + "|" + c.lead_date)).size;
    const salesFrom = data.sales_from || "2026-11";
    const when = all ? "in all months" : "this month";
    const leads = data.leads.filter(l => inPeriod(l.month));
    const sold = data.conversions.filter(c => inPeriod(c.sale_month));
    const bought = data.conversions.filter(c => inPeriod(c.lead_date.slice(0, 7)));
    const spend = data.spend.filter(s => inPeriod(s.month));
    const spent = sum(spend, s => s.spend);
    const adSales = sum(sold.filter(c => c.source !== "Web organic"), c => c.base_amount);
    const soldAll = all ? sum(Object.keys(data.sold).filter(m => m >= salesFrom), m => data.sold[m]) : data.sold[month] || 0;
    const kpis = el("div", "lc-kpis");
    [["Leads received", leads.length], ["Converted " + when, clients(sold)], ["Conversion rate", pct(clients(bought), leads.length)], ["Amount received", inr(sum(sold, c => c.received))], ["Ad spend", spent ? inr(spent) : "Not entered"], ["Ad ROI", roi(adSales, spent)]].forEach(([k, v]) => {
      const c = el("div", "lc-card"); c.append(el("div", "lc-muted", k), el("div", "lc-num", String(v))); kpis.append(c);
    });
    overlay.append(el("p", "", sold.length + " of " + soldAll + " sales " + (all ? "since " + monthName(salesFrom) : "in " + monthName(month)) + " came from Web, Meta or Google Ads leads, with " + inr(sum(sold, c => c.received)) + " received from them."), kpis);

    table(card("By source"), ["Source", "Leads", "Bought so far", "Conversion", "Sold " + when, "Amount received", "Ad spend"], data.sources.map(s => {
      const L = leads.filter(l => l.source === s).length, S = sold.filter(c => c.source === s), B = clients(bought.filter(c => c.source === s));
      return [s, L, B, pct(B, L), clients(S), inr(sum(S, c => c.received)), s === "Web organic" ? "" : inr(sum(spend.filter(x => x.platform === s), x => x.spend))];
    }), [1, 2, 3, 4, 5, 6]);

    const chart = card("Leads received each month, by source", "Lead data starts in October 2026."), bars = el("div", "lc-chart"), key = el("div", "lc-key");
    const colours = ["#0e9f8e", "#3b6fd8", "#e8a13a"];
    const peak = Math.max(1, ...months.flatMap(m => data.sources.map(s => data.leads.filter(l => l.month === m && l.source === s).length)));
    data.sources.forEach((s, i) => { const k = el("span", "", s); k.style.borderLeft = "10px solid " + colours[i]; key.append(k); });
    months.slice().reverse().forEach(m => {
      const group = el("div", "lc-group"), set = el("div", "lc-set");
      data.sources.forEach((s, i) => {
        const n = data.leads.filter(l => l.month === m && l.source === s).length, bar = el("div", "lc-col"), fill = el("i");
        fill.style.height = Math.round(n / peak * 110) + "px"; fill.style.background = colours[i]; bar.title = s + ": " + n;
        bar.append(el("span", "", String(n)), fill); set.append(bar);
      });
      group.append(set, el("div", "lc-muted", monthName(m))); bars.append(group);
    });
    chart.append(key, bars);

    table(card("Converted leads", "Clients sold " + when + " who first came in through a Web, Meta or Google Ads form."), ["Client", "Source", "Channel", "Type", "Lead received", "Converted", "Days", "RM", "Before GST", "Received"],
      sold.slice().sort((a, b) => b.sale_date.localeCompare(a.sale_date)).map(c => [c.client, c.source, c.channel, c.type, c.lead_date, c.sale_date, c.days_to_convert, c.rm, inr(c.base_amount), inr(c.received)]), [6, 8, 9]);

    const names = [...new Set([...data.rms, ...leads.map(l => l.rm), ...sold.map(c => c.rm)])].filter(n => n !== "Not assigned");
    const rmRows = names.map(n => {
      const L = leads.filter(l => l.rm === n), S = sold.filter(c => c.rm === n);
      return [n, L.length, ...data.sources.map(s => L.filter(l => l.source === s).length), clients(S), pct(clients(S), L.length), inr(sum(S, c => c.received))];
    }).sort((a, b) => b[5] - a[5] || b[1] - a[1] || a[0].localeCompare(b[0]));
    const none = leads.filter(l => l.rm === "Not assigned"), noneSold = sold.filter(c => c.rm === "Not assigned");
    rmRows.push(["Not assigned", none.length, ...data.sources.map(s => none.filter(l => l.source === s).length), clients(noneSold), pct(clients(noneSold), none.length), inr(sum(noneSold, c => c.received))]);
    table(card("By RM", "Click an RM to see their leads below."), ["RM", "Leads", "Web", "Meta", "Google", "Converted", "Conversion", "Received"], rmRows, [1, 2, 3, 4, 5, 6, 7], row => { rmPick = rmPick === row[0] ? "" : row[0]; render(); }, rmPick);

    leadsByRm(names);

    const campaigns = [...new Set([...data.spend.map(s => s.campaign), ...data.leads.filter(l => l.source !== "Web organic").map(l => l.channel)])];
    const camp = card("Campaigns: spend and ROI", "All months. ROI compares sales before GST with ad spend before GST.");
    table(camp, ["Campaign", "Spend", "Leads", "Cost per lead", "Converted", "Sales before GST", "ROI"], campaigns.map(name => {
      const sp = sum(data.spend.filter(s => s.campaign === name), s => s.spend);
      const L = data.leads.filter(l => l.channel === name && l.source !== "Web organic").length;
      const S = data.conversions.filter(c => c.channel === name && c.source !== "Web organic");
      return [name, sp ? inr(sp) : "", L, sp && L ? inr(sp / L) : "", S.length, inr(sum(S, c => c.base_amount)), roi(sum(S, c => c.base_amount), sp)];
    }), [1, 2, 3, 4, 5, 6]);
    if (data.canEditSpend) camp.append(spendForm(campaigns, render));
    if (data.editors) editorsCard(render);
    card("How these numbers are worked out", [
      "A lead is a contact who submitted a GHL form, counted once, in the month of their first form. The SIF Partner Interest Poll and test entries are left out.",
      "Meta Ads: Facebook lead forms, and website forms tagged as coming from Meta. Google Ads: forms with a Google click id. Web organic: all other website forms and the chat widget.",
      "Converted: a lead whose client is Sold in the panel, matched by contact, email or phone. October 2026 sales are not matched because they were bulk imported.",
      "New lead means the form created the contact; Existing contact means they were already in GHL.",
      "Before GST: the amount received with the 18% GST taken out (received / 1.18). Received: the payment recorded in the panel, or the upfront amount.",
      "Conversion rate: the share of the period's leads that have bought so far, each client counted once. ROI: (ad sales before GST minus spend) divided by spend.",
      "All months: every lead since October 2026 and every matched sale since " + monthName(salesFrom) + ".",
      "Why the Performance tab shows more leads: its New leads count every lead card created in the month for each RM (uploads, imports, ARN claims and forms alike), by the card's created date, and leaves out unassigned leads. This page counts only form leads, once per person, by the date of their first form, including unassigned ones. Performance's sales and revenue also include clients who did not come from a form, and its revenue is counted by payment date with GST taken out."
    ].join(" "));
    window.scrollTo(0, top);
  }
  // Each RM's form leads and what became of each one, with RM / outcome / period filters
  function leadsByRm(names) {
    const pool = allMonths || month === "all" ? data.leads : data.leads.filter(l => l.month === month);
    const rms = [...new Set([...names, ...pool.map(l => l.rm)])].filter(n => n && n !== "Not assigned").sort((a, b) => a.localeCompare(b)).concat(["Not assigned"]);
    if (rmPick && !rms.includes(rmPick)) rms.unshift(rmPick);
    const byRm = pool.filter(l => !rmPick || l.rm === rmPick);
    const mine = byRm.filter(l => !outPick || l.outcome === outPick).sort((a, b) => b.lead_date.localeCompare(a.lead_date));
    const count = k => byRm.filter(l => l.outcome === k).length;
    const c = el("div", "lc-card"), bar = el("div", "lc-filters");
    const sel = (opts, val, on, label) => { const s = el("select"); s.setAttribute("aria-label", label); opts.forEach(([v, t]) => { const o = el("option", "", t); o.value = v; s.append(o); }); s.value = val; s.onchange = () => on(s.value); return s; };
    bar.append(
      el("strong", "", "Leads and what happened to them"),
      sel([["", "All RMs"], ...rms.map(n => [n, n])], rmPick, v => { rmPick = v; render(); }, "RM"),
      sel([["", "Every outcome"], ["Sold", "Sold"], ["Open", "Still open"], ["Lost", "Lost"], ["Not in panel", "Not in the panel"]], outPick, v => { outPick = v; render(); }, "Outcome"),
      month === "all" ? "" : sel([["m", "Leads received in " + monthName(month)], ["all", "All months"]], allMonths ? "all" : "m", v => { allMonths = v === "all"; render(); }, "Period"));
    c.append(bar, el("p", "lc-muted", (rmPick || "All RMs") + ": " + byRm.length + " lead" + (byRm.length === 1 ? "" : "s") + " · " + count("Sold") + " sold · " + count("Open") + " still open · " + count("Lost") + " lost" + (count("Not in panel") ? " · " + count("Not in panel") + " not in the panel" : "") + ". Pick an RM here or click one in the table above."));
    const t = el("table"), head = el("tr");
    ["Name", "ARN", "Mobile", "Lead received", "Source", "RM", "What happened", "Status / stage", "Next follow-up", "Last remark"].forEach(h => head.append(el("th", "", h)));
    t.append(head);
    mine.forEach(l => {
      const tr = el("tr"), what = el("td"), tag = el("span", "lc-tag lc-" + l.outcome.split(" ")[0], l.outcome + (l.sale_date ? " " + l.sale_date : ""));
      what.append(tag);
      tr.append(el("td", "", l.name || "—"), el("td", "", l.arn || "—"), el("td", "", l.phone || "—"), el("td", "", l.lead_date), el("td", "", l.source + (l.channel && l.channel !== l.source ? " · " + l.channel : "")), el("td", "", l.rm), what,
        el("td", "", [l.status, l.card_stage].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" · ") || "—"), el("td", "", l.next || "—"), el("td", "lc-wrap", l.remark || "—"));
      t.append(tr);
    });
    if (!mine.length) { const tr = el("tr"), td = el("td", "lc-muted", "No leads for this choice."); td.colSpan = 10; tr.append(td); t.append(tr); }
    c.append(t); overlay.append(c);
  }
  function spendForm(campaigns, redraw) {
    const f = el("form", "lc-bar"), left = el("div"), m = el("input"), p = el("select"), c = el("input"), s = el("input"), save = el("button", "", "Save spend"), msg = el("span", "lc-muted"), list = el("datalist");
    m.type = "month"; m.value = month === "all" || !month ? new Date().toISOString().slice(0, 7) : month; m.required = true;
    ["Meta Ads", "Google Ads"].forEach(x => p.append(el("option", "", x)));
    list.id = "lc-campaigns"; campaigns.forEach(x => { const o = el("option"); o.value = x; list.append(o); });
    c.placeholder = "Campaign name"; c.setAttribute("list", list.id); c.required = true; c.size = 36;
    s.type = "number"; s.min = "0"; s.step = "0.01"; s.placeholder = "Spend ₹ before GST"; s.required = true;
    left.append(m, " ", p, " ", c, " ", s, " ", save, " ", msg, list);
    f.append(left);
    f.onsubmit = async e => {
      e.preventDefault(); save.disabled = true; msg.textContent = "Saving…";
      try {
        const r = await api("/api/conversion/spend", { method: "POST", body: JSON.stringify({ month: m.value, platform: p.value, campaign: c.value, spend: s.value }) });
        data.spend = r.spend; redraw();
      } catch (err) { msg.textContent = err.message; save.disabled = false; }
    };
    const wrap = el("div"); wrap.append(el("p", "lc-muted", "Add or change a month's spend for a campaign. Enter 0 to remove it."), f);
    return wrap;
  }
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
