// New assigned and Sold ↔ Leads against the real panel: the worker builds its snapshot from a made-up GHL, then both views
// read it through /api/snap with real sessions, and the 5-minute sync keeps the assignment log. All data here is made up.
import assert from "node:assert/strict";
import { handle, sync } from "../src/core.js";
import { sessionForEmail } from "../src/ms-auth.js";

const LOC = "loc1", PL = "pl-sales", now = () => new Date().toISOString();
const opp = (id, name, status, owner, contact) => ({ id, name, pipelineId: PL, pipelineStageId: "st1", status, contactId: contact.id, assignedTo: owner, locationId: LOC, monetaryValue: status === "won" ? 11800 : 0, createdAt: now(), updatedAt: now(), lastStatusChangeAt: now(), contact });
const sold = { id: "cs", name: "Sample Client", phone: "+919800000201", email: "client@sample.invalid" };
const opps = [
  opp("w1aaaaaaaaaa", "ARN-90001", "won", "u-rm1", sold),
  opp("d1bbbbbbbbbb", "ARN-90001", "open", "u-rm2", { ...sold, id: "cd" }),          // same person, back in the lead list
  opp("l1cccccccccc", "Other Lead", "lost", "u-rm1", { id: "cl", name: "Other Lead", phone: "+919800000202" }),
  opp("o1dddddddddd", "ARN-90003", "open", "u-rm1", { id: "co", name: "Third Lead", phone: "+919800000203" })];
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async input => {
  const p = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url).pathname;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@sample.invalid", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "rm1@sample.invalid", roles: { role: "user" } }, { id: "u-rm2", name: "RM Two", email: "rm2@sample.invalid", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "st1", name: "New lead", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: opps.map(o => ({ ...o, source: o.status === "lost" ? "MFD pool" : "Facebook / Instagram" })), meta: { total: opps.length } });
  if (p === "/forms/submissions") return json({ submissions: ["cs", "cl", "co"].map((c, i) => ({ id: "s" + i, formId: i ? "web1" : "fb-1", contactId: c, createdAt: "2026-12-01T06:00:00Z", name: "Lead " + c, others: {} })), meta: {} });
  return json({});
};
const kv = new Map([["cfg", JSON.stringify({ users: { "admin@sample.invalid": { role: "admin" } } })]]);
const env = { NO_MEMO: 1, GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t", SNAP_STEP: "100",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const quiet = () => {};
await sync(env, quiet); await sync(env, quiet);
assert.ok(kv.get("asglog"), "the sync writes the assignment log");
assert.equal(Object.keys(JSON.parse(kv.get("asglog")).rows).length, 4);

const get = async (email, path) => {
  const tok = await sessionForEmail(env, "sales", email);
  assert.ok(tok, "session for " + email);
  const r = await handle(env, "GET", "https://panel.example" + path, new Headers({ "x-panel-session": tok }), null);
  return { status: r.status, data: JSON.parse(r.body.toString()) };
};
const a = await get("admin@sample.invalid", "/api/leadviews/assigned");
assert.equal(a.status, 200, JSON.stringify(a.data));
const by = Object.fromEntries(a.data.rows.map(r => [r.id, r]));
assert.ok(!by.d1bbbbbbbbbb, "an uploaded lead with no form is not in New assigned");
assert.equal(by.w1aaaaaaaaaa.source, "Meta Ads");
assert.deepEqual([by.w1aaaaaaaaaa.status, by.l1cccccccccc.status, by.o1dddddddddd.status, by.w1aaaaaaaaaa.rm], ["Won", "Lost", "Open", "RM One"], "won / lost / open and RM names come through");
assert.equal(by.w1aaaaaaaaaa.value, 11800);
assert.equal(by.o1dddddddddd.stage, "New lead");
assert.equal(by.o1dddddddddd.arn, "ARN-90003");

const r1 = await get("rm1@sample.invalid", "/api/leadviews/assigned");
assert.equal(r1.status, 200, JSON.stringify(r1.data));
assert.deepEqual(r1.data.rows.map(r => r.id).sort(), ["l1cccccccccc", "o1dddddddddd", "w1aaaaaaaaaa"], "RM One sees only their own");
assert.equal((await get("rm1@sample.invalid", "/api/leadviews/matches")).status, 403);

const m = await get("admin@sample.invalid", "/api/leadviews/matches");
assert.equal(m.status, 200, JSON.stringify(m.data));
const p = m.data.pairs.find(x => x.lead.id === "d1bbbbbbbbbb");
assert.ok(p && p.n === 4 && p.sold.id === "w1aaaaaaaaaa", "the lead back in the list matches the sold client on all 4: " + JSON.stringify(p && p.fields));

// a reassignment in GHL shows up after the next sync
opps[3].assignedTo = "u-rm2"; opps[3].updatedAt = new Date(Date.now() + 1000).toISOString();
await sync(env, quiet);
const after = (await get("rm2@sample.invalid", "/api/leadviews/assigned")).data.rows.find(r => r.id === "o1dddddddddd");
assert.ok(after && after.kind === "Reassigned" && after.from === "RM One", "RM Two now holds it, reassigned from RM One: " + JSON.stringify(after));
console.log("leadviews e2e: all checks passed");
