// Linked ARNs: several ARNs (family members, partners of one firm) followed up as ONE client, without deleting anything.
// - One lead is the main client. Other leads are linked under it. Each keeps its own GHL opportunity, contact and notes.
// - The panel's lists show only the main client (open linked leads are folded under it; sold ones always stay, so sales,
//   revenue and incentives never change). Searching a linked ARN in the top box still finds it.
// - The main client's lead page lists every linked ARN (name, ARN, RM, stage, every phone and email with Call / WhatsApp /
//   Email) and the discussions held with each of them, labelled by person. Follow-ups are done on the main client.
// - Unlink puts a lead back on its own, with its own history. "Make main" swaps the main client.
// - ARNs that have no lead (MFD list only) can be linked too; they use the panel's existing ARN alias list ("arnalias").
// - Phones and emails: any lead's numbers and emails can be listed, added, removed and one made the main one.
// Storage: KV "lgrp:v1" = { g: { mainId: { m: [leadId...], at, by } }, of: { leadId: mainId } }.
// Scope comes from the panel's own /api/snap, called with the viewer's session, as in contactfix.js.
import { loadPanel } from "./leadviews.js";

const KEY = "lgrp:v1", ALIAS = "arnalias", MAX_MEMBERS = 15, MAX_VALUES = 10;
const ARN_FIELD = "syixr2a9E3pAZNYrGraK"; // GHL contact custom field "ARN"
const arnOfContact = c => { const f = (c.customFields || []).find(x => x && x.id === ARN_FIELD); return arnNo("ARN-" + txt(f ? (f.value ?? f.fieldValue) : "")); };
const nameOfContact = c => txt([c.firstName, c.lastName].filter(Boolean).join(" ")) || txt(c.companyName) || txt(c.contactName || c.name) || "No name";

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (headers, name) => String((headers && (headers.get ? headers.get(name) : headers[name])) || "");
const txt = v => String(v ?? "").replace(/\s+/g, " ").trim();
export const arnNo = v => { const m = String(v || "").match(/ARN[-\s]*(\d{3,})/i); return m ? m[1].replace(/^0+/, "") : (/^\s*\d{3,}\s*$/.test(String(v || "")) ? String(v).trim().replace(/^0+/, "") : ""); };
export const ph10 = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
export function e164(s) {
  const d = String(s || "").replace(/\D/g, "");
  if (d.length === 10) return "+91" + d;
  if (d.length === 12 && d.startsWith("91")) return "+" + d;
  if (d.length === 11 && d.startsWith("0")) return "+91" + d.slice(1);
  return "";
}
export const emailOk = s => { const e = String(s || "").trim().toLowerCase(); return /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(e) ? e : ""; };
const phonesOf = c => [c.phone, ...(c.additionalPhones || []).map(x => x && (x.phone || x))].filter(Boolean).map(String);
const emailsOf = c => [c.email, ...(c.additionalEmails || []).map(x => x && (x.email || x))].filter(Boolean).map(s => String(s).toLowerCase());
const SIG = /\n?\u2014 ([^\n]*) \(Sales Panel\)\s*$/;

// ---------- group store (pure) ----------
export const emptyStore = () => ({ g: {}, of: {} });
export function mainOf(st, id) { return st.of[id] || (st.g[id] ? id : ""); }
export function membersOf(st, main) { return (st.g[main] && st.g[main].m) || []; }
export function addMembers(st, main, ids, by, at) {
  if (st.of[main]) throw new HttpError(409, "That client is itself linked under another main client. Open the main client and link from there.");
  const g = st.g[main] || (st.g[main] = { m: [], at, by });
  for (const id of ids) {
    if (id === main) continue;
    if (st.of[id] && st.of[id] !== main) throw new HttpError(409, "One of these leads is already linked under another client. Unlink it there first.");
    if (st.g[id]) { // a main client with its own linked ARNs: bring all of them under the new main
      for (const x of st.g[id].m) { if (x !== main && !g.m.includes(x)) g.m.push(x); st.of[x] = main; }
      delete st.g[id];
    }
    if (!g.m.includes(id)) g.m.push(id);
    st.of[id] = main;
  }
  if (st.of[main]) delete st.of[main];
  if (g.m.length > MAX_MEMBERS) throw new HttpError(400, "A client can have at most " + MAX_MEMBERS + " linked ARNs.");
  if (!g.m.length) delete st.g[main];
  return st;
}
export function removeMember(st, main, id) {
  const g = st.g[main];
  if (!g || !g.m.includes(id)) throw new HttpError(404, "That lead is not linked to this client any more. Refresh the page.");
  g.m = g.m.filter(x => x !== id); delete st.of[id];
  if (!g.m.length) delete st.g[main];
  return st;
}
export function swapMain(st, newMain) {
  const old = st.of[newMain];
  if (!old) throw new HttpError(404, "That lead is not a linked ARN, so it is already on its own.");
  const g = st.g[old], rest = g.m.filter(x => x !== newMain).concat([old]);
  delete st.g[old]; delete st.of[newMain];
  st.g[newMain] = { m: rest, at: g.at, by: g.by };
  rest.forEach(x => { st.of[x] = newMain; });
  return { st, old };
}
// ARN-only aliases: { arn: { lid, name, by, at } }
export function aliasesOf(al, main) { return Object.entries(al || {}).filter(([, v]) => v && v.lid === main).map(([arn, v]) => ({ arn, name: v.name || "", by: v.by || "", at: v.at || "" })); }
export function moveAliases(al, from, to) { let n = 0; Object.values(al || {}).forEach(v => { if (v && v.lid === from) { v.lid = to; n++; } }); return n; }

// phones / emails: clean, dedupe, keep order (first = main)
export function cleanPhones(list) {
  const seen = new Set(), outL = [], bad = [];
  for (const raw of (Array.isArray(list) ? list : String(list || "").split(/[,;\n]/))) {
    const s = txt(raw); if (!s) continue;
    const n = e164(s); if (!n) { bad.push(s); continue; }
    const k = ph10(n); if (seen.has(k)) continue; seen.add(k); outL.push(n);
  }
  if (bad.length) throw new HttpError(400, "These numbers don't look right: " + bad.join(", ") + ". Use a 10-digit mobile number.");
  if (outL.length > MAX_VALUES) throw new HttpError(400, "At most " + MAX_VALUES + " numbers per client.");
  return outL;
}
export function cleanEmails(list) {
  const seen = new Set(), outL = [], bad = [];
  for (const raw of (Array.isArray(list) ? list : String(list || "").split(/[,;\n\s]/))) {
    const s = txt(raw); if (!s) continue;
    const e = emailOk(s); if (!e) { bad.push(s); continue; }
    if (seen.has(e)) continue; seen.add(e); outL.push(e);
  }
  if (bad.length) throw new HttpError(400, "These emails don't look right: " + bad.join(", ") + ".");
  if (outL.length > MAX_VALUES) throw new HttpError(400, "At most " + MAX_VALUES + " emails per client.");
  return outL;
}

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
      if (!r.ok) { const e = new HttpError(r.status === 404 ? 404 : r.status === 400 || r.status === 422 ? 400 : 502, "GHL: " + txt(j.message || j.error || r.status)); e.ghl = r.status; throw e; }
      return j;
    }
  };
}
async function contactOf(ghl, env, cid) {
  if (!cid) return null;
  const j = await ghl("GET", "/contacts/" + encodeURIComponent(cid)).catch(() => null);
  const c = j && (j.contact || j);
  if (!c || !c.id || (c.locationId && c.locationId !== env.GHL_LOCATION_ID)) return null;
  return c;
}
async function notesOf(ghl, cid, users) {
  if (!cid) return [];
  const j = await ghl("GET", "/contacts/" + encodeURIComponent(cid) + "/notes").catch(() => null);
  return ((j && j.notes) || []).map(n => {
    const body = String(n.body || ""), m = body.match(SIG);
    return { at: n.dateAdded || "", t: body.replace(SIG, "").trim().slice(0, 4000), by: (n.userId && users.get(n.userId)) || (m ? m[1] : "GHL") };
  }).filter(n => n.t);
}
const note = (ghl, cid, text, who) => cid ? ghl("POST", "/contacts/" + encodeURIComponent(cid) + "/notes", { body: { body: text + "\n\u2014 " + who + " (Sales Panel)" } }).catch(() => null) : null;

