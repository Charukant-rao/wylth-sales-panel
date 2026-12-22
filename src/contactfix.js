// Contact fixes that live beside worker.js and do not change it:
// 1. CRM search: the panel's top search box also looks in GHL Contacts (primary and additional phones and emails, names),
//    so a contact that has no lead in the panel (an AMFI / CSV import, say) shows up with its name, ARN and who holds it.
// 2. Number held by another contact: when Edit details (or any panel save) is refused because the phone or email is
//    already on another contact, the panel shows that contact and offers to move the number across or merge it in.
//    Edit details also gets a "Who has this number?" check under the phone box.
// 3. Remove a cross-sell: an open cross-sell / upsell lead added by mistake on a sold client can be removed by its RM.
//    The sold record, the contact and its notes are kept.
// Scope comes from the panel's own /api/snap, called with the viewer's session: a lead can be changed here only when the
// panel itself shows it to that person. Contacts held by another RM are shown with their phone and email masked.
import { loadPanel } from "./leadviews.js";

const ARN_FIELD = "syixr2a9E3pAZNYrGraK"; // GHL contact custom field "ARN"
const MAX_RESULTS = 12;
const SNAP_PARTS = 32;

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (headers, name) => String((headers && (headers.get ? headers.get(name) : headers[name])) || "");
const txt = v => String(v ?? "").replace(/\s+/g, " ").trim();

// ---------- keys ----------
export const ph10 = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
export function e164(s) {
  const d = String(s || "").replace(/\D/g, "");
  if (d.length === 10) return "+91" + d;
  if (d.length === 12 && d.startsWith("91")) return "+" + d;
  if (d.length === 11 && d.startsWith("0")) return "+91" + d.slice(1);
  return d.length >= 8 ? "+" + d : "";
}
const em = s => { const e = String(s || "").trim().toLowerCase(); return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e) ? e : ""; };
export const queryKind = q => { const s = txt(q); if (em(s)) return "email"; const d = s.replace(/\D/g, ""); return d.length >= 10 && !/[a-z]/i.test(s) ? "phone" : s.length >= 3 ? "name" : ""; };
const phonesOf = c => [c.phone, ...(c.additionalPhones || []).map(x => x && (x.phone || x))].filter(Boolean).map(String);
const emailsOf = c => [c.email, ...(c.additionalEmails || []).map(x => x && (x.email || x))].filter(Boolean).map(s => String(s).toLowerCase());
const arnOf = c => { const f = (c.customFields || []).find(x => x && x.id === ARN_FIELD); return f ? txt(f.value ?? f.fieldValue) : ""; };
const title = s => txt(s).replace(/\b[a-z]/g, m => m.toUpperCase());
// AMFI / CSV imports often have only a company name (the partner's name), so fall back to it
export const contactName = c => title([c.firstName, c.lastName].filter(Boolean).join(" ")) || txt(c.companyName) || title(c.contactName || c.name) || "No name";
export const mask = s => { const t = String(s || ""); if (!t) return ""; if (t.includes("@")) { const [a, b] = t.split("@"); return a.slice(0, 2) + "\u2022\u2022\u2022@" + b; } const d = t.replace(/\D/g, ""); return d.length > 4 ? "\u2022\u2022\u2022\u2022\u2022\u2022" + d.slice(-4) : t; };

