// Fresh leads: a lead assigned while the panel is open shows up without a reload; "Assigned to you, not worked yet".
import vm from "node:vm";
import { notWorked, SYSTEM_REMARK, CLIENT_JS } from "../src/freshleads.js";
import { makeEnv, handle } from "../src/core.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

const now = Date.parse("2026-12-28T06:00:00Z");
ok(notWorked({ gs: "open", remark: "", cat: "2026-12-26" }, now), "new lead with no remark: not worked yet");
ok(notWorked({ gs: "open", remark: "28 Dec 2026 \u00B7 Admin Two: Reassigned to Team Lead One.", cat: "2026-12-26" }, now), "only a system remark (reassigned): not worked yet");
ok(!notWorked({ gs: "open", remark: "28 Dec 2026 \u00B7 Team Lead One: Follow-up set for 30 Dec 2026. web lead, discussed", cat: "2026-12-26" }, now), "once the RM writes a remark it leaves the box");
ok(!notWorked({ gs: "open", remark: "", cat: "2026-11-01" }, now), "older than 7 days: not in the box (no flood of old mapped leads)");
ok(!notWorked({ gs: "won", sold: { date: "x" }, remark: "", cat: "2026-12-27" }, now), "sold: not in the box");
ok(SYSTEM_REMARK.test("Mapped by city (Pune) from the MFD list by A. Mapped to B.") && SYSTEM_REMARK.test("1 Dec 2026 \u00B7 A: Claimed by ARN 1 from the MFD list by A."), "system lines recognised");

// page wiring
const kv = { async get() { return null; }, async getWithMetadata() { return { value: null, metadata: null }; }, async put() {}, async delete() {} };
const pg = await handle(makeEnv(kv), "GET", "https://example.azurewebsites.net/", new Headers(), null);
ok(pg.body.toString("utf8").includes('<script src="/freshleads.js"></script>'), "panel loads /freshleads.js");
const js = await handle(makeEnv(kv), "GET", "https://example.azurewebsites.net/freshleads.js", new Headers(), null);
ok(js.status === 200 && /javascript/.test(js.headers["content-type"]), "/freshleads.js served");

// run it with a fake panel: a lead is reassigned to the viewer while the page is open
const els = {}, listeners = {};
const mk = id => ({ id, style: {}, dataset: {}, set innerHTML(v) { this._h = v; }, get innerHTML() { return this._h || ""; }, append() {}, remove() { delete els[id]; } });
const doc = { readyState: "complete", visibilityState: "visible", activeElement: null, addEventListener: (t, f) => (listeners[t] || (listeners[t] = [])).push(f),
  getElementById: id => els[id] || null, querySelector: () => null, createElement: () => { const e = mk(""); return new Proxy(e, { set(o, k, v) { o[k] = v; if (k === "id") els[v] = o; return true; } }); },
  body: { append() {} } };
let renders = 0, calls = [];
const ctx = { document: doc, localStorage: { getItem: () => null, setItem() {} }, setInterval() {}, setTimeout, MutationObserver: class { observe() {} }, console, JSON, Date, Map, Set, Object, String, Array, Math, Number, RegExp, Promise, Error };
ctx.window = ctx;
vm.createContext(ctx);
vm.runInContext(`var S = { tab: "follow", leadPage: "" }; var leads = [{ id: "a", rm: "deb", gs: "open", name: "Old one", remark: "x" }];
  function me() { return { id: "deb", role: "lead" }; } function render() { __r(); } function openLead() {} var SOLDCID = 1;
  async function api(p) { __c(p); return { fresh: true, gone: [], leads: [{ id: "yk", rm: "deb", gs: "open", name: "New client", remark: "28 Dec 2026 \\u00B7 Admin Two: Reassigned to Team Lead One.", cat: "2026-12-26" }] }; }`, ctx);
ctx.__r = () => renders++; ctx.__c = p => calls.push(p);
new vm.Script(CLIENT_JS).runInContext(ctx);
await ctx.window.FL_TICK(true);
ok(calls[0] && /^\/api\/snap\?delta=1&since=\d+$/.test(calls[0]), "asks the panel only for what changed");
ok(vm.runInContext("leads.some(l => l.id === 'yk')", ctx), "the reassigned lead is added to the open panel's list");
ok(renders === 1, "the list is redrawn");
ok(vm.runInContext("SOLDCID", ctx) === null, "the panel's cached sold-client set is reset");
ok(els["fl-note"] && /New lead assigned to you: New client/.test(els["fl-note"].innerHTML) && /data-flopen="yk"/.test(els["fl-note"].innerHTML), "notice: New lead assigned to you, with Open it");

console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
