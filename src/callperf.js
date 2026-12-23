// Call analysis, extra views: "This month" and "Since the start" from the Sales calls scorecard, and "RM performance"
// (calls, demos, clients sold, sales, target, achievement, salary), plus the RM's own incentive without salary.
// - Data: one encrypted file on the scorecard feed, feed/period/latest.enc = { date, bundle: { mtd_*, std_*, perf_* } },
//   written by the daily task and decrypted with the same key as the daily scorecard. Kept under "callperf:v1".
// - Access is applied HERE, on the server: an RM gets only their own rows and never a salary figure; a team lead gets the
//   people mapped to them (and themselves), with salary; admins and the sales head get everyone.
import { loadPanel } from "./leadviews.js";

const KEY = "callperf:v1", SIG = "callperf:sig", STATUS = "callperf:last";
const FEED = "https://raw.githubusercontent.com/Charukant-rao/wylth-sales-panel/scorecard-feed/feed/period/latest.enc";
const PULL_EVERY = 10 * 60 * 1000;
const KEYS = ["mtd", "std"].flatMap(p => ["funnel", "reps", "outcomes", "concerns", "flags", "issues", "totals", "series"].map(k => p + "_" + k))
  .concat(["std_months", "perf_daily", "perf_monthly", "perf_salary", "perf_roster"]);
let lastPull = 0;
export const _resetForTests = () => { lastPull = 0; };

const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (h, name) => String((h && (h.get ? h.get(name) : h[name])) || "");
const num = v => Number(v) || 0;
const fail = (status, msg) => Object.assign(new Error(msg), { status });
// With a private repository the feed needs a read-only GitHub token in the app setting GITHUB_FEED_TOKEN.
export const feedInit = env => env.GITHUB_FEED_TOKEN ? { headers: { Authorization: "token " + env.GITHUB_FEED_TOKEN } } : undefined;

// ---------- feed ----------
export async function pullPeriods(env, force) {
  if (!force && Date.now() - lastPull < PULL_EVERY) return { skipped: true };
  lastPull = Date.now();
  const st = { at: new Date().toISOString() };
  try {
    const priv = await env.PANEL_KV.get("scfeed:priv");
    if (!priv) throw new Error("no feed key set");
    const r = await fetch(FEED + "?t=" + Date.now(), feedInit(env));
    if (!r.ok) throw new Error("feed " + r.status);
    const f = JSON.parse(await r.text()), sig = String(f.ct || "").slice(-48);
    if (await env.PANEL_KV.get(SIG) === sig) { st.unchanged = true; return st; }
    const b = s => Buffer.from(String(s).trim(), "base64");
    const pk = await crypto.subtle.importKey("pkcs8", b(priv), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["decrypt"]);
    const key = await crypto.subtle.importKey("raw", await crypto.subtle.decrypt({ name: "RSA-OAEP" }, pk, b(f.k)), "AES-GCM", false, ["decrypt"]);
    const o = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b(f.iv) }, key, b(f.ct))));
    if (!o || !/^\d{4}-\d{2}-\d{2}$/.test(String(o.date)) || !o.bundle || !Array.isArray(o.bundle.mtd_reps)) throw new Error("wrong content");
    const old = (await env.PANEL_KV.get(KEY, "json")) || { bundle: {} }, bundle = {};
    // a day's file may leave the performance lists out: the last ones received are kept
    for (const k of KEYS) bundle[k] = Array.isArray(o.bundle[k]) ? o.bundle[k].slice(0, 20000) : (k.startsWith("perf_") && old.bundle[k]) || [];
    await env.PANEL_KV.put(KEY, JSON.stringify({ date: o.date, bundle }));
    await env.PANEL_KV.put(SIG, sig);
    st.date = o.date;
  } catch (e) { st.err = String(e && e.message || e).slice(0, 200); }
  try { await env.PANEL_KV.put(STATUS, JSON.stringify(st)); } catch { /* status only */ }
  return st;
}

