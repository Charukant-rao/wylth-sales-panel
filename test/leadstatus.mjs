// Lead status: one control for the panel status and the GHL stage, kept in step.
import vm from "node:vm";
import { OPTIONS, stageForStatus, statusForStage, selectedOption, CLIENT_JS } from "../src/leadstatus.js";
import { makeEnv, handle } from "../src/core.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

// mapping
ok(stageForStatus("follow", "New lead") === "Contacted", "Follow-up on a New lead moves the stage to Contacted");
ok(stageForStatus("follow", "Not answered \u2013 retry") === "", "Follow-up keeps a stage that already fits (Not answered)");
ok(stageForStatus("quote", "Contacted") === "Quotation shared" && stageForStatus("demo", "New lead") === "Demo done" && stageForStatus("final", "Contacted") === "Payment options shared", "status to stage: quotation, demo done, final stage");
ok(stageForStatus("hot", "Callback scheduled") === "" && stageForStatus("hot", "New lead") === "Qualified", "Hot follow-up: keeps Callback, else Qualified");
ok(statusForStage("Quotation shared", "follow") === "quote" && statusForStage("Demo done", "booked") === "demo" && statusForStage("Demo booked", "follow") === "booked", "stage to status: moving the stage sets the status");
ok(statusForStage("Not answered - retry", "cold") === "", "a stage that fits the status leaves it alone (dash spelling does not matter)");
ok(statusForStage("Won", "quote") === "" && statusForStage("Suppressed \u2013 invalid / do not contact", "follow") === "", "Won and Suppressed have their own flows");
ok(statusForStage("New lead", "follow") === "fresh", "moving back to New lead makes it a fresh prospect");
ok(OPTIONS[selectedOption("follow", "Callback scheduled")][2] === "Follow-up \u00B7 Callback scheduled" && OPTIONS[selectedOption("follow", "New lead")][2] === "Follow-up \u00B7 Contacted", "the dropdown shows the matching option, or the status's first one");
ok(OPTIONS.every(o => stageForStatus(o[0], o[1]) === ""), "every option's stage fits its own status (no option fights the sync)");

// page wiring: the lead page has one Lead status field, no separate Stage, no "Call status" left
const kv = { async get() { return null; }, async getWithMetadata() { return { value: null, metadata: null }; }, async put() {}, async delete() {} };
const html = (await handle(makeEnv(kv), "GET", "https://example.azurewebsites.net/", new Headers(), null)).body.toString("utf8");
ok(html.includes('<script src="/leadstatus.js"></script>'), "panel loads /leadstatus.js");
ok(html.includes('kv("Lead status",statusSelect(l))') && !html.includes('kv("Stage",stageSel)'), "lead page: one Lead status field, the separate Stage dropdown is gone");
ok(!html.includes("Call status"), "no \"Call status\" label left");
const js = await handle(makeEnv(kv), "GET", "https://example.azurewebsites.net/leadstatus.js", new Headers(), null);
ok(js.status === 200, "/leadstatus.js served");

// run it with a fake panel
const calls = [], listeners = {};
const ctx = { document: { addEventListener: (t, f) => (listeners[t] || (listeners[t] = [])).push(f), getElementById: () => null }, setTimeout, console, JSON, Object, String, Array, Promise, Error, confirm: () => true };
ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(`var S = { leadPage: "" }; var SL = { follow: "Follow-up", quote: "Quotation sent" };
  var PIPES = [{ id: "p", stages: [{ id: "s-new", name: "New lead" }, { id: "s-con", name: "Contacted" }, { id: "s-na", name: "Not answered \\u2013 retry" }, { id: "s-q", name: "Quotation shared" }, { id: "s-dd", name: "Demo done" }] }];
  var leads = [{ id: "L1", name: "Client", status: "follow", st: "s-new", pl: "p" }];
  function pipeById() { return PIPES[0]; } function stageName(id) { const s = PIPES[0].stages.find(x => x.id === id); return s ? s.name : ""; }
  function can() { return true; } function ruleOf() { return {}; } function plusDays() { return "2026-12-30"; } function render() {} function drawLead() {} function toast(m) { __t(m); } function addLocalNote() {}
  function statusSelect(l) { return "old"; } async function api(p, b) { __c(b); return { remark: "" }; } async function act(b) { return api("/api/action", b); }`, ctx);
let toasts = []; ctx.__c = b => calls.push(b); ctx.__t = m => toasts.push(m);
new vm.Script(CLIENT_JS).runInContext(ctx);
const sel = vm.runInContext("statusSelect(leads[0])", ctx);
ok(/data-ls="1"/.test(sel) && /Follow-up \u00B7 Not answered, retry/.test(sel) && /<option value="follow\|Contacted" selected>/.test(sel) && /value="__ni"/.test(sel), "one dropdown with status + stage options; a Follow-up on New lead shows Follow-up · Contacted");
// pick "Follow-up · Not answered, retry": status is the same, so only the stage moves
const fire = async v => { const t = { classList: { contains: c => c === "st" }, dataset: { ls: "1", id: "L1" }, value: v, disabled: false }; for (const f of listeners.change) f({ target: t, stopPropagation() {} }); await new Promise(r => setTimeout(r, 20)); };
await fire("follow|Not answered \u2013 retry");
ok(calls.length === 1 && calls[0].action === "move" && calls[0].stage === "s-na" && vm.runInContext("leads[0].st", ctx) === "s-na", "same status, new stage: only the stage moves in GHL");
calls.length = 0; await fire("quote|Quotation shared");
ok(calls[0].action === "status" && calls[0].status === "quote" && calls[1].action === "move" && calls[1].stage === "s-q", "Quotation sent: status saved and the stage moved to Quotation shared");
ok(toasts.some(m => /Lead status saved: Quotation sent/.test(m)), "toast names the new lead status");
// a stage move made elsewhere in the panel sets the status
calls.length = 0; await vm.runInContext('act({ action: "move", id: "L1", stage: "s-dd" }).then(() => { leads[0].st = "s-dd"; })', ctx); await new Promise(r => setTimeout(r, 20));
ok(calls.some(c => c.action === "status" && c.status === "demo"), "moving the stage to Demo done sets the status to Demo done");
calls.length = 0; vm.runInContext('leads[0].status = "follow"; leads[0].st = "s-new";', ctx);
await vm.runInContext('act({ action: "status", id: "L1", status: "follow" })', ctx); await new Promise(r => setTimeout(r, 20));
ok(calls.some(c => c.action === "move" && c.stage === "s-con"), "a status change made elsewhere moves the stage to match");

console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
