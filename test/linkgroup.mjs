// Linked ARNs: group store, link / unlink / make main, phones and emails, and the page (lists fold linked leads, lead page card).
import vm from "node:vm";
import { emptyStore, addMembers, removeMember, swapMain, mainOf, membersOf, aliasesOf, moveAliases, cleanPhones, cleanEmails, arnNo,
  linkLeads, unlinkLead, makeMain, setContacts, viewGroup, restoreCombined, CLIENT_JS } from "../src/linkgroup.js";
import { makeEnv, handle } from "../src/core.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };
const throws = async (f, re, m) => { try { await f(); ok(false, m + " (did not throw)"); } catch (e) { ok(re.test(e.message), m + " (" + e.message + ")"); } };

// ---- store ----
let st = emptyStore();
addMembers(st, "ravi", ["asha"], "Admin One", "t");
ok(mainOf(st, "asha") === "ravi" && membersOf(st, "ravi").join() === "asha", "link Asha under Ravi");
addMembers(st, "ravi", ["x3"], "Admin One", "t");
ok(membersOf(st, "ravi").join() === "asha,x3", "a second ARN joins the same client");
let s2 = emptyStore(); addMembers(s2, "a", ["b", "c"], "", ""); addMembers(s2, "z", ["a"], "", "");
ok(!s2.g.a && membersOf(s2, "z").sort().join() === "a,b,c" && s2.of.b === "z", "linking a main with its own ARNs brings all of them under the new main");
await throws(() => addMembers(st, "x3", ["q"], "", ""), /linked under another/, "a linked lead cannot be a main itself");
await throws(() => addMembers(st, "other", ["asha"], "", ""), /already linked under another/, "an ARN cannot be in two clients");
swapMain(st, "asha");
ok(mainOf(st, "ravi") === "asha" && membersOf(st, "asha").sort().join() === "ravi,x3" && !st.g.ravi, "make Asha the main: Ravi and the third ARN move under her");
removeMember(st, "asha", "ravi");
ok(!st.of.ravi && membersOf(st, "asha").join() === "x3", "unlink Ravi: he is on his own again");
removeMember(st, "asha", "x3");
ok(!st.g.asha && !Object.keys(st.of).length, "unlinking the last ARN removes the group");
const al = { "33333": { lid: "ravi", by: "A" }, "1111": { lid: "zz" } };
ok(aliasesOf(al, "ravi").map(x => x.arn).join() === "33333", "ARN-only links read from the alias list");
ok(moveAliases(al, "ravi", "asha") === 1 && al["33333"].lid === "asha", "make main moves ARN-only links too");
ok(arnNo("family- Asha Mehta \u00B7 ARN-11111") === "11111" && arnNo("ARN-022222") === "22222", "ARN read from the lead title");