// ---------- who is who ----------
// Same first-name rule as the panel's own scorecard import: the match must be the only one.
export function personMatcher(users) {
  const first = s => String(s || "").toLowerCase().trim().split(/\s+/)[0].replace(/[^a-z]/g, "");
  const list = (users || []).filter(u => u.active !== false && !u.agency), memo = new Map();
  return name => {
    if (memo.has(name)) return memo.get(name);
    const full = String(name || "").toLowerCase().trim(), x = first(name);
    let hit = list.filter(u => String(u.name || "").toLowerCase().trim() === full);
    if (hit.length !== 1) hit = !x || /[\/&,]/.test(full) ? [] : list.filter(u => { const f = first(u.name); return f === x || (/^deb/.test(x) && /^de[vb]/.test(f)) || (x.length >= 4 && f.length >= 4 && f.startsWith(x.slice(0, 4)) && x.startsWith(f.slice(0, 4))); });
    const id = hit.length === 1 ? hit[0].id : "";
    memo.set(name, id); return id;
  };
}
// null = everyone; else the set of user ids this person may see
export function scopeOf(me, users) {
  if (me.role === "admin" || me.role === "head" || me.alsoHead === true) return null;
  if (me.role === "lead") return new Set((users || []).filter(u => u.manager === me.id || u.id === me.id).map(u => u.id));
  return new Set([me.id]);
}
export const seesSalary = me => me.role === "admin" || me.role === "head" || me.role === "lead" || me.alsoHead === true;

export function funnelOf(reps) {
  const s = k => reps.reduce((a, r) => a + num(r[k]), 0);
  return [["Recordings", "recordings"], ["Customer conversations", "conversations"], ["Interested or better", "positive"], ["Demos booked or closed", "headline"]].map(([stage, k]) => ({ stage, calls: s(k) }));
}

// Daily scorecard lists that name several people, cut down to a team lead's own people (used by worker.js, action "scget")
export function leadDaily(d, users, ids) {
  const idOf = personMatcher(users), mine = n => ids.has(idOf(n));
  const flags = (d.flags || []).map(f => {
    const by = String(f.by_person || "").split(",").map(s => s.trim().match(/^(.*\S)\s+(\d+)$/)).filter(m => m && mine(m[1]));
    const ex = String(f.examples || "").split(" | ").filter(x => { const m = x.match(/\(([^()]*)\)\s*$/); return m && mine(m[1]); });
    return { ...f, count: by.reduce((a, m) => a + Number(m[2]), 0), by_person: by.map(m => m[1] + " " + m[2]).join(", "), examples: ex.join(" | ") };
  }).filter(f => f.count > 0);
  // an issue shared with other teams keeps the text; other people's names, the company-wide count and the example call go
  const issues = (d.issues || []).map(x => {
    const all = String(x.people || "").split(",").map(s => s.trim()).filter(Boolean), own = all.filter(mine);
    return own.length ? { ...x, people: own.join(", "), calls: own.length === all.length ? x.calls : null, example_call: own.length === all.length ? x.example_call : "" } : null;
  }).filter(Boolean);
  return { funnel: funnelOf(d.reps || []), flags, issues, concerns: [], history: [] };
}

export function scopedView(store, me, users) {
  const ids = scopeOf(me, users), idOf = personMatcher(users), b = store.bundle, all = !ids, sal = seesSalary(me), o = {};
  const own = (rows, k) => (rows || []).map(r => ({ ...r, uid: idOf(r[k]) })).filter(r => all || ids.has(r.uid));
  for (const p of ["mtd", "std"]) {
    const reps = own(b[p + "_reps"], "person"), t = (b[p + "_totals"] || [])[0] || {};
    o[p] = { reps, outcomes: own(b[p + "_outcomes"], "person"), funnel: all ? b[p + "_funnel"] || [] : funnelOf(reps),
      start: t.start_label || "", through: t.through || "", days: t.days ?? null, issuesFrom: t.issues_from || "" };
    if (all) Object.assign(o[p], { concerns: b[p + "_concerns"] || [], flags: b[p + "_flags"] || [], issues: b[p + "_issues"] || [], series: b[p + "_series"] || [], months: p === "std" ? b.std_months || [] : [] });
  }
  const roster = own(b.perf_roster, "rm"), salOf = new Map((b.perf_salary || []).map(r => [r.rm, r]));
  const acts = {};
  for (const d of own(b.perf_daily, "rm")) {
    const ro = roster.find(r => r.rm === d.rm); if (ro && ro.joined && d.date < ro.joined) continue;
    const k = d.rm + "|" + String(d.date).slice(0, 7), a = acts[k] = acts[k] || { rm: d.rm, uid: d.uid, month: String(d.date).slice(0, 7), calls: 0, connected: 0, talk: 0, demos: 0, sold: 0, value: 0 };
    a.calls += num(d.calls); a.connected += num(d.connected); a.talk += num(d.talk_sec); a.demos += num(d.demos); a.sold += num(d.clients_sold); a.value += num(d.sale_value);
  }
  const days = (b.perf_daily || []).filter(d => num(d.calls)).map(d => d.date).sort();
  o.perf = { through: days[days.length - 1] || "", activity: Object.values(acts),
    people: roster.map(r => ({ rm: r.rm, uid: r.uid, role: r.role, status: r.status, joined: r.joined, ...(sal && salOf.has(r.rm) ? { salary: num(salOf.get(r.rm).monthly_salary) } : {}) })),
    // the target is a fixed multiple of salary, so an RM gets the achievement % but not the target or the multiple
    monthly: own(b.perf_monthly, "rm").map(r => ({ rm: r.rm, uid: r.uid, month: r.month, revenue: num(r.revenue), onboardings: num(r.onboardings), achievement: r.achievement_pct === "" || r.achievement_pct == null ? null : num(r.achievement_pct), status: r.status,
      ...(sal ? { target: r.target === "" || r.target == null ? null : num(r.target), salary: num(r.monthly_salary) } : {}) })) };
  return { date: store.date, role: me.role, all, salary: sal, ...o };
}

