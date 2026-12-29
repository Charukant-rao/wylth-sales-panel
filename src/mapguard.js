// Map guard: city / bulk mapping never hands an RM a free client that was worked recently.
// Why (Arpit, 29 Dec): after a city was mapped to an RM and they marked some clients Not interested (which returns them
// to the pool), the next city mapping could give the same clients straight back.
// Rule, for FREE clients only (pool leads and MFD-list ARNs) given out by assignmany / citybatch:
//   1. skip if the client was worked in the last 60 days: any note except the ones the panel writes by itself when a lead
//      is created, claimed, mapped or moved (calls, remarks, follow-ups, Not interested, quotations, demos all count);
//   2. skip if the RM being mapped to marked the client Not interested in the last 180 days.
// Leads already with an RM (bulk remap) are left to the panel as before. Runs in core.js before the panel's own action.

export const ACTIVE_DAYS = 60, NI_SAME_RM_DAYS = 180;
const day = 864e5;
export const VERSION = 1;
const txt = v => String(v ?? "").replace(/\s+/g, " ").trim();
const low = v => txt(v).toLowerCase();

// pure: decide from a client's opportunity + notes
// notes the panel writes by itself when a lead is created, claimed, mapped or moved: not "work" on the client
export const SYSTEM_NOTE = /^(claimed\b|mapped\b|city mapping|bulk (mapping|unmapping|remapping)|(re)?assigned to|unassigned|moved from|taken over|added from|imported|lead created|created from|returned to the lead pool by|linked|given a lead again|demerged|merged with duplicate)/i;
export function verdict({ notes }, rm, now = Date.now()) {
  const recent = [];
  for (const n of notes || []) { if (SYSTEM_NOTE.test(txt(n.body ?? n.t))) continue; const t = Date.parse(n.at || n.dateAdded || ""); if (t && now - t <= ACTIVE_DAYS * day) recent.push(t); }
  const ni = (notes || []).filter(n => /^not interested\b/i.test(txt(n.body ?? n.t)) && (n.userId === rm.id || (rm.name && (low(n.body ?? n.t).includes("returned to the lead pool by " + low(rm.name)) || low(n.by) === low(rm.name)))));
  const niT = ni.map(n => Date.parse(n.at || n.dateAdded || "")).filter(t => t && now - t <= NI_SAME_RM_DAYS * day);
  if (niT.length) return { skip: true, why: "ni", at: new Date(Math.max(...niT)).toISOString().slice(0, 10) };
  if (recent.length) return { skip: true, why: "active", at: new Date(Math.max(...recent)).toISOString().slice(0, 10) };
  return { skip: false };
}

function ghlClient(env, fetchImpl) {
  const base = (env.GHL_API_BASE || "https://services.leadconnectorhq.com").replace(/\/+$/, "");
  return async (method, path, query) => {
    const u = new URL(base + path); Object.entries(query || {}).forEach(([k, v]) => v != null && u.searchParams.set(k, String(v)));
    for (let i = 0; i < 3; i++) {
      const r = await fetchImpl(u, { method, headers: { Authorization: "Bearer " + env.GHL_API_TOKEN, Version: "2021-07-28", Accept: "application/json" } });
      if (r.status === 429 && i < 2) { await new Promise(res => setTimeout(res, 800 * (i + 1))); continue; }
      if (!r.ok) throw Object.assign(new Error("GHL " + r.status), { status: r.status });
      return r.json();
    }
  };
}
const notesOf = (ghl, cid) => cid ? ghl("GET", "/contacts/" + encodeURIComponent(cid) + "/notes").then(j => (j.notes || []).map(n => { const m = String(n.body || "").match(/\u2014 ([^\n]*) \(Sales Panel\)\s*$/); return { at: n.dateAdded, body: String(n.body || "").replace(/\n?\u2014 [^\n]*\(Sales Panel\)\s*$/, ""), userId: n.userId || "", by: m ? m[1] : "" }; })).catch(() => []) : Promise.resolve([]);
async function pool(items, n, fn) { const out = new Array(items.length); let i = 0; await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } })); return out; }

const arnK = a => String(a ?? "").replace(/\D/g, "").replace(/^0+/, "");

