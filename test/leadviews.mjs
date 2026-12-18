// New assigned and Sold ↔ Leads views: assignment log, who sees what, won/lost split and the 4-field match. All data here is made up.
import assert from "node:assert/strict";
import { leadViewsRoute, updateLog, assignSync, matchPairs, assignedRows, inboundSource, nameKey, arnKey, phoneKey, emailKey, CLIENT_JS } from "../src/leadviews.js";

// ---- which leads count as social media / form ----
assert.equal(inboundSource("Facebook / Instagram"), "Meta Ads");
assert.equal(inboundSource("Meta Ad"), "Meta Ads");
assert.equal(inboundSource("Website form"), "Web organic");
assert.equal(inboundSource("Client Application"), "Web organic");
for (const s of ["MFD pool", "Excel upload: Poorvi_leads_upload.xlsx", "AMFI Sync", "csv_import", "", "Sales Panel"]) assert.equal(inboundSource(s), "", s + " is not inbound");

// ---- matching keys ----
assert.equal(nameKey("Mr. Ravi  Kumar"), "ravi kumar");
assert.equal(nameKey("Al"), "", "too short to match on");
assert.equal(arnKey("ARN-12345"), "12345");
assert.equal(arnKey("Ravi Kumar"), "", "an opportunity named after the person is not an ARN");
assert.equal(phoneKey("+91 98000 00001"), "9800000001");
assert.equal(phoneKey("12345"), "");
assert.equal(emailKey(" A@Sample.Invalid "), "a@sample.invalid");
assert.equal(emailKey("none"), "");

// ---- assignment log ----
const T0 = Date.parse("2026-12-01T10:00:00Z"), day = 86400e3;
const row = (id, status, owner, created, changed = "") => [id, "c" + id, "ARN-" + id, status, "pl", "s1", owner, 0, created, changed, "N", "", "", "", "", "", {}];
let r = updateLog(null, [row("a", "open", "u1", "2026-10-05T05:00:00Z"), row("b", "open", "", "2026-11-01T05:00:00Z")], T0);
assert.equal(r.changed, true);
assert.equal(r.log.rows.a[1], "2026-10-05T05:00:00.000Z", "first run: assigned on = created on");
assert.equal(r.log.rows.b[1], "", "unassigned has no date");
let log = r.log;
r = updateLog(log, [row("a", "open", "u1", "2026-10-05T05:00:00Z"), row("b", "open", "", "2026-11-01T05:00:00Z")], T0 + 300e3);
assert.equal(r.changed, false, "nothing changed, nothing written");
r = updateLog(log, [row("a", "open", "u2", "2026-10-05T05:00:00Z"), row("b", "open", "u1", "2026-11-01T05:00:00Z"), row("c", "open", "u1", new Date(T0 + day - 3600e3).toISOString()), row("d", "open", "u1", "2026-01-01T00:00:00Z")], T0 + day);
log = r.log;
assert.deepEqual(log.rows.a.slice(0, 3), ["u2", new Date(T0 + day).toISOString(), "u1"], "reassigned: new owner, today, from u1");
assert.equal(log.rows.b[1], new Date(T0 + day).toISOString(), "taken from the pool today");
assert.equal(log.rows.c[1], new Date(T0 + day - 3600e3).toISOString(), "a brand-new lead keeps its created time");
assert.equal(log.rows.d[1], new Date(T0 + day).toISOString(), "an old lead seen for the first time counts from today");
assert.equal(r.assigned, 4);
r = updateLog(log, [row("a", "won", "u2", "2026-10-05T05:00:00Z", "2026-12-03T09:00:00Z"), row("b", "lost", "u1", "2026-11-01T05:00:00Z", "2026-12-04T09:00:00Z"), row("c", "open", "u1", ""), row("d", "open", "u1", "")], T0 + 3 * day);
assert.deepEqual([r.log.rows.a[3], r.log.rows.a[4], r.log.rows.a[1]], ["won", "2026-12-03T09:00:00.000Z", new Date(T0 + day).toISOString()], "won keeps the assignment date");
assert.equal(r.log.rows.b[3], "lost");
r = updateLog(r.log, [row("a", "won", "u2", "", "2026-12-03T09:00:00Z")], T0 + 4 * day);
assert.equal(Object.keys(r.log.rows).length, 4, "a partial snapshot does not wipe the log");