// ---------- panel context ----------
function ctxOf(first, leads) {
  const users = first.users || [], owners = first.owners || {};
  const ownerId = id => (id && owners[id]) || id || "";
  const byUser = new Map(users.map(u => [u.id, u]));
  const stage = new Map(); (first.pipelines || []).forEach(p => (p.stages || []).forEach(s => stage.set(s.id, s.name)));
  const byId = new Map((leads || []).map(l => [l.id, l]));
  const pipes = new Set((first.pipelines || []).map(p => p.id));
  const me = first.me, role = me.role, admin = role === "admin" || role === "head" || me.alsoHead === true;
  const team = role === "lead" ? new Set(users.filter(u => u.manager === me.id || u.id === me.id).map(u => u.id)) : null;
  const rmOf = l => ownerId(l.rm || l.own || "");
  const canEdit = l => !!l && (admin || (team ? (!rmOf(l) || team.has(rmOf(l))) : rmOf(l) === me.id));
  const userName = id => { const u = byUser.get(ownerId(id)); return u ? u.name : id ? "another RM" : "Not assigned"; };
  const nameMap = new Map(users.map(u => [u.id, u.name]));
  return { me, admin, team, byId, pipes, stage, canEdit, rmOf, userName, nameMap, byUser };
}
const leadRow = (ctx, l) => ({ id: l.id, cid: l.cid || "", name: txt(l.name), arn: txt(l.arn), arnNo: arnNo(l.arn), rm: ctx.rmOf(l), rmName: ctx.userName(ctx.rmOf(l)), stage: ctx.stage.get(l.st) || txt(l.stName || ""), gs: l.gs || "open", sold: !!l.sold || l.gs === "won", remark: txt(l.remark).slice(0, 300), next: l.next || "" });

async function loadStore(env) { const s = await env.PANEL_KV.get(KEY, "json").catch(() => null); return s && s.g && s.of ? s : emptyStore(); }
const saveStore = (env, st) => env.PANEL_KV.put(KEY, JSON.stringify(st));
const loadAlias = async env => (await env.PANEL_KV.get(ALIAS, "json").catch(() => null)) || {};

// ---------- actions ----------
export async function viewGroup(ghl, env, ctx, id) {
  const st = await loadStore(env), main = mainOf(st, id) || id, ml = ctx.byId.get(main);
  if (!ml) throw new HttpError(403, "The main client of this ARN is not in your lists.");
  const ids = [main, ...membersOf(st, main)], al = await loadAlias(env);
  const rows = [];
  for (const lid of ids) {
    let l = ctx.byId.get(lid);
    if (!l && lid !== main) { // made a moment ago (not in the snapshot yet), or deleted in GHL since
      const o = await ghl("GET", "/opportunities/" + encodeURIComponent(lid)).then(j => j.opportunity || j).catch(e => (e.ghl === 404 ? { gone: true } : null));
      if (o && o.gone) { rows.push({ id: lid, gone: true, main: false }); continue; }
      if (o && o.id && ctx.pipes.has(o.pipelineId)) l = { id: o.id, cid: o.contactId, name: (o.contact && o.contact.name) || o.name, arn: o.name, rm: o.assignedTo || "", st: o.pipelineStageId, gs: o.status || "open", remark: "" };
    }
    if (!l) { rows.push({ id: lid, missing: true, main: lid === main }); continue; }
    const c = await contactOf(ghl, env, l.cid);
    const r = leadRow(ctx, l);
    r.main = lid === main; r.canEdit = ctx.canEdit(l) || ctx.canEdit(ml);
    r.phones = c ? phonesOf(c) : (l.phone ? [l.phone] : []); r.emails = c ? emailsOf(c) : (l.email ? [l.email] : []);
    r.notes = lid === main ? [] : await notesOf(ghl, l.cid, ctx.nameMap);
    rows.push(r);
  }
  return { ok: true, main, viewed: id, members: rows, arnOnly: aliasesOf(al, main), canLink: ctx.canEdit(ml) };
}

export async function linkLeads(ghl, env, ctx, a) {
  const main = String(a.main || ""), ml = ctx.byId.get(main);
  if (!ml) throw new HttpError(403, "That client is not in your lists.");
  if (!ctx.canEdit(ml)) throw new HttpError(403, "Only the client's RM, their team lead or the admin can link ARNs to this client.");
  const ids = [...new Set((Array.isArray(a.ids) ? a.ids : []).map(String).filter(x => x && x !== main))];
  const arns = [...new Set((Array.isArray(a.arns) ? a.arns : []).map(x => String(x).replace(/\D/g, "").replace(/^0+/, "")).filter(x => x.length >= 3))];
  const cids = [...new Set((Array.isArray(a.cids) ? a.cids : []).map(String).filter(Boolean))].slice(0, 10);
  if (!ids.length && !arns.length && !cids.length) throw new HttpError(400, "Pick at least one lead or ARN to link.");
  const leadsIn = ids.map(id => { const l = ctx.byId.get(id); if (!l) throw new HttpError(403, "One of the leads is not in your lists."); if (!ctx.canEdit(l)) throw new HttpError(403, l.name + " is with " + ctx.userName(ctx.rmOf(l)) + ". Ask your team lead or the admin to link it."); return l; });
  // the panel's list can still hold a lead deleted in GHL (by an old merge, say) until its next refresh
  for (const l of leadsIn) {
    const gone = await ghl("GET", "/opportunities/" + encodeURIComponent(l.id)).then(() => false).catch(e => e.ghl === 404);
    if (gone) throw new HttpError(409, txt(l.name) + (arnNo(l.arn) ? " (ARN " + arnNo(l.arn) + ")" : "") + ": this lead was deleted in GHL (for example by an earlier merge). Untick it; if the client has no other lead, use \"Search the whole CRM\" to bring it back.");
  }
  const st = await loadStore(env), at = new Date().toISOString();
  addMembers(st, main, ids, ctx.me.name, at);
  // contacts with no lead (an ARN combined away by the old merge, an AMFI import): give each a lead again, linked here
  const added = [];
  for (const cid of cids) {
    const c = await contactOf(ghl, env, cid);
    if (!c) throw new HttpError(404, "That contact is not in GHL any more.");
    const opps = ((await ghl("GET", "/opportunities/search", { query: { locationId: env.GHL_LOCATION_ID, contactId: cid, limit: 20 } }).catch(() => ({}))).opportunities || [])
      .filter(o => ctx.pipes.has(o.pipelineId) && (o.status === "open" || o.status === "won"));
    if (opps.length) throw new HttpError(409, nameOfContact(c) + " already has a lead in the panel. Pick it from your leads instead.");
    const an = arnOfContact(c), body = { locationId: env.GHL_LOCATION_ID, pipelineId: ml.pl, pipelineStageId: ml.st, name: an ? "ARN-" + an : nameOfContact(c), status: "open", contactId: cid, source: "Linked ARN", ...(ctx.rmOf(ml) ? { assignedTo: ctx.rmOf(ml) } : {}) };
    const r = await ghl("POST", "/opportunities/", { body }), o = r.opportunity || r;
    if (!o || !o.id) throw new HttpError(502, "GHL did not create the lead for " + nameOfContact(c) + ".");
    addMembers(st, main, [o.id], ctx.me.name, at);
    const nl = { id: o.id, cid, name: nameOfContact(c), arn: body.name, phone: c.phone || "", email: c.email || "", city: c.city || "", rm: ctx.rmOf(ml), own: ctx.rmOf(ml), pl: ml.pl, st: ml.st, gs: "open", status: ml.status || "", remark: "", next: "" };
    added.push(nl); leadsIn.push(nl);
  }
  // ARN-only (MFD list, no lead): the panel's own alias list, so Claim by ARN and city mapping also treat it as this client
  const al = await loadAlias(env), madeAlias = [];
  for (const arn of arns) {
    if (al[arn] && al[arn].lid !== main) throw new HttpError(409, "ARN " + arn + " is already linked to another client.");
    const own = [...ctx.byId.values()].find(l => l.id !== main && arnNo(l.arn) === arn);
    if (own) { if (!ids.includes(own.id)) { if (!ctx.canEdit(own)) throw new HttpError(403, "ARN " + arn + " is a lead with " + ctx.userName(ctx.rmOf(own)) + "."); addMembers(st, main, [own.id], ctx.me.name, at); leadsIn.push(own); } continue; }
    if (!al[arn]) { al[arn] = { lid: main, name: "", by: ctx.me.name, at }; madeAlias.push(arn); }
  }
  // give the linked leads to the main client's RM, so one person follows the whole client up
  const moved = [];
  if (a.give && ctx.rmOf(ml)) for (const l of leadsIn) {
    if (ctx.rmOf(l) === ctx.rmOf(ml) || l.gs !== "open") continue;
    try { await ghl("PUT", "/opportunities/" + encodeURIComponent(l.id), { body: { assignedTo: ctx.rmOf(ml) } }); moved.push(l.id); } catch { /* reported below */ }
  }
  await saveStore(env, st);
  if (madeAlias.length) await env.PANEL_KV.put(ALIAS, JSON.stringify(al));
  const mname = txt(ml.name) + (arnNo(ml.arn) ? " (ARN " + arnNo(ml.arn) + ")" : "");
  const list = leadsIn.map(l => txt(l.name) + (arnNo(l.arn) ? " (ARN " + arnNo(l.arn) + ")" : "")).concat(madeAlias.map(x => "ARN " + x));
  await note(ghl, ml.cid, "Linked ARNs added to this client: " + list.join(", ") + ". Follow-ups for all of them are done here.", ctx.me.name);
  for (const l of leadsIn) await note(ghl, l.cid, (added.includes(l) ? "Given a lead again and linked" : "Linked") + " under " + mname + " as one client. Follow-ups continue there; this lead and its history are kept." + (moved.includes(l.id) ? " Lead given to " + ctx.userName(ctx.rmOf(ml)) + "." : ""), ctx.me.name);
  return { ok: true, main, of: st.of, groups: st.g, moved, rm: ctx.rmOf(ml), aliases: madeAlias, added };
}