// ---- phones / emails ----
ok(cleanPhones("98765 43210, +91 9876543210; 09123456780").join() === "+919876543210,+919123456780", "phones: cleaned, de-duplicated, order kept");
await throws(() => cleanPhones(["12345"]), /don't look right/, "a short number is refused");
ok(cleanEmails(["A@B.co", "a@b.co", "c@d.in"]).join() === "a@b.co,c@d.in", "emails: lower case, de-duplicated");
await throws(() => cleanEmails(["nope"]), /don't look right/, "a bad email is refused");

// ---- server actions with a fake GHL and KV ----
function world() {
  const kv = new Map(), calls = [], notes = [];
  const env = { GHL_LOCATION_ID: "loc", PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); } } };
  const contacts = { cR: { id: "cR", phone: "+919000000001", email: "ravi@x.in", additionalPhones: [{ phone: "+919000000011" }] }, cK: { id: "cK", phone: "+919000000002", email: "asha@x.in" }, cO: { id: "cO", phone: "+919000000003" }, cX: { id: "cX", firstName: "Ravi", lastName: "Mehta", phone: "+919000000099", customFields: [{ id: "syixr2a9E3pAZNYrGraK", value: "22222" }] } };
  const ghl = async (method, path, { body, query } = {}) => {
    calls.push(method + " " + path + (body ? " " + JSON.stringify(body) : ""));
    const m = path.match(/^\/contacts\/([^/]+)(\/notes)?$/);
    if (m && m[2] && method === "POST") { notes.push([m[1], body.body]); return {}; }
    if (m && m[2]) return { notes: [{ body: "spoke about 3 ARNs\n\u2014 Team Lead One (Sales Panel)", dateAdded: "2026-12-24T10:00:00Z" },
      ...(m[1] === "cK" ? [{ body: "Merged with duplicate record Ravi Mehta \u00B7 ARN-22222 (+919000000099, Ravi Mehta \u00B7 ARN-22222).", dateAdded: "2026-12-01T10:00:00Z" }] : []),
      ...(m[1] === "cR" ? [{ body: "Merged with duplicate record Asha Mehta (+919000000002, Asha Mehta). Also +919000000001 (old).", dateAdded: "2026-12-01T10:00:00Z" }] : [])] };
    if (m && method === "GET") return { contact: Object.assign({ locationId: "loc" }, contacts[m[1]]) };
    if (m && method === "PUT") { if (JSON.stringify(body).includes("9000000003")) { const e = new Error("GHL: duplicate phone"); e.status = 400; throw e; } Object.assign(contacts[m[1]], body); return {}; }
    if (path === "/opportunities/search") return { opportunities: String(query && query.contactId) === "cK" ? [{ id: "asha", pipelineId: "p1", status: "open" }] : [] };
    if (path === "/contacts/search/duplicate") { const n = String(query && query.number); return { contact: n === "+919000000099" ? { id: "cX" } : n === "+919000000002" ? { id: "cK" } : n === "+919000000001" ? { id: "cR" } : null }; }
    if (path === "/opportunities/" && method === "POST") return { opportunity: { id: "newopp" } };
    if (path === "/opportunities/newopp" && method === "GET") return { opportunity: { id: "newopp", contactId: "cX", pipelineId: "p1", name: "ARN-22222", assignedTo: "deb", pipelineStageId: "s1", status: "open" } };
    if (path === "/opportunities/gone1" && method === "GET") { const e = new Error("GHL: Opportunity not found"); e.ghl = 404; throw e; }
    if (/^\/opportunities\//.test(path)) return {};
    return {};
  };
  const users = [{ id: "deb", name: "Team Lead One", role: "lead" }, { id: "rm1", name: "RM One", role: "rm", manager: "deb" }, { id: "rm2", name: "RM Two", role: "rm" }, { id: "adm", name: "Admin One", role: "admin" }];
  const leads = [{ id: "ravi", cid: "cR", name: "Ravi Mehta", arn: "Ravi Mehta \u00B7 ARN-22222", rm: "deb", gs: "open", st: "s1", pl: "p1", status: "quote" },
    { id: "asha", cid: "cK", name: "Asha Mehta", arn: "family- Asha Mehta \u00B7 ARN-11111", rm: "rm1", gs: "open", st: "s1" },
    { id: "other", cid: "cO", name: "Other RM client", arn: "ARN-55555", rm: "rm2", gs: "open", st: "s1" }];
  const ctxFor = uid => {
    const me = users.find(u => u.id === uid), team = me.role === "lead" ? new Set(["deb", "rm1"]) : null, admin = me.role === "admin";
    const rmOf = l => l.rm || "";
    const byId = new Map(leads.filter(l => admin || (team ? team.has(rmOf(l)) : rmOf(l) === me.id)).map(l => [l.id, l])); // the panel's snapshot is already scoped to the viewer
    return { me, admin, team, byId, pipes: new Set(["p1"]), stage: new Map([["s1", "Quotation sent"]]), rmOf, canEdit: l => admin || (team ? team.has(rmOf(l)) : rmOf(l) === me.id), userName: id => (users.find(u => u.id === id) || {}).name || "Not assigned", nameMap: new Map(users.map(u => [u.id, u.name])) };
  };
  return { env, ghl, calls, notes, ctxFor, contacts };
}
let w = world();
await throws(() => linkLeads(w.ghl, w.env, w.ctxFor("rm1"), { main: "asha", ids: ["ravi"] }), /not in your lists|with Team Lead/, "an RM cannot link another person's lead");
let r = await linkLeads(w.ghl, w.env, w.ctxFor("deb"), { main: "ravi", ids: ["asha"], arns: ["33333"], give: true });
ok(r.of.asha === "ravi" && r.aliases.join() === "33333", "team lead links Asha and ARN 33333 under Ravi");
ok(r.moved.join() === "asha" && w.calls.some(c => c.startsWith("PUT /opportunities/asha") && c.includes('"assignedTo":"deb"')), "Asha's lead is given to Ravi's RM");
ok(w.notes.some(n => n[0] === "cR" && /Asha Mehta \(ARN 11111\), ARN 33333/.test(n[1])) && w.notes.some(n => n[0] === "cK" && /Linked under Ravi Mehta \(ARN 22222\)/.test(n[1])), "notes on both contacts");
ok(!w.calls.some(c => c.startsWith("DELETE")), "nothing is deleted in GHL");
let v = await viewGroup(w.ghl, w.env, w.ctxFor("deb"), "asha");
ok(v.main === "ravi" && v.members.length === 2 && v.members[0].main && v.arnOnly[0].arn === "33333", "opening Asha shows the whole client with Ravi as main");
ok(v.members[0].phones.length === 2 && v.members[1].notes[0].by === "Team Lead One" && /3 ARNs/.test(v.members[1].notes[0].t), "every phone of the main, and the linked ARN's discussions with who wrote them");
await throws(() => viewGroup(w.ghl, w.env, w.ctxFor("rm2"), "ravi"), /not in your lists/, "someone who cannot see the client cannot open its linked ARNs");
r = await makeMain(w.ghl, w.env, w.ctxFor("deb"), { id: "asha" });
ok(r.main === "asha" && r.of.ravi === "asha", "make Asha the main client");
ok(JSON.parse(await w.env.PANEL_KV.get("arnalias"))["33333"].lid === "asha", "ARN 33333 follows the new main");
r = await unlinkLead(w.ghl, w.env, w.ctxFor("deb"), { main: "asha", id: "ravi" });
ok(!r.of.ravi, "unlink Ravi again");
await unlinkLead(w.ghl, w.env, w.ctxFor("deb"), { main: "asha", arn: "33333" });
ok(!JSON.parse(await w.env.PANEL_KV.get("arnalias"))["33333"], "unlink the ARN-only link");