// ---------- an RM's incentive, worked out on the server so the salary never reaches the browser ----------
const PLAN = { mode: "incr", t1: 3, t2: 6, t3: 8, r1: 5, r2: 6, r3: 7, c1: 9, c2: 13, c3: 20, k0: 300, k1: 400, k2: 500, k3: 600, nj: 6, njMin: 5, q: 5, q1: 21e3, q2: 15e3, q3: 12e3, qq: 8e3, a1m: 5, a1: 5e4, a2m: 7, a2: 75e3, defCtc: 6e5 };
const mi = k => Number(k.slice(0, 4)) * 12 + Number(k.slice(5, 7)) - 1;
const quarter = k => { const m = Number(k.slice(5, 7)), y = Number(k.slice(0, 4)); return (m >= 4 ? y : y - 1) + "-Q" + (m <= 3 ? 4 : m <= 6 ? 1 : m <= 9 ? 2 : 3); };
export function incentiveOf(rules, cfg, months, ranks, thisMonth) {
  const R = { ...PLAN, ...rules }, sal = num(cfg.ctc) / 12, T = [R.t1, R.t2, R.t3].map(x => x * sal), rt = [R.r1, R.r2, R.r3];
  const plan1 = s => {
    if (R.mode === "flat") { const i = s > T[2] ? 2 : s > T[1] ? 1 : s > T[0] ? 0 : -1; return i < 0 ? 0 : Math.round((s - T[0]) * rt[i] / 100); }
    const e = [...T, Infinity]; return Math.round([0, 1, 2].reduce((a, i) => a + Math.max(0, Math.min(s, e[i + 1]) - e[i]) * rt[i] / 100, 0));
  };
  const plan2 = (n, k) => { const nj = !!cfg.join && mi(k) >= mi(cfg.join) && mi(k) - mi(cfg.join) < R.nj; return n * (n >= R.c3 ? R.k3 : n >= R.c2 ? R.k2 : n >= R.c1 ? R.k1 : nj && n >= R.njMin ? R.k0 : 0); };
  const ms = months.map(m => { const p1 = plan1(m.sales), p2 = plan2(m.clients, m.k); return { k: m.k, sales: m.sales, clients: m.clients, p1, p2, total: p1 + p2, running: m.k >= thisMonth }; });
  const qs = [...new Set(ms.map(m => quarter(m.k)))].map(q => {
    const x = ms.filter(m => quarter(m.k) === q), sales = x.reduce((a, m) => a + m.sales, 0), ok = sales > 0 && sales >= R.q * sal * 3;
    const rank = ok && ranks ? num(ranks[q]) : 0, p3 = ok ? R.qq + (rank === 1 ? R.q1 : rank === 2 ? R.q2 : rank === 3 ? R.q3 : 0) : 0;
    return { q, sales, plans12: x.reduce((a, m) => a + m.total, 0), rank, p3, partial: x.length < 3 || x.some(m => m.running) };
  });
  return { months: ms, quarters: qs, missing: !cfg.set };
}