// check a batch against the panel's own leads ({ id, cid, rm, arn, name }): only free leads are checked, from their notes
export async function checkBatch(env, { rm, ids = [], arns = [], leads = [] }, fetchImpl = fetch) {
  const ghl = ghlClient(env, fetchImpl), byId = new Map(leads.map(l => [l.id, l])), byArn = new Map();
  for (const l of leads) { const k = arnK(l.arn); if (k.length >= 3) (byArn.get(k) || byArn.set(k, []).get(k)).push(l); }
  const jobs = [];
  for (const id of ids) { const l = byId.get(id); if (l && !l.rm) jobs.push({ key: { id }, l: [l] }); }
  for (const a of arns) { const k = arnK(a), ls = (byArn.get(k) || []).filter(l => !l.rm || l.rm === rm.id); if (ls.length) jobs.push({ key: { arn: k }, l: ls }); }
  const skip = [];
  await pool(jobs.slice(0, 80), 6, async j => {
    for (const l of j.l) {
      const v = verdict({ notes: await notesOf(ghl, l.cid) }, rm);
      if (v.skip) { skip.push(Object.assign({}, j.key, { name: txt(l.name), why: v.why, at: v.at })); return; }
    }
  });
  return { skip };
}

// core.js hook: filter the panel's own mapping actions before they run
export async function guardAction(env, body, { rmName = "", leads = [] } = {}, fetchImpl = fetch) {
  if (!body || !(body.rm || body.to)) return null;
  const rm = { id: String(body.rm || body.to), name: rmName };
  if (body.action === "assignmany" && Array.isArray(body.ids) && body.ids.length) {
    const { skip } = await checkBatch(env, { rm, ids: body.ids, leads }, fetchImpl);
    if (!skip.length) return null;
    const out = new Set(skip.map(s => s.id));
    return { body: Object.assign({}, body, { ids: body.ids.filter(id => !out.has(id)) }), skipped: skip };
  }
  if (body.action === "citybatch" && Array.isArray(body.arns) && body.arns.length) {
    const { skip } = await checkBatch(env, { rm, arns: body.arns, leads }, fetchImpl);
    if (!skip.length) return null;
    const out = new Set(skip.map(s => s.arn));
    return { body: Object.assign({}, body, { arns: body.arns.filter(a => !out.has(arnK(a))) }), skipped: skip };
  }
  return null;
}

// page: show what was skipped in the City / bulk mapping progress box
function clientMain() {
  const G = n => { try { return (0, eval)(n); } catch (e) { return undefined; } };
  window.MG_SKIP = window.MG_SKIP || [];
  const realFetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const r = await realFetch(input, init);
    try {
      const url = String(typeof input === "string" ? input : input && input.url || "");
      if (/\/api\/action$/.test(url) && init && typeof init.body === "string" && /"action":"(assignmany|citybatch)"/.test(init.body)) {
        r.clone().json().then(j => { if (j && Array.isArray(j.skipped) && j.skipped.length) { window.MG_SKIP = window.MG_SKIP.concat(j.skipped); try { const el = document.getElementById("cmProg"); if (el && typeof G("cmProgHtml") === "function") el.innerHTML = G("cmProgHtml")(); else { const n = j.skipped.length, ni = j.skipped.filter(x => x.why === "ni").length; const t = G("toast"); typeof t === "function" && setTimeout(() => t(n + " not assigned: " + (ni ? ni + " marked Not interested by this RM in the last 6 months" + (n - ni ? ", " : "") : "") + (n - ni ? (n - ni) + " worked in the last 2 months" : "") + "."), 1500); } } catch (e) { /* ignore */ } } }).catch(() => {});
      }
    } catch (e) { /* never get in the panel's way */ }
    return r;
  };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const tryWrap = () => {
    const f = G("cmProgHtml"), run = G("cmRun");
    if (typeof f !== "function" || typeof run !== "function" || window.__mgDone) return setTimeout(tryWrap, 700);
    window.__mgDone = true;
    window.__mgF = function () {
      const s = window.MG_SKIP || [], ni = s.filter(x => x.why === "ni").length, act = s.length - ni;
      return f.apply(this, arguments) + (s.length ? '<div class="sub" style="margin-top:8px;padding:8px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d"><b>' + s.length + " not mapped</b> to keep RMs off clients worked recently: " +
        (act ? act + " had activity in the last 2 months" : "") + (act && ni ? "; " : "") + (ni ? ni + " were marked Not interested by this RM in the last 6 months" : "") + '.<details style="margin-top:4px"><summary style="cursor:pointer">Show them</summary>' +
        s.slice(0, 200).map(x => "<div>" + esc(x.name || x.arn || x.id) + (x.arn ? " \u00B7 ARN " + esc(x.arn) : "") + " \u00B7 " + (x.why === "ni" ? "Not interested" : "last activity") + " " + esc(x.at || "") + "</div>").join("") + "</details></div>" : "");
    };
    window.__mgRun = function () { window.MG_SKIP = []; return run.apply(this, arguments); };
    try { (0, eval)("cmProgHtml = window.__mgF; cmRun = window.__mgRun"); } catch (e) { /* the box just won't list them */ }
  };
  tryWrap();
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
export function mapGuardRoute(u, method) {
  if (u.pathname === "/mapguard.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  return null;
}