w = world();
w.ctxFor0 = w.ctxFor; 
{ const c = w.ctxFor("deb"); c.byId.set("gone1", { id: "gone1", cid: "cZ", name: "Ravi Mehta", arn: "ARN-22222", rm: "deb", gs: "open" });
  await throws(() => linkLeads(w.ghl, w.env, c, { main: "ravi", ids: ["gone1"] }), /deleted in GHL/, "a lead deleted in GHL but still in the panel's list cannot be linked"); }

// an ARN whose lead was deleted by the old "combine" merge: its contact gets a lead again, linked to the main client
w = world();
r = await linkLeads(w.ghl, w.env, w.ctxFor("deb"), { main: "ravi", cids: ["cX"] });
const mk = w.calls.find(c => c.startsWith("POST /opportunities/ "));
ok(r.added[0].id === "newopp" && r.of.newopp === "ravi" && mk && mk.includes('"contactId":"cX"') && mk.includes('"name":"ARN-22222"') && mk.includes('"assignedTo":"deb"') && mk.includes('"pipelineStageId":"s1"'), "a lead-less contact gets a lead again (ARN name, main client's RM and stage) and is linked");
ok(w.notes.some(n => n[0] === "cX" && /Given a lead again and linked under Ravi Mehta/.test(n[1])), "note on the restored contact");
v = await viewGroup(w.ghl, w.env, w.ctxFor("deb"), "ravi");
ok(v.members.length === 2 && v.members[1].id === "newopp" && v.members[1].name === "ARN-22222", "the new lead shows in the group before the panel's next refresh");
await throws(() => linkLeads(w.ghl, w.env, w.ctxFor("deb"), { main: "ravi", cids: ["cK"] }), /already has a lead/, "a contact that already has a lead is picked from the leads list instead");
w = world();
const st0 = { g: { ravi: { m: ["gone1"] } }, of: { gone1: "ravi" } }; await w.env.PANEL_KV.put("lgrp:v1", JSON.stringify(st0));
v = await viewGroup(w.ghl, w.env, w.ctxFor("deb"), "ravi");
ok(v.members[1].gone === true, "a linked lead deleted in GHL is flagged so it can be removed from the list");
r = await unlinkLead(w.ghl, w.env, w.ctxFor("deb"), { main: "ravi", id: "gone1" });
ok(!r.of.gone1, "and removed");

