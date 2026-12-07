// Drives the panel's "newlead" action against a fake GHL to check the duplicate guard.
// Run: node test/duplicate-guard.mjs
const repo = new URL("..", import.meta.url).href.replace(/\/$/, "");
const worker = (await import(repo + "/src/worker.js?" + Date.now())).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");

const LOC = "loc1", PL = "pl-sales";
let contacts, opps, calls;
function reset() {
  contacts = [{ id: "c-exist", name: "Existing Partner", firstName: "Existing", lastName: "Partner", phone: "+919800000001", email: "partner@example.com" }];
  opps = [{ id: "o-exist", name: "ARN-111", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-exist", assignedTo: "u-rm2", locationId: LOC }];
  calls = [];
}
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase();
  const body = init.body ? JSON.parse(init.body) : null; calls.push(m + " " + u.pathname);
  const p = u.pathname;
  if (p === "/users/") return json({ users: [
    { id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } },
    { id: "u-rm1", name: "RM One", email: "rm1@example.com", roles: { role: "user" } },
    { id: "u-rm2", name: "RM Two", email: "rm2@example.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline \u2013 TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }, { id: "s2", name: "Follow-up", position: 1 }] }] });
  if (p === "/contacts/search/duplicate") {
    const n = u.searchParams.get("number"), e = u.searchParams.get("email");
    const c = contacts.find(x => (n && x.phone === n) || (e && x.email === e)); return json({ contact: c || null });
  }
  if (p === "/contacts/upsert") {
    let c = contacts.find(x => (body.phone && x.phone === body.phone) || (body.email && x.email === body.email));
    if (c) { Object.assign(c, { name: body.name, firstName: body.firstName, lastName: body.lastName }); return json({ new: false, contact: c }); }
    c = { id: "c-" + contacts.length, ...body }; contacts.push(c); return json({ new: true, contact: c });
  }
  if (p === "/opportunities/search") {
    const cid = u.searchParams.get("contactId") || u.searchParams.get("contact_id"), q = u.searchParams.get("q");
    const ct = o => contacts.find(c => c.id === o.contactId) || {}, ql = String(q || "").toLowerCase();
    return json({ opportunities: opps.filter(o => !u.searchParams.get("assignedTo") || o.assignedTo === u.searchParams.get("assignedTo")).filter(o => (!cid && !q) || (cid && o.contactId === cid) || (q && (o.name.toLowerCase().includes(ql) || String(ct(o).email || "").toLowerCase() === ql || (ql.length >= 10 && String(ct(o).phone || "").includes(ql))))).map(o => ({ ...o, contact: { ...ct(o) } })), meta: {} });
  }
  if (p === "/opportunities/" && m === "POST") { const o = { id: "o-" + opps.length, ...body }; opps.push(o); return json({ opportunity: o }); }
  if (/\/contacts\/[^/]+\/notes$/.test(p) || /\/contacts\/[^/]+\/tasks$/.test(p)) return json(m === "GET" ? { tasks: [] } : { ok: 1 });
  if (p === "/contacts/search" && m === "POST") { const q = String(body.query || "").toLowerCase(); return json({ contacts: contacts.filter(c => String(c.name || "").toLowerCase().includes(q) || String(c.phone || "").includes(q)) }); }
  if (/^\/opportunities\/[^/]+$/.test(p) && m === "PUT") { const o = opps.find(x => x.id === p.split("/")[2]); if (o && body) { const { customFields, ...rest } = body; Object.assign(o, rest); } return json({ opportunity: o || {} }); }
  if (/^\/opportunities\/[^/]+$/.test(p)) return json({ opportunity: opps.find(o => o.id === p.split("/")[2]) || {} });
  return json({});
};
const kv = new Map(); const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tok = await panelSession(env, { app: "sales", sub: "u-rm1", email: "rm1@example.com", name: "RM One" });
async function add(lead) {
  const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify(Object.assign({ action: "newlead", pipeline: PL, stage: "s1" }, lead)) }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };

reset(); let r = await add({ name: "Wrong Name Typed", phone: "+919800000001" });
ok(r.status === 409 && /RM Two/.test(r.body.error || ""), "same phone as an existing lead is refused and names the RM", r.status + " " + (r.body.error || ""));
ok(contacts[0].name === "Existing Partner", "refused add leaves the existing contact's name untouched", "now: " + contacts[0].name);
ok(opps.length === 1, "no new lead created");
reset(); r = await add({ name: "Someone", phone: "+919800000099", arn: "arn-111" });
ok(r.status === 409, "same ARN (any case) is refused", r.status + " " + (r.body.error || ""));
ok(contacts.length === 1, "refused ARN add does not create a stray contact", contacts.length + " contacts");
reset(); r = await add({ name: "New Partner", phone: "+919800000055", arn: "ARN-999" });
ok(r.status === 200 && opps.length === 2, "a genuinely new lead is added", r.status + " " + JSON.stringify(r.body).slice(0, 120));
reset(); opps[0].status = "lost"; r = await add({ name: "Existing Partner", phone: "+919800000001" });
ok(r.status === 200, "a lost lead can be added again", r.status + " " + (r.body.error || ""));
// Claim by ARN (MFD list): same rule, nothing in GHL changes when the claim is refused
async function act(body) {
  const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify(body) }), env, { waitUntil() {} });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
reset(); kv.set("mfd:22", JSON.stringify({ "222": { name: "Typed From MFD List", phone: "+919800000001", email: "", city: "Pune" } }));
r = await act({ action: "arnclaim", arn: "222", main: "222" });
ok(r.status === 409, "MFD claim for a contact already held by another RM is refused", r.status + " " + (r.body.error || ""));
ok(contacts[0].name === "Existing Partner" && contacts.length === 1 && opps.length === 1, "refused MFD claim leaves GHL untouched", contacts[0].name + ", " + contacts.length + " contacts");
reset(); kv.set("mfd:33", JSON.stringify({ "333": { name: "New Mfd", phone: "+919800000077", email: "", city: "Pune" } }));
r = await act({ action: "arnclaim", arn: "333", main: "333" });
ok(r.status === 200 && opps.length === 2 && opps[1].assignedTo === "u-rm1", "free MFD ARN is claimed by the RM", r.status + " " + (r.body.error || ""));
reset(); opps[0].name = "ARN-444"; opps[0].updatedAt = new Date().toISOString();
r = await act({ action: "arnlookup", arn: "444" });
ok(r.status === 200 && r.body.found && !r.body.phone, "lookup of another RM's lead does not reveal its phone", JSON.stringify(r.body).slice(0, 120));
// Map by ARN from the lead pool: typed details, mapping to another RM
reset(); r = await act({ action: "arnclaim", arn: "555", name: "Typed Partner" });
ok(r.status === 404, "an unknown ARN without a phone or email is refused", r.status + " " + (r.body.error || ""));
reset(); r = await act({ action: "arnclaim", arn: "555", name: "Typed Partner", phone: "+919800000088", city: "Indore" });
ok(r.status === 200 && opps.length === 2 && opps[1].assignedTo === "u-rm1" && contacts.some(c => c.name === "Typed Partner"), "an unknown ARN is added with the typed details", r.status + " " + (r.body.error || ""));
reset(); r = await act({ action: "arnclaim", arn: "556", name: "For Someone Else", phone: "+919800000089", to: "u-rm2" });
ok(r.status === 200 && opps[1].assignedTo === "u-rm1", "an RM cannot map a lead to someone else (it stays with them)", r.status + " " + (opps[1] && opps[1].assignedTo));
kv.set("cfg", JSON.stringify({ users: { "admin@example.com": { role: "admin" } } }));
const tokA = await panelSession(env, { app: "sales", sub: "u-admin", email: "admin@example.com", name: "Admin" });
async function actA(body) { const r2 = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tokA }, body: JSON.stringify(body) }), env, { waitUntil() {} }); return { status: r2.status, body: await r2.json().catch(() => ({})) }; }
reset(); kv.set("mfd:77", JSON.stringify({ "777": { name: "Mfd For Rm Two", phone: "+919800000090", email: "x@example.com", city: "Pune" } }));
r = await actA({ action: "arnlookup", arn: "777" });
ok(r.status === 200 && r.body.pool && r.body.email === "x@example.com" && r.body.city === "Pune", "lookup returns name, phone, email and city to fill the form", JSON.stringify(r.body).slice(0, 160));
r = await actA({ action: "arnclaim", arn: "777", to: "u-rm2" });
ok(r.status === 200 && opps[1].assignedTo === "u-rm2" && /mapped to you by Admin/.test(kv.get("notif:u-rm2") || ""), "admin maps an MFD ARN to an RM, who is notified", r.status + " " + (r.body.error || "") + " " + (opps[1] && opps[1].assignedTo));
// Central "Find client" search and mapping
reset(); contacts.push({ id: "c-pool", name: "Pool Partner", phone: "+919800000099", email: "pool@example.com" });
opps.push({ id: "o-pool", name: "ARN-888", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-pool", assignedTo: "", locationId: LOC });
r = await act({ action: "csearch", q: "Partner" });
let ex = (r.body.rows || []).find(x => x.id === "o-exist"), pl = (r.body.rows || []).find(x => x.id === "o-pool");
ok(r.status === 200 && ex && pl, "name search finds clients through the contact search", r.status + " " + JSON.stringify(r.body).slice(0, 160));
ok(ex && ex.owner === "RM Two" && ex.hid && !ex.phone && !ex.canMap, "an RM sees who holds another RM's client, without the phone, and cannot move it", JSON.stringify(ex));
ok(pl && !pl.owner && pl.phone && pl.canMap, "a pool client shows as free to take", JSON.stringify(pl));
r = await act({ action: "csearch", q: "98000 00099" });
ok(r.status === 200 && (r.body.rows || []).some(x => x.id === "o-pool"), "mobile search finds the client", JSON.stringify(r.body).slice(0, 120));
r = await act({ action: "cmap", lid: "o-exist" });
ok(r.status === 403 && opps[0].assignedTo === "u-rm2", "an RM cannot take another RM's client", r.status + " " + (r.body.error || ""));
r = await act({ action: "cmap", lid: "o-pool", to: "u-rm2" });
ok(r.status === 200 && opps[1].assignedTo === "u-rm1", "an RM takes a pool client for themselves", r.status + " " + (r.body.error || "") + " " + opps[1].assignedTo);
r = await actA({ action: "csearch", q: "Partner" });
ex = (r.body.rows || []).find(x => x.id === "o-exist");
ok(ex && ex.phone && ex.canMap, "the admin sees the phone and can move any client", JSON.stringify(ex));
r = await actA({ action: "cmap", lid: "o-exist", to: "u-rm1" });
ok(r.status === 200 && opps[0].assignedTo === "u-rm1" && /moved from your list to RM One/.test(kv.get("notif:u-rm2") || "") && /mapped to you by Admin/.test(kv.get("notif:u-rm1") || ""), "admin moves a client to another RM and both are told", r.status + " " + (r.body.error || ""));
kv.set("mfd:12", JSON.stringify({ "9912": { name: "Only In Mfd", phone: "+919800000111", email: "", city: "Nagpur" } }));
r = await actA({ action: "csearch", q: "9912" });
ok(r.status === 200 && r.body.mfd && r.body.mfd.name === "Only In Mfd", "an ARN that is only in the MFD list is offered for mapping", JSON.stringify(r.body).slice(0, 160));
// An MFD-list ARN whose phone/email already belongs to a lead under another ARN (1 Dec: ARN 112500 vs ARN-99671)
reset(); kv.set("mfd:00", JSON.stringify({ "112500": { name: "Second Arn Holder", phone: "+919800000001", email: "partner@example.com", city: "Hubballi" } }));
r = await actA({ action: "csearch", q: "112500" });
let sm = (r.body.rows || []).find(x => x.id === "o-exist");
ok(r.status === 200 && !r.body.mfd && sm && sm.owner === "RM Two" && /Same phone or email as ARN 112500/.test(sm.via) && sm.canMap, "Find client shows the existing lead and its RM instead of 'not in the CRM'", JSON.stringify(r.body).slice(0, 200));
r = await actA({ action: "arnclaim", arn: "112500", to: "u-rm1" });
ok(r.status === 409 && /same phone or email as an existing lead/.test(r.body.error || "") && /Move/.test(r.body.error || ""), "mapping that ARN explains it is the same client and how to move it", r.status + " " + (r.body.error || ""));
r = await actA({ action: "cmap", lid: "o-exist", to: "u-rm1" });
ok(r.status === 200 && opps[0].assignedTo === "u-rm1", "admin can move that client to another RM from Find client", r.status + " " + (r.body.error || ""));
// Merge an MFD-list ARN into an existing client (incl. sold)
reset(); opps[0].status = "won"; kv.set("mfd:00", JSON.stringify({ "112500": { name: "Second Arn Holder", phone: "+919800000777", email: "", city: "Hubballi" } }));
r = await act({ action: "arnmerge", arn: "112500", lid: "o-exist" });
ok(r.status === 403, "an RM cannot merge an ARN into another RM's client", r.status + " " + (r.body.error || ""));
r = await actA({ action: "arnmerge", arn: "112500", lid: "o-exist" });
ok(r.status === 200 && JSON.parse(kv.get("arnalias"))["112500"].lid === "o-exist", "admin merges ARN 112500 into the existing sold client", r.status + " " + (r.body.error || ""));
r = await actA({ action: "csearch", q: "112500" });
sm = (r.body.rows || []).find(x => x.id === "o-exist");
ok(!r.body.mfd && sm && /merged into this client/.test(sm.via), "after merging, Find client shows the client, not a separate MFD", JSON.stringify(r.body).slice(0, 200));
r = await actA({ action: "arnclaim", arn: "112500", to: "u-rm1" });
ok(r.status === 409 && /merged into an existing client/.test(r.body.error || "") && opps.length === 1, "a merged ARN cannot be claimed again as a new lead", r.status + " " + (r.body.error || ""));
kv.set("mfd:00", JSON.stringify({ "112500": { name: "Second Arn Holder", phone: "+919800000777", email: "", city: "Hubballi" }, "222200": { name: "Free Hubli", phone: "+919800000778", email: "", city: "Hubballi" } }));
r = await actA({ action: "citymfd", city: "hubballi", from: 0, to: 0 });
ok(r.status === 200 && r.body.merged === 1 && r.body.rows.length === 1 && r.body.rows[0].arn === "222200", "city mapping skips merged ARNs", JSON.stringify(r.body).slice(0, 160));
// Incoming leads: source, received time, mapped RM
reset(); const now = new Date().toISOString(), old = new Date(Date.now() - 40 * 864e5).toISOString();
opps[0].createdAt = now; opps[0].source = "Client Application"; opps[0].attributions = [{ medium: "csv_import", isFirst: true }, { medium: "form", utmSessionSource: "Organic Search", pageUrl: "https://www.wylth.com/contact", isLast: true }];
opps.push({ id: "o-fb", name: "Fb Lead", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-exist", assignedTo: "", createdAt: now, source: null, attributions: [{ medium: "facebook", utmSessionSource: "Paid Social", isLast: true }] });
opps.push({ id: "o-xl", name: "ARN-55", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-exist", assignedTo: "u-rm1", createdAt: now, source: null, attributions: [{ medium: "csv_import", isFirst: true }] });
opps.push({ id: "o-old", name: "Old Lead", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-exist", assignedTo: "u-rm1", createdAt: old, source: "Facebook", attributions: [] });
r = await actA({ action: "inleads", days: 30 });
let byId = Object.fromEntries((r.body.rows || []).map(x => [x.id, x]));
ok(r.status === 200 && byId["o-exist"] && byId["o-exist"].src === "Client application" && byId["o-exist"].owner === "RM Two" && /Organic Search/.test(byId["o-exist"].det) && byId["o-exist"].inb, "incoming leads: website form lead shows its source, detail and RM", JSON.stringify(byId["o-exist"]));
ok(byId["o-fb"] && byId["o-fb"].src === "Facebook / Instagram" && !byId["o-fb"].owner, "incoming leads: Facebook lead not yet mapped shows as pool", JSON.stringify(byId["o-fb"]));
ok(byId["o-xl"] && !byId["o-xl"].inb && !byId["o-old"], "incoming leads: Excel imports are flagged and leads older than the period are left out", JSON.stringify(r.body.rows.map(x => x.id)));
r = await act({ action: "inleads", days: 30 });
ok(r.status === 200 && r.body.rows.every(x => x.ownerId === "u-rm1"), "incoming leads: an RM sees only the leads mapped to them", JSON.stringify(r.body.rows.map(x => x.id)));
// Sold list: sale date, dated part payments, balance schedule follows
reset(); opps[0].status = "won";
const d1 = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10), d2 = new Date(Date.now() - 5 * 864e5).toISOString().slice(0, 10), fut = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
r = await actA({ action: "solddate", id: "o-exist", date: fut });
ok(r.status === 400, "a sale date in the future is refused", r.status + " " + (r.body.error || ""));
r = await actA({ action: "solddate", id: "o-exist", date: d1 });
ok(r.status === 200 && r.body.date === d1 && /Sale date set/.test(r.body.remark || ""), "the sale date can be set to the real transaction date", r.status + " " + (r.body.error || ""));
kv.set("pays", JSON.stringify({ "o-exist": { total: 30000, paid: 10000, tds: 0, sched: [{ d: fut, a: 20000 }], hist: [{ d: d2, a: 10000, by: "u-admin", note: "" }] } }));
r = await actA({ action: "payhist", id: "o-exist", hist: [{ d: d1, a: 10000, note: "UPI" }, { d: d2, a: 5000, note: "Cheque" }] });
let pz = JSON.parse(kv.get("pays"))["o-exist"];
ok(r.status === 200 && pz.paid === 15000 && pz.hist.length === 2 && pz.hist[0].d === d1 && pz.sched.length === 1 && pz.sched[0].a === 15000, "two dated part payments are saved and the balance due drops to the rest", JSON.stringify(pz));
r = await actA({ action: "payhist", id: "o-exist", hist: [{ d: d1, a: 40000 }] });
ok(r.status === 400, "payments cannot add up to more than the total", r.status + " " + (r.body.error || ""));
r = await actA({ action: "payhist", id: "o-exist", hist: [{ d: fut, a: 1000 }] });
ok(r.status === 400, "a payment cannot be dated in the future", r.status + "");
r = await actA({ action: "payhist", id: "o-exist", hist: [{ d: d1, a: 10000 }, { d: d2, a: 20000 }] });
pz = JSON.parse(kv.get("pays"))["o-exist"];
ok(r.status === 200 && pz.paid === 30000 && pz.sched.length === 0 && /fully paid/.test(r.body.remark || ""), "when payments cover the total, the balance schedule clears", JSON.stringify(pz));
// Fast city mapping (citybatch): checks against the panel snapshot, creates only new clients
reset();
const snapRow = (id, cid, name, status, owner, phone, email) => [id, cid, name, status, PL, "s1", owner, 0, "", "", name, phone, email, "", "", "", {}];
kv.set("snap:v1:0", JSON.stringify({ "o-exist": snapRow("o-exist", "c-exist", "ARN-5001", "open", "u-rm2", "+919800000001", "partner@example.com") }));
kv.set("mfd:01", JSON.stringify({ "7701": { name: "New Mysore Mfd", phone: "+919811111101", email: "", city: "Mysore" }, "5001": { name: "Already Lead", phone: "+919811111102", email: "", city: "Mysore" }, "8801": { name: "Same Phone", phone: "+919800000001", email: "", city: "Mysore" }, "9901": { name: "No Contact", phone: "", email: "", city: "Mysore" } }));
let nOpps = opps.length;
r = await actA({ action: "citybatch", arns: ["7701", "5001", "8801", "9901"], to: "u-rm1", city: "Mysore" });
ok(r.status === 200 && r.body.done.join() === "7701" && r.body.held.sort().join() === "5001,8801" && r.body.nocontact.join() === "9901", "city batch creates only the new MFD; ARN or phone already in the CRM is left alone", r.status + " " + JSON.stringify(r.body).slice(0, 200));
ok(opps.length === nOpps + 1 && opps[opps.length - 1].assignedTo === "u-rm1" && opps[opps.length - 1].name === "ARN-7701" && opps[0].assignedTo === "u-rm2", "the new lead goes to the chosen RM; the existing one stays with its RM", JSON.stringify(opps.map(o => [o.name, o.assignedTo])));
r = await act({ action: "citybatch", arns: ["7701"], to: "u-rm1" });
ok(r.status === 403, "only an admin can run city mapping", r.status + "");
// Pool matching: a pool lead whose client already has a lead with one RM goes to that RM
reset();
opps.push({ id: "o-pool1", name: "Pool Copy", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-exist", assignedTo: "", locationId: LOC });
opps.push({ id: "o-pool2", name: "Two Owners", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-two", assignedTo: "", locationId: LOC });
kv.set("snap:v1:0", JSON.stringify({
  "o-exist": snapRow("o-exist", "c-exist", "ARN-5001", "open", "u-rm2", "+919800000001", ""),
  "o-pool1": snapRow("o-pool1", "c-exist", "Pool Copy", "open", "", "", ""),
  "o-pool2": snapRow("o-pool2", "c-two", "Two Owners", "open", "", "+919822222222", ""),
  "o-a": snapRow("o-a", "c-a", "A", "open", "u-rm1", "+919822222222", ""),
  "o-b": snapRow("o-b", "c-b", "B", "won", "u-rm2", "+919822222222", "") }));
r = await actA({ action: "poolmatch" });
ok(r.status === 200 && opps.find(o => o.id === "o-pool1").assignedTo === "u-rm2" && r.body.status.mapped === 1, "a pool lead of a client that already has an RM is mapped to that RM", r.status + " " + JSON.stringify(r.body));
ok(opps.find(o => o.id === "o-pool2").assignedTo === "" && r.body.status.ambiguous === 1, "when two RMs have the same client, the pool lead is left for a person to decide", JSON.stringify(r.body));
// Map a city: only free clients are mapped, held ones are never touched
reset(); opps.push({ id: "o-free", name: "ARN-901", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-exist", assignedTo: "", locationId: LOC });
r = await actA({ action: "assignmany", rm: "u-rm1", ids: ["o-exist", "o-free"], onlyFree: true, why: "City mapping (Pune)" });
ok(r.status === 200 && opps[0].assignedTo === "u-rm2" && (r.body.held || []).includes("o-exist"), "city mapping never moves a lead that already has an RM", r.status + " " + JSON.stringify(r.body).slice(0, 140));
ok(opps[1].assignedTo === "u-rm2" && (r.body.held || []).includes("o-free"), "a pool lead of a client who is already with an RM goes to that same RM, not to the new one", "o-free now with " + opps[1].assignedTo);
reset(); opps.push({ id: "o-free2", name: "ARN-903", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-new9", assignedTo: "", locationId: LOC });
r = await actA({ action: "assignmany", rm: "u-rm1", ids: ["o-free2"], onlyFree: true, why: "City mapping (Pune)" });
ok(r.status === 200 && opps.find(o => o.id === "o-free2").assignedTo === "u-rm1", "a truly free pool lead is mapped to the chosen RM", JSON.stringify(r.body).slice(0, 120));
reset(); opps[0].name = "ARN-902"; opps[0].updatedAt = new Date(Date.now() - 90 * 864e5).toISOString();
r = await actA({ action: "arnclaim", arn: "902", to: "u-rm1", freeOnly: true });
ok(r.status === 409 && opps[0].assignedTo === "u-rm2", "city mapping never takes over a lead from its RM, even after 60 quiet days", r.status + " " + (r.body.error || ""));
kv.set("mfd:05", JSON.stringify({ "1205": { name: "Pune Mfd", phone: "+919800000301", email: "", city: "PUNE" }, "3305": { name: "Mumbai Mfd", phone: "+919800000302", email: "", city: "Mumbai" }, "4405": { name: "Pune No Contact", phone: "", email: "", city: "Pune " } }));
r = await actA({ action: "citymfd", city: "pune", from: 0, to: 9 });
ok(r.status === 200 && r.body.rows.length === 2 && r.body.rows.every(x => /pune/i.test(x.city)) && r.body.rows.find(x => x.arn === "4405").ok === false, "city list finds the city's MFDs and marks the ones without phone or email", JSON.stringify(r.body).slice(0, 160));
r = await act({ action: "citymfd", city: "pune" });
ok(r.status === 403, "only an admin can list a city for mapping", r.status + "");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
