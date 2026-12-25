// 22 Dec 2026 changes: sales = amount received without GST, follow-up date + time, quarterly / yearly incentive
// targets on quarterly / yearly salary. All data here is made up.
// Run: node test/panel-dec22.mjs
import vm from "node:vm";
const repo = new URL("..", import.meta.url).href.replace(/\/$/, "");
const worker = (await import(repo + "/src/worker.js?" + Date.now())).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const { makeEnv, handle } = await import(repo + "/src/core.js");

const LOC = "loc1", PL = "pl-sales";
let tasks = [];
const opps = [{ id: "o-1", name: "ARN-111", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c-1", assignedTo: "u-rm1", locationId: LOC },
  { id: "o-2", name: "ARN-153821", pipelineId: PL, pipelineStageId: "s1", status: "won", monetaryValue: 97348, contactId: "c-1", assignedTo: "u-rm1", locationId: LOC }];
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase();
  const body = init.body ? JSON.parse(init.body) : null, p = u.pathname;
  if (p === "/users/") return json({ users: [
    { id: "u-admin", name: "Admin", email: "admin@example.com" },
    { id: "u-rm1", name: "RM One", email: "rm1@example.com" }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline \u2013 TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  if (/\/contacts\/[^/]+\/tasks$/.test(p)) { if (m === "POST") { tasks.push(body); return json({ task: { id: "t" + tasks.length, ...body } }); } return json({ tasks: [] }); }
  if (/\/contacts\/[^/]+\/notes$/.test(p)) return json(m === "GET" ? { notes: [] } : { note: { id: "n1" } });
  if (/^\/contacts\/[^/]+$/.test(p)) return json({ contact: { id: "c-1", name: "Sample Partner" } });
  if (/^\/opportunities\/[^/]+$/.test(p)) {
    const o = opps.find(x => x.id === p.split("/")[2]);
    return json({ opportunity: o ? { ...o, contact: { id: "c-1", name: "Sample Partner" } } : {} });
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

// follow-up with a time
let r = await act({ action: "followup", id: "o-1", date: "2026-12-23", time: "09:30", note: "Call before the market opens" });
ok(r.status === 200 && r.body.next === "2026-12-23" && r.body.time === "09:30", "follow-up saved with date and time", JSON.stringify(r.body).slice(0, 200));
ok(tasks.length === 1 && tasks[0].dueDate === "2026-12-23T04:00:00.000Z", "GHL task is due at 9:30 am IST", tasks[0] && tasks[0].dueDate);
ok(/at 9:30 am/.test(r.body.remark || ""), "the remark says the time", r.body.remark);
r = await act({ action: "futime" });
ok(r.status === 200 && r.body.map["o-1"] && r.body.map["o-1"].t === "09:30" && r.body.map["o-1"].d === "2026-12-23", "the panel can read the follow-up times", JSON.stringify(r.body));
r = await act({ action: "followup", id: "o-1", date: "2026-12-24", note: "" });
ok(r.status === 200 && !r.body.time && tasks[1].dueDate === "2026-12-24T04:30:00.000Z", "no time: task at the old 10 am default and the time is cleared", tasks[1] && tasks[1].dueDate);
r = await act({ action: "futime" });
ok(!r.body.map["o-1"], "cleared time is gone from the map");
r = await act({ action: "followup", id: "o-1", date: "2026-12-24", time: "25:99" });
ok(r.status === 200 && !r.body.time, "a bad time is ignored, not saved");

// payments: client sold earlier with no payment record; 50,000 at sale, balance now
const pay = async () => { for (const [k, v] of kv) if (/pay/i.test(k) && v && v.includes("o-2")) return JSON.parse(v)["o-2"]; return null; };
r = await act({ action: "payadd", id: "o-2", before: 50000, saleOn: "2026-10-15", amount: 0, on: "2026-12-22" });
ok(r.status === 200 && r.body.pay && r.body.pay.paid === 50000 && r.body.pay.hist.length === 1 && r.body.pay.hist[0].d === "2026-10-15", "first record: 50,000 received at the sale in October", JSON.stringify(r.body).slice(0, 300));
ok(r.body.pay && r.body.pay.sched.length === 1 && r.body.pay.sched[0].a === 47348, "the balance of 47,348 is due", JSON.stringify(r.body.pay && r.body.pay.sched));
r = await act({ action: "payadd", id: "o-2", amount: 47348, on: "2026-12-20", note: "Balance by NEFT" });
ok(r.status === 200 && r.body.pay.paid === 97348 && r.body.pay.hist.length === 2 && r.body.pay.hist[1].d === "2026-12-20" && !r.body.pay.sched.length, "balance received in December: paid in full, two dated payments", JSON.stringify(r.body).slice(0, 300));
ok(/Payment received: .*47,348/.test(r.body.remark || ""), "the payment is noted on the client", r.body.remark);
r = await act({ action: "payadd", id: "o-2", amount: 1000, on: "2026-12-21" });
ok(r.status === 400, "a payment above the total is refused", JSON.stringify(r.body));
r = await act({ action: "payadd", id: "o-2", amount: 0 });
ok(r.status === 400, "an empty payment is refused");

// mark as sold with two dated payments (Futuregraph case: 3 Sep 50,000 at sale, 5 Nov 20,000 balance)
r = await act({ action: "sold", id: "o-1", date: "2026-09-03", recvOn: "2026-09-03", upfront: 70000, renewal: 0, paid: 70000, hist: [{ d: "2026-11-05", a: 20000, note: "Balance" }, { d: "2026-09-03", a: 50000, note: "At sale" }], tds: 0, tdsPct: 0, sched: [] });
ok(r.status === 200 && r.body.pay && r.body.pay.hist.length === 2 && r.body.pay.hist[0].d === "2026-09-03" && r.body.pay.hist[1].d === "2026-11-05" && r.body.pay.paid === 70000, "sold with dated payments keeps both dates", JSON.stringify(r.body).slice(0, 300));
r = await act({ action: "sold", id: "o-1", date: "2026-09-03", upfront: 70000, paid: 70000, hist: [{ d: "2026-09-03", a: 50000 }], sched: [] });
ok(r.status === 400, "payments that don't add up to the amount received are refused", JSON.stringify(r.body).slice(0, 160));
r = await act({ action: "sold", id: "o-1", date: "2026-09-03", upfront: 70000, paid: 70000, hist: [{ d: "2099-01-01", a: 70000 }], sched: [] });
ok(r.status === 400, "a payment dated in the future is refused");
r = await act({ action: "payhist", id: "o-1", hist: [{ d: "2026-09-03", a: 50000, note: "At sale" }, { d: "2026-11-06", a: 20000, note: "Balance" }] });
ok(r.status === 200, "the client's own RM can correct a payment date", JSON.stringify(r.body).slice(0, 200));

// sale date = first payment date
r = await act({ action: "sold", id: "o-1", date: "2026-11-05", upfront: 70000, renewal: 0, paid: 70000, hist: [{ d: "2026-11-05", a: 20000 }, { d: "2026-09-03", a: 50000 }], tds: 0, tdsPct: 0, sched: [] });
ok(r.status === 200 && r.body.sold && r.body.sold.date === "2026-09-03", "the sale date is the first payment's date, not the date typed", JSON.stringify(r.body.sold));
r = await act({ action: "sold", id: "o-1", date: "2026-12-01", recvOn: "2026-10-10", upfront: 11800, renewal: 0, paid: 11800, tds: 0, tdsPct: 0, sched: [] });
ok(r.status === 200 && r.body.sold.date === "2026-10-10" && r.body.pay.hist[0].d === "2026-10-10", "one payment: the sale date is the day it was received", JSON.stringify(r.body.sold));
r = await act({ action: "soldamt", id: "o-1", amount: 23600 });
ok(r.status === 200 && /23,600/.test(r.body.remark || ""), "sale amount can be set from Reconcile", JSON.stringify(r.body).slice(0, 160));
r = await act({ action: "soldamt", id: "o-1", amount: 100 });
ok(r.status === 400, "a sale amount below what was received is refused");
r = await act({ action: "payhist", id: "o-1", hist: [{ d: "2026-08-01", a: 11800, note: "At sale" }] });
{ const cfg = JSON.parse(kv.get("cfg") || "{}"); ok(r.status === 200 && cfg.soldDates && cfg.soldDates["o-1"] === "2026-08-01", "an earlier payment moves the sale date to it", JSON.stringify(cfg.soldDates)); }

// 25 Dec: one Payments window sets the total deal value and the dated balance instalments (Retire Early case:
// 20,000 paid in October, balance still to come)
const fut = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
r = await act({ action: "payadd", id: "o-1", amount: 0, total: 30000, sched: [{ d: fut(20), a: 10000 }, { d: fut(50), a: 8200 }] });
ok(r.status === 200 && r.body.pay.total === 30000 && r.body.pay.paid === 11800 && r.body.pay.hist.length === 1 && r.body.pay.sched.length === 2 && r.body.pay.sched[1].a === 8200,
  "total deal value raised with two dated balance instalments, no new payment", JSON.stringify(r.body).slice(0, 300));
ok(/Total deal value changed from .*11,800 to .*30,000/.test(r.body.remark || ""), "the change is noted on the client", r.body.remark);
r = await act({ action: "payadd", id: "o-1", amount: 0, total: 30000, sched: [{ d: fut(20), a: 5000 }] });
ok(r.status === 400, "instalments that don't add up to the balance are refused", JSON.stringify(r.body).slice(0, 160));
r = await act({ action: "payadd", id: "o-1", amount: 0, total: 30000, sched: [{ d: "2026-01-01", a: 18200 }] });
ok(r.status === 400, "a balance instalment dated in the past is refused");
r = await act({ action: "payadd", id: "o-1", amount: 0, total: 5000 });
ok(r.status === 400, "a total below what was already received is refused");
r = await act({ action: "payadd", id: "o-1", amount: 10000, on: fut(0), total: 30000, sched: [{ d: fut(50), a: 8200 }] });
ok(r.status === 200 && r.body.pay.paid === 21800 && r.body.pay.hist.length === 2 && r.body.pay.sched.length === 1 && r.body.pay.sched[0].a === 8200, "first instalment received; the rest stays due", JSON.stringify(r.body.pay));

// 25 Dec: a save keeps the Client directory's onboarding date as the stored sale date, so Reconcile does not flag the
// client again; payments keep their own dates (made-up data)
{
  const stored = id => (JSON.parse(kv.get("cfg") || "{}").soldDates || {})[id];
  const dir = (arn, since) => kv.set("srmbase", JSON.stringify({ rows: [{ arn, since }] }));
  dir("153821", "2025-03-10");
  r = await act({ action: "payhist", id: "o-2", hist: [{ d: "2026-10-15", a: 50000 }, { d: "2026-12-20", a: 40000 }] });
  ok(r.status === 200 && stored("o-2") === "2025-03-10" && r.body.pay.hist[0].d === "2026-10-15", "correcting payments keeps the directory date", stored("o-2"));
  r = await act({ action: "solddate", id: "o-2", date: "2026-10-15" });
  r = await act({ action: "payadd", id: "o-2", amount: 1000, on: "2026-12-21" });
  ok(r.status === 200 && stored("o-2") === "2025-03-10" && r.body.pay.hist.some(h => h.d === "2026-12-21"), "adding a payment stores the directory date; the payment keeps its own", stored("o-2"));
  dir("111", "2025-04-05");
  r = await act({ action: "sold", id: "o-1", date: "2026-09-03", recvOn: "2026-09-04", upfront: 70000, paid: 70000, sched: [] });
  ok(r.status === 200 && r.body.sold.date === "2025-04-05" && stored("o-1") === "2025-04-05" && r.body.pay.hist[0].d === "2026-09-04", "Mark as sold stores the directory date; the payment keeps its own", JSON.stringify(r.body).slice(0, 300));
  {
    const adm = await panelSession(env, { app: "sales", sub: "u-admin", email: "admin@example.com", name: "Admin" });
    kv.set("cfg", JSON.stringify(Object.assign(JSON.parse(kv.get("cfg") || "{}"), { users: { "admin@example.com": { role: "admin" } } })));
    const q = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": adm }, body: JSON.stringify({ action: "soldimport", id: "o-1", date: "2026-09-03", total: 70000, pays: [{ d: "2026-09-04", a: 70000 }] }) }), env, { waitUntil() {} });
    const j = await q.json();
    ok(q.status === 200 && j.sold.date === "2025-04-05" && stored("o-1") === "2025-04-05" && j.pay.hist[0].d === "2026-09-04", "sheet import stores the directory date; the payment keeps its own", JSON.stringify(j).slice(0, 200));
  }
  for (const [arn, since, why] of [["999", "2025-04-05", "not in the directory"], ["111", "", "no onboarding date"], ["111", "2099-01-01", "future onboarding date"]]) {
    dir(arn, since);
    r = await act({ action: "payhist", id: "o-1", hist: [{ d: "2026-08-01", a: 70000 }] });
    ok(r.status === 200 && stored("o-1") === "2026-08-01", why + ": first payment date is stored", stored("o-1"));
  }
  kv.delete("srmbase");
}

// page scripts still compile, and carry the new rules
const pkv = { async get() { return null; }, async getWithMetadata() { return { value: null, metadata: null }; }, async put() {}, async delete() {} };
const page = await handle(makeEnv(pkv), "GET", "https://example.azurewebsites.net/", new Headers(), null);
const html = page.body.toString("utf8"), scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]);
let compiled = true; for (const s of scripts) { try { new vm.Script(s); } catch (e) { compiled = false; console.log(e.message); } }
ok(scripts.length > 0 && compiled, "page scripts compile (" + scripts.length + ")");
const fnSrc = html.match(/function soldRecv\(l\)\{[^]*?function soldNet\(l\)\{[^}]*\}/);
ok(!!fnSrc, "sales helper is in the page");
if (fnSrc) {
  const f = new Function(fnSrc[0] + ";return {soldRecv,soldNet}")();
  ok(f.soldNet({ sold: { upfront: 118000 }, prec: { paid: 94400 } }) === 80000, "received 94,400 incl. GST counts as 80,000 sales");
  ok(f.soldNet({ sold: { upfront: 118000 }, prec: null }) === 100000, "no payment record: the upfront amount, GST taken out");
  ok(f.soldRecv({ sold: { upfront: 118000 }, prec: { paid: 0 } }) === 0, "nothing received yet counts as 0");
}
ok(html.includes("sales>=INC.R.q*sal*3") && html.includes("qq=sales*3>=R.q*sal*3"), "quarterly bonus target is the multiple of the quarterly salary");
ok(html.includes("ysal=ctc/12*worked,mult=ysal?o.sales/ysal:0"), "annual target adds up the monthly targets for the months worked");
ok(html.includes('id="newNoteFuT"') && html.includes('id="lpNoteFuT"') && html.includes('id="fuTime"'), "time boxes in both remark boxes and the follow-up box");
ok(html.indexOf('id="newNoteFu"') < html.indexOf('<textarea id="newNote"'), "next follow-up sits above the remark box");
{
  const h = html.match(/function payParts\(l\)\{[^]*?function soldNetP\(l,pred\)\{[^}]*\}/);
  ok(!!h, "payment-date helper is in the page");
  if (h) {
    const f = new Function(h[0] + ";return {payParts,soldNetP}")();
    const mg = { sold: { date: "2026-10-15", upfront: 97348 }, prec: { paid: 97348, hist: [{ d: "2026-10-15", a: 50000 }, { d: "2026-12-20", a: 47348 }] } };
    ok(f.soldNetP(mg, d => d.slice(0, 7) === "2026-12") === 40125 && f.soldNetP(mg, d => d.slice(0, 7) === "2026-10") === 42373, "balance counts as December sales, first part as October");
    ok(f.soldNetP({ sold: { date: "2026-10-15", upfront: 11800 }, prec: null }, d => d.slice(0, 7) === "2026-10") === 10000, "no payment record: whole amount in the sale month");
  }
  ok(html.includes("function saleFromPay(l)") && html.includes("Fix it here") && html.includes("Where it comes from"), "Reconcile has where-it-comes-from and fix-it-here columns");
  ok(html.includes("data-pasave") && html.includes(">Cross-sell</button>"), "Sold list has Add payment and Cross-sell buttons");
  ok(html.includes('u.role==="lead"||u.alsoHead'), "the sales head can be picked as a client's RM");
  ok(html.includes("recon:viewRecon") && html.includes('"incentive","recon","calls"'), "Reconcile tab is under Performance");
  ok(html.includes('"Revenue this month (received, excl. GST)"'), "Today revenue card reads the Sold list, not the stale MIS");
  const lv = await (await import("node:fs/promises")).readFile(new URL("../src/leadviews.js", import.meta.url), "utf8");
  ok(lv.includes("#tabs,.tabs{flex-wrap:wrap!important") && lv.includes("z-index:auto!important"), "tabs wrap and header buttons stay under pop-ups");
}
{
  // 25 Dec: a sold client found in the Client directory takes its onboarding date as the sale date (made-up data)
  const h = html.match(/function saleFromPay\(l\)\{[^]*?\}(?=function payParts)/);
  const f = h && new Function("window", h[0] + ";return saleFromPay")({ CB_SINCE: l => l.arn === "ARN-999999" ? "2025-03-10" : "" });
  const a = { arn: "ARN-999999", sold: { date: "2025-01-02" }, prec: { hist: [{ d: "2025-01-02", a: 10000 }] } };
  const b = { arn: "", sold: { date: "2026-12-20" }, prec: { hist: [{ d: "2026-12-05", a: 5000 }] } };
  if (f) { f(a); f(b); }
  ok(!!f && a.sold.date === "2025-03-10" && a.sold.date0 === "2025-01-02" && a.sold.dsrc === "dir", "client in the Client directory: sale date = its onboarding date", JSON.stringify(a.sold));
  ok(!!f && b.sold.date === "2026-12-05", "client not in the directory keeps the first payment date", JSON.stringify(b.sold));
  ok(html.includes("Client directory (SRM file)"), "Reconcile explains a GHL date that differs from the Client directory");
}
{
  // #61 + #62 together: right after Mark as sold the Sold list applies the same sale date rule as on load
  ok(html.includes('l.prec=j.pay||null') && html.includes('l.sold=j.sold,saleFromPay(l)'), "Mark as sold applies the Client directory date straight away");
}
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
