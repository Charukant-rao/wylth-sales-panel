// The leads list carries each lead's city from the MFD list (by ARN) when GHL's opportunity search returns none.
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const opps = [
  { id: "o1", name: "ARN-118799", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c1", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c1", name: "Mysore Partner", phone: "+919800000001" } },
  { id: "o2", name: "Some Firm · ARN-3899", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c2", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c2", name: "Second Partner" } },
  { id: "o3", name: "Web Lead", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c3", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c3", name: "No Arn Lead" } },
  { id: "o4", name: "ARN-118899", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c4", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c4", name: "Has City", city: "Bengaluru" } }];
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), p = u.pathname;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "rm1@example.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: opps.filter(o => !u.searchParams.get("assignedTo") || o.assignedTo === u.searchParams.get("assignedTo")), meta: {} });
  return json({});
};
// ARNs 118799, 118899 and 3899 all live in MFD bucket "99" (last two digits)
const kv = new Map([["mfd:99", JSON.stringify({
  "118799": { name: "Mysore Partner", city: "MYSORE", state: "KARNATAKA", pin: "570004" },
  "118899": { name: "Has City", city: "Mysore" },
  "3899": { name: "Second Partner", city: "Hubballi", state: "KARNATAKA" } })]]);
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tok = await panelSession(env, { app: "sales", sub: "u-rm1", email: "rm1@example.com", name: "RM One" });
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };
const r = await worker.fetch(new Request("https://p/api/live?pi=0", { headers: { "X-Panel-Session": tok } }), env, { waitUntil() {} });
const j = await r.json().catch(() => ({})), by = Object.fromEntries((j.leads || []).map(l => [l.id, l]));
ok(r.status === 200 && by.o1 && by.o1.city === "MYSORE" && by.o1.stateName === "KARNATAKA" && by.o1.pin === "570004", "a lead mapped from the MFD list gets its city, state and pin by ARN", r.status + " " + JSON.stringify(by.o1 || j).slice(0, 160));
ok(by.o2 && by.o2.city === "Hubballi", "the ARN is found inside a longer lead name too", JSON.stringify(by.o2 || {}).slice(0, 120));
ok(by.o3 && by.o3.city === "", "a lead without an ARN is left as it is", JSON.stringify(by.o3 || {}).slice(0, 120));
ok(by.o4 && by.o4.city === "Bengaluru", "a city already on the contact is never overwritten", JSON.stringify(by.o4 || {}).slice(0, 120));
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