// assignSync reads the stored snapshot
const kv = new Map();
const store = { get: async (k, t) => kv.has(k) ? (t === "json" ? JSON.parse(kv.get(k)) : kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); } };
assert.deepEqual(await assignSync({ PANEL_KV: store }), { skipped: "no snapshot yet" });
kv.set("snap:v1", JSON.stringify({ v: 2, at: T0 }));
kv.set("snap:v1:0", JSON.stringify({ o1: row("o1", "open", "u1", "2026-12-10T05:00:00Z") }));
kv.set("snap:v1:3", JSON.stringify({ o2: row("o2", "won", "u2", "2026-11-10T05:00:00Z", "2026-12-12T05:00:00Z") }));
const s1 = await assignSync({ PANEL_KV: store }, Date.parse("2026-12-15T00:00:00Z"));
assert.equal(s1.leads, 2);
assert.equal(JSON.parse(kv.get("asglog")).rows.o2[3], "won");

// ---- panel data, as /api/snap gives it ----
const users = [{ id: "u1", name: "RM One", role: "rm" }, { id: "u2", name: "RM Two", role: "rm" }, { id: "t1", name: "Team Lead", role: "lead" }];
const pipelines = [{ id: "pl", name: "Wylth Sales Pipeline – TEST", stages: [{ id: "s1", name: "New lead" }, { id: "s2", name: "Demo done" }] }];
const L = (id, own, gs, extra = {}) => ({ id, cid: "c" + id, pl: "pl", own, rm: own, st: "s1", gs, name: "Client " + id, arn: "ARN-" + id, phone: "+9198000000" + id.slice(-2).padStart(2, "0"), email: id + "@sample.invalid", cat: "2026-12-01", ca: "2026-12-01T05:00:00Z", sold: gs === "won" ? { upfront: 11800, date: "2026-12-05" } : null, ...extra });
const all = [
  L("o1", "u1", "open", { src: "Facebook / Instagram", city: "Pune" }), L("o2", "u2", "won", { src: "Website form" }), L("o3", "u1", "lost"), L("o4", "", "open"),
  L("o7", "u1", "open", { src: "Excel upload: rm_leads.xlsx" }), L("o8", "u1", "open", { src: "MFD pool" }),
  // a lead that is the same person as sold o2 on all four fields
  L("o5", "u1", "open", { name: "Client o2", arn: "ARN-o2", phone: L("o2").phone, email: "o2@sample.invalid", cid: "cx" }),
  // same phone only
  L("o6", "u2", "open", { name: "Somebody Else", arn: "Somebody Else", email: "", phone: L("o2").phone })];
all.find(l => l.id === "o2").arn = "ARN-90002"; all.find(l => l.id === "o5").arn = "ARN-90002";
kv.set("asglog", JSON.stringify({ v: 1, init: "2026-11-20T00:00:00Z", rows: { o1: ["u1", "2026-12-10T08:00:00Z", "u2", "open", ""], o3: ["u1", "2026-11-02T08:00:00Z", "", "lost", "2026-12-06T08:00:00Z"] } }));
const scope = (me, leads) => me.role === "rm" ? leads.filter(l => l.own === me.id) : me.role === "lead" ? leads.filter(l => ["u1", "t1"].includes(l.own)) : leads;
const panel = me => async path => {
  if (!me) return Response.json({ error: "Sign in." }, { status: 401 });
  const n = Number(new URL("http://x" + path).searchParams.get("part")), mine = scope(me, all);
  return Response.json({ me, parts: 2, leads: n === 0 ? mine.slice(0, 3) : mine.slice(3), users, pipelines });
};
const call = async (me, path, token = "s") => {
  const res = await leadViewsRoute({ PANEL_KV: store, NO_MEMO: 1, GHL_LOCATION_ID: "loc", GHL_API_TOKEN: "t" }, new URL("http://x" + path), "GET", { "x-panel-session": token }, panel(me));
  return { status: res.status, data: JSON.parse(res.body.toString()) };
};
assert.equal((await call({ id: "a", role: "admin" }, "/api/leadviews/assigned", "")).status, 401);
assert.equal((await call(null, "/api/leadviews/assigned")).status, 401);
assert.equal((await leadViewsRoute({ PANEL_KV: store }, new URL("http://x/api/leadviews/assigned"), "POST", { "x-panel-session": "s" }, panel({ id: "a", role: "admin" }))).status, 405);

// form submissions GHL returns (o3 and o5 sent a form; o8 was uploaded but its contact later sent a form, so it counts)
const subs = [
  { id: "f1", formId: "web1", contactId: "co3", createdAt: "2026-11-01T06:00:00Z", name: "Client o3", others: { eventData: { source: "Organic Search" } } },
  { id: "f2", formId: "fb-1", contactId: "", email: "o2@sample.invalid", createdAt: "2026-11-05T06:00:00Z", name: "Client o2", others: { email: "o2@sample.invalid" } },
  { id: "f3", formId: "web1", contactId: "co8", createdAt: "2026-12-02T06:00:00Z", name: "Client o8", others: { eventData: { source: "Direct traffic" } } }];
