// Daily business data from the Wylth Dashboard artifact -> Daily MIS snapshot, MIS targets and the Monthly sheet (incentives).
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const b = x => Buffer.from(x).toString("base64");
const enc = async (obj, pubB64) => {
  const pub = await crypto.subtle.importKey("spki", Buffer.from(pubB64, "base64"), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, k: b(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, raw)), iv: b(iv), ct: b(ct) });
};
const feed = {}; let hits = 0;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), p = u.pathname;
  if (u.hostname === "raw.githubusercontent.com") { hits++; const f = p.split("/feed/biz/")[1]; return f in feed ? new Response(feed[f]) : new Response("nf", { status: 404 }); }
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "ops@wylth.com", roles: { role: "admin" } }, { id: "u-ak", name: "Akash Shrivastava", roles: { role: "user" } }, { id: "u-db", name: "Debobroto Sarkar", roles: { role: "user" } }, { id: "u-ch", name: "Chitra Kotian", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "New lead", position: 0 }] }] });
  return json({ opportunities: [], meta: {} });
};
// The panel already has a monthly sheet (uploaded 18 Nov) and a committed figure for Akash, and a hand-uploaded MIS for 8 Dec
const kv = new Map([["cfg", JSON.stringify({ users: { "ops@wylth.com": { role: "admin" } } })],
  ["rep:sales", JSON.stringify({ mis: [{ date: "2026-12-08", pend: [], rows: [{ name: "Akash Shrivastav", dF: 1, oF: 0, dM: 3, oM: 1, p: {}, rev: 1, tgt: 1, com: 1, leave: false }] }], monthly: { months: [{ k: "2026-10", label: "Oct'26" }, { k: "2026-11", label: "Nov'26" }], rows: [{ name: "Akash Shrivastav", m: { "2026-10": [2, 25000], "2026-11": [3, 28499] }, tot: [5, 53499] }, { name: "Chitra Kotian", m: { "2026-10": [4, 90000] }, tot: null }] }, calls: { rows: [], meta: {}, team: {} } })],
  ["misbase:2026-12", JSON.stringify({ asOf: "", holidays: ["2026-12-25"], monthDays: 26, rows: { "u-ak": { dM: 0, target: 1, committed: 150000 } } })]]);
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tok = await panelSession(env, { app: "sales", sub: "u-admin", email: "ops@wylth.com", name: "Admin" });
const act = async body => { const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify(body) }), env, { waitUntil() {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };

const pub = (await act({ action: "scfeed", gen: true })).body.publicKey;
const day = (date, rms, prev) => ({ v: 1, source: "Wylth Dashboard artifact", date, updated: date.slice(8) + " Dec, 09:47 IST", month: "2026-12", rms, prev: { month: "2026-11", rms: prev || [] } });
feed["2026-12-08.enc"] = await enc(day("2026-12-08", [{ name: "Akash Shrivastav", role: "RM", sold: 50000, target: 100000, demos: 3, onboarded: 1 }]), pub);
feed["2026-12-09.enc"] = await enc(day("2026-12-09", [
  { name: "Akash Shrivastav", role: "RM", sold: 87500, target: 100000, demos: 5, onboarded: 2 },
  { name: "Debobroto", role: "Team lead", sold: 79000, target: 350000, demos: 7, onboarded: 5 },
  { name: "Kajal Modi", role: "RM", sold: 0, target: 40000, demos: 0, onboarded: 0 }],
  [{ name: "Chitra Kotian", role: "Team lead", sold: 399450, target: 290974, conversations: 19, demos: 18, closures: 10 }, { name: "Akash Shrivastav", role: "RM", sold: 210306, target: 53391, conversations: 208, demos: 11, closures: 6 }]), pub);
feed["index.json"] = JSON.stringify(["2026-12-08", "2026-12-09"]);

let r = await act({ action: "bizfeed", pull: true });
const st = r.body.status || {}, rep = JSON.parse(kv.get("rep:sales")), mb = JSON.parse(kv.get("misbase:2026-12"));
ok(r.status === 200 && st.applied && st.applied.length === 2 && !st.err && !(st.bad || []).length, "the panel pulls both days from the encrypted feed", JSON.stringify(st).slice(0, 220));
const s9 = rep.mis.find(s => s.date === "2026-12-09"), ak9 = s9 && s9.rows.find(x => x.name === "Akash Shrivastav");
ok(ak9 && ak9.dM === 5 && ak9.oM === 2 && ak9.rev === 87500 && ak9.tgt === 100000 && ak9.com === 150000, "Daily MIS for 9 Dec: demos, onboarded and revenue so far, target, and the committed figure already set in the panel", JSON.stringify(ak9));
ok(rep.mis.find(s => s.date === "2026-12-08").rows[0].dM === 3 && rep.mis.find(s => s.date === "2026-12-08").rows[0].rev === 1, "an MIS sheet uploaded by hand for 8 Dec is never overwritten", JSON.stringify(st.applied[0]));
ok(ak9 && ak9.dF === 0 && ak9.oF === 0, "with no earlier dashboard day to compare to, today's (FTD) numbers stay 0 instead of being guessed");
const row = n => rep.monthly.rows.find(x => x.name.split(" ")[0].toLowerCase() === n);
ok(row("akash").m["2026-12"][0] === 2 && row("akash").m["2026-12"][1] === 87500 && row("debobroto").m["2026-12"][1] === 79000, "Monthly sheet: December so far, onboarded and revenue per RM (incentives are worked out from this)", JSON.stringify(row("akash").m));
ok(row("akash").m["2026-11"][0] === 3 && row("akash").m["2026-11"][1] === 210306 && row("chitra").m["2026-11"][0] === 10 && row("chitra").m["2026-11"][1] === 399450, "November revenue comes from the dashboard; the onboarding count already in the sheet is kept, else closures fill it", JSON.stringify([row("akash").m["2026-11"], row("chitra").m["2026-11"]]));
ok(row("akash").m["2026-10"][1] === 25000 && row("chitra").m["2026-10"][1] === 90000 && row("akash").tot === null, "earlier months are untouched; stale totals are dropped so they are re-added", JSON.stringify(row("akash")));
ok(rep.monthly.months.some(m => m.k === "2026-12" && m.label === "Dec'26") && row("kajal"), "December is added as a month and new RMs get a row", JSON.stringify(rep.monthly.months.map(m => m.k)));
ok(mb.rows["u-ak"].target === 100000 && mb.rows["u-ak"].committed === 150000 && mb.rows["u-db"].target === 350000 && mb.monthDays === 26 && mb.holidays.length === 1, "live MIS targets come from the dashboard; committed, working days and holidays set in the panel are kept", JSON.stringify(mb.rows));
ok(st.applied[1].unmatched.includes("Kajal Modi"), "an RM the panel doesn't know is reported, not guessed", JSON.stringify(st.applied[1].unmatched));
// next day: today's (FTD) numbers are worked out from the change since yesterday's dashboard day
feed["2026-12-10.enc"] = await enc(day("2026-12-10", [{ name: "Akash Shrivastav", role: "RM", sold: 112500, target: 100000, demos: 7, onboarded: 3 }]), pub);
feed["index.json"] = JSON.stringify(["2026-12-08", "2026-12-09", "2026-12-10"]);
const h0 = hits; r = await act({ action: "bizfeed", pull: true });
const ak10 = JSON.parse(kv.get("rep:sales")).mis.find(s => s.date === "2026-12-10").rows[0];
ok(r.body.status.applied.length === 1 && ak10.dF === 2 && ak10.oF === 1, "the next day only the new file is applied, and today's demos/onboardings are the change since yesterday", JSON.stringify(ak10));
r = await act({ action: "bizfeed", pull: true });
ok(r.body.status.applied.length === 0, "nothing is applied twice");
// the 5-minute job pulls by itself, at most every 30 minutes
kv.delete("biz:t"); feed["2026-12-10.enc"] = await enc(day("2026-12-10", [{ name: "Akash Shrivastav", role: "RM", sold: 125000, target: 100000, demos: 8, onboarded: 3 }]), pub);
await worker.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil() {} });
ok(JSON.parse(kv.get("rep:sales")).mis.find(s => s.date === "2026-12-10").rows[0].rev === 125000, "the panel's own 5-minute job picks up a refreshed day without anyone opening it");
const h1 = hits; await worker.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil() {} });
ok(hits === h1, "and doesn't hit the feed again within 30 minutes", (hits - h1) + " fetches");
const rr = await act({ action: "bizfeed" }); const tokR = await panelSession(env, { app: "sales", sub: "u-ak", email: "akash@example.com", name: "Akash" });
const rm = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tokR }, body: JSON.stringify({ action: "bizfeed", pull: true }) }), env, { waitUntil() {} });
ok(rr.status === 200 && rr.body.status && rm.status === 403, "admins can see the feed status; RMs can't trigger it", rm.status + "");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