// ---------- GHL ----------
function ghlClient(env, fetchImpl) {
  const base = (env.GHL_API_BASE || "https://services.leadconnectorhq.com").replace(/\/+$/, "");
  return async function ghl(method, path, { query, body } = {}) {
    const u = new URL(base + path);
    Object.entries(query || {}).forEach(([k, v]) => v != null && v !== "" && u.searchParams.set(k, String(v)));
    for (let i = 0; i < 3; i++) {
      const r = await fetchImpl(u, { method, headers: { Authorization: "Bearer " + env.GHL_API_TOKEN, Version: "2021-07-28", Accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (r.status === 429 && i < 2) { await new Promise(res => setTimeout(res, 800 * (i + 1))); continue; }
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const e = new HttpError(r.status === 404 ? 404 : 502, "GHL: " + txt(j.message || j.error || r.status)); e.ghl = r.status; throw e; }
      return j;
    }
  };
}
const loc = env => env.GHL_LOCATION_ID;
async function getContact(ghl, env, id) {
  const j = await ghl("GET", "/contacts/" + encodeURIComponent(id));
  const c = j.contact || j;
  if (!c || !c.id) throw new HttpError(404, "That contact is not in GHL any more.");
  if (c.locationId && c.locationId !== loc(env)) throw new HttpError(403, "That contact is not in the Wylth sub-account.");
  return c;
}
async function oppsOf(ghl, env, cid) {
  const j = await ghl("GET", "/opportunities/search", { query: { locationId: loc(env), contactId: cid, limit: 50 } }).catch(() => ({}));
  return (j.opportunities || []).filter(o => !o.contactId || o.contactId === cid || (o.contact && o.contact.id === cid));
}
async function note(ghl, cid, text) { await ghl("POST", "/contacts/" + encodeURIComponent(cid) + "/notes", { body: { body: text } }).catch(() => null); }

// ---------- panel context ----------
function ctxOf(first, leads) {
  const users = new Map((first.users || []).map(u => [u.id, u])), owners = first.owners || {};
  const ownerId = id => (id && owners[id]) || id || "";
  const pipes = new Set((first.pipelines || []).map(p => p.id));
  const stage = new Map(); (first.pipelines || []).forEach(p => (p.stages || []).forEach(s => stage.set(s.id, s.name)));
  const byId = new Map((leads || []).map(l => [l.id, l]));
  const me = first.me, admin = me.role === "admin";
  const userName = id => { const u = users.get(ownerId(id)); return u ? u.name : id ? "another RM" : ""; };
  return { me, admin, pipes, stage, byId, userName, ownerId, quotes: first.quotes || {}, loc: first.loc || "" };
}

// ---------- 1. find ----------
export async function findContacts(ghl, env, ctx, q) {
  const kind = queryKind(q);
  if (!kind) return { kind, rows: [] };
  const found = new Map(), why = new Map();
  const add = (c, w) => { if (c && c.id && !found.has(c.id)) { found.set(c.id, c); why.set(c.id, w); } };
  const s = txt(q);
  if (kind === "phone") {
    const n = e164(s);
    try { add((await ghl("GET", "/contacts/search/duplicate", { query: { locationId: loc(env), number: n } })).contact, "phone"); } catch { /* search below still runs */ }
  } else if (kind === "email") {
    try { add((await ghl("GET", "/contacts/search/duplicate", { query: { locationId: loc(env), email: em(s) } })).contact, "email"); } catch { /* search below still runs */ }
  }
  const sq = kind === "phone" ? s.replace(/\D/g, "").slice(-10) : s.slice(0, 75);
  try { ((await ghl("POST", "/contacts/search", { body: { locationId: loc(env), pageLimit: 20, query: sq } })).contacts || []).forEach(c => add(c, kind)); } catch { /* duplicate lookup may have found it */ }
  const rows = [];
  for (const c of [...found.values()].slice(0, MAX_RESULTS)) {
    const opps = (await oppsOf(ghl, env, c.id)).filter(o => ctx.pipes.has(o.pipelineId));
    const leads = opps.map(o => {
      const mine = ctx.byId.has(o.id);
      return { id: o.id, gs: o.status || "open", stage: ctx.stage.get(o.pipelineStageId) || "", rm: ctx.ownerId(o.assignedTo), rmName: ctx.userName(o.assignedTo) || "Not assigned", mine, arn: txt(o.name) };
    });
    const held = leads.filter(l => l.gs === "open" || l.gs === "won");
    const hidden = !ctx.admin && held.some(l => l.rm && !l.mine);
    const show = v => hidden ? mask(v) : v;
    const ph = phonesOf(c), ems = emailsOf(c);
    rows.push({
      cid: c.id, name: contactName(c), company: txt(c.companyName), arn: arnOf(c), city: txt(c.city), pin: txt(c.postalCode), state: txt(c.state),
      phone: show(c.phone || ""), phones: ph.map(show), email: show(c.email || ""), emails: ems.map(show), masked: hidden,
      source: txt(c.source || (c.attributionSource && c.attributionSource.medium) || ""), added: String(c.dateAdded || "").slice(0, 10),
      leads, free: !held.length, matched: why.get(c.id),
      hasPhone: kind === "phone" ? ph.some(p => ph10(p) === ph10(s)) : undefined, hasEmail: kind === "email" ? ems.includes(em(s)) : undefined
    });
  }
  return { kind, rows };
}

// ---------- 2. move a number / merge a lead-less contact into a lead ----------
function targetLead(ctx, id) {
  const l = ctx.byId.get(String(id || ""));
  if (!l) throw new HttpError(403, "That lead is not in your lists.");
  if (!l.cid) throw new HttpError(400, "That lead has no contact in GHL.");
  if (!ctx.admin && ctx.me.role === "rm" && l.rm && l.rm !== ctx.me.id) throw new HttpError(403, "That lead is with another RM.");
  return l;
}
async function guardSource(ghl, env, ctx, from) {
  const opps = (await oppsOf(ghl, env, from.id)).filter(o => ctx.pipes.has(o.pipelineId) && (o.status === "open" || o.status === "won"));
  const other = opps.find(o => !ctx.byId.has(o.id));
  if (other && !ctx.admin) throw new HttpError(403, "That contact is a lead with " + ctx.userName(other.assignedTo) + ". Ask them or the admin to move it.");
  return opps;
}
const phoneBody = (primary, extra) => ({ phone: primary || null, additionalPhones: extra.map(p => ({ phone: p })) });
const emailBody = (primary, extra) => ({ email: primary || null, additionalEmails: extra.map(e => ({ email: e })) });
function without(list, keyFn, key) { const rest = list.filter(v => keyFn(v) !== key); return { removed: rest.length !== list.length, rest }; }

export async function moveValue(ghl, env, ctx, { from, to, phone, email }) {
  const lead = targetLead(ctx, to);
  if (String(from) === lead.cid) throw new HttpError(400, "That number is already on this client.");
  const src = await getContact(ghl, env, from), dst = await getContact(ghl, env, lead.cid);
  await guardSource(ghl, env, ctx, src);
  const isPhone = !!ph10(phone);
  if (!isPhone && !em(email)) throw new HttpError(400, "Pick the phone number or email to move.");
  const key = isPhone ? ph10(phone) : em(email), kf = isPhone ? ph10 : (v => String(v).toLowerCase());
  const sList = isPhone ? phonesOf(src) : emailsOf(src), dList = isPhone ? phonesOf(dst) : emailsOf(dst);
  const { removed, rest } = without(sList, kf, key);
  if (!removed) throw new HttpError(409, "That " + (isPhone ? "number" : "email") + " is no longer on " + contactName(src) + ". Search again.");
  const value = sList.find(v => kf(v) === key);
  const build = isPhone ? phoneBody : emailBody;
  // take it off the other contact first: GHL keeps phones and emails unique, so the second save would fail otherwise
  await ghl("PUT", "/contacts/" + encodeURIComponent(src.id), { body: build(rest[0], rest.slice(1)) });
  const next = dList.some(v => kf(v) === key) ? dList : dList.length ? dList.concat([value]).slice(0, 11) : [value];
  try {
    await ghl("PUT", "/contacts/" + encodeURIComponent(dst.id), { body: build(next[0], next.slice(1)) });
  } catch (e) {
    await ghl("PUT", "/contacts/" + encodeURIComponent(src.id), { body: build(sList[0], sList.slice(1)) }).catch(() => null); // put it back
    throw new HttpError(502, "GHL did not save it on " + lead.name + " (" + e.message + "). Nothing was changed.");
  }
  const what = (isPhone ? "Phone " : "Email ") + value;
  await note(ghl, src.id, what + " moved to " + lead.name + (lead.arn ? " (" + lead.arn + ")" : "") + ".\n\u2014 " + ctx.me.name + " (Sales Panel)");
  await note(ghl, dst.id, what + " moved here from " + contactName(src) + (arnOf(src) ? " (ARN " + arnOf(src) + ")" : "") + ".\n\u2014 " + ctx.me.name + " (Sales Panel)");
  return isPhone ? { ok: true, phone: next[0], phones: next, moved: value } : { ok: true, email: next[0], emails: next, moved: value };
}

export async function mergeInto(ghl, env, ctx, { from, to, force }) {
  const lead = targetLead(ctx, to);
  if (String(from) === lead.cid) throw new HttpError(400, "That is this client's own contact.");
  const src = await getContact(ghl, env, from), dst = await getContact(ghl, env, lead.cid);
  const opps = await guardSource(ghl, env, ctx, src);
  if (opps.length) throw new HttpError(409, contactName(src) + " is a lead in the panel. Use Merge clients to merge two leads.");
  const a1 = arnOf(src), a2 = arnOf(dst) || String(lead.arn || "").replace(/\D/g, "");
  if (a1 && a2 && a1.replace(/\D/g, "") !== a2.replace(/\D/g, "") && !force) throw new HttpError(409, "Different ARNs (" + a1 + " and " + a2 + "): these look like two distributors. Move only the number instead, or confirm the merge.");
  const sp = phonesOf(src), se = emailsOf(src), dp = phonesOf(dst), de = emailsOf(dst);
  const np = dp.concat(sp.filter(p => !dp.some(x => ph10(x) === ph10(p)))).slice(0, 11);
  const ne = de.concat(se.filter(e => !de.includes(e))).slice(0, 11);
  // clear the duplicate first, then save everything on the kept client
  await ghl("PUT", "/contacts/" + encodeURIComponent(src.id), { body: { ...phoneBody(null, []), ...emailBody(null, []), tags: [...new Set([...(src.tags || []), "merged-duplicate"])] } });
  const fill = {};
  if (!dst.city && src.city) fill.city = src.city;
  if (!dst.state && src.state) fill.state = src.state;
  if (!dst.postalCode && src.postalCode) fill.postalCode = src.postalCode;
  if (!arnOf(dst) && a1) fill.customFields = [{ id: ARN_FIELD, value: a1 }];
  try {
    await ghl("PUT", "/contacts/" + encodeURIComponent(dst.id), { body: { ...phoneBody(np[0], np.slice(1)), ...emailBody(ne[0], ne.slice(1)), ...fill } });
  } catch (e) {
    await ghl("PUT", "/contacts/" + encodeURIComponent(src.id), { body: { ...phoneBody(sp[0], sp.slice(1)), ...emailBody(se[0], se.slice(1)), tags: src.tags || [] } }).catch(() => null);
    throw new HttpError(502, "GHL did not save the merge (" + e.message + "). Nothing was changed.");
  }
  const who = contactName(src) + (a1 ? " (ARN " + a1 + ")" : "");
  await note(ghl, src.id, "Merged into " + lead.name + (lead.arn ? " (" + lead.arn + ")" : "") + ": its phones and emails moved there. This contact is kept, tagged merged-duplicate.\n\u2014 " + ctx.me.name + " (Sales Panel)");
  await note(ghl, dst.id, "Merged duplicate contact " + who + " into this client: phones " + (sp.join(", ") || "none") + ", emails " + (se.join(", ") || "none") + ".\n\u2014 " + ctx.me.name + " (Sales Panel)");
  return { ok: true, phone: np[0] || "", phones: np, email: ne[0] || "", emails: ne };
}

// ---------- 3. remove a cross-sell added by mistake ----------
const sentQuote = list => { const q = (list || [])[(list || []).length - 1]; return !!(q && !q.cancelled && (q.events || []).some(e => e && e.type !== "created" && e.type !== "pdf")); };
export const isCrossSell = (l, leads) => !!l && l.gs === "open" && !l.sold && !!l.cid && (leads || []).some(x => x.id !== l.id && x.cid === l.cid && (x.gs === "won" || !!x.sold));

export async function removeCrossSell(ghl, env, ctx, leads, { id, reason }) {
  const l = ctx.byId.get(String(id || ""));
  if (!l) throw new HttpError(403, "That lead is not in your lists.");
  if (!ctx.admin && ctx.me.role === "rm" && l.rm !== ctx.me.id) throw new HttpError(403, "Only the client's RM can remove this cross-sell.");
  if (l.gs !== "open" || l.sold) throw new HttpError(409, "Only an open cross-sell can be removed. A sold record stays.");
  let sold = isCrossSell(l, leads);
  if (!sold) sold = (await oppsOf(ghl, env, l.cid)).some(o => o.id !== l.id && o.status === "won" && ctx.pipes.has(o.pipelineId));
  if (!sold) throw new HttpError(409, "This is not a cross-sell: the client has no sold record. Use Not interested for a normal lead.");
  if (sentQuote(ctx.quotes[l.id])) throw new HttpError(409, "A quotation was already sent on this cross-sell. Cancel the quotation first, then remove it.");
  const opp = await ghl("GET", "/opportunities/" + encodeURIComponent(l.id)).then(j => j.opportunity || j);
  if (!opp || opp.status !== "open" || opp.contactId !== l.cid) throw new HttpError(409, "This lead changed in GHL. Refresh and try again.");
  await ghl("DELETE", "/opportunities/" + encodeURIComponent(l.id));
  await dropFromSnapshot(env, l.id).catch(() => null);
  const why = txt(reason).slice(0, 300);
  await note(ghl, l.cid, "Cross-sell lead " + (l.arn || l.name) + " removed (added by mistake" + (why ? ": " + why : "") + "). The sold record is kept.\n\u2014 " + ctx.me.name + " (Sales Panel)");
  return { ok: true, id: l.id };
}
async function dropFromSnapshot(env, id) {
  for (let i = 0; i < SNAP_PARTS; i++) {
    const k = "snap:v1:" + i, p = await env.PANEL_KV.get(k, "json");
    if (p && typeof p === "object" && Object.prototype.hasOwnProperty.call(p, id)) { delete p[id]; await env.PANEL_KV.put(k, JSON.stringify(p)); }
  }
}

// ---------- route ----------
export async function contactFixRoute(env, u, method, headers, bodyBuf, panelFetch, fetchImpl = fetch) {
  if (u.pathname === "/contactfix.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  try {
    const token = header(headers, "x-panel-session");
    const { first, leads } = await loadPanel(panelFetch, token, true);
    const ctx = ctxOf(first, leads), ghl = ghlClient(env, fetchImpl);
    if (u.pathname === "/api/contactfix/find" && method === "GET") {
      const r = await findContacts(ghl, env, ctx, u.searchParams.get("q") || "");
      return out(200, { ...r, admin: ctx.admin, loc: ctx.loc || loc(env) });
    }
    if (method !== "POST") return out(404, { error: "Not found." });
    let a = {}; try { a = JSON.parse((bodyBuf || Buffer.from("{}")).toString("utf8") || "{}"); } catch { throw new HttpError(400, "Send JSON."); }
    if (ctx.me.agency) throw new HttpError(403, "Agency users cannot change clients.");
    if (u.pathname === "/api/contactfix/move") return out(200, await moveValue(ghl, env, ctx, a));
    if (u.pathname === "/api/contactfix/merge") return out(200, await mergeInto(ghl, env, ctx, a));
    if (u.pathname === "/api/contactfix/removexsell") return out(200, await removeCrossSell(ghl, env, ctx, leads, a));
    return out(404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error("contactfix_error", e && e.message);
    return out(e.status || 500, { error: e.status ? e.message : "Something went wrong." });
  }
}

// ---------- page ----------
function clientMain() {
  const realFetch = window.fetch.bind(window);
  let token = "", lastQ = "", timer = 0, box = null, res = null, admin = false, gloc = "";
  const api = async (path, body) => {
    const r = await realFetch(path, body ? { method: "POST", headers: { "X-Panel-Session": token, "content-type": "application/json" }, body: JSON.stringify(body) } : { headers: { "X-Panel-Session": token } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
    return j;
  };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ph10 = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
  const L = () => { try { return typeof leads !== "undefined" && Array.isArray(leads) ? leads : []; } catch (e) { return []; } }; // eslint-disable-line no-undef
  const redraw = () => { try { if (typeof render === "function") render(); } catch (e) { /* the panel redraws on its next change */ } }; // eslint-disable-line no-undef
  const say = m => { try { if (typeof toast === "function") return toast(m); } catch (e) { /* fall through */ } alert(m); }; // eslint-disable-line no-undef
  const openLeadSafe = id => { try { if (typeof openLead === "function") openLead(id); } catch (e) { /* ignore */ } }; // eslint-disable-line no-undef
  const isX = l => !!l && l.gs === "open" && !l.sold && !!l.cid && L().some(x => x.id !== l.id && x.cid === l.cid && (x.gs === "won" || !!x.sold));
  const ghlLink = cid => gloc ? "https://app.gohighlevel.com/v2/location/" + gloc + "/contacts/detail/" + cid : "";

  // keep the viewer's session, and watch for saves refused because a phone or email is on another contact
  window.fetch = function (input, init) {
    let sent = null;
    try {
      const h = new Headers((init && init.headers) || (input && input.headers) || {}).get("x-panel-session");
      if (h) token = h;
      const url = String(typeof input === "string" ? input : input && input.url || "");
      if (/\/api\/action$/.test(url.split("?")[0]) && init && typeof init.body === "string") sent = JSON.parse(init.body);
    } catch (e) { /* never get in the panel's way */ }
    const p = realFetch(input, init);
    if (sent && (sent.phone || sent.email)) p.then(r => { if (r.status >= 400) r.clone().json().then(j => { const m = String(j && j.error || ""); if (/contact/i.test(m) && /(already|merge|another|belongs)/i.test(m)) setTimeout(() => conflict(sent, m), 50); }).catch(() => {}); }).catch(() => {});
    return p;
  };

  function css() {
    if (document.getElementById("cf-style")) return;
    const s = document.createElement("style"); s.id = "cf-style";
    s.textContent = [
      "#cf-box{margin:0 0 12px;border:1px solid #c7dafc;background:#f5f9ff;border-radius:12px;padding:10px 12px}",
      "#cf-box h3{font-size:13px;margin:0 0 6px;display:flex;gap:8px;align-items:center}#cf-box .cf-x{margin-left:auto}",
      ".cf-row{display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;padding:8px 0;border-top:1px solid #dbe6f7}.cf-row:first-of-type{border-top:0}",
      ".cf-main{min-width:240px;flex:1}.cf-main strong{font-size:14px}.cf-tag{display:inline-block;font-size:11px;font-weight:600;border-radius:999px;padding:1px 8px;margin-left:6px;background:#e5e7eb;color:#374151}",
      ".cf-free{background:#dcfce7;color:#166534}.cf-held{background:#fef3c7;color:#92400e}.cf-sold{background:#dbeafe;color:#1e3a8a}.cf-x2{background:#fee2e2;color:#991b1b}",
      ".cf-acts{display:flex;flex-wrap:wrap;gap:6px}.cf-pick{max-height:260px;overflow:auto;margin-top:8px}.cf-pick button{display:block;width:100%;text-align:left;margin-top:4px;white-space:normal}",
      ".cf-hit{background:#fff7d6;border-radius:4px;padding:0 3px}.cf-warn{background:#fef2f2;border:1px solid #fecaca;color:#991b1b;border-radius:8px;padding:8px 10px;margin:8px 0}"
    ].join("");
    document.head.append(s);
  }
  const btn = (label, data, primary) => '<button class="btn small' + (primary ? " primary" : "") + '" ' + data + ">" + esc(label) + "</button>";
  function rowHtml(c, ctx) {
    const lead = c.leads.find(l => l.gs === "open") || c.leads.find(l => l.gs === "won");
    const tags = c.free ? '<span class="cf-tag cf-free">No lead in the panel</span>' : c.leads.filter(l => l.gs === "open" || l.gs === "won").map(l => '<span class="cf-tag ' + (l.gs === "won" ? "cf-sold" : "cf-held") + '">' + (l.gs === "won" ? "Sold" : esc(l.stage || "Open lead")) + " \u00B7 " + esc(l.rmName) + (l.mine ? "" : " (not in your lists)") + "</span>").join("");
    const hit = v => { const q = res && res.q || ""; return (ph10(v) && ph10(v) === ph10(q)) || (v && String(v).toLowerCase() === q.toLowerCase()) ? '<span class="cf-hit">' + esc(v) + "</span>" : esc(v); };
    const contacts = [c.phones.map(hit).join(", ") || "no phone", c.emails.map(hit).join(", ") || "no email"].join(" \u00B7 ");
    let acts = "";
    const tg = (ctx || {}).target;
    if (c.free && tg) {
      if (c.phones.length || c.emails.length) acts += btn("Move it to " + tg.name, 'data-cfmove="' + esc(c.cid) + '"', true);
      acts += btn("Merge into " + tg.name, 'data-cfmerge="' + esc(c.cid) + '"');
    } else if (c.free) {
      acts += btn("Add as my lead", 'data-cfadd="' + esc(c.cid) + '"', true);
      if (c.phones.length) acts += btn("Move number to a lead\u2026", 'data-cfmove="' + esc(c.cid) + '"');
      acts += btn("Merge into a lead\u2026", 'data-cfmerge="' + esc(c.cid) + '"');
    } else if (lead && lead.mine && L().some(x => x.id === lead.id)) {
      acts += btn("Open lead", 'data-cfopen="' + esc(lead.id) + '"', true);
      if (isX(L().find(x => x.id === lead.id))) acts += btn("Remove this cross-sell", 'data-cfxsell="' + esc(lead.id) + '"');
    } else if (c.leads.length && !c.masked && c.phones.length && tg) {
      acts += btn("Move it to " + tg.name, 'data-cfmove="' + esc(c.cid) + '"');
    } else if (c.masked) acts += '<span class="sub">Held by ' + esc((lead || {}).rmName || "another RM") + ". Ask them or the admin.</span>";
    if (admin && ghlLink(c.cid)) acts += '<a class="btn small" target="_blank" rel="noopener" href="' + esc(ghlLink(c.cid)) + '">Open in GHL \u2197</a>';
    return '<div class="cf-row"><div class="cf-main"><strong>' + esc(c.name) + "</strong>" + (c.company && c.company.toLowerCase() !== c.name.toLowerCase() ? ' <span class="sub">(' + esc(c.company) + ")</span>" : "") + tags +
      '<div class="sub">' + contacts + '</div><div class="sub">' + [c.arn ? "ARN " + esc(c.arn) : "no ARN", esc(c.city || c.pin || "no city"), c.source ? "source " + esc(c.source) : "", c.added ? "added " + esc(c.added) : ""].filter(Boolean).join(" \u00B7 ") + '</div></div><div class="cf-acts">' + acts + "</div></div>";
  }
  function drawBox() {
    const tools = document.querySelector(".tools"), view = document.getElementById("view");
    if (!tools || !view) return;
    if (!box || !box.isConnected) { box = document.createElement("div"); box.id = "cf-box"; view.parentNode.insertBefore(box, view); }
    const q = document.getElementById("q"), cur = q ? q.value.trim() : "";
    if (!res || res.q !== cur || !res.rows.length) { box.style.display = "none"; return; }
    const inList = new Set(L().map(l => l.cid)), extra = res.rows.filter(c => !inList.has(c.cid) || c.free);
    if (!extra.length) { box.style.display = "none"; return; }
    box.style.display = "";
    const html = "<h3>Also in the GHL CRM (" + extra.length + ')<span class="sub" style="font-weight:400">Contacts that match "' + esc(cur) + '" but are not in your lists, or have no lead.</span><button class="btn small cf-x" data-cfclose>Hide</button></h3>' + extra.map(c => rowHtml(c)).join("");
    if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; } // only when it changed, so the page watcher does not loop
  }
  async function search(q) {
    lastQ = q;
    try { const j = await api("/api/contactfix/find?q=" + encodeURIComponent(q)); admin = !!j.admin; gloc = j.loc || ""; if (lastQ === q) { res = { q, rows: j.rows || [] }; drawBox(); } }
    catch (e) { if (lastQ === q) { res = null; drawBox(); } }
  }
  document.addEventListener("input", e => {
    if (!e.target || e.target.id !== "q") return;
    const q = e.target.value.trim(); clearTimeout(timer);
    const k = q.replace(/\D/g, "").length >= 10 || /@/.test(q) || q.length >= 4;
    if (!k) { res = null; drawBox(); return; }
    timer = setTimeout(() => search(q), 450);
  }, true);

  // ---- dialogs ----
  function modal(html) {
    const root = document.getElementById("modalRoot") || document.body, w = document.createElement("div");
    w.className = "overlay cf-modal"; w.innerHTML = '<div class="modal" role="dialog" aria-modal="true" style="max-width:640px">' + html + "</div>";
    w.addEventListener("click", ev => { if (ev.target === w || (ev.target.closest && ev.target.closest("[data-cfcancel]"))) w.remove(); });
    root.append(w); css(); return w;
  }
  const findRow = cid => ((res && res.rows) || []).concat((conflict.rows || [])).find(c => c.cid === cid);
  function pickLead(title, sub, onPick, preferPhone) {
    const mine = L().filter(l => l.cid && l.gs !== "lost");
    const w = modal("<h2>" + esc(title) + '</h2><div class="sub">' + sub + '</div><input type="search" class="cf-q" placeholder="Search your leads: name, phone, ARN" style="width:100%;margin-top:10px"><div class="cf-pick"></div><div class="actions"><button class="btn" data-cfcancel>Cancel</button></div>');
    const list = w.querySelector(".cf-pick"), inp = w.querySelector(".cf-q");
    const draw = () => {
      const q = inp.value.trim().toLowerCase();
      let r = mine.filter(l => !q || (l.name + " " + l.phone + " " + (l.email || "") + " " + (l.arn || "") + " " + (l.city || "")).toLowerCase().includes(q));
      if (!q && preferPhone) r = r.sort((a, b) => (b.phone ? 0 : 1) - (a.phone ? 0 : 1));
      list.innerHTML = r.slice(0, 12).map(l => '<button class="btn" data-cfto="' + esc(l.id) + '">' + esc(l.name) + " \u00B7 " + esc(l.phone || "no phone") + " \u00B7 " + esc(l.arn || "no ARN") + " \u00B7 " + esc(l.city || "") + "</button>").join("") || '<div class="sub">No lead matches.</div>';
    };
    inp.oninput = draw; draw(); inp.focus();
    list.addEventListener("click", ev => { const b = ev.target.closest && ev.target.closest("[data-cfto]"); if (b) { w.remove(); onPick(L().find(l => l.id === b.dataset.cfto)); } });
  }
  function confirmMove(c, lead, value) {
    const w = modal("<h2>Move " + esc(value) + '</h2><p>From <strong>' + esc(c.name) + "</strong>" + (c.arn ? " (ARN " + esc(c.arn) + ")" : "") + " to <strong>" + esc(lead.name) + "</strong>" + (lead.arn ? " (" + esc(lead.arn) + ")" : "") + '.</p><p class="sub">GHL allows a number or email on one contact only, so it comes off ' + esc(c.name) + ". " + (lead.phone && ph10(value) ? esc(lead.name) + " keeps " + esc(lead.phone) + " as the main number and gets this one as a second number." : "It becomes " + esc(lead.name) + "'s main " + (ph10(value) ? "number" : "email") + ".") + ' A note is added on both contacts.</p><div class="actions"><button class="btn" data-cfcancel>Cancel</button><button class="btn primary" data-cfgo>Move it</button></div>');
    w.querySelector("[data-cfgo]").onclick = async ev => {
      ev.target.disabled = true;
      try {
        const j = await api("/api/contactfix/move", ph10(value) ? { from: c.cid, to: lead.id, phone: value } : { from: c.cid, to: lead.id, email: value });
        if (j.phone !== undefined) lead.phone = j.phone || lead.phone; if (j.email !== undefined) lead.email = j.email || lead.email;
        w.remove(); res = null; drawBox(); redraw(); say((ph10(value) ? "Number " : "Email ") + value + " moved to " + lead.name);
      } catch (e) { ev.target.disabled = false; say(e.message); }
    };
  }
  function moveFlow(c, lead) {
    const vals = c.phones.concat(c.emails).filter(v => v && !/\u2022/.test(v));
    if (!vals.length) return say("This contact has no phone or email to move.");
    const go = l => { if (vals.length === 1) return confirmMove(c, l, vals[0]); const w = modal("<h2>Which one?</h2>" + vals.map(v => '<button class="btn" style="display:block;margin-top:6px" data-cfv="' + esc(v) + '">' + esc(v) + "</button>").join("") + '<div class="actions"><button class="btn" data-cfcancel>Cancel</button></div>'); w.addEventListener("click", ev => { const b = ev.target.closest && ev.target.closest("[data-cfv]"); if (b) { w.remove(); confirmMove(c, l, b.dataset.cfv); } }); };
    lead ? go(lead) : pickLead("Move the number to which lead?", "Pick the client this number really belongs to. It comes off " + esc(c.name) + ".", go, true);
  }
  function mergeFlow(c, lead) {
    const go = async l => {
      const arnL = String(l.arn || "").replace(/\D/g, ""), arnC = String(c.arn || "").replace(/\D/g, ""), diff = arnL && arnC && arnL !== arnC;
      const w = modal("<h2>Merge " + esc(c.name) + " into " + esc(l.name) + "</h2>" + (diff ? '<div class="cf-warn">Different ARNs: ' + esc(c.arn) + " and " + esc(l.arn) + ". These are probably two distributors (family members sharing a number, say). Usually you only want <strong>Move number</strong>.</div>" : "") +
        '<p class="sub">Every phone and email of ' + esc(c.name) + " moves to " + esc(l.name) + ". Blank city, state, PIN and ARN on " + esc(l.name) + " are filled in. The old contact stays in GHL with no phone or email, tagged merged-duplicate, so nothing is lost. Notes go on both.</p>" +
        '<div class="actions"><button class="btn" data-cfcancel>Cancel</button>' + (diff ? '<button class="btn" data-cfonly>Move number only</button>' : "") + '<button class="btn primary" data-cfgo>' + (diff ? "Merge anyway" : "Merge") + "</button></div>");
      const only = w.querySelector("[data-cfonly]"); if (only) only.onclick = () => { w.remove(); moveFlow(c, l); };
      w.querySelector("[data-cfgo]").onclick = async ev => {
        ev.target.disabled = true;
        try { const j = await api("/api/contactfix/merge", { from: c.cid, to: l.id, force: diff }); l.phone = j.phone || l.phone; l.email = j.email || l.email; w.remove(); res = null; drawBox(); redraw(); say(c.name + " merged into " + l.name); }
        catch (e) { ev.target.disabled = false; say(e.message); }
      };
    };
    lead ? go(lead) : pickLead("Merge into which lead?", "Pick the lead to keep. " + esc(c.name) + "'s phones and emails move to it.", go);
  }
  function addAsLead(c) {
    try {
      if (typeof openNewLead !== "function") return say("Use + New lead with these details."); // eslint-disable-line no-undef
      openNewLead(); // eslint-disable-line no-undef
      const set = (id, v) => { const e = document.getElementById(id); if (e && v) e.value = v; };
      set("nlName", c.name); set("nlPhone", c.phone); set("nlEmail", c.email); set("nlArn", c.arn ? "ARN-" + c.arn.replace(/\D/g, "") : "");
    } catch (e) { say(e.message); }
  }
  function removeXsell(id) {
    const l = L().find(x => x.id === id); if (!l) return;
    const w = modal('<h2>Remove this cross-sell?</h2><p><strong>' + esc(l.name) + "</strong>" + (l.arn ? " (" + esc(l.arn) + ")" : "") + ': the open cross-sell / upsell lead is deleted. The sold record, the contact and its notes stay as they are.</p><label class="f" for="cfWhy">Why (optional)</label><input type="text" id="cfWhy" style="width:100%" placeholder="Added by mistake"><div class="actions"><button class="btn" data-cfcancel>Cancel</button><button class="btn primary" data-cfgo>Remove cross-sell</button></div>');
    w.querySelector("[data-cfgo]").onclick = async ev => {
      ev.target.disabled = true;
      try {
        await api("/api/contactfix/removexsell", { id, reason: w.querySelector("#cfWhy").value });
        const arr = L(), i = arr.findIndex(x => x.id === id); if (i >= 0) arr.splice(i, 1);
        document.querySelectorAll("#modalRoot > .overlay:not(.cf-modal), #drawerRoot > *").forEach(n => n.remove());
        w.remove(); res = null; drawBox(); redraw(); say("Cross-sell removed for " + l.name);
      } catch (e) { ev.target.disabled = false; say(e.message); }
    };
  }

  // a save refused because the phone or email is on another contact: show who holds it
  async function conflict(sent, msg) {
    if (document.querySelector(".cf-modal")) return;
    let id = sent.id || sent.opp || ""; try { if (!id && typeof S !== "undefined" && S.ed) id = S.ed; } catch (e) { /* ignore */ } // eslint-disable-line no-undef
    const lead = L().find(l => l.id === id) || null;
    const vals = [].concat(String(sent.phone || "").split(/[,;]/), String(sent.email || "").split(/[,;]/)).map(s => s.trim()).filter(Boolean);
    const rows = [];
    for (const v of vals) { try { (await api("/api/contactfix/find?q=" + encodeURIComponent(v))).rows.forEach(c => { if (!rows.some(x => x.cid === c.cid) && (!lead || c.cid !== lead.cid) && (c.hasPhone || c.hasEmail)) rows.push(c); }); } catch (e) { /* keep the panel's own message */ } }
    conflict.rows = rows;
    if (!rows.length) return;
    const w = modal("<h2>This number is already on another contact</h2>" + '<div class="sub">' + esc(msg) + "</div>" + rows.map(c => rowHtml(c, { target: lead })).join("") + (lead ? '<p class="sub"><strong>Move it</strong> puts the number on ' + esc(lead.name) + " and takes it off the other contact (family members sharing a number, say). <strong>Merge</strong> is for the same person saved twice.</p>" : "") + '<div class="actions"><button class="btn" data-cfcancel>Close</button></div>');
    w.dataset.target = lead ? lead.id : "";
    // in this dialog, Move / Merge go straight to the lead being edited
    w.addEventListener("click", ev => {
      const t = ev.target.closest && ev.target.closest("[data-cfmove],[data-cfmerge]"); if (!t || !lead) return;
      ev.stopPropagation(); const c = rows.find(x => x.cid === (t.dataset.cfmove || t.dataset.cfmerge)); w.remove();
      document.querySelectorAll("#modalRoot > .overlay:not(.cf-modal)").forEach(n => n.remove());
      const exact = vals.map(v => c.phones.concat(c.emails).find(x => (ph10(x) && ph10(x) === ph10(v)) || String(x).toLowerCase() === v.toLowerCase())).find(Boolean);
      t.dataset.cfmove ? (exact ? confirmMove(c, lead, exact) : moveFlow(c, lead)) : mergeFlow(c, lead);
    }, true);
  }

  document.addEventListener("click", e => {
    const t = e.target.closest && e.target.closest("[data-cfclose],[data-cfadd],[data-cfmove],[data-cfmerge],[data-cfopen],[data-cfxsell],[data-cfcheck]");
    if (!t || (t.closest('.cf-modal[data-target]:not([data-target=""])') && (t.dataset.cfmove || t.dataset.cfmerge))) return; // the conflict dialog handles its own
    e.preventDefault(); e.stopPropagation();
    const d = t.dataset;
    if ("cfclose" in d) { res = null; box && (box.style.display = "none"); return; }
    if (d.cfopen) return openLeadSafe(d.cfopen);
    if (d.cfxsell) return removeXsell(d.cfxsell);
    if ("cfcheck" in d) { const v = (document.getElementById("edPhone") || {}).value || ""; let id = ""; try { id = typeof S !== "undefined" && S.ed || ""; } catch (x) { /* ignore */ } return conflict({ id, phone: v.split(/[,;]/)[0].trim() }, "Contacts in GHL with " + v + ":").then(() => { if (!document.querySelector(".cf-modal")) say("No other contact has " + v + "."); }); } // eslint-disable-line no-undef
    const c = findRow(d.cfadd || d.cfmove || d.cfmerge); if (!c) return;
    if (d.cfadd) return addAsLead(c);
    if (d.cfmove) return moveFlow(c);
    if (d.cfmerge) return mergeFlow(c);
  }, true);

  // lead page / edit details: add "Remove this cross-sell" and "Who has this number?"
  function decorate() {
    const root = document.getElementById("modalRoot"); if (!root) return;
    const ph = document.getElementById("edPhone");
    if (ph && !ph.dataset.cf) { ph.dataset.cf = "1"; const b = document.createElement("button"); b.type = "button"; b.className = "btn small"; b.style.marginTop = "4px"; b.dataset.cfcheck = ""; b.textContent = "Who has this number?"; ph.after(b); }
    const dlg = root.querySelector(".overlay:not(.cf-modal) .modal"); if (!dlg || dlg.querySelector("[data-cfxsell]")) return;
    let id = ""; for (const n of dlg.querySelectorAll("button,a")) { for (const v of Object.values(n.dataset || {})) { if (v && L().some(l => l.id === v)) { id = v; break; } } if (id) break; }
    const l = id && L().find(x => x.id === id);
    if (!l || !isX(l)) return;
    const b = document.createElement("button"); b.className = "btn small"; b.dataset.cfxsell = l.id; b.textContent = "Remove this cross-sell"; b.title = "Deletes this open cross-sell lead only. The sold record stays.";
    b.style.cssText = "border-color:#dc2626;color:#dc2626;margin:6px 6px 0 0";
    const acts = dlg.querySelector(".actions") || dlg; acts.prepend(b);
  }
  let busy = false;
  const start = () => { css(); new MutationObserver(() => { if (busy) return; busy = true; requestAnimationFrame(() => { try { decorate(); if (res && (!box || !box.isConnected)) drawBox(); } finally { busy = false; } }); }).observe(document.body, { childList: true, subtree: true }); };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