globalThis.fetch = async u => String(u).includes("/forms/submissions") ? Response.json({ submissions: subs, meta: {} }) : Response.json({});

// an RM sees only their own leads, and only social / form ones
const rm = (await call({ id: "u1", role: "rm" }, "/api/leadviews/assigned")).data;
assert.equal(rm.rmOnly, true);
assert.deepEqual(rm.rows.map(x => x.id).sort(), ["o1", "o3", "o5", "o8"], "uploads (o7, plain o8 via pool) only count when the contact sent a form");
const o1 = rm.rows.find(x => x.id === "o1"), o3 = rm.rows.find(x => x.id === "o3");
assert.deepEqual([o1.assigned, o1.month, o1.kind, o1.from, o1.status, o1.source, o1.channel, o1.stage], ["2026-12-10", "2026-12", "Reassigned", "RM Two", "Open", "Meta Ads", "Facebook / Instagram", "New lead"]);
assert.deepEqual([o3.source, o3.came], ["Web organic", "2026-11-01"], "form lead: source from the form, with its date");
assert.equal(rm.rows.find(x => x.id === "o5").source, "Meta Ads", "matched to the Meta form by email");
assert.deepEqual([o3.assigned, o3.status, o3.closed], ["2026-11-02", "Lost", "2026-12-06"], "lost, with the day it was lost");
assert.equal(rm.rows.find(x => x.id === "o5").assigned, "2026-12-01", "no log entry: assigned on = created on");
assert.equal((await call({ id: "u1", role: "rm" }, "/api/leadviews/access")).data.canMatch, false);
assert.equal((await call({ id: "u1", role: "rm" }, "/api/leadviews/matches")).status, 403, "RMs do not get Sold ↔ Leads");

// the admin sees everyone, won included, but never unassigned leads in New assigned
const ad = (await call({ id: "a", role: "admin" }, "/api/leadviews/assigned")).data;
assert.equal(ad.rmOnly, false);
assert.ok(!ad.rows.some(x => x.id === "o4"));
const o2 = ad.rows.find(x => x.id === "o2");
assert.deepEqual([o2.status, o2.closed, o2.rm, o2.value], ["Won", "2026-12-05", "RM Two", 11800]);

// Sold ↔ Leads
const m = (await call({ id: "a", role: "admin" }, "/api/leadviews/matches")).data;
assert.equal(m.soldCount, 1);
const p5 = m.pairs.find(p => p.lead.id === "o5"), p6 = m.pairs.find(p => p.lead.id === "o6");
assert.deepEqual([p5.n, p5.fields.sort()], [4, ["arn", "email", "name", "phone"]], "all four match");
assert.deepEqual([p6.n, p6.fields], [1, ["phone"]], "phone only; blank email and a name-as-ARN never match");
assert.equal(m.pairs[0].lead.id, "o5", "strongest matches first");
assert.ok(!m.pairs.some(p => p.lead.id === p.sold.id));
const tl = (await call({ id: "t1", role: "lead" }, "/api/leadviews/matches")).data;
assert.ok(tl.pairs.every(p => p.lead.rm === "RM One"), "a team lead only sees their team");
assert.equal(matchPairs({ users, pipelines }, [L("x1", "u1", "won"), L("x1", "u1", "open")]).pairs.length, 0, "a lead never matches itself");
assert.equal(assignedRows({ me: { id: "u9", role: "rm" }, users, pipelines }, all, null, []).length, 0);
assert.deepEqual(assignedRows({ me: { id: "a", role: "admin" }, users, pipelines }, all, null, null).map(x => x.id).sort(), ["o1", "o2"], "without form data, GHL source alone decides");
globalThis.fetch = async () => new Response("{}", { status: 403 });
const noForms = (await call({ id: "a", role: "admin" }, "/api/leadviews/assigned")).data;
assert.ok(noForms.formsNote && noForms.rows.map(x => x.id).sort().join() === "o1,o2", "GHL refusing forms falls back to the source");

new Function(CLIENT_JS); // the page script parses
const page = await leadViewsRoute({ PANEL_KV: store }, new URL("http://x/leadviews.js"), "GET", {}, panel(null));
assert.ok(page.status === 200 && /javascript/.test(page.headers["content-type"]));
console.log("leadviews: all checks passed");
