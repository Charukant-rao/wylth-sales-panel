// CRM contact search, moving a number held by another contact, merging a lead-less contact, removing a cross-sell.
// Run: node test/contactfix.mjs. All data here is made up.
import vm from "node:vm";
import fs from "node:fs";
import { contactFixRoute, queryKind, e164, contactName, mask, isCrossSell, CLIENT_JS } from "../src/contactfix.js";

let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };
const PL = "pl-sales", LOC = "loc1", ARNF = "syixr2a9E3pAZNYrGraK";

// ---- pure helpers ----
ok(queryKind("9300000001") === "phone" && queryKind("+91 93000 00001") === "phone" && queryKind("a@b.co") === "email" && queryKind("sample") === "name" && queryKind("ab") === "", "query kinds");
ok(e164("9300000001") === "+919300000001" && e164("919300000001") === "+919300000001" && e164("09300000001") === "+919300000001", "numbers to E.164 (+91)");
ok(contactName({ companyName: "Sample Family", contactName: "sample family" }) === "Sample Family" && contactName({ firstName: "asha", lastName: "rao", companyName: "X" }) === "Asha Rao" && contactName({ contactName: "lower case" }) === "Lower Case", "names: first+last, else company name (AMFI imports), else contact name");
ok(mask("+919300000001") === "\u2022\u2022\u2022\u2022\u2022\u20220001" && mask("person@example.invalid").startsWith("pe\u2022"), "masking");

