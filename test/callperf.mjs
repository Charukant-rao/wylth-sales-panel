// Call analysis month / since-start / RM performance views: encrypted feed, access per role, salary never reaching an RM.
import vm from "node:vm";
import fs from "node:fs";
import { handle, sync } from "../src/core.js";
import { panelSession } from "../src/ms-auth.js";
import { CLIENT_JS, _resetForTests, pullPeriods, incentiveOf, personMatcher } from "../src/callperf.js";
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (!c && x ? "  [" + x + "]" : "")); };
const LOC = "loc1", PL = "pl-sales", b64 = x => Buffer.from(x).toString("base64");
const enc = async (obj, pub) => {
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12)), k = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, k: b64(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, raw)), iv: b64(iv), ct: b64(ct) });
};
const keys = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
const PEOPLE = ["Lena Lead", "Ravi One", "Omar Other"], SAL = { "Lena Lead": 81111, "Ravi One": 41111, "Omar Other": 61111 };
const reps = n => PEOPLE.map((p, i) => ({ person: p, days: n, recordings: 10 * (i + 1), conversations: 5 * (i + 1), positive: 2 * (i + 1), headline: i + 1, flags: i, rating: 6 + i, band: "Solid" }));
const per = (p, n) => ({ [p + "_reps"]: reps(n), [p + "_funnel"]: [{ stage: "Recordings", calls: 60 }], [p + "_outcomes"]: PEOPLE.map(x => ({ person: x, outcome: "Interested", calls: 1 })), [p + "_concerns"]: [{ theme: "Price", mentions: 3, handled_weakly: 1, examples: "secret-concern" }], [p + "_flags"]: [{ theme: "Pricing", count: 3, by_person: "Omar Other 2", examples: "x (Omar Other)" }], [p + "_issues"]: [{ area: "Product", mentions: 2, people: 2, examples: "e" }], [p + "_totals"]: [{ start_label: "1 Dec 2026", through: "21 Dec 2026", days: n }], [p + "_series"]: [{ label: "01", recordings: 1 }] });
const bundle = { ...per("mtd", 18), ...per("std", 40), std_months: [{ label: "Nov 2026", recordings: 9 }],
  perf_daily: PEOPLE.flatMap(p => [{ date: "2026-11-05", rm: p, calls: "50", connected: "20", talk_sec: "3600", demos: "2", clients_sold: "1", sale_value: "10000" }, { date: "2026-12-05", rm: p, calls: "40", connected: "10", talk_sec: "1800", demos: "1", clients_sold: "0", sale_value: "0" }]).concat([{ date: "2026-01-02", rm: "Ravi One", calls: "999", connected: "1", talk_sec: "1", demos: "0", clients_sold: "0", sale_value: "0" }]),
  perf_monthly: PEOPLE.map(p => ({ rm: p, month: "2026-11", revenue: "60000", onboardings: "2", monthly_salary: String(SAL[p]), target: String(SAL[p] * 3), achievement_pct: "48.6", target_multiple: "3", status: "Scored" })),
  perf_salary: PEOPLE.map(p => ({ rm: p, annual_ctc: String(SAL[p] * 12), monthly_salary: String(SAL[p]) })), perf_roster: PEOPLE.map(p => ({ rm: p, role: p === "Lena Lead" ? "Team Lead" : "RM", status: "Active", joined: "2026-06-01" })) };
const day = { funnel: [{ stage: "Recordings", calls: 60 }], reps: reps(1), feedback: PEOPLE.map(p => ({ person: p, kind: "Does well", point: "p" })), outcomes: [], actions: PEOPLE.map(p => ({ person: p, contact: "xx", outcome: "Interested" })), rep_history: [], concerns: [{ theme: "Price", mentions: 1 }], history: [{ date: "2026-12-21", recordings: 60 }],
  flags: [{ theme: "Pricing", count: 5, by_person: "Omar Other 3, Ravi One 2", examples: "bad quote (Omar Other) | loose quote (Ravi One)" }, { theme: "Conduct", count: 1, by_person: "Omar Other 1", examples: "z (Omar Other)" }],
  issues: [{ area: "A", issue: "shared", calls: 4, people: "Omar Other, Ravi One", example_call: "id-1" }, { area: "B", issue: "other team", calls: 1, people: "Omar Other", example_call: "id-2" }] };
