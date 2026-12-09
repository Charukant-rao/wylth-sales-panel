// The 5-minute sync notices leads that get a new RM (round robin, GHL, pool) and tells that RM once, in the panel and by email.
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const LOC = "loc1", PL = "pl-sales";
const now = () => new Date().toISOString();
const opps = [
  { id: "s1aaaaaaaaaa", name: "Lead A", pipelineId: PL, pipelineStageId: "st1", status: "open", contactId: "ca", assignedTo: "u-rm1", locationId: LOC, createdAt: now(), updatedAt: now(), contact: { id: "ca", name: "Lead A", phone: "+919800000101" } },
  { id: "s2bbbbbbbbbb", name: "Lead B", pipelineId: PL, pipelineStageId: "st1", status: "open", contactId: "cb", assignedTo: "", locationId: LOC, createdAt: now(), updatedAt: now(), contact: { id: "cb", name: "Lead B", phone: "+919800000102" } }];
const mails = [];
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase(), p = u.pathname;
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "ops@wylth.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "rm1@wylth.com", roles: { role: "user" } }, { id: "u-rm2", name: "RM Two", email: "rm2@wylth.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "st1", name: "New lead", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: opps, meta: { total: opps.length } });
  if (p === "/contacts/upsert") return json({ contact: { id: "c-int-" + (body.email || "") } });
  if (p === "/conversations/messages" && m === "POST") { mails.push(body); return json({ messageId: "m" + mails.length }); }
  return json({});
};
const kv = new Map([["cfg", JSON.stringify({ users: { "ops@wylth.com": { role: "admin" } } })]]);
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };
const tick = () => worker.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil() {} });
await tick(); await tick(); // first run builds the snapshot, second runs the normal 5-minute sync
const rows = () => [...kv.entries()].filter(([k]) => /^snap:v1:\d+$/.test(k)).flatMap(([, v]) => Object.values(JSON.parse(v)));
ok(rows().length === 2, "the snapshot is built and the normal sync runs without errors", rows().length + " rows");
const n0 = JSON.parse(kv.get("notif:u-rm2") || "[]").length, m0 = mails.length;
// Lead B is assigned to RM Two outside the panel (e.g. the round-robin task), Lead A gets a new remark only
opps[1].assignedTo = "u-rm2"; opps[1].updatedAt = new Date(Date.now() + 1000).toISOString(); opps[0].updatedAt = new Date(Date.now() + 1000).toISOString();
await tick();
const n2 = JSON.parse(kv.get("notif:u-rm2") || "[]"), mm = mails.slice(m0).filter(x => /new lead assigned/i.test(x.subject || ""));
ok(rows().find(r => r[0] === "s2bbbbbbbbbb")[6] === "u-rm2", "the sync picks up the new RM", JSON.stringify(rows().find(r => r[0] === "s2bbbbbbbbbb")).slice(0, 80));
ok(n2.length === n0 + 1 && /^New lead assigned to you: Lead B/.test(n2[0].text), "RM Two gets a panel notice about Lead B", JSON.stringify(n2[0] || {}));
ok(mm.length === 1 && mm[0].emailFrom === "rm2@wylth.com" && /Lead B/.test(mm[0].html), "and one email about it", mm.length + " emails");
ok(!JSON.parse(kv.get("notif:u-rm1") || "[]").some(n => /New lead/.test(n.text)), "RM One is not told anything: their lead only changed, it was not newly assigned");
opps[1].updatedAt = new Date(Date.now() + 2000).toISOString(); const m3 = mails.length;
await tick();
ok(mails.length === m3 && JSON.parse(kv.get("notif:u-rm2") || "[]").length === n0 + 1, "a later edit of the same lead does not notify again");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