// demerge an earlier "combine" merge: the second person's contact gets its own lead again (not linked)
w = world();
r = await restoreCombined(w.ghl, w.env, w.ctxFor("deb"), { main: "asha", phone: "+919000000099", name: "Ravi Mehta", arn: "22222" });
const mk2 = w.calls.find(c => c.startsWith("POST /opportunities/ "));
ok(r.added && r.added.id === "newopp" && mk2.includes('"contactId":"cX"') && mk2.includes('"name":"ARN-22222"') && mk2.includes('"source":"Demerged"'), "demerge of an old merge: the other person gets their own lead again");
ok(!JSON.parse((await w.env.PANEL_KV.get("lgrp:v1")) || '{"of":{}}').of.newopp, "and it is NOT linked: a real demerge");
ok(w.notes.some(n => n[0] === "cX" && /Demerged from Asha Mehta/.test(n[1])) && w.notes.some(n => n[0] === "cK" && /Demerged Ravi Mehta \(ARN 22222\)/.test(n[1])), "notes on both");
r = await restoreCombined(w.ghl, w.env, w.ctxFor("deb"), { main: "ravi", phone: "+919000000002", name: "Asha Mehta" });
ok(r.exists && r.exists.id === "asha", "if the person already has a lead again, it opens that one instead of making a copy");
let e1 = ""; try { await restoreCombined(w.ghl, w.env, w.ctxFor("deb"), { main: "ravi", phone: "+919000000001" }); } catch (e) { e1 = e.message; }
ok(/own contact/.test(e1), "a number now on the client's own contact: clear message");
e1 = ""; try { await restoreCombined(w.ghl, w.env, w.ctxFor("rm2"), { main: "asha", phone: "+919000000099" }); } catch (e) { e1 = e.message; }
ok(/not in your lists|Only/.test(e1), "someone without rights on the client cannot demerge");
e1 = ""; try { await restoreCombined(w.ghl, w.env, w.ctxFor("deb"), { main: "asha", phone: "+919000000003", name: "Someone else" }); } catch (e) { e1 = e.message; }
ok(/not in this client's earlier merge note/.test(e1) && !w.calls.some(c => c.includes("9000000003") && c.startsWith("GET /contacts/search/duplicate")), "a number that is not in the client's merge note cannot be demerged (no lead for any CRM contact)");
ok(/Demerge\\u2026|Demerge\u2026/.test(CLIENT_JS) && CLIENT_JS.includes("Combined earlier:") && !CLIENT_JS.includes('">Unlink</button>'), "page: Demerge in the lead menu, \"Combined earlier\" line, no \"Unlink\" label left");

w = world();
r = await setContacts(w.ghl, w.env, w.ctxFor("deb"), { id: "ravi", phones: ["9000000011", "9000000001", "9000000021"], emails: ["ravi@x.in", "ravi.m@y.com"] });
ok(r.phone === "+919000000011" && w.contacts.cR.additionalPhones.length === 2 && w.contacts.cR.additionalEmails[0].email === "ravi.m@y.com", "phones and emails saved: main first, the rest as extra phones and emails");
ok(w.notes.some(n => /Added \+919000000021, ravi\.m@y\.com/.test(n[1]) && /New main number \+919000000011/.test(n[1])), "a note says what changed");
await throws(() => setContacts(w.ghl, w.env, w.ctxFor("deb"), { id: "ravi", phones: ["9000000003"] }), /already on another contact/, "a number on another contact: clear message");
await throws(() => setContacts(w.ghl, w.env, w.ctxFor("rm2"), { id: "ravi", phones: ["9000000001"] }), /not in your lists|Only the client's RM/, "another RM cannot change them");

// ---- page ----
ok((() => { try { new vm.Script(CLIENT_JS); return true; } catch (e) { console.log(e.message); return false; } })(), "page script compiles");
const kvE = { async get() { return null; }, async getWithMetadata() { return { value: null, metadata: null }; }, async put() {}, async delete() {} };
const pg = await handle(makeEnv(kvE), "GET", "https://example.azurewebsites.net/", new Headers(), null), html = pg.body.toString("utf8");
ok(html.includes('<script src="/linkgroup.js"></script>'), "panel loads /linkgroup.js");
ok(html.includes("window.LG_HIDE.on?window.LG_HIDE:null") && html.includes("leads.filter(l=>!H(l))"), "the panel's lists ask which leads are folded");
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]); let compiled = true; for (const s of scripts) { try { new vm.Script(s); } catch (e) { compiled = false; console.log(e.message); } }
ok(compiled, "panel scripts still compile");
const js = await handle(makeEnv(kvE), "GET", "https://example.azurewebsites.net/linkgroup.js", new Headers(), null);
ok(js.status === 200 && /javascript/.test(js.headers["content-type"]), "/linkgroup.js served");