export async function unlinkLead(ghl, env, ctx, a) {
  const main = String(a.main || ""), ml = ctx.byId.get(main);
  if (!ml) throw new HttpError(403, "That client is not in your lists.");
  if (!ctx.canEdit(ml)) throw new HttpError(403, "Only the client's RM, their team lead or the admin can unlink ARNs.");
  if (a.arn) {
    const arn = String(a.arn).replace(/\D/g, "").replace(/^0+/, ""), al = await loadAlias(env);
    if (!al[arn] || al[arn].lid !== main) throw new HttpError(404, "ARN " + arn + " is not linked to this client.");
    delete al[arn]; await env.PANEL_KV.put(ALIAS, JSON.stringify(al));
    await note(ghl, ml.cid, "ARN " + arn + " unlinked from this client. It shows as a separate MFD again.", ctx.me.name);
    return { ok: true, main, arn };
  }
  const id = String(a.id || ""), st = await loadStore(env);
  removeMember(st, main, id);
  await saveStore(env, st);
  const l = ctx.byId.get(id);
  await note(ghl, ml.cid, "Unlinked " + (l ? txt(l.name) + (arnNo(l.arn) ? " (ARN " + arnNo(l.arn) + ")" : "") : "a linked ARN") + " from this client. It is its own lead again.", ctx.me.name);
  if (l) await note(ghl, l.cid, "Unlinked from " + txt(ml.name) + ". This is its own lead again, with its own follow-ups.", ctx.me.name);
  return { ok: true, main, id, of: st.of, groups: st.g };
}

export async function makeMain(ghl, env, ctx, a) {
  const id = String(a.id || ""), l = ctx.byId.get(id);
  if (!l) throw new HttpError(403, "That lead is not in your lists.");
  const st = await loadStore(env), old = st.of[id], ol = old && ctx.byId.get(old);
  if (!old) throw new HttpError(404, "That lead is not a linked ARN, so it is already on its own.");
  if (!ol || !ctx.canEdit(ol) || !ctx.canEdit(l)) throw new HttpError(403, "Only the client's RM, their team lead or the admin can change the main client.");
  swapMain(st, id);
  await saveStore(env, st);
  const al = await loadAlias(env); if (moveAliases(al, old, id)) await env.PANEL_KV.put(ALIAS, JSON.stringify(al));
  await note(ghl, l.cid, "Made the main client of its linked ARNs (was " + txt(ol.name) + "). Follow-ups for all of them are done here now.", ctx.me.name);
  await note(ghl, ol.cid, txt(l.name) + " is now the main client; this lead is linked under it.", ctx.me.name);
  return { ok: true, main: id, old, of: st.of, groups: st.g };
}

export async function setContacts(ghl, env, ctx, a) {
  const l = ctx.byId.get(String(a.id || ""));
  if (!l) throw new HttpError(403, "That lead is not in your lists.");
  if (!ctx.canEdit(l)) throw new HttpError(403, "Only the client's RM, their team lead or the admin can change its phones and emails.");
  if (!l.cid) throw new HttpError(400, "This lead has no contact in GHL.");
  const phones = cleanPhones(a.phones), emails = cleanEmails(a.emails);
  const c = await contactOf(ghl, env, l.cid);
  if (!c) throw new HttpError(404, "This lead's contact is not in GHL any more.");
  const before = { p: phonesOf(c), e: emailsOf(c) };
  const body = { phone: phones[0] || null, additionalPhones: phones.slice(1).map(p => ({ phone: p })), email: emails[0] || null, additionalEmails: emails.slice(1).map(e => ({ email: e })) };
  try { await ghl("PUT", "/contacts/" + encodeURIComponent(l.cid), { body }); }
  catch (e) {
    const m = String(e.message || "");
    if (/duplicate|already|exist/i.test(m)) throw new HttpError(409, "GHL refused: one of these numbers or emails is already on another contact. Use \"Who has this number?\" in Edit details to find it, then Move it here. (" + m + ")");
    throw e;
  }
  const added = phones.filter(p => !before.p.some(x => ph10(x) === ph10(p))).concat(emails.filter(x => !before.e.includes(x)));
  const removed = before.p.filter(p => !phones.some(x => ph10(x) === ph10(p))).concat(before.e.filter(x => !emails.includes(x)));
  const mainCh = (ph10(before.p[0]) !== ph10(phones[0]) ? ["main number " + (phones[0] || "none")] : []).concat(before.e[0] !== emails[0] ? ["main email " + (emails[0] || "none")] : []);
  if (added.length || removed.length || mainCh.length) await note(ghl, l.cid, "Phones and emails updated." + (added.length ? " Added " + added.join(", ") + "." : "") + (removed.length ? " Removed " + removed.join(", ") + "." : "") + (mainCh.length ? " New " + mainCh.join(", ") + "." : ""), ctx.me.name);
  return { ok: true, id: l.id, phones, emails, phone: phones[0] || "", email: emails[0] || "" };
}