export async function callPerfRoute(env, u, method, headers, bodyBuf, panelFetch) {
  if (u.pathname === "/callperf.js") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  try {
    const token = header(headers, "x-panel-session"), { first } = await loadPanel(panelFetch, token, false), me = first.me;
    if (u.pathname === "/api/callperf/data" && method === "GET") {
      // the panel's own report call answers with "calls" only for people who may see call analysis
      const rep = await panelFetch("/api/reports", { headers: { "X-Panel-Session": token } }).then(r => r.json()).catch(() => ({}));
      if (!rep.calls) throw fail(403, "You do not have access to call analysis.");
      await pullPeriods(env);
      const store = await env.PANEL_KV.get(KEY, "json");
      return out(200, store ? { ok: true, ...scopedView(store, me, first.users) } : { ok: true, empty: true });
    }
    if (u.pathname === "/api/callperf/incentive" && method === "POST") {
      const b = JSON.parse(Buffer.from(bodyBuf || "").toString("utf8") || "{}");
      const months = (Array.isArray(b.months) ? b.months : []).slice(0, 60).filter(m => /^\d{4}-\d{2}$/.test(String(m && m.k))).map(m => ({ k: m.k, sales: Math.max(0, num(m.sales)), clients: Math.max(0, Math.round(num(m.clients))) })).sort((x, y) => x.k.localeCompare(y.k));
      const inc = await env.PANEL_KV.get("inc:sales", "json") || {}, idOf = personMatcher(first.users);
      let cfg = Object.entries(inc.cfg || {}).find(([n]) => idOf(n) === me.id);
      cfg = cfg ? cfg[1] : (await seedSalaries(env, n => idOf(n) === me.id))[0];
      const rep = await panelFetch("/api/reports", { headers: { "X-Panel-Session": token } }).then(r => r.json()).catch(() => ({}));
      if (!rep.inc) throw fail(403, "You do not have access to incentives.");
      const ranks = {}; for (const [q, by] of Object.entries(rep.inc.ranks || {})) for (const [n, r] of Object.entries(by)) if (idOf(n) === me.id) ranks[q] = r;
      return out(200, { ok: true, ...incentiveOf(inc.R || {}, cfg || { ctc: PLAN.defCtc, join: "", set: false }, months, ranks, new Date(Date.now() + 19800000).toISOString().slice(0, 7)) });
    }
    return out(404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error("callperf_error", e && e.message);
    return out(e.status || 500, { error: e.status ? e.message : "Something went wrong." });
  }
}
async function seedSalaries(env, keep) {
  const s = await env.PANEL_KV.get(KEY, "json"); if (!s) return [];
  return (s.bundle.perf_salary || []).filter(r => num(r.monthly_salary) > 0 && keep(r.rm)).map(r => ({ ctc: num(r.monthly_salary) * 12, join: ((s.bundle.perf_roster || []).find(x => x.rm === r.rm) || {}).joined || "", set: true, rm: r.rm }));
}
// Starting salaries for Incentives when the admin has not saved any: from the encrypted feed, never from the code.
// The monthly sheet spells two names its own way, so those spellings are filled too.
const SHEET_NAME = { "Akash Shrivastava": "Akash Shrivastav", "Debobroto Sarkar": "Debobroto" };
export async function salarySeed(env) {
  const o = {};
  for (const { rm, ...c } of await seedSalaries(env, () => true)) { o[rm] = { ...c, join: "" }; if (SHEET_NAME[rm]) o[SHEET_NAME[rm]] = { ...c, join: "" }; }
  return o;
}

// ---------- page ----------
// The panel calls CP_BAR / CP_VIEW from Call analysis and CP_INC from Incentives (RMs only).
function clientMain() {
  const realFetch = window.fetch.bind(window);
  let token = "", D = null, busy = false, err = "", view = "day", month = "", redraw = () => {}, inc = null, incKey = "";
  window.fetch = function (input, init) {
    try { const h = new Headers((init && init.headers) || (input && input.headers) || {}).get("x-panel-session"); if (h && h !== token) { token = h; D = null; inc = null; incKey = ""; err = ""; } } catch (e) { /* never get in the panel's way */ }
    return realFetch(input, init);
  };
  const api = async (path, body) => {
    const r = await realFetch(path, { method: body ? "POST" : "GET", headers: Object.assign({ "X-Panel-Session": token }, body ? { "content-type": "application/json" } : {}), body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")"); return j;
  };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const n0 = v => v == null || v === "" ? "\u2013" : Number(v).toLocaleString("en-IN"), n1 = v => v == null || v === "" ? "\u2013" : Number(v).toFixed(1), inr = v => v == null ? "\u2013" : "\u20B9" + Math.round(v).toLocaleString("en-IN");
  const pct = v => v == null ? "\u2013" : Math.round(v) + "%";
  const MN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], mName = k => MN[Number(k.slice(5, 7)) - 1] + " " + k.slice(0, 4);
  const dmy = d => d ? Number(d.slice(8, 10)) + " " + mName(d) : "";
  const card = (h, note, body) => '<section class="card" style="padding:14px 16px;margin-bottom:12px;min-width:0"><h3 style="margin:0 0 4px">' + esc(h) + "</h3>" + (note ? '<div class="sub" style="margin-bottom:8px">' + esc(note) + "</div>" : "") + body + "</section>";
  // cols: [label, isNumber, row => html]
  const table = (cols, rows, foot) => rows.length ? '<div style="overflow:auto;max-height:34rem"><table class="grid" style="width:100%;font-size:13px"><thead><tr>' + cols.map(c => "<th" + (c[1] ? ' class="num"' : "") + ">" + esc(c[0]) + "</th>").join("") + "</tr></thead><tbody>" + rows.map(r => "<tr>" + cols.map(c => "<td" + (c[1] ? ' class="num"' : "") + ">" + c[2](r) + "</td>").join("") + "</tr>").join("") + (foot || "") + "</tbody></table></div>" : '<div class="sub">Nothing to show.</div>';
  const tiles = list => '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,10rem),1fr));gap:12px;margin-bottom:12px">' + list.map(x => '<div class="card" style="padding:12px 14px"><div class="sub">' + esc(x[0]) + '</div><div style="font-size:26px;font-weight:600;margin-top:4px;font-variant-numeric:tabular-nums">' + x[1] + "</div></div>").join("") + "</div>";

  window.CP_BAR = () => '<div class="gridbar" style="gap:6px;flex-wrap:wrap;margin-bottom:12px" role="group" aria-label="Period">' + [["day", "Day"], ["mtd", "This month"], ["std", "Since the start"], ["perf", "RM performance"]].map(x => '<button class="btn small" data-cpview="' + x[0] + '" aria-pressed="' + (view === x[0]) + '">' + x[1] + "</button>").join("") + "</div>";
  document.addEventListener("click", e => { const b = e.target.closest && e.target.closest("[data-cpview]"); if (!b) return; view = b.dataset.cpview; err = ""; redraw(); });
  document.addEventListener("change", e => { if (e.target.dataset && e.target.dataset.cpmonth != null) { month = e.target.value; redraw(); } });
  function load() {
    if (busy || D || err) return; busy = true;
    const t = token;
    api("/api/callperf/data").then(j => { if (t === token) D = j; }).catch(e => { err = e.message; }).finally(() => { busy = false; redraw(); });
  }
  // ctx: { rm, me, month: () => monthly business, render }. Returns "" for the day view, which the panel draws itself.
  window.CP_VIEW = ctx => {
    redraw = ctx.render;
    if (view === "day") return "";
    load();
    const msg = t => '<div id="cpView">' + window.CP_BAR() + '<div class="tablebox"><div class="empty">' + esc(t) + "</div></div></div>";
    if (err) return msg("Could not load this view: " + err);
    if (!D) return msg("Loading\u2026");
    if (D.empty) return msg("No month or performance data has arrived yet. It comes with the next daily update.");
    const keep = rows => (rows || []).filter(r => ctx.me.role === "rm" || ctx.rm === "all" || r.uid === ctx.rm);
    return '<div id="cpView">' + window.CP_BAR() + (view === "perf" ? perf(ctx, keep) : period(D[view], keep, ctx)) + "</div>";
  };
  const whose = () => D.role === "rm" ? " You see only your own figures." : D.role === "lead" ? " You see yourself and the RMs mapped to you." : "";
  function period(P, keep, ctx) {
    const reps = keep(P.reps).sort((a, b) => (b.rating || 0) - (a.rating || 0)), one = reps.length !== (P.reps || []).length;
    const fun = {}; (one ? [] : P.funnel || []).forEach(f => { fun[f.stage] = f.calls; });
    const sum = k => reps.reduce((a, r) => a + (Number(r[k]) || 0), 0), f = (s, k) => n0(fun[s] == null ? sum(k) : fun[s]);
    let h = '<h2 style="margin:0">Sales calls scorecard: ' + (view === "mtd" ? "this month" : "since the start") + '</h2><div class="sub" style="margin:4px 0 12px">' + esc(P.start) + " to " + esc(P.through) + ", " + n0(P.days) + " report days." + whose() + "</div>";
    h += tiles([["Recordings", f("Recordings", "recordings")], ["Customer conversations", f("Customer conversations", "conversations")], ["Interested or better", f("Interested or better", "positive")], ["Demos booked or closed", f("Demos booked or closed", "headline")], ["Compliance flags", n0(sum("flags"))]]);
    h += card("Rating and funnel for each rep", "Rating is out of 10: 40% call quality, 40% results, 20% compliance. Percentages are of recordings for conversations, and of conversations for the rest. * = fewer than 5 conversations.", table([
      ["Rep", 0, r => "<strong>" + esc(r.person) + "</strong>"], ["Rating", 1, r => "<strong>" + n1(r.rating) + (r.low_sample ? "*" : "") + "</strong>"], ["Band", 0, r => esc(r.band)], ["Days", 1, r => n0(r.days)], ["Recordings", 1, r => n0(r.recordings)], ["Conversations", 1, r => n0(r.conversations) + " (" + pct(r.conv_pct) + ")"],
      ["Interested or better", 1, r => n0(r.positive) + " (" + pct(r.positive_pct) + ")"], ["Demos booked or closed", 1, r => n0(r.headline) + " (" + pct(r.headline_pct) + ")"], ["Talk min", 1, r => n0(r.talk_min)], ["Flags", 1, r => n0(r.flags)]], reps));
    h += card("Team scorecard", "Rubric scores are 1 to 5 averages (3 = acceptable). Interest is 0 to 5.", table([["Rep", 0, r => esc(r.person)]].concat([["Interest", "avg_interest"], ["Opening", "opening"], ["Discovery", "discovery"], ["Pitch", "pitch_clarity"], ["Objections", "objection_handling"], ["Close", "close_next_steps"]].map(x => [x[0], 1, r => n1(r[x[1]])])), reps));
    const oc = keep(P.outcomes), names = [...new Set(oc.map(x => x.outcome))];
    if (oc.length) h += card("How each rep\u2019s conversations ended", "", table([["Rep", 0, r => esc(r.person)]].concat(names.map(n => [n, 1, r => { const x = oc.find(y => y.person === r.person && y.outcome === n); return n0(x ? x.calls : 0); }])), reps));
    if (D.all && ctx.rm === "all") {
      h += card(view === "mtd" ? "Day by day this month" : "Week by week", "Team totals.", table([[view === "mtd" ? "Day" : "Week", 0, r => esc(r.label)]].concat([["Recordings", "recordings"], ["Conversations", "conversations"], ["Interested or better", "positive"], ["Demos booked or closed", "headline"], ["Flags", "flags"]].map(x => [x[0], 1, r => n0(r[x[1]])])), (P.series || []).slice().reverse()));
      if ((P.months || []).length) h += card("Month by month", "Team totals.", table([["Month", 0, r => esc(r.label)]].concat([["Recordings", "recordings"], ["Conversations", "conversations"], ["Interested or better", "positive"], ["Demos booked or closed", "headline"], ["Flags", "flags"]].map(x => [x[0], 1, r => n0(r[x[1]])])), P.months.slice().reverse()));
      h += card("What prospects pushed back with", "", table([["Theme", 0, r => esc(r.theme)], ["Mentions", 1, r => n0(r.mentions)], ["Handled weakly", 1, r => n0(r.handled_weakly)], ["Examples", 0, r => esc(r.examples)]], P.concerns || []));
      h += card("Compliance and accuracy flags", "Statements to check, not findings. The names are the people with the most flags in each theme.", table([["Theme", 0, r => esc(r.theme)], ["Flags", 1, r => n0(r.count)], ["Most flags", 0, r => esc(r.by_person)], ["Examples", 0, r => esc(r.examples)]], P.flags || []));
      h += card("Issues raised on calls, by area", P.issuesFrom ? "From " + P.issuesFrom + "." : "", table([["Area", 0, r => esc(r.area)], ["Mentions", 1, r => n0(r.mentions)], ["Reps", 1, r => n0(r.people)], ["Examples", 0, r => esc(r.examples)]], P.issues || []));
    }
    return h;
  }
  function perf(ctx, keep) {
    const P = D.perf, B = ctx.month() || { rows: [] }, live = uid => (B.rows || []).find(r => r.uid === uid && !r.hide) || { m: {} };
    const people = keep(P.people).filter(p => p.uid), act = keep(P.activity), mon = keep(P.monthly);
    const now = ctx.today.slice(0, 7), months = [...new Set(act.map(a => a.month).concat(mon.map(m => m.month), [now]))].filter(k => k <= now).sort().reverse();
    if (month !== "all" && !months.includes(month)) month = now;
    const inP = k => month === "all" || k === month;
    const rows = people.map(p => {
      const from = p.joined ? p.joined.slice(0, 7) : "", a = act.filter(x => x.rm === p.rm && inP(x.month)), m = mon.filter(x => x.rm === p.rm && inP(x.month)), s = k => a.reduce((t, x) => t + x[k], 0);
      // clients and sales come live from the panel (money received without GST); the sheet fills months the panel has no figure for
      const L = live(p.uid).m || {}, ks = [...new Set(Object.keys(L).concat(m.map(x => x.month)))].filter(k => inP(k) && k >= from && k <= now), sheet = k => m.find(x => x.month === k);
      const sold = ks.reduce((t, k) => t + (L[k] ? Number(L[k][0]) || 0 : sheet(k) ? sheet(k).onboardings : 0), 0), sales = ks.reduce((t, k) => t + (L[k] ? Number(L[k][1]) || 0 : sheet(k) ? sheet(k).revenue : 0), 0);
      const scored = m.filter(x => x.achievement != null);
      return { p, calls: s("calls"), connected: s("connected"), talk: s("talk"), demos: s("demos"), sold, sales, ach: scored.length ? scored.reduce((t, x) => t + x.achievement, 0) / scored.length : null, target: scored.length ? scored.reduce((t, x) => t + (x.target || 0), 0) : null, hasCalls: a.some(x => x.calls) };
    }).sort((x, y) => y.sales - x.sales);
    const T = k => rows.reduce((t, r) => t + r[k], 0), dur = s => s ? Math.floor(s / 3600) + "h " + Math.round(s % 3600 / 60) + "m" : "\u2013";
    let h = '<div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;align-items:flex-end;margin-bottom:12px"><div><h2 style="margin:0">RM performance since joining</h2><div class="sub" style="max-width:60rem;margin-top:4px">Calls (Callyzer) and demos are up to ' + esc(dmy(P.through) || "the last file") + ". Clients sold and sales are live from the panel: money received, without GST." + whose() + '</div></div><label class="sub">Period <select data-cpmonth="1">' + '<option value="all"' + (month === "all" ? " selected" : "") + ">Since joining</option>" + months.map(k => '<option value="' + k + '"' + (k === month ? " selected" : "") + ">" + mName(k) + "</option>").join("") + "</select></label></div>";
    h += tiles([["Calls", n0(T("calls"))], ["Connected", n0(T("connected")) + (T("calls") ? " (" + pct(T("connected") / T("calls") * 100) + ")" : "")], ["Demos done", n0(T("demos"))], ["Clients sold", n0(T("sold"))], ["Sales", inr(T("sales"))]]);
    const cols = [["RM", 0, r => "<strong>" + esc(r.p.rm) + "</strong>"], ["Joined", 0, r => esc(dmy(r.p.joined))], ["Calls", 1, r => r.hasCalls ? n0(r.calls) : "\u2013"], ["Connected", 1, r => r.hasCalls ? n0(r.connected) + " (" + pct(r.connected / r.calls * 100) + ")" : "\u2013"], ["Talk time", 1, r => dur(r.talk)], ["Demos", 1, r => n0(r.demos)], ["Clients sold", 1, r => n0(r.sold)], ["Sales", 1, r => inr(r.sales)], ["Avg achievement", 1, r => pct(r.ach)]];
    if (D.salary) cols.push(["Target", 1, r => inr(r.target)], ["Monthly salary", 1, r => r.p.salary ? inr(r.p.salary) : "\u2013"]);
    h += card("Each RM in " + (month === "all" ? "the whole period" : mName(month)), "Achievement and target are from the Sales Performance sheet, for months it has scored. The joining month is not scored.", table(cols, rows));
    const gm = [...new Set(mon.map(m => m.month))].sort();
    if (gm.length) h += card("Achievement by month", "Sales against target, from the Sales Performance sheet. J = joining month.", table([["RM", 0, p => esc(p.rm)]].concat(gm.map(k => [mName(k), 1, p => { const x = mon.find(m => m.rm === p.rm && m.month === k); return !x ? "" : x.achievement != null ? pct(x.achievement) : /^Joining/.test(x.status || "") ? "J" : "\u2013"; }])), people));
    return h;
  }

  // Incentives for an RM: amounts only. Salary, salary multiples and workings are not sent to an RM's browser.
  window.CP_INC = ctx => {
    redraw = ctx.render;
    const r = (ctx.month().rows || []).find(x => x.uid === ctx.me.id && !x.hide);
    if (!r) return '<div class="tablebox"><div class="empty">No sales are recorded for you yet.</div></div>';
    const months = Object.keys(r.m || {}).sort().map(k => ({ k, clients: r.m[k] && r.m[k][0] || 0, sales: r.m[k] && r.m[k][1] || 0 })), key = JSON.stringify(months);
    if (key !== incKey) { incKey = key; inc = null; api("/api/callperf/incentive", { months }).then(j => { if (key === incKey) inc = j; }).catch(e => { if (key === incKey) inc = { err: e.message }; }).finally(() => redraw()); }
    if (!inc) return '<div class="tablebox"><div class="empty">Working out your incentive\u2026</div></div>';
    if (inc.err) return '<div class="tablebox"><div class="empty">Could not work out your incentive: ' + esc(inc.err) + "</div></div>";
    const cur = inc.months[inc.months.length - 1], q = inc.quarters[inc.quarters.length - 1], qn = k => { const p = k.split("-Q"); return "Q" + p[1] + " " + ["Apr\u2013Jun", "Jul\u2013Sep", "Oct\u2013Dec", "Jan\u2013Mar"][p[1] - 1] + " " + (Number(p[0]) + (p[1] === "4" ? 1 : 0)); };
    return (inc.missing ? '<div class="card" style="margin-bottom:12px"><strong>Provisional.</strong> <span class="sub">Your details are not complete in the panel yet, so these amounts may change. Please ask the admin.</span></div>' : "") +
      tiles(cur ? [["Incentive, " + mName(cur.k), inr(cur.total)], ["Sales, " + mName(cur.k), inr(cur.sales)], ["Clients, " + mName(cur.k), n0(cur.clients)], ["Quarterly bonus, " + qn(q.q), inr(q.p3)]] : []) +
      card("Month by month", "Sales is the money received, without GST. The running month updates as clients are marked sold.", table([["Month", 0, m => esc(mName(m.k)) + (m.running ? ' <span class="sub">running</span>' : "")], ["Sales", 1, m => inr(m.sales)], ["Plan 1", 1, m => inr(m.p1)], ["Clients", 1, m => n0(m.clients)], ["Plan 2", 1, m => inr(m.p2)], ["Total", 1, m => "<strong>" + inr(m.total) + "</strong>"]], inc.months.slice().reverse())) +
      card("Quarterly bonus", "The annual reward (Plan 4) is decided at the end of the financial year.", table([["Quarter", 0, x => esc(qn(x.q)) + (x.partial ? ' <span class="sub">not complete</span>' : "")], ["Sales", 1, x => inr(x.sales)], ["Rank", 1, x => x.rank ? "#" + x.rank : "\u2013"], ["Plan 3", 1, x => inr(x.p3)], ["Plans 1 to 3", 1, x => "<strong>" + inr(x.plans12 + x.p3) + "</strong>"]], inc.quarters.slice().reverse()));
  };
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