// ---- fake GHL + panel ----
let contacts, opps, calls, failPut;
function reset() {
  contacts = {
    cfree: { id: "cfree", locationId: LOC, companyName: "Sample Family", contactName: "sample family", phone: "+919300000001", additionalPhones: [], email: "family@example.invalid", additionalEmails: [], city: "", postalCode: "490001", customFields: [{ id: ARNF, value: "11111" }], tags: [] },
    ckeep: { id: "ckeep", locationId: LOC, firstName: "Kept", lastName: "Client", phone: null, additionalPhones: [], email: "kept@example.invalid", additionalEmails: [], city: "Durg", customFields: [{ id: ARNF, value: "22222" }], tags: [] },
    cother: { id: "cother", locationId: LOC, firstName: "Other", lastName: "Rms", phone: "+919300000003", email: "other@example.invalid", customFields: [], tags: [] },
    csold: { id: "csold", locationId: LOC, firstName: "Sold", lastName: "Client", phone: "+919300000004", customFields: [], tags: [] }
  };
  opps = [
    { id: "oKeep", contactId: "ckeep", pipelineId: PL, status: "open", assignedTo: "u-rm1", name: "ARN-22222" },
    { id: "oOther", contactId: "cother", pipelineId: PL, status: "open", assignedTo: "u-rm2", name: "ARN-33333" },
    { id: "oSold", contactId: "csold", pipelineId: PL, status: "won", assignedTo: "u-rm1", name: "ARN-44444" },
    { id: "oX", contactId: "csold", pipelineId: PL, status: "open", assignedTo: "u-rm1", name: "ARN-44444" }];
  calls = []; failPut = null;
}
const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
const fakeGhl = async (url, init = {}) => {
  const u = new URL(String(url)), p = u.pathname, m = init.method || "GET", body = init.body ? JSON.parse(init.body) : null;
  calls.push(m + " " + p + (body ? " " + JSON.stringify(body) : ""));
  if (p === "/contacts/search/duplicate") { const n = u.searchParams.get("number"), e = u.searchParams.get("email"); return J({ contact: Object.values(contacts).find(c => (n && [c.phone, ...(c.additionalPhones || []).map(x => x.phone)].includes(n)) || (e && c.email === e)) || null }); }
  if (p === "/contacts/search") { const q = String(body.query).toLowerCase(); return J({ contacts: Object.values(contacts).filter(c => JSON.stringify(c).toLowerCase().includes(q)) }); }
  if (p === "/opportunities/search") return J({ opportunities: opps.filter(o => o.contactId === u.searchParams.get("contactId")) });
  let mm = p.match(/^\/contacts\/([^/]+)$/);
  if (mm && m === "GET") return contacts[mm[1]] ? J({ contact: contacts[mm[1]] }) : J({ message: "not found" }, 404);
  if (mm && m === "PUT") { if (failPut === mm[1]) return J({ message: "duplicate" }, 400); Object.assign(contacts[mm[1]], body); return J({ contact: contacts[mm[1]] }); }
  if (/^\/contacts\/[^/]+\/notes$/.test(p)) return J({ note: { id: "n" } });
  mm = p.match(/^\/opportunities\/([^/]+)$/);
  if (mm && m === "GET") return J({ opportunity: opps.find(o => o.id === mm[1]) });
  if (mm && m === "DELETE") { opps = opps.filter(o => o.id !== mm[1]); return J({ succeded: true }); }
  return J({});
};
const users = [{ id: "u-admin", name: "Admin", role: "admin" }, { id: "u-rm1", name: "RM One", role: "rm" }, { id: "u-rm2", name: "RM Two", role: "rm" }];
const lead = (id, cid, gs, rm, extra = {}) => ({ id, cid, gs, rm, own: rm, pl: PL, name: contactName(contacts[cid]), phone: contacts[cid].phone || "", email: contacts[cid].email || "", arn: opps.find(o => o.id === id).name, sold: gs === "won" ? { upfront: 1000 } : null, ...extra });
let quotes = {};
const snapFor = who => async () => {
  const all = [lead("oKeep", "ckeep", "open", "u-rm1"), lead("oOther", "cother", "open", "u-rm2"), lead("oSold", "csold", "won", "u-rm1"), ...(opps.some(o => o.id === "oX") ? [lead("oX", "csold", "open", "u-rm1")] : [])];
  const me = users.find(u => u.id === who);
  return J({ me, users, owners: {}, loc: LOC, parts: 1, quotes, pipelines: [{ id: PL, name: "Wylth Sales Pipeline - TEST", stages: [] }], leads: me.role === "admin" ? all : all.filter(l => l.rm === me.id) });
};
const kvm = new Map([["snap:v1:3", JSON.stringify({ oX: ["oX"], oSold: ["oSold"] })]]);
const env = { GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t", PANEL_KV: { async get(k, t) { const v = kvm.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kvm.set(k, v); } } };
const H = new Headers({ "x-panel-session": "tok" });
async function call(who, path, body) {
  const r = await contactFixRoute(env, new URL("https://x" + path), body ? "POST" : "GET", H, body ? Buffer.from(JSON.stringify(body)) : null, snapFor(who), fakeGhl);
  return { status: r.status, j: JSON.parse(r.body.toString("utf8")) };
}
const puts = () => calls.filter(c => c.startsWith("PUT"));

// ---- 1. find ----
reset();
let r = await call("u-rm1", "/api/contactfix/find?q=" + encodeURIComponent("93000 00001"));
let row = r.j.rows && r.j.rows[0];
ok(r.status === 200 && r.j.rows.length === 1 && row.cid === "cfree" && row.free && row.name === "Sample Family" && row.arn === "11111" && row.phone === "+919300000001" && row.hasPhone, "a phone held by a lead-less contact is found, with its company name, ARN and full number", JSON.stringify(r.j).slice(0, 200));
r = await call("u-rm1", "/api/contactfix/find?q=9300000003");
row = r.j.rows[0];
ok(row && row.masked && !row.free && row.phone.includes("\u2022") && row.leads[0].rmName === "RM Two" && !row.leads[0].mine, "another RM's lead: shown as held by that RM, number masked for an RM");
r = await call("u-admin", "/api/contactfix/find?q=9300000003");
ok(r.j.rows[0].phone === "+919300000003" && !r.j.rows[0].masked && r.j.admin, "the admin sees the number");
r = await call("u-rm1", "/api/contactfix/find?q=family@example.invalid");
ok(r.j.rows[0] && r.j.rows[0].cid === "cfree" && r.j.rows[0].hasEmail, "found by email");
ok((await contactFixRoute(env, new URL("https://x/api/contactfix/find?q=x"), "GET", new Headers(), null, async () => J({}, 401), fakeGhl)).status === 401, "no session: 401");

// ---- 2. move a number ----
reset();
r = await call("u-rm1", "/api/contactfix/move", { from: "cfree", to: "oKeep", phone: "+919300000001" });
ok(r.status === 200 && r.j.phone === "+919300000001", "number moved onto the RM's lead", JSON.stringify(r.j));
ok(contacts.cfree.phone === null && contacts.ckeep.phone === "+919300000001", "it comes off the other contact first, then goes on the lead's contact");
ok(puts()[0].includes("/contacts/cfree") && puts()[1].includes("/contacts/ckeep"), "order: source cleared before the target is saved (GHL keeps numbers unique)");
ok(calls.filter(c => c.includes("/notes")).length === 2, "a note on both contacts");
reset(); contacts.ckeep.phone = "+919300000099";
r = await call("u-rm1", "/api/contactfix/move", { from: "cfree", to: "oKeep", phone: "9300000001" });
ok(r.status === 200 && contacts.ckeep.phone === "+919300000099" && contacts.ckeep.additionalPhones.some(x => x.phone === "+919300000001"), "a lead that already has a number keeps it and gets this one as a second number");
reset();
r = await call("u-rm1", "/api/contactfix/move", { from: "cother", to: "oKeep", phone: "+919300000003" });
ok(r.status === 403 && /RM Two/.test(r.j.error) && !puts().length, "a number on another RM's lead cannot be taken by an RM; nothing changes", r.j.error);
reset();
r = await call("u-rm1", "/api/contactfix/move", { from: "cfree", to: "oOther", phone: "+919300000001" });
ok(r.status === 403 && !puts().length, "cannot move onto a lead outside your lists");
reset(); failPut = "ckeep";
r = await call("u-rm1", "/api/contactfix/move", { from: "cfree", to: "oKeep", phone: "+919300000001" });
ok(r.status === 502 && contacts.cfree.phone === "+919300000001", "if GHL refuses the target, the number is put back on the source", r.j.error);
reset();
r = await call("u-rm1", "/api/contactfix/move", { from: "cfree", to: "oKeep", phone: "+919300000077" });
ok(r.status === 409 && !puts().length, "a number that is not on the source contact is refused");
reset();
r = await call("u-rm1", "/api/contactfix/move", { from: "cfree", to: "oKeep", email: "family@example.invalid" });
ok(r.status === 200 && contacts.cfree.email === null && contacts.ckeep.email === "kept@example.invalid" && contacts.ckeep.additionalEmails.some(x => x.email === "family@example.invalid"), "an email moves the same way");

// ---- merge a lead-less contact ----
reset();
r = await call("u-rm1", "/api/contactfix/merge", { from: "cfree", to: "oKeep" });
ok(r.status === 409 && /Different ARNs/.test(r.j.error) && !puts().length, "different ARNs: merge needs confirming", r.j.error);
r = await call("u-rm1", "/api/contactfix/merge", { from: "cfree", to: "oKeep", force: true });
ok(r.status === 200 && contacts.ckeep.phone === "+919300000001" && contacts.ckeep.additionalEmails.some(x => x.email === "family@example.invalid"), "merge moves the phones and emails", JSON.stringify(r.j));
ok(contacts.cfree.phone === null && contacts.cfree.email === null && contacts.cfree.tags.includes("merged-duplicate"), "the old contact is kept, emptied and tagged merged-duplicate");
ok(contacts.ckeep.postalCode === "490001" && contacts.ckeep.city === "Durg" && !JSON.stringify(puts()[1]).includes("11111"), "blank PIN filled; the kept client's city and ARN are not overwritten");
reset();
r = await call("u-rm1", "/api/contactfix/merge", { from: "cother", to: "oKeep", force: true });
ok(r.status === 403 && !puts().length, "a contact that is another RM's lead cannot be merged by an RM");
r = await call("u-admin", "/api/contactfix/merge", { from: "cother", to: "oKeep", force: true });
ok(r.status === 409 && /Merge clients/.test(r.j.error), "two leads go through the panel's own Merge clients");

// ---- 3. remove a cross-sell ----
reset(); quotes = {};
const leadsNow = [{ id: "oSold", cid: "csold", gs: "won" }, { id: "oX", cid: "csold", gs: "open" }, { id: "oKeep", cid: "ckeep", gs: "open" }];
ok(isCrossSell(leadsNow[1], leadsNow) && !isCrossSell(leadsNow[2], leadsNow) && !isCrossSell(leadsNow[0], leadsNow), "a cross-sell = an open lead on a contact that has a sold lead");
quotes = { oX: [{ no: "WYL/PI/1", rev: 1, events: [{ type: "created" }, { type: "email" }] }] };
r = await call("u-rm1", "/api/contactfix/removexsell", { id: "oX" });
ok(r.status === 409 && /quotation/.test(r.j.error) && opps.some(o => o.id === "oX"), "a cross-sell with a sent quotation is not removed");
quotes = { oX: [{ no: "WYL/PI/1", rev: 1, events: [{ type: "created" }, { type: "email" }], cancelled: { at: "x" } }] };
r = await call("u-rm2", "/api/contactfix/removexsell", { id: "oX" });
ok(r.status === 403 && opps.some(o => o.id === "oX"), "another RM cannot remove it");
r = await call("u-rm1", "/api/contactfix/removexsell", { id: "oKeep" });
ok(r.status === 409 && /not a cross-sell/.test(r.j.error), "a normal lead is not removed here");
r = await call("u-rm1", "/api/contactfix/removexsell", { id: "oSold" });
ok(r.status === 409, "a sold record is never removed");
r = await call("u-rm1", "/api/contactfix/removexsell", { id: "oX", reason: "added by mistake" });
ok(r.status === 200 && !opps.some(o => o.id === "oX") && opps.some(o => o.id === "oSold"), "the RM removes the cross-sell; the sold record stays", JSON.stringify(r.j));
ok(!("oX" in JSON.parse(kvm.get("snap:v1:3"))) && "oSold" in JSON.parse(kvm.get("snap:v1:3")), "it leaves the panel snapshot at once");
ok(calls.some(c => c.includes("/contacts/csold/notes")), "a note on the contact");

// ---- page script and wiring ----
ok((() => { try { new vm.Script(CLIENT_JS); return true; } catch (e) { console.log(e.message); return false; } })(), "page script compiles");
const core = fs.readFileSync(new URL("../src/core.js", import.meta.url), "utf8");
ok(core.includes('<script src="/contactfix.js"></script>') && core.includes("contactFixRoute"), "core.js serves the script and loads it on the panel page");
const js = await contactFixRoute(env, new URL("https://x/contactfix.js"), "GET", new Headers(), null, snapFor("u-rm1"), fakeGhl);
ok(js.status === 200 && /javascript/.test(js.headers["content-type"]), "script served without a session");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