// The old "combine" merge deleted the second lead but kept its contact. Give that contact its own lead again (not linked).
export async function restoreCombined(ghl, env, ctx, a) {
  const ml = ctx.byId.get(String(a.main || ""));
  if (!ml) throw new HttpError(403, "That client is not in your lists.");
  if (!ctx.canEdit(ml)) throw new HttpError(403, "Only the client's RM, their team lead or the admin can demerge it.");
  const num = e164(a.phone), name = txt(a.name).slice(0, 120);
  if (!num) throw new HttpError(400, "The earlier merge note has no phone number, so the contact can't be found. Use + Link ARNs \u2192 Search the whole CRM instead.");
  // only a number that the old merge note on this client names can be demerged (not any contact in the CRM)
  const d10 = num.replace(/\D/g, "").slice(-10);
  const merged = (await notesOf(ghl, ml.cid, new Map())).some(n => /^Merged with duplicate record /.test(n.t) && n.t.replace(/\D/g, "").includes(d10));
  if (!merged) throw new HttpError(403, "That number is not in this client's earlier merge note, so it can't be demerged here. Use + Link ARNs \u2192 Search the whole CRM instead.");
  const dup = await ghl("GET", "/contacts/search/duplicate", { query: { locationId: env.GHL_LOCATION_ID, number: num } }).catch(() => ({}));
  let c = dup && dup.contact;
  if (!c || !c.id) throw new HttpError(404, "No contact with " + num + " in GHL. Use + Link ARNs \u2192 Search the whole CRM instead.");
  if (c.id === ml.cid) throw new HttpError(409, "That number is now on this client's own contact, so there is nothing separate to bring back. Use + Link ARNs \u2192 Search the whole CRM to find the other person.");
  c = (await contactOf(ghl, env, c.id)) || c;
  const opps = ((await ghl("GET", "/opportunities/search", { query: { locationId: env.GHL_LOCATION_ID, contactId: c.id, limit: 20 } }).catch(() => ({}))).opportunities || [])
    .filter(o => ctx.pipes.has(o.pipelineId) && (o.status === "open" || o.status === "won"));
  if (opps.length) return { ok: true, exists: { id: opps[0].id, name: nameOfContact(c), rm: ctx.userName(opps[0].assignedTo) } };
  const an = arnNo(a.arn) || arnOfContact(c), body = { locationId: env.GHL_LOCATION_ID, pipelineId: ml.pl, pipelineStageId: ml.st, name: an ? "ARN-" + an : (name || nameOfContact(c)), status: "open", contactId: c.id, source: "Demerged", ...(ctx.rmOf(ml) ? { assignedTo: ctx.rmOf(ml) } : {}) };
  const r = await ghl("POST", "/opportunities/", { body }), o = r.opportunity || r;
  if (!o || !o.id) throw new HttpError(502, "GHL did not create the lead.");
  await note(ghl, c.id, "Demerged from " + txt(ml.name) + ": this is its own lead again (an earlier merge had combined it).", ctx.me.name);
  await note(ghl, ml.cid, "Demerged " + (name || nameOfContact(c)) + (an ? " (ARN " + an + ")" : "") + ": it has its own lead again.", ctx.me.name);
  return { ok: true, added: { id: o.id, cid: c.id, name: nameOfContact(c), arn: body.name, phone: c.phone || "", email: c.email || "", city: c.city || "", rm: ctx.rmOf(ml), own: ctx.rmOf(ml), pl: ml.pl, st: ml.st, gs: "open", status: ml.status || "", remark: "", next: "", cat: new Date().toISOString().slice(0, 10) } };
}

export async function getContacts(ghl, env, ctx, id) {
  const l = ctx.byId.get(String(id || ""));
  if (!l) throw new HttpError(403, "That lead is not in your lists.");
  const c = await contactOf(ghl, env, l.cid);
  return { ok: true, id: l.id, name: txt(l.name), phones: c ? phonesOf(c) : (l.phone ? [l.phone] : []), emails: c ? emailsOf(c) : (l.email ? [l.email] : []), canEdit: ctx.canEdit(l) };
}

