// Lead conversion page: access rules, lead sources, sales matching and ad spend. All data here is made up.
import assert from "node:assert/strict";
import { conversionRoute, classify, formLeads, baseOf, outcomeOf, CLIENT_JS } from "../src/conversion.js";

const sub = (id, formId, createdAt, extra = {}, others = {}) => ({ formId, contactId: id, createdAt, name: "Lead " + id, email: id + "@sample.invalid", others, ...extra });
assert.equal(classify(sub("a", "fb-1", "")).source, "Meta Ads");
assert.equal(classify(sub("a", "f1", "", {}, { eventData: { url_params: { gclid: "x" } } })).source, "Google Ads");
assert.deepEqual(classify(sub("a", "f1", "", {}, { eventData: { source: "Organic Search" } })), { source: "Web organic", channel: "Organic search" });
const leads = formLeads([
  sub("a", "f1", "2026-11-02T10:00:00Z"), sub("a", "f1", "2026-11-20T10:00:00Z"),
  sub("b", "fb-1", "2026-10-31T20:00:00Z"), sub("c", "euIzTNr1VCd7oiXKAH7L", "2026-11-02T10:00:00Z"),
  sub("d", "f1", "2026-11-02T10:00:00Z", { name: "test entry" })]);
assert.deepEqual(leads.map(l => [l.cid, l.month]), [["b", "2026-11"], ["a", "2026-11"]], "first form per contact, IST month, poll and test entries left out");
assert.equal(baseOf([{ items: [{ yearly: 10000, qty: 2 }], disc: 2500 }], 0), 17500, "quotation after discount");
assert.equal(baseOf([{ items: [{ yearly: 10000, qty: 1 }], cancelled: {} }], 11800), 10000, "cancelled quotation ignored");

const kv = new Map();
const env = { NO_MEMO: 1, GHL_API_TOKEN: "t", GHL_LOCATION_ID: "l", PANEL_KV: { get: async k => kv.has(k) ? JSON.parse(kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); } } };
const users = [{ id: "u1", name: "RM One", role: "rm", active: true }];
const parts = [
  [{ id: "o1", cid: "a", own: "u1", st: "s1", name: "Lead a", sold: { upfront: 11800, date: "2026-11-25" } }],
  [{ id: "o2", cid: "zz", own: "u1", st: "s1", name: "Walk in", sold: { upfront: 5000, date: "2026-11-26" } }]];
const panel = role => async path => {
  if (role === "none") return Response.json({ error: "Sign in." }, { status: 401 });
  const n = Number(new URL("http://x" + path).searchParams.get("part"));
  return Response.json({ me: { role }, parts: 2, leads: parts[n], users, pipelines: [{ name: "Wylth Sales Pipeline – TEST", stages: [{ id: "s1", name: "Won" }] }], quotes: {}, pays: { o1: { paid: 5900 } } });
};
globalThis.fetch = async u => String(u).includes("/forms/submissions")
  ? Response.json({ submissions: [sub("a", "f1", "2026-11-02T10:00:00Z")], meta: { nextPage: null } })
  : Response.json({ contact: { dateAdded: "2026-11-02T10:01:00Z" } });