const feed = { "period/latest.enc": await enc({ date: "2026-12-21", bundle }, keys.publicKey), "index.json": "[]", "biz/index.json": "[]" }; let auth = null;
globalThis.fetch = async (input, init) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), J = o => new Response(JSON.stringify(o), { headers: { "content-type": "application/json" } });
  if (u.hostname === "raw.githubusercontent.com") { auth = init && init.headers && init.headers.Authorization || null; const f = u.pathname.split("/feed/")[1]; return f in feed ? new Response(feed[f]) : new Response("nf", { status: 404 }); }
  if (u.pathname === "/users/") return J({ users: [["u-ad", "Asha Admin"], ["u-ld", "Lena Lead"], ["u-r1", "Ravi One"], ["u-r2", "Omar Other"]].map(([id, name]) => ({ id, name, email: id + "@example.com", roles: { role: "user" } })) });
  if (u.pathname === "/opportunities/pipelines") return J({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline \u2013 TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "New lead", position: 0 }] }] });
  return J({ opportunities: [], meta: {} });
};
const monthly = { months: [{ k: "2026-11", label: "Nov'26" }], rows: PEOPLE.map(p => ({ name: p, m: { "2026-11": [2, 200000] } })) };
const kv = new Map([["scfeed:priv", b64(await crypto.subtle.exportKey("pkcs8", keys.privateKey))], ["scard:index", '["2026-12-21"]'], ["scard:2026-12-21", JSON.stringify(day)], ["rep:sales", JSON.stringify({ mis: [], monthly })],
  ["cfg", JSON.stringify({ users: { "u-ad@example.com": { role: "admin" }, "u-ld@example.com": { role: "lead" }, "u-r1@example.com": { role: "rm", manager: "u-ld" }, "u-r2@example.com": { role: "rm" } } })]]);
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t", PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tok = {}; for (const [r, id, name] of [["admin", "u-ad", "Asha Admin"], ["lead", "u-ld", "Lena Lead"], ["rm", "u-r1", "Ravi One"]]) tok[r] = await panelSession(env, { app: "sales", sub: id, email: id + "@example.com", name });
const call = async (role, path, body) => { const r = await handle(env, body ? "POST" : "GET", "https://p" + path, new Headers({ "content-type": "application/json", ...(role ? { "x-panel-session": tok[role] } : {}) }), body ? Buffer.from(JSON.stringify(body)) : null); const t = r.body.toString("utf8"); let j = {}; try { j = JSON.parse(t); } catch {} return { status: r.status, t, j }; };
for (let i = 0; i < 3; i++) await sync(env, () => {}); // build the lead snapshot
_resetForTests();
const names = rows => [...new Set(rows.map(r => r.person || r.rm))].sort().join(",");
const hasPay = t => Object.values(SAL).some(v => [v, v * 3, v * 12].some(x => t.includes(String(x)))) || /"(monthly_)?salary":\d|annual_ctc|"target":|"ctc":/.test(t);

const A = await call("admin", "/api/callperf/data"), L = await call("lead", "/api/callperf/data"), R = await call("rm", "/api/callperf/data");
ok(A.status === 200 && A.j.all && names(A.j.mtd.reps) === "Lena Lead,Omar Other,Ravi One" && A.j.std.months.length === 1, "admin sees everyone, month and since-start", A.t.slice(0, 200));
ok(names(L.j.mtd.reps) === "Lena Lead,Ravi One" && names(L.j.std.reps) === "Lena Lead,Ravi One" && names(L.j.perf.monthly) === "Lena Lead,Ravi One", "team lead sees only mapped RMs and self", names(L.j.mtd ? L.j.mtd.reps : []));
ok(!/Omar|secret-concern/.test(L.t), "nothing about another team reaches a team lead");
ok(names(R.j.mtd.reps) === "Ravi One" && names(R.j.perf.people) === "Ravi One" && !/Omar|Lena|secret-concern/.test(R.t), "RM sees only their own data");
ok(L.j.perf.people.find(p => p.rm === "Ravi One").salary === 41111 && !L.t.includes("61111"), "team lead sees the mapped RM's salary, not another team's");
ok(!hasPay(R.t), "no salary or target reaches an RM");
ok(L.j.mtd.funnel.find(f => f.stage === "Recordings").calls === 30, "team lead's funnel is their own team's total");
ok(R.j.perf.activity.reduce((a, x) => a + x.calls, 0) === 90, "activity before the joining date is left out");
ok((await call("", "/api/callperf/data")).status === 401, "no session: 401");

const ds = r => call(r, "/api/action", { action: "scget" });
const dL = (await ds("lead")).j.data, dR = await ds("rm"), dA = (await ds("admin")).j.data;
ok(names(dL.reps) === "Lena Lead,Ravi One" && dL.flags.length === 1 && dL.flags[0].count === 2 && dL.flags[0].by_person === "Ravi One 2" && dL.flags[0].examples === "loose quote (Ravi One)", "daily flags cut to the lead's own people", JSON.stringify(dL.flags));
ok(dL.issues.length === 1 && dL.issues[0].people === "Ravi One" && dL.issues[0].calls === null && !/Omar/.test(JSON.stringify(dL)), "daily issues cut to the lead's own people");
ok(!/Omar|Lena/.test(dR.t) && dA.flags.length === 2 && dA.issues.length === 2, "daily: RM own only, admin unchanged");