// ---------- route ----------
export async function linkGroupRoute(env, u, method, headers, bodyBuf, panelFetch, fetchImpl = fetch) {
  if (u.pathname === "/linkgroup.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  try {
    const token = header(headers, "x-panel-session");
    if (u.pathname === "/api/linkgroup/state" && method === "GET") { // light: who is linked to whom, no GHL calls
      if (!token) throw new HttpError(401, "Open the panel from the GHL left menu to sign in.");
      const st = await loadStore(env);
      return out(200, { ok: true, of: st.of, groups: st.g });
    }
    const { first, leads } = await loadPanel(panelFetch, token, true);
    const ctx = ctxOf(first, leads), ghl = ghlClient(env, fetchImpl);
    if (u.pathname === "/api/linkgroup/view" && method === "GET") return out(200, await viewGroup(ghl, env, ctx, u.searchParams.get("id") || ""));
    if (u.pathname === "/api/linkgroup/contacts" && method === "GET") return out(200, await getContacts(ghl, env, ctx, u.searchParams.get("id") || ""));
    if (method !== "POST") return out(404, { error: "Not found." });
    let a = {}; try { a = JSON.parse((bodyBuf || Buffer.from("{}")).toString("utf8") || "{}"); } catch { throw new HttpError(400, "Send JSON."); }
    if (ctx.me.agency) throw new HttpError(403, "Agency users cannot change clients.");
    if (u.pathname === "/api/linkgroup/link") return out(200, await linkLeads(ghl, env, ctx, a));
    if (u.pathname === "/api/linkgroup/unlink") return out(200, await unlinkLead(ghl, env, ctx, a));
    if (u.pathname === "/api/linkgroup/makemain") return out(200, await makeMain(ghl, env, ctx, a));
    if (u.pathname === "/api/linkgroup/contacts") return out(200, await setContacts(ghl, env, ctx, a));
    if (u.pathname === "/api/linkgroup/restore") return out(200, await restoreCombined(ghl, env, ctx, a));
    return out(404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error("linkgroup_error", e && e.message);
    return out(e.status || 500, { error: e.status ? e.message : "Something went wrong." });
  }
}

// ---------- page ----------
function clientMain() {
  const realFetch = window.fetch.bind(window);
  let token = "", ST = { of: {}, groups: {} }, loaded = false, VIEW = {}, busy = false;
  const api = async (path, body) => {
    const r = await realFetch(path, body ? { method: "POST", headers: { "X-Panel-Session": token, "content-type": "application/json" }, body: JSON.stringify(body) } : { headers: { "X-Panel-Session": token } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
    return j;
  };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const ph10 = s => { const d = String(s || "").replace(/\D/g, ""); return d.length >= 10 ? d.slice(-10) : ""; };
  const arnNo = v => { const m = String(v || "").match(/ARN[-\s]*(\d{3,})/i); return m ? m[1].replace(/^0+/, "") : ""; };
  const L = () => { try { return typeof leads !== "undefined" && Array.isArray(leads) ? leads : []; } catch (e) { return []; } }; // eslint-disable-line no-undef
  const lead = id => L().find(l => l.id === id);
  const redraw = () => { try { if (typeof render === "function") render(); } catch (e) { /* next change redraws */ } }; // eslint-disable-line no-undef
  const say = m => { try { if (typeof toast === "function") return toast(m); } catch (e) { /* fall through */ } alert(m); }; // eslint-disable-line no-undef
  const curLead = () => { try { return typeof S !== "undefined" && S.leadPage || ""; } catch (e) { return ""; } }; // eslint-disable-line no-undef
  const query = () => { try { return typeof S !== "undefined" && String(S.q || "").trim(); } catch (e) { return ""; } }; // eslint-disable-line no-undef
  const fmtAt = a => { const d = new Date(a); return isNaN(d) ? "" : d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata" }); };
  const wa = p => { const d = String(p || "").replace(/\D/g, ""); return "https://wa.me/" + (d.length === 10 ? "91" + d : d); };
  const stg = l => { try { if (typeof stageName === "function") return stageName(l.st) || l.status || ""; } catch (e) { /* ignore */ } return l.status || ""; }; // eslint-disable-line no-undef
  const showPh = p => { const d = ph10(p); return d ? "+91 " + d.slice(0, 5) + " " + d.slice(5) : p; };

  // the panel's lists (worker.js mine()) ask this, so every list and count follows it. A linked lead is folded under its
  // main client when the viewer can see the main client and is not searching:
  // - an OPEN linked lead;
  // - a SOLD linked lead whose main client is sold too (Arpit, 31 Dec: the client took one subscription with an extra
  //   ARN, so the Sold list, client counts and incentives count one client: the main one). Only when the linked lead has
  //   no money of its own recorded (no payment, no upfront): its money would otherwise drop out of revenue, so such a
  //   lead stays in the lists until its payment is recorded on the main client.
  const ownMoney = l => { const p = l.prec; return !!(p && (Number(p.paid) > 0 || (p.hist || []).some(h => Number(h && h.a) > 0))) || Number(l.sold && l.sold.upfront) > 0; };
  window.LG_HIDE = function (l) {
    const m = l && window.LG_HIDE.ix && window.LG_HIDE.ix.has(l.id) && ST.of[l.id];
    if (!m || query()) return false;
    const ml = L().find(x => x.id === m);
    if (!ml) return false;
    if (l.gs === "open" && !l.sold) return true;
    return !!(l.sold && ml.sold && !ownMoney(l));
  };
  window.LG_FOLDED = function (mainId) { // sold ARNs folded under this main client, for the "+ linked ARN" note in lists
    return (ST.groups[mainId] && ST.groups[mainId].m || []).map(lead).filter(x => x && x.sold && window.LG_HIDE(x));
  };
  window.LG_MAIN = id => ST.of[id] || "";
  const setOn = () => { const ks = Object.keys(ST.of); window.LG_HIDE.on = ks.length > 0; window.LG_HIDE.ix = new Set(ks); };

  window.fetch = function (input, init) {
    try { const h = new Headers((init && init.headers) || (input && input.headers) || {}).get("x-panel-session"); if (h && h !== token) { token = h; if (!loaded) load(); } } catch (e) { /* never get in the panel's way */ }
    return realFetch(input, init);
  };
  async function load() { loaded = true; try { const j = await api("/api/linkgroup/state"); ST = { of: j.of || {}, groups: j.groups || {} }; setOn(); redraw(); } catch (e) { loaded = false; } }
  const setState = j => { if (j && j.of) { ST = { of: j.of, groups: j.groups || {} }; VIEW = {}; setOn(); } };

  function css() {
    if (document.getElementById("lg-style")) return;
    const s = document.createElement("style"); s.id = "lg-style";
    s.textContent = [
      "#lg-card{border:1px solid #99d5cc;background:#f2fbf9;border-radius:12px;padding:10px 12px;margin:0 0 12px}#lg-card h3{margin:0 0 6px;font-size:14px;display:flex;gap:8px;align-items:center;flex-wrap:wrap}",
      "#lg-card .lg-acts{margin-left:auto;display:flex;gap:6px;flex-wrap:wrap}.lg-m{display:flex;gap:6px 14px;flex-wrap:wrap;align-items:flex-start;padding:8px 0;border-top:1px solid #cdebe5}.lg-m:first-of-type{border-top:0}",
      ".lg-who{flex:1;min-width:220px}.lg-who strong{font-size:14px}.lg-tag{display:inline-block;font-size:11px;font-weight:700;border-radius:999px;padding:1px 8px;margin-left:6px;background:#0d9488;color:#fff}.lg-tag.s{background:#dbeafe;color:#1e3a8a}.lg-tag.g{background:#e5e7eb;color:#374151}",
      ".lg-v{display:flex;gap:6px;flex-wrap:wrap;margin-top:4px}.lg-v a,.lg-v span.lg-c{font-size:12px;border:1px solid #cdebe5;background:#fff;border-radius:999px;padding:2px 8px;text-decoration:none;color:#0f766e}",
      ".lg-notes{margin-top:8px;border-top:1px dashed #99d5cc;padding-top:6px}.lg-note{font-size:13px;padding:6px 8px;border-radius:8px;background:#fff;border:1px solid #e5e7eb;margin-top:6px}.lg-note .sub{margin-top:2px}",
      ".lg-banner{border:1px solid #fcd34d;background:#fffbeb;border-radius:12px;padding:10px 12px;margin:0 0 12px;display:flex;gap:8px;flex-wrap:wrap;align-items:center}",
      ".lg-pick{max-height:300px;overflow:auto;margin-top:8px;border:1px solid #e5e7eb;border-radius:8px}.lg-pick label{display:flex;gap:8px;align-items:flex-start;padding:7px 9px;border-top:1px solid #f1f5f9;cursor:pointer}.lg-pick label:first-child{border-top:0}",
      ".lg-row{display:flex;gap:6px;align-items:center;margin-top:6px}.lg-row input{flex:1}.lg-main{font-size:11px;font-weight:700;color:#0f766e;white-space:nowrap}",
      ".lg-choice{display:block;width:100%;text-align:left;white-space:normal;margin-top:8px;padding:10px 12px}.lg-choice b{display:block;font-size:14px;margin-bottom:2px}"
    ].join("");
    document.head.append(s);
  }
  function modal(html, wide) {
    css();
    const root = document.getElementById("modalRoot") || document.body, w = document.createElement("div");
    w.className = "overlay lg-modal"; w.style.zIndex = "1000"; w.innerHTML = '<div class="modal" role="dialog" aria-modal="true" style="max-width:' + (wide ? 760 : 620) + 'px">' + html + "</div>";
    w.addEventListener("click", ev => { if (ev.target === w || (ev.target.closest && ev.target.closest("[data-lgcancel]"))) w.remove(); });
    root.append(w); return w;
  }
  const vals = (r, all) => (r.phones || []).map((p, i) => '<span class="lg-c">' + (i === 0 ? "\u2605 " : "") + esc(showPh(p)) + '</span><a href="tel:' + esc(p) + '">Call</a><a target="_blank" rel="noopener" href="' + esc(wa(p)) + '">WhatsApp</a>').join("") +
    (r.emails || []).map((e, i) => '<a href="mailto:' + esc(e) + '">' + (i === 0 ? "\u2605 " : "") + esc(e) + "</a>").join("") + (all && !(r.phones || []).length && !(r.emails || []).length ? '<span class="sub">No phone or email</span>' : "");

  // ---- the card on the lead page ----
  async function getView(id, force) {
    const k = ST.of[id] || id;
    if (!force && VIEW[k] && (VIEW[k].t > Date.now() - 120000)) return VIEW[k].v;
    if (VIEW[k] && VIEW[k].p) return VIEW[k].p;
    const p = api("/api/linkgroup/view?id=" + encodeURIComponent(id)).then(v => { VIEW[k] = { v, t: Date.now() }; return v; }).catch(e => { delete VIEW[k]; throw e; });
    VIEW[k] = Object.assign(VIEW[k] || {}, { p }); return p;
  }
  function cardHtml(v, open) {
    const m = v.members.find(x => x.main) || {}, others = v.members.filter(x => !x.main), n = others.length + v.arnOnly.length;
    const notes = others.flatMap(r => (r.notes || []).map(x => Object.assign({ who: r.name, arn: r.arnNo }, x))).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    let h = '<h3>Linked ARNs (' + n + ')<span class="sub" style="font-weight:400">One client: follow-ups for all of them are done on this lead.</span><span class="lg-acts">' + (v.canLink ? '<button class="btn small primary" data-lgadd="' + esc(v.main) + '">+ Link another ARN</button>' : "") + '<button class="btn small" data-lgph="' + esc(v.main) + '">Phones &amp; emails</button></span></h3>';
    h += '<div class="lg-m"><div class="lg-who"><strong>' + esc(m.name) + '</strong><span class="lg-tag">Main</span><div class="sub">' + esc(m.arnNo ? "ARN " + m.arnNo : m.arn) + " \u00B7 " + esc(m.rmName) + " \u00B7 " + esc(m.stage) + '</div><div class="lg-v">' + vals(m, true) + "</div></div></div>";
    for (const r of others) {
      if (r.gone) { h += '<div class="lg-m"><div class="lg-who"><span class="sub">A linked lead was deleted in GHL.</span></div><div class="lg-acts">' + (v.canLink ? '<button class="btn small" data-lgun="' + esc(r.id) + '" data-lgof="' + esc(v.main) + '">Remove from the list</button>' : "") + "</div></div>"; continue; }
      if (r.missing) { h += '<div class="lg-m"><div class="lg-who"><span class="sub">A linked lead you cannot see (with another RM, or closed).</span></div></div>'; continue; }
      h += '<div class="lg-m"><div class="lg-who"><strong>' + esc(r.name) + "</strong>" + (r.sold ? '<span class="lg-tag s">Sold</span>' : "") + '<div class="sub">' + esc(r.arnNo ? "ARN " + r.arnNo : r.arn) + " \u00B7 " + esc(r.rmName) + " \u00B7 " + esc(r.stage) + (r.remark ? " \u00B7 last: " + esc(r.remark.slice(0, 120)) : "") + '</div><div class="lg-v">' + vals(r, true) + '</div></div><div class="lg-acts">' +
        '<button class="btn small" data-lgopen="' + esc(r.id) + '">Open</button>' + (v.canLink && r.canEdit ? '<button class="btn small" data-lgph="' + esc(r.id) + '">Phones &amp; emails</button><button class="btn small" data-lgmain="' + esc(r.id) + '">Make main</button><button class="btn small" data-lgun="' + esc(r.id) + '" data-lgof="' + esc(v.main) + '">Demerge</button>' : "") + "</div></div>";
    }
    for (const a of v.arnOnly) h += '<div class="lg-m"><div class="lg-who"><strong>ARN ' + esc(a.arn) + "</strong>" + (a.name ? " " + esc(a.name) : "") + '<span class="lg-tag g">MFD list, no lead</span><div class="sub">Linked by ' + esc(a.by || "") + '</div></div><div class="lg-acts">' + (v.canLink ? '<button class="btn small" data-lgunarn="' + esc(a.arn) + '" data-lgof="' + esc(v.main) + '">Demerge</button>' : "") + "</div></div>";
    if (notes.length) h += '<div class="lg-notes"><button class="btn small" data-lgnotes="' + esc(v.main) + '">' + (open ? "Hide" : "Show") + " discussions with linked ARNs (" + notes.length + ")</button>" + (open ? notes.slice(0, 80).map(x => '<div class="lg-note"><b>' + esc(x.who) + (x.arn ? " \u00B7 ARN " + esc(x.arn) : "") + "</b><br>" + esc(x.t).replace(/\n/g, "<br>") + '<div class="sub">' + esc(x.by) + (x.at ? " \u00B7 " + fmtAt(x.at) : "") + "</div></div>").join("") : "") + "</div>";
    return h;
  }
  const openNotes = {};
  // notes like "Merged with duplicate record NAME · ARN-123 (+91..., NAME · ARN-123)." left by the old merge
  function combinedEarlier(id) {
    let lp = null; try { lp = typeof S !== "undefined" && S.leadPage === id ? S.lp : null; } catch (e) { /* ignore */ } // eslint-disable-line no-undef
    const ns = lp && Array.isArray(lp.notes) ? lp.notes : [];
    return ns.map(n => { const m = String(n.t || "").match(/^Merged with duplicate record (.+?) \(([^,()]*), ([^()]*)\)/); return m ? { name: m[1].replace(/\s*\u00B7\s*ARN-\d+$/, ""), phone: m[2].trim(), arn: arnNo(m[3]) || arnNo(m[1]), at: n.at } : null; }).filter(x => x && ph10(x.phone));
  }
  function earlierHtml(id) {
    const ce = combinedEarlier(id); if (!ce.length) return "";
    return ce.map(x => '<div class="lg-m"><div class="lg-who"><b>Combined earlier:</b> ' + esc(x.name) + (x.arn ? " (ARN " + esc(x.arn) + ")" : "") + '<div class="sub">The old merge put this person into this lead' + (x.at ? " on " + esc(fmtAt(x.at)) : "") + '. Demerge gives them their own lead again.</div></div><div class="lg-acts"><button class="btn small" data-lgrestore="' + esc(id) + '" data-lgrp="' + esc(x.phone) + '" data-lgrn="' + esc(x.name) + '" data-lgra="' + esc(x.arn) + '">Demerge</button></div></div>').join("");
  }
  function menuEntry(id) {
    const sel = document.querySelector('#leadpage select[data-leadact="' + id + '"], select[data-leadact="' + id + '"]');
    if (!sel || sel.querySelector('option[value="lgdemerge"]') || !(ST.of[id] || (ST.groups[id] && ST.groups[id].m.length) || combinedEarlier(id).length)) return;
    const o = document.createElement("option"); o.value = "lgdemerge"; o.textContent = "Demerge\u2026"; sel.append(o);
  }
  // lists: a main client with sold ARNs folded under it says so next to its name ("+ 1 linked ARN: POOJA GUPTA · 264830")
  function tagFolded() {
    if (!window.LG_HIDE.on) return;
    document.querySelectorAll("button.linkbtn[data-lead]").forEach(b => {
      const f = window.LG_FOLDED(b.dataset.lead), cell = b.parentElement;
      let tag = cell.querySelector(":scope > .lg-fold");
      const t = f.length ? "+ " + f.length + " linked ARN" + (f.length > 1 ? "s" : "") + ": " + f.map(x => x.name + (arnNo(x.arn) ? " \u00B7 " + arnNo(x.arn) : "")).join(", ") : "";
      if (!t) { if (tag) tag.remove(); return; }
      if (tag && tag.textContent === t) return;
      if (!tag) { tag = document.createElement("div"); tag.className = "lg-fold sub"; tag.style.cssText = "font-size:11px;color:#0f766e"; b.insertAdjacentElement("afterend", tag); }
      tag.textContent = t;
    });
  }
  function decorate() {
    try { tagFolded(); } catch (e) { /* lists still work without the note */ }
    const lp = document.getElementById("leadpage"); if (!lp) return;
    const id = curLead(); if (!id) return;
    const main = ST.of[id];
    if (main) { // a linked ARN opened on its own
      menuEntry(id);
      if (lp.querySelector(".lg-banner")) return;
      const ml = lead(main), b = document.createElement("div"); b.className = "lg-banner";
      b.innerHTML = "<span>This ARN is linked under <b>" + esc(ml ? ml.name : "another client") + "</b>. Its follow-ups are done there.</span>" + (ml ? '<button class="btn small primary" data-lgopen="' + esc(main) + '">Open the main client</button><button class="btn small" data-lgmain="' + esc(id) + '">Make this the main client</button><button class="btn small" data-lgun="' + esc(id) + '" data-lgof="' + esc(main) + '">Demerge</button>' : "");
      lp.prepend(b); return;
    }
    let card = lp.querySelector("#lg-card");
    const has = ST.groups[id] && ST.groups[id].m && ST.groups[id].m.length;
    const html0 = '<h3>Linked ARNs<span class="sub" style="font-weight:400">None yet. Link family or partner ARNs to follow them up here as one client.</span><span class="lg-acts"><button class="btn small" data-lgadd="' + esc(id) + '">+ Link ARNs</button><button class="btn small" data-lgph="' + esc(id) + '">Phones &amp; emails</button></span></h3>';
    if (!card) { card = document.createElement("div"); card.id = "lg-card"; card.dataset.id = id; lp.prepend(card); card.innerHTML = has ? '<div class="sub">Loading linked ARNs\u2026</div>' : html0; }
    menuEntry(id);
    if (!has) { const h0 = html0 + earlierHtml(id); if (card.dataset.k !== h0) { card.dataset.k = h0; card.innerHTML = h0; } return; }
    const k = ST.of[id] || id, cached = VIEW[k] && VIEW[k].v;
    const draw = v => { const c = document.querySelector("#leadpage #lg-card"); if (!c || curLead() !== id) return; const h = cardHtml(v, !!openNotes[v.main]) + earlierHtml(id); if (c.dataset.h !== h) { c.dataset.h = h; c.innerHTML = h; } };
    if (cached) draw(cached); else getView(id).then(draw).catch(e => { const c = document.querySelector("#leadpage #lg-card"); if (c) c.innerHTML = '<div class="sub">' + esc(e.message) + "</div>"; });
  }

  // ---- link dialog ----
  function linkDialog(mainId) {
    const ml = lead(mainId); if (!ml) return;
    const chosen = new Set(), taken = new Set(Object.keys(ST.of).concat(Object.keys(ST.groups)));
    const same = (ml.name || "").split(/\s+/).filter(w => w.length > 2).slice(-1)[0] || "";
    let rmN = ""; try { rmN = ml.rm && typeof rmName === "function" ? rmName(ml.rm) : ""; } catch (e) { /* ignore */ } // eslint-disable-line no-undef
    const w = modal("<h2>Link ARNs to " + esc(ml.name) + '</h2><div class="sub">Pick the other ARNs of this client (family members, partners of the same firm). Each keeps its own lead and history; the panel shows them under <b>' + esc(ml.name) + "</b> and you follow them up from here. You can demerge any of them later.</div>" +
      '<input type="search" class="lg-q" placeholder="Search your leads: name, phone or ARN" style="width:100%;margin-top:10px" value="' + esc(same) + '"><div class="lg-pick"></div>' +
      '<details style="margin-top:10px"><summary class="sub" style="cursor:pointer"><b>Not in your leads?</b> Search the whole CRM (for example an ARN whose lead was deleted by an earlier merge)</summary><div class="lg-row"><input type="search" class="lg-cq" placeholder="Name, mobile or email"><button class="btn small" data-lgcq>Search</button></div><div class="lg-crm"></div></details>' +
      '<label class="f" style="margin-top:10px" for="lgArns">ARNs not in the panel yet (MFD list), comma separated</label><input id="lgArns" type="text" placeholder="e.g. 123456" style="width:100%">' +
      '<label style="display:flex;gap:8px;align-items:center;margin-top:10px"><input type="checkbox" id="lgGive" checked> Give the linked leads to ' + esc(rmN || "this client's RM") + " so one RM follows up the whole client</label>" +
      '<div class="actions"><button class="btn" data-lgcancel>Cancel</button><button class="btn primary" data-lggo>Link</button></div>', true);
    const list = w.querySelector(".lg-pick"), inp = w.querySelector(".lg-q");
    const draw = () => {
      const q = inp.value.trim().toLowerCase(), dq = q.replace(/\D/g, "");
      const r = L().filter(l => l.id !== mainId && !taken.has(l.id) && l.gs !== "lost" && (!q || (l.name + " " + (l.arn || "") + " " + (l.email || "")).toLowerCase().includes(q) || (dq.length >= 3 && ((l.phone || "").replace(/\D/g, "").includes(dq) || arnNo(l.arn) === dq))));
      list.innerHTML = r.slice(0, 40).map(l => '<label><input type="checkbox" data-lgpick="' + esc(l.id) + '"' + (chosen.has(l.id) ? " checked" : "") + '><span><b>' + esc(l.name) + "</b> \u00B7 " + esc(arnNo(l.arn) ? "ARN " + arnNo(l.arn) : l.arn || "no ARN") + " \u00B7 " + esc(l.phone || "no phone") + (l.city ? " \u00B7 " + esc(l.city) : "") + '<br><span class="sub">' + esc(stg(l)) + (l.gs === "won" ? " \u00B7 sold" : "") + "</span></span></label>").join("") || '<div class="sub" style="padding:8px">No lead matches. Clear the box or type part of the name, phone or ARN.</div>';
    };
    inp.oninput = draw; draw(); setTimeout(() => inp.focus(), 30);
    list.addEventListener("change", ev => { const c = ev.target; if (c && c.dataset && c.dataset.lgpick) c.checked ? chosen.add(c.dataset.lgpick) : chosen.delete(c.dataset.lgpick); });
    const cids = new Set(), crm = w.querySelector(".lg-crm"), cq = w.querySelector(".lg-cq");
    const crmSearch = async () => {
      const q = cq.value.trim(); if (q.length < 3) return say("Type at least 3 letters, or the mobile or email.");
      crm.innerHTML = '<div class="sub" style="padding:6px">Searching the CRM\u2026</div>';
      try {
        const j = await api("/api/contactfix/find?q=" + encodeURIComponent(q)), free = (j.rows || []).filter(c => c.free && !c.masked);
        crm.innerHTML = free.length ? '<div class="lg-pick">' + free.map(c => '<label><input type="checkbox" data-lgcid="' + esc(c.cid) + '"><span><b>' + esc(c.name) + "</b> \u00B7 " + esc(c.arn ? "ARN " + c.arn : "no ARN") + " \u00B7 " + esc((c.phones || [])[0] || "no phone") + '<br><span class="sub">No lead in the panel. It gets a lead again, linked to this client.</span></span></label>').join("") + "</div>" : '<div class="sub" style="padding:6px">No contact without a lead matches. (Contacts that already have a lead are in the list above.)</div>';
      } catch (e) { crm.innerHTML = '<div class="sub" style="padding:6px">' + esc(e.message) + "</div>"; }
    };
    w.querySelector("[data-lgcq]").onclick = crmSearch; cq.onkeydown = ev => { if (ev.key === "Enter") { ev.preventDefault(); crmSearch(); } };
    crm.addEventListener("change", ev => { const c = ev.target; if (c && c.dataset && c.dataset.lgcid) c.checked ? cids.add(c.dataset.lgcid) : cids.delete(c.dataset.lgcid); });
    w.querySelector("[data-lggo]").onclick = async ev => {
      const arns = (w.querySelector("#lgArns").value || "").split(/[,;\s]+/).map(s => s.replace(/\D/g, "")).filter(s => s.length >= 3);
      if (!chosen.size && !arns.length && !cids.size) return say("Tick at least one lead, or type an ARN.");
      ev.target.disabled = true;
      try {
        const j = await api("/api/linkgroup/link", { main: mainId, ids: [...chosen], arns, cids: [...cids], give: w.querySelector("#lgGive").checked });
        (j.added || []).forEach(nl => { if (!lead(nl.id)) L().push(nl); });
        setState(j); (j.moved || []).forEach(id => { const l = lead(id); if (l) l.rm = j.rm; });
        const n = chosen.size + arns.length + cids.size;
        w.remove(); redraw(); say(n + " ARN" + (n === 1 ? "" : "s") + " linked to " + ml.name);
      } catch (e) { ev.target.disabled = false; say(e.message); }
    };
  }
  // one entry point for merging: link (different people) or combine (same person saved twice)
  function mergeChooser(id) {
    const l = id ? lead(id) : null;
    const w = modal("<h2>Merge" + (l ? " " + esc(l.name) : "") + '</h2><div class="sub">What are you doing?</div>' +
      '<button class="btn lg-choice" data-lgch="link"><b>Link ARNs as one client</b>Different people or ARNs (family members, partners of one firm) that you follow up together. Every ARN keeps its own lead and history, you see all of them on one lead, and you can demerge any of them or change the main client later.</button>' +
      '<button class="btn lg-choice" data-lgch="combine"><b>Same person saved twice: combine</b>Two records of the same person. They are combined into one and the other record is deleted. This cannot be undone.</button>' +
      '<div class="actions"><button class="btn" data-lgcancel>Cancel</button></div>');
    w.addEventListener("click", ev => {
      const b = ev.target.closest && ev.target.closest("[data-lgch]"); if (!b) return;
      w.remove();
      if (b.dataset.lgch === "combine") { try { openMerge(id || null, null); } catch (e) { say(e.message); } return; } // eslint-disable-line no-undef
      if (id) return linkDialog(ST.of[id] || id);
      pickMain();
    });
  }
  function pickMain() {
    const w = modal('<h2>Which client is the main one?</h2><div class="sub">Pick the lead you will follow up. Next you pick the ARNs to link under it.</div><input type="search" class="lg-q" placeholder="Search your leads: name, phone or ARN" style="width:100%;margin-top:10px"><div class="lg-pick"></div><div class="actions"><button class="btn" data-lgcancel>Cancel</button></div>');
    const list = w.querySelector(".lg-pick"), inp = w.querySelector(".lg-q");
    const draw = () => { const q = inp.value.trim().toLowerCase(); const r = q ? L().filter(l => !ST.of[l.id] && (l.name + " " + (l.arn || "") + " " + (l.phone || "")).toLowerCase().includes(q)) : []; list.innerHTML = r.slice(0, 30).map(l => '<label data-lgpm="' + esc(l.id) + '"><span><b>' + esc(l.name) + "</b> \u00B7 " + esc(arnNo(l.arn) ? "ARN " + arnNo(l.arn) : "no ARN") + " \u00B7 " + esc(l.phone || "") + "</span></label>").join("") || '<div class="sub" style="padding:8px">Type a name, phone or ARN.</div>'; };
    inp.oninput = draw; draw(); setTimeout(() => inp.focus(), 30);
    list.addEventListener("click", ev => { const b = ev.target.closest && ev.target.closest("[data-lgpm]"); if (b) { w.remove(); linkDialog(b.dataset.lgpm); } });
  }

  // ---- phones and emails ----
  async function phonesDialog(id) {
    const l = lead(id); if (!l) return;
    const w = modal("<h2>Phones and emails \u00B7 " + esc(l.name) + '</h2><div class="sub">Loading from GHL\u2026</div>');
    let d; try { d = await api("/api/linkgroup/contacts?id=" + encodeURIComponent(id)); } catch (e) { w.querySelector(".sub").textContent = e.message; return; }
    const P = d.phones.slice(), E = d.emails.slice(), ed = d.canEdit;
    const row = (v, i, k) => '<div class="lg-row">' + (i === 0 ? '<span class="lg-main">\u2605 Main</span>' : (ed ? '<button class="btn small" data-lgtop="' + k + i + '" title="Use this one for calls and mails">Make main</button>' : "")) +
      '<input type="text" data-lgval="' + k + i + '" value="' + esc(v) + '"' + (ed ? "" : " readonly") + ">" + (k === "p" ? '<a class="btn small" href="tel:' + esc(v) + '">Call</a><a class="btn small" target="_blank" rel="noopener" href="' + esc(wa(v)) + '">WhatsApp</a>' : '<a class="btn small" href="mailto:' + esc(v) + '">Email</a>') + (ed ? '<button class="btn small" data-lgdel="' + k + i + '" aria-label="Remove">\u2715</button>' : "") + "</div>";
    const draw = () => {
      w.querySelector(".modal").innerHTML = "<h2>Phones and emails \u00B7 " + esc(l.name) + '</h2><div class="sub">The \u2605 main number and email are the ones the panel uses for Call, WhatsApp, demo invites and quotations. Every number and email stays on the client in GHL.</div>' +
        '<h3 style="margin:12px 0 0;font-size:13px">Phone numbers</h3>' + (P.map((v, i) => row(v, i, "p")).join("") || '<div class="sub">No phone yet.</div>') + (ed ? '<div class="lg-row"><input type="tel" id="lgNewP" placeholder="Add a mobile number"><button class="btn small" data-lgaddv="p">Add</button></div>' : "") +
        '<h3 style="margin:14px 0 0;font-size:13px">Emails</h3>' + (E.map((v, i) => row(v, i, "e")).join("") || '<div class="sub">No email yet.</div>') + (ed ? '<div class="lg-row"><input type="email" id="lgNewE" placeholder="Add an email"><button class="btn small" data-lgaddv="e">Add</button></div>' : "") +
        '<div class="actions"><button class="btn" data-lgcancel>' + (ed ? "Cancel" : "Close") + "</button>" + (ed ? '<button class="btn primary" data-lgsave>Save</button>' : "") + "</div>";
    };
    const sync = () => w.querySelectorAll("[data-lgval]").forEach(i => { const k = i.dataset.lgval, a = k[0] === "p" ? P : E; a[Number(k.slice(1))] = i.value.trim(); });
    draw();
    w.addEventListener("click", async ev => {
      const t = ev.target.closest && ev.target.closest("[data-lgtop],[data-lgdel],[data-lgaddv],[data-lgsave]"); if (!t) return;
      sync(); const d2 = t.dataset;
      if (d2.lgtop) { const a = d2.lgtop[0] === "p" ? P : E, i = Number(d2.lgtop.slice(1)); a.unshift(a.splice(i, 1)[0]); return draw(); }
      if (d2.lgdel) { const a = d2.lgdel[0] === "p" ? P : E; a.splice(Number(d2.lgdel.slice(1)), 1); return draw(); }
      if (d2.lgaddv) { const inp = w.querySelector(d2.lgaddv === "p" ? "#lgNewP" : "#lgNewE"), v = inp.value.trim(); if (!v) return; (d2.lgaddv === "p" ? P : E).push(v); return draw(); }
      if ("lgsave" in d2) {
        t.disabled = true;
        try {
          const j = await api("/api/linkgroup/contacts", { id, phones: P.filter(Boolean), emails: E.filter(Boolean) });
          l.phone = j.phone; l.email = j.email; l.phones = j.phones; l.emails = j.emails; VIEW = {};
          w.remove(); redraw(); say("Phones and emails saved for " + l.name);
        } catch (e) { t.disabled = false; say(e.message); }
      }
    });
  }

  // ---- unlink / make main ----
  function confirmDo(title, body, label, fn) {
    const w = modal("<h2>" + esc(title) + "</h2><p>" + body + '</p><div class="actions"><button class="btn" data-lgcancel>Cancel</button><button class="btn primary" data-lgok>' + esc(label) + "</button></div>");
    w.querySelector("[data-lgok]").onclick = async ev => { ev.target.disabled = true; try { await fn(); w.remove(); } catch (e) { ev.target.disabled = false; say(e.message); } };
  }
  function unlink(id, main) {
    const l = lead(id), m = lead(main);
    confirmDo("Demerge " + (l ? l.name : "this ARN") + "?", "<b>" + esc(l ? l.name : "It") + "</b> becomes its own lead again, with its own history and follow-ups, and shows in the lists again. Nothing is deleted. Notes are added on both.", "Demerge", async () => {
      setState(await api("/api/linkgroup/unlink", { main, id })); redraw(); say((l ? l.name : "ARN") + " demerged from " + (m ? m.name : "the client"));
    });
  }
  function unlinkArn(arn, main) {
    confirmDo("Demerge ARN " + arn + "?", "ARN " + esc(arn) + " shows as a separate MFD again.", "Demerge", async () => { await api("/api/linkgroup/unlink", { main, arn }); VIEW = {}; redraw(); say("ARN " + arn + " demerged"); });
  }
  function makeMain(id) {
    const l = lead(id), old = lead(ST.of[id]);
    confirmDo("Make " + (l ? l.name : "this lead") + " the main client?", "<b>" + esc(l ? l.name : "This lead") + "</b> becomes the main client and <b>" + esc(old ? old.name : "the old main") + "</b> is linked under it, with the other ARNs. Follow-ups are done on " + esc(l ? l.name : "the new main") + " from now on.", "Make main", async () => {
      const j = await api("/api/linkgroup/makemain", { id }); setState(j); try { openLead(j.main); } catch (e) { redraw(); } say((l ? l.name : "Lead") + " is now the main client"); // eslint-disable-line no-undef
    });
  }

  document.addEventListener("click", e => {
    const t = e.target.closest && e.target.closest("[data-lgadd],[data-lgph],[data-lgopen],[data-lgmain],[data-lgun],[data-lgunarn],[data-lgnotes],[data-lgrestore],[data-mgopen]");
    if (!t) return;
    const d = t.dataset;
    if ("mgopen" in d) { e.preventDefault(); e.stopPropagation(); return mergeChooser(null); }
    e.preventDefault(); e.stopPropagation();
    if (d.lgadd) return linkDialog(d.lgadd);
    if (d.lgph) return phonesDialog(d.lgph);
    if (d.lgopen) { document.querySelectorAll(".lg-modal").forEach(n => n.remove()); try { openLead(d.lgopen); } catch (x) { /* ignore */ } return; } // eslint-disable-line no-undef
    if (d.lgmain) return makeMain(d.lgmain);
    if (d.lgun) return unlink(d.lgun, d.lgof);
    if (d.lgunarn) return unlinkArn(d.lgunarn, d.lgof);
    if (d.lgrestore) return restore(d.lgrestore, { phone: d.lgrp, name: d.lgrn, arn: d.lgra });
    if (d.lgnotes) { openNotes[d.lgnotes] = !openNotes[d.lgnotes]; const c = document.querySelector("#leadpage #lg-card"); if (c) c.dataset.h = ""; decorate(); }
  }, true);
  // the lead's action menu: "Merge with another" opens the same chooser; "Demerge" demerges
  document.addEventListener("change", e => {
    const t = e.target; if (!t || !t.dataset || !t.dataset.leadact || (t.value !== "merge" && t.value !== "lgdemerge")) return;
    e.stopPropagation(); const id = t.dataset.leadact, v = t.value; t.value = "";
    if (v === "merge") return mergeChooser(id);
    if (ST.of[id]) return unlink(id, ST.of[id]);
    const ce = combinedEarlier(id);
    if (ce.length === 1 && !(ST.groups[id] && ST.groups[id].m.length)) return restore(id, ce[0]);
    const c = document.querySelector("#leadpage #lg-card"); if (c) c.scrollIntoView({ block: "start" });
    say("Pick the ARN to demerge in the Linked ARNs box at the top of the lead.");
  }, true);
  function restore(mainId, x) {
    const m = lead(mainId);
    confirmDo("Demerge " + x.name + "?", "<b>" + esc(x.name) + "</b>" + (x.arn ? " (ARN " + esc(x.arn) + ")" : "") + " was combined into <b>" + esc(m ? m.name : "this lead") + "</b> by the old merge. Demerge gives them their own lead again (same RM and stage as this lead), with their own contact and notes. Nothing is taken off " + esc(m ? m.name : "this lead") + ".", "Demerge", async () => {
      const j = await api("/api/linkgroup/restore", { main: mainId, phone: x.phone, name: x.name, arn: x.arn });
      if (j.exists) { say(x.name + " already has their own lead again (with " + j.exists.rm + "). Opening it."); try { openLead(j.exists.id); } catch (e) { /* not in your lists */ } return; } // eslint-disable-line no-undef
      if (j.added && !lead(j.added.id)) L().push(j.added);
      redraw(); say(x.name + " demerged: they have their own lead again");
    });
  }

  const start = () => { css(); new MutationObserver(() => { if (busy) return; busy = true; setTimeout(() => { try { decorate(); } finally { busy = false; } }, 30); }).observe(document.body, { childList: true, subtree: true }); };
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
