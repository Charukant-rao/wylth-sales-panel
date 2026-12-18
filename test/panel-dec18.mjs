// 18 Dec 2026 changes: Edit details with several phones / emails, RM merging a duplicate held by another RM,
// 10 self-mapped leads a day, and an upsell lead for a client who has already bought. All data here is made up.
// Run: node test/panel-dec18.mjs
const repo = new URL("..", import.meta.url).href.replace(/\/$/, "");
const worker = (await import(repo + "/src/worker.js?" + Date.now())).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");

const LOC = "loc1", PL = "pl-sales";
let contacts, opps, puts;
function reset() {
  contacts = [
    { id: "c-1", name: "Sample Partner", firstName: "Sample", lastName: "Partner", phone: "+919800000001", email: "one@example.com" },
    { id: "c-2", name: "Sample Partner", firstName: "Sample", lastName: "Partner", phone: "+919800000001", email: "" },
    { id: "c-3", name: "Other Person", firstName: "Other", lastName: "Person", phone: "+919800000003", email: "three@example.com" }];
  opps = [
    { id: "o-1", name: "ARN-111", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-1", assignedTo: "u-rm1", locationId: LOC },
    { id: "o-2", name: "ARN-222", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-2", assignedTo: "u-rm2", locationId: LOC },
    { id: "o-3", name: "ARN-333", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-3", assignedTo: "u-rm2", locationId: LOC }];
  puts = [];
}
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
const withContact = o => ({ ...o, contact: { ...(contacts.find(c => c.id === o.contactId) || {}) } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase();
  const body = init.body ? JSON.parse(init.body) : null, p = u.pathname;
  if (p === "/users/") return json({ users: [
    { id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } },
    { id: "u-rm1", name: "RM One", email: "rm1@example.com", roles: { role: "user" } },
    { id: "u-rm2", name: "RM Two", email: "rm2@example.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline \u2013 TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }, { id: "s9", name: "Won", position: 9 }] }] });
  if (p === "/contacts/search/duplicate") {
    const n = u.searchParams.get("number"), e = u.searchParams.get("email");
    return json({ contact: contacts.find(x => (n && (x.phone === n || (x.additionalPhones || []).some(a => a.phone === n))) || (e && x.email === e)) || null });
  }
  if (p === "/contacts/upsert") {
    let c = contacts.find(x => (body.phone && x.phone === body.phone) || (body.email && x.email === body.email));
    if (c) return json({ new: false, contact: c });
    c = { id: "c-n" + contacts.length, ...body }; contacts.push(c); return json({ new: true, contact: c });
  }
  if (/^\/contacts\/[^/]+$/.test(p)) {
    const c = contacts.find(x => x.id === p.split("/")[2]);
    if (m === "PUT") { puts.push(body); Object.assign(c, body); return json({ contact: c }); }
    return json({ contact: c || {} });
  }
  if (p === "/opportunities/search") {
    const cid = u.searchParams.get("contactId"), q = String(u.searchParams.get("q") || "").toLowerCase(), who = u.searchParams.get("assignedTo");
    return json({ opportunities: opps.filter(o => !who || o.assignedTo === who).filter(o => (!cid && !q) || (cid && o.contactId === cid) || (q && o.name.toLowerCase().includes(q))).map(withContact), meta: {} });
  }
  if (p === "/opportunities/" && m === "POST") { const o = { id: "o-n" + opps.length, ...body }; opps.push(o); return json({ opportunity: o }); }
  if (/\/contacts\/[^/]+\/(notes|tasks)$/.test(p)) return json(m === "GET" ? { tasks: [], notes: [] } : { ok: 1 });
  if (/^\/opportunities\/[^/]+$/.test(p)) {
    const id = p.split("/")[2], o = opps.find(x => x.id === id);
    if (m === "DELETE") { opps = opps.filter(x => x.id !== id); return json({ succeded: true }); }
    if (m === "PUT") { if (o && body) { const { customFields, ...rest } = body; Object.assign(o, rest); } return json({ opportunity: o || {} }); }
    return json({ opportunity: o ? withContact(o) : {} });
  }
  return json({});
};
const kv = new Map(); const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tok = await panelSession(env, { app: "sales", sub: "u-rm1", email: "rm1@example.com", name: "RM One" });
async function act(body) {
  const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
let pass = 0, fail = 0; const ok = (c, msg, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + msg + (x ? "  [" + x + "]" : "")); };

// 1 + 2: Edit details, several phones and emails
reset(); let r = await act({ action: "edit", id: "o-1", name: "Sample Partner", phone: "98000 00001, 9800000011", email: "one@example.com, two@example.com", arn: "ARN-111", val: 0 });
const put = puts[0] || {};
ok(r.status === 200 && put.phone === "+919800000001" && JSON.stringify(put.additionalPhones) === JSON.stringify([{ phone: "+919800000011" }]) && JSON.stringify(put.additionalEmails) === JSON.stringify([{ email: "two@example.com" }]),
  "two phones and two emails: first is the main one, the rest go to GHL's additional phones and emails", r.status + " " + JSON.stringify(put).slice(0, 200));
ok(r.body.lead && r.body.lead.phones[0] === "+919800000011" && r.body.lead.emails[0] === "two@example.com", "the panel gets the extra phone and email back");
r = await act({ action: "edget", id: "o-1" });
ok(r.status === 200 && r.body.phones.length === 2 && r.body.emails.length === 2, "the edit box loads every phone and email", JSON.stringify(r.body));
r = await act({ action: "edit", id: "o-1", name: "Sample Partner", phone: "+919800000001, +919800000011", email: "one@example.com, two@example.com", arn: "ARN-111", val: 0 });
ok(r.status === 200 && r.body.unchanged, "saving again with the same details changes nothing", JSON.stringify(r.body));
reset(); r = await act({ action: "edit", id: "o-1", name: "Sample Partner", phone: "9800000001, 9800000003", email: "one@example.com", arn: "ARN-111", val: 0 });
ok(r.status === 409 && /Other Person/.test(r.body.error || "") && !puts.length, "a number already on another contact is refused with that contact's name, nothing saved", r.status + " " + (r.body.error || ""));
r = await act({ action: "edit", id: "o-1", name: "Sample Partner", phone: "98000", email: "", arn: "ARN-111", val: 0 });
ok(r.status === 400 && !puts.length, "a phone that is too short is refused", r.status + " " + (r.body.error || ""));
reset(); r = await act({ action: "edit", id: "o-1", name: "Sample Partner Renamed", phone: "+919800000001", email: "one@example.com", arn: "ARN-111", val: 0 });
ok(r.status === 200 && puts.length === 1 && !("additionalPhones" in puts[0]), "a name-only change does not touch the phone lists", JSON.stringify(puts[0] || {}).slice(0, 160));

// 3: RM merges their own client with a duplicate held by another RM under another ARN
reset(); r = await act({ action: "merge", keep: "o-1", drop: "o-3", pick: {} });
ok(r.status === 403 && opps.length === 3, "different clients (no shared phone, email or name) are refused", r.status + " " + (r.body.error || ""));
r = await act({ action: "merge", keep: "o-2", drop: "o-1", pick: {} });
ok(r.status === 403, "an RM cannot merge into another RM's client", r.status + " " + (r.body.error || ""));
r = await act({ action: "merge", keep: "o-1", drop: "o-2", pick: { rm: "b" } });
ok(r.status === 200 && !opps.some(o => o.id === "o-2") && opps.find(o => o.id === "o-1").assignedTo === "u-rm1", "same phone: the duplicate under ARN-222 is merged in and the client stays with the RM", r.status + " " + (r.body.error || ""));
ok(/merged a duplicate record you held/.test(kv.get("notif:u-rm2") || ""), "the other RM is told");
reset(); opps[1].status = "won"; r = await act({ action: "merge", keep: "o-1", drop: "o-2", pick: {} });
ok(r.status === 403 && opps.length === 3, "another RM's sold client needs the admin", r.status + " " + (r.body.error || ""));

// 4: 10 self-mapped leads a day (lead pool and Claim by ARN together)
reset(); kv.set("mfd:44", JSON.stringify({ "444": { name: "Free Mfd", phone: "+919800000044", email: "", city: "Pune" } }));
const today = new Date(Date.now() + 19800000).toISOString().slice(0, 10);
kv.set("claims:sales:" + today, JSON.stringify({ "u-rm1": 10 }));
r = await act({ action: "arnclaim", arn: "444", main: "444" });
ok(r.status === 409 && /10 leads for today/.test(r.body.error || "") && opps.length === 3, "the 11th lead of the day is refused", r.status + " " + (r.body.error || ""));
kv.set("claims:sales:" + today, JSON.stringify({ "u-rm1": 9 }));
r = await act({ action: "arnclaim", arn: "444", main: "444" });
ok(r.status === 200 && JSON.parse(kv.get("claims:sales:" + today))["u-rm1"] === 10, "the 10th goes through and is counted", r.status + " " + (r.body.error || "") + " " + kv.get("claims:sales:" + today));

// 5: upsell / cross-sell lead for a client who has already bought
reset(); opps[0].status = "won";
r = await act({ action: "newlead", pipeline: PL, stage: "s1", name: "Sample Partner", phone: "+919800000001", arn: "ARN-111" });
ok(r.status === 409, "a plain new lead for a sold client is still refused as a duplicate", r.status + " " + (r.body.error || ""));
r = await act({ action: "newlead", pipeline: PL, stage: "s1", name: "Sample Partner", phone: "+919800000001", arn: "ARN-111", upsell: "o-1" });
ok(r.status === 200 && opps.length === 4 && opps[3].contactId === "c-1" && opps[3].assignedTo === "u-rm1", "Upsell on the sold client adds an open lead on the same contact for the same RM", r.status + " " + (r.body.error || ""));
r = await act({ action: "newlead", pipeline: PL, stage: "s1", name: "Sample Partner", phone: "+919800000001", arn: "ARN-111", upsell: "o-1" });
ok(r.status === 409, "a second open upsell lead is refused (no duplicates)", r.status + " " + (r.body.error || ""));
r = await act({ action: "newlead", pipeline: PL, stage: "s1", name: "Two Numbers", phone: "9800000055, 9800000056", email: "five@example.com" });
const nc = contacts.find(c => c.name === "Two Numbers") || {};
ok(r.status === 200 && nc.phone === "9800000055" && JSON.stringify(nc.additionalPhones) === JSON.stringify([{ phone: "9800000056" }]), "a new lead with two numbers keeps both", r.status + " " + JSON.stringify(nc).slice(0, 160));

console.log(pass + " passed, " + fail + " failed");
process.exit(fail ? 1 : 0);