const rR = await call("rm", "/api/reports"), rL = await call("lead", "/api/reports"), rA = await call("admin", "/api/reports");
ok(rR.j.inc && !Object.keys(rR.j.inc.cfg).length && !hasPay(rR.t), "Incentives answer for an RM carries no salary", rR.t.slice(0, 300));
ok(rL.j.inc.cfg["Ravi One"].ctc === 41111 * 12 && !rL.j.inc.cfg["Omar Other"], "team lead gets salaries for mapped RMs only", JSON.stringify(rL.j.inc && rL.j.inc.cfg));
ok(Object.keys(rA.j.inc.cfg).length === 3, "salaries not saved in the panel yet are filled from the encrypted feed");
const inc = await call("rm", "/api/callperf/incentive", { months: [{ k: "2026-11", sales: 200000, clients: 2 }] });
ok(inc.status === 200 && inc.j.months[0].p1 === Math.round((200000 - 3 * 41111) * 0.05) && inc.j.missing === false && !hasPay(inc.t), "RM's incentive amount is right and carries no salary", inc.t);
const t1 = incentiveOf({}, { ctc: 45000 * 12, join: "", set: true }, [{ k: "2026-10", sales: 540000, clients: 9 }, { k: "2026-11", sales: 100000, clients: 0 }, { k: "2026-12", sales: 60000, clients: 0 }], { "2026-Q3": 1 }, "2026-12");
const t2 = incentiveOf({}, { ctc: 70000 * 12, set: true }, [{ k: "2026-10", sales: 540000, clients: 0 }], {}, "2026-12"), t3 = incentiveOf({ mode: "flat" }, { ctc: 70000 * 12, set: true }, [{ k: "2026-10", sales: 540000, clients: 0 }], {}, "2026-12");
ok(t2.months[0].p1 === 17700 && t3.months[0].p1 === 19800, "Plan 1 gives the plan's own examples: 17,700 incremental, 19,800 flat");
ok(t1.months[0].p2 === 3600 && t1.quarters[0].p3 === 29000 && t1.quarters[0].partial, "Plan 2 rate and Plan 3 rank prize plus qualifier", JSON.stringify(t1));
ok(personMatcher([{ id: "1", name: "Ravi A" }, { id: "2", name: "Ravi B" }])("ravi") === "", "an ambiguous first name matches nobody");

delete bundle.perf_daily; feed["period/latest.enc"] = await enc({ date: "2026-12-22", bundle }, keys.publicKey); env.GITHUB_FEED_TOKEN = "tkn";
const st = await pullPeriods(env, true), S = JSON.parse(kv.get("callperf:v1"));
ok(st.date === "2026-12-22" && S.bundle.perf_daily.length === 7, "a file without the performance lists keeps the last ones"); ok(auth === "token tkn", "the feed is read with GITHUB_FEED_TOKEN when the repository is private");
feed["period/latest.enc"] = "{}"; ok((await pullPeriods(env, true)).err && JSON.parse(kv.get("callperf:v1")).date === "2026-12-22", "a bad file is refused and the old data kept");

// page
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
ok(!/Tt=\{"|"[A-Z][a-z]+ [A-Z][a-z]+":\d{5}/.test(src), "no named salaries in the code");
const page = (await call("", "/")).t; let comp = true; for (const m of page.matchAll(/<script>([\s\S]*?)<\/script>/g)) try { new vm.Script(m[1]); } catch (e) { comp = false; console.log(e.message); }
ok(comp && page.includes('src="/callperf.js"') && page.includes("window.CP_VIEW(") && page.includes("window.CP_INC("), "panel page compiles and carries the hooks");
for (const [role, res, uid] of [["admin", A, "u-ad"], ["lead", L, "u-ld"], ["rm", R, "u-r1"]]) {
  const on = {}, win = { fetch: async p => new Response(p.includes("incentive") ? inc.t : res.t) }, box = vm.createContext({ window: win, document: { addEventListener: (k, f) => { on[k] = f; } }, Headers, Response, console });
  vm.runInContext(CLIENT_JS, box); win.fetch("/x", { headers: { "x-panel-session": "t" } });
  const ctx = { rm: "all", me: { id: uid, role }, today: "2026-12-22", month: () => ({ rows: [{ uid: "u-r1", m: { "2026-11": [2, 200000] } }] }), render() {} }, html = [];
  for (const v of ["mtd", "std", "perf"]) { on.click({ target: { closest: () => ({ dataset: { cpview: v } }) } }); win.CP_VIEW(ctx); await new Promise(r => setTimeout(r, 5)); html.push(win.CP_VIEW(ctx)); }
  ok(html.every(h => !/undefined|NaN|Loading/.test(h)) && /Monthly salary/.test(html[2]) === (role !== "rm") && /Compliance and accuracy/.test(html[0]) === (role === "admin"), role + ": the three views draw, salary column only where allowed");
  if (role === "rm") { win.CP_INC(ctx); await new Promise(r => setTimeout(r, 5)); const h = win.CP_INC(ctx); ok(/Month by month/.test(h) && !/salary/i.test(h) && !/undefined|NaN/.test(h), "rm: incentive page shows amounts and never mentions salary"); }
}
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