// run the page script with a fake panel
const listeners = {};
const doc = { readyState: "complete", addEventListener: (t, f) => (listeners[t] || (listeners[t] = [])).push(f), getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], createElement: () => ({ append() {}, set textContent(v) {} }), head: { append() {} }, body: {} };
const ctx = { document: doc, Headers, setTimeout, console, Promise, JSON, Date, Map, Set, Object, String, Number, Array, Math, RegExp, Error, requestAnimationFrame: f => f(),
  MutationObserver: class { observe() {} }, S: { q: "", leadPage: "" },
  leads: [{ id: "ravi", gs: "open", name: "Ravi Mehta" }, { id: "asha", gs: "open", name: "Asha Mehta" }, { id: "soldOne", gs: "won", sold: { date: "2026-11-01" }, name: "Sold ARN" }, { id: "orphan", gs: "open", name: "Main not visible" }, { id: "anup", gs: "won", sold: { date: "2026-09-01", upfront: 25370 }, prec: { paid: 25370, hist: [{ d: "2026-09-01", a: 25370 }] }, name: "Anup Kumar Gupta", arn: "ARN-59771" }, { id: "pooja", gs: "won", sold: { date: "2026-10-15", upfront: 0 }, prec: null, name: "POOJA GUPTA", arn: "Anup Kumar Gupta \u00B7 ARN-264830" }, { id: "paid2", gs: "won", sold: { date: "2026-10-15", upfront: 11800 }, name: "Paid separately" }] };
ctx.window = ctx;
ctx.fetch = async () => ({ ok: true, json: async () => ({ of: { asha: "ravi", soldOne: "ravi", orphan: "notmine", pooja: "anup", paid2: "anup" }, groups: { ravi: { m: ["asha", "soldOne"] }, notmine: { m: ["orphan"] }, anup: { m: ["pooja", "paid2"] } } }) });
vm.createContext(ctx); new vm.Script(CLIENT_JS).runInContext(ctx);
await ctx.window.fetch("/api/state", { headers: { "X-Panel-Session": "tok" } }); await new Promise(res => setTimeout(res, 20));
const H = ctx.window.LG_HIDE, byId = id => ctx.leads.find(l => l.id === id);
ok(H.on === true, "folding switched on once groups load");
ok(H(byId("asha")) && !H(byId("ravi")), "Asha is folded under Ravi; Ravi stays in the lists");
ok(!H(byId("soldOne")), "a sold linked ARN whose main client is not sold stays (it is the sale)");
ok(H(byId("pooja")) && !H(byId("anup")), "a sold linked ARN with no money of its own folds under its sold main client: one client in the Sold list and counts (Anup Kumar Gupta + Pooja Gupta)");
ok(!H(byId("paid2")), "a sold linked ARN with its own payment stays, so its money is still counted");
{ const f = ctx.window.LG_FOLDED("anup"); ok(f.length === 1 && f[0].id === "pooja", "the main client's row lists the folded ARN"); }
ok(!H(byId("orphan")), "a linked lead whose main client the viewer cannot see stays visible");
ctx.S.q = "asha"; ok(!H(byId("asha")) && !H(byId("pooja")), "searching in the top box still finds a linked ARN");

console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