const call = async (role, path, method = "GET", body, token = "s") => {
  const r = await conversionRoute(env, new URL("http://x" + path), method, { "x-panel-session": token }, body ? Buffer.from(JSON.stringify(body)) : null, panel(role));
  return { status: r.status, data: JSON.parse(r.body.toString()) };
};
assert.equal((await call("admin", "/api/conversion", "GET", null, "")).status, 401);
assert.equal((await call("none", "/api/conversion")).status, 401);
for (const role of ["rm", "lead"]) assert.equal((await call(role, "/api/conversion")).status, 403, role + " cannot open it");
const acting = await conversionRoute(env, new URL("http://x/api/conversion/access"), "GET", { "x-panel-session": "s" }, null, async () => Response.json({ me: { role: "lead", alsoHead: true }, leads: [], pipelines: [{ name: "Wylth Sales Pipeline" }] }));
assert.equal(acting.status, 200, "a lead who is also head can open it");
const d = (await call("head", "/api/conversion")).data;
assert.equal(d.canEditSpend, false);
assert.deepEqual(d.sold, { "2026-11": 2 });
assert.equal(d.conversions.length, 1);
assert.deepEqual([d.conversions[0].base_amount, d.conversions[0].received, d.conversions[0].rm, d.conversions[0].type, d.conversions[0].days_to_convert], [5000, 5900, "RM One", "New lead", 23]);
assert.equal(d.leads[0].card_stage, "Won");
assert.deepEqual([d.leads[0].outcome, d.leads[0].sale_date], ["Sold", "2026-11-25"], "what happened to the lead");
assert.equal(outcomeOf(null).outcome, "Not in panel");
assert.deepEqual([outcomeOf({ gs: "lost" }).outcome, outcomeOf({ gs: "open", status: "hot", next: "2026-12-20" }).status, outcomeOf({ gs: "open", status: "hot", next: "2026-12-20" }).next], ["Lost", "Hot", "2026-12-20"]);
assert.ok(!("cid" in d.conversions[0]));
const spend = { month: "2026-11", platform: "Meta Ads", campaign: "Sample", spend: "500" };
assert.equal((await call("head", "/api/conversion/spend", "POST", spend)).status, 403);
assert.equal((await call("admin", "/api/conversion/spend", "POST", spend)).data.spend.length, 1);
assert.equal((await call("admin", "/api/conversion/spend", "POST", { ...spend, spend: 0 })).data.spend.length, 0);
assert.equal((await call("admin", "/api/conversion/spend", "POST", { ...spend, month: "nov" })).status, 400);
// someone an admin has added can enter spend, and sees nothing else
const who = (id, role) => async path => { const j = await (await panel(role)(path)).json(); return Response.json({ ...j, me: { id, role } }); };
const as = async (id, role, path, method = "GET", body) => {
  const r = await conversionRoute(env, new URL("http://x" + path), method, { "x-panel-session": "s" }, body ? Buffer.from(JSON.stringify(body)) : null, who(id, role));
  return { status: r.status, data: JSON.parse(r.body.toString()), text: r.body.toString() };
};
assert.equal((await as("u1", "rm", "/api/conversion/spend")).status, 403, "not added yet");
assert.equal((await as("h", "head", "/api/conversion/editors", "POST", { id: "u1", allow: true })).status, 403, "only admins choose");
assert.equal((await as("boss", "admin", "/api/conversion/editors", "POST", { id: "nobody", allow: true })).status, 400);
assert.deepEqual((await as("boss", "admin", "/api/conversion/editors", "POST", { id: "u1", allow: true })).data.editors, ["u1"]);
assert.equal((await as("u1", "rm", "/api/conversion/access")).data.full, false);
assert.equal((await as("u1", "rm", "/api/conversion/spend", "POST", spend)).status, 200);
const mine = await as("u1", "rm", "/api/conversion/spend");
assert.equal(mine.data.spend.length, 1);
assert.ok(!mine.text.includes("sample.invalid") && !mine.text.includes("Lead a") && !("people" in mine.data), "no leads or people in the spend view");
assert.equal((await as("u1", "rm", "/api/conversion")).status, 403, "full view stays closed");
assert.equal((await as("u1", "rm", "/api/conversion/editors", "POST", { id: "u1", allow: true })).status, 403);
// Performance tab figures: same numbers as the Lead conversion page, counts only, an RM sees only their own row
const perf = (await as("boss", "admin", "/api/conversion/perf")).data.months["2026-11"];
assert.deepEqual([perf.u1.leads, perf.u1.bySource["Web organic"], perf.u1.sold, perf.u1.bought, perf.u1.received, perf.u1.base], [1, 1, 1, 1, 5900, 5000]);
const perfRm = await as("u1", "rm", "/api/conversion/perf");
assert.equal(perfRm.status, 200, "any panel user can read Performance figures");
assert.ok(!perfRm.text.includes("sample.invalid") && !perfRm.text.includes("Lead a"), "no names or emails");
assert.deepEqual(Object.keys((await as("u2", "rm", "/api/conversion/perf")).data.months["2026-11"]), [], "another RM sees nothing of u1");
assert.equal((await call("none", "/api/conversion/perf")).status, 401);
globalThis.fetch = async () => new Response("", { status: 401 });
assert.equal((await as("u1", "rm", "/api/conversion/spend")).status, 200, "spend works while forms can't be read");
await as("boss", "admin", "/api/conversion/editors", "POST", { id: "u1", allow: false });
assert.equal((await as("u1", "rm", "/api/conversion/spend", "POST", spend)).status, 403, "removed");
new Function(CLIENT_JS); // the page script parses
console.log("conversion: all checks passed");
