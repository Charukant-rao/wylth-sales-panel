// Bulk unmapping (back to the lead pool) and bulk remapping (to another RM) from the Bulk mapping tab.
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const opp = (id, rm) => ({ id, name: "Client " + id, pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c" + id, assignedTo: rm, locationId: LOC, contact: { id: "c" + id, name: "Client " + id } });
const opps = { opp1abcdefgh: opp("opp1abcdefgh", "u-rm1"), opp2abcdefgh: opp("opp2abcdefgh", "u-rm1"), opp3abcdefgh: opp("opp3abcdefgh", "u-rm2"), opp4abcdefgh: opp("opp4abcdefgh", "") };
const puts = [];
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase(), p = u.pathname;
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "rm1@example.com", roles: { role: "user" } }, { id: "u-rm2", name: "RM Two", email: "rm2@example.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: Object.values(opps), meta: {} });
  if (/^\/opportunities\/[^/]+$/.test(p) && m === "PUT") { const id = p.split("/")[2]; puts.push({ id, body }); if (body && "assignedTo" in body) opps[id].assignedTo = body.assignedTo; return json({ opportunity: opps[id] }); }
  if (/^\/opportunities\/[^/]+$/.test(p)) { const o = opps[p.split("/")[2]]; return o ? json({ opportunity: o }) : json({ message: "nf" }, 404); }
  return json({});
};
const kv = new Map();
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
kv.set("cfg", JSON.stringify({ users: { "admin@example.com": { role: "admin" } } }));
const tokA = await panelSession(env, { app: "sales", sub: "u-admin", email: "admin@example.com", name: "Admin" });
const tokR = await panelSession(env, { app: "sales", sub: "u-rm1", email: "rm1@example.com", name: "RM One" });
const act = async (tok, b) => { const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify(b) }), env, { waitUntil() {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };

let r = await act(tokR, { action: "unassignmany", ids: ["opp1abcdefgh"] });
ok(r.status === 403, "only an admin can unmap in bulk", r.status + "");
r = await act(tokA, { action: "unassignmany", from: "u-rm1", ids: ["opp1abcdefgh", "opp3abcdefgh", "opp4abcdefgh"], why: "Bulk unmapping from RM One" });
ok(r.status === 200 && r.body.done.join() === "opp1abcdefgh" && r.body.skipped.length === 2, "only the chosen RM's clients are unmapped; others and pool leads are skipped", JSON.stringify(r.body));
ok(opps.opp1abcdefgh.assignedTo === "" && opps.opp3abcdefgh.assignedTo === "u-rm2", "the lead goes back to the pool in GHL");
ok(puts.some(x => x.id === "opp1abcdefgh" && JSON.stringify(x.body).includes("returned to the lead pool")), "a remark says who it was unmapped from");
ok(JSON.parse(kv.get("notif:u-rm1") || "[]").some(n => /back to the lead pool/.test(n.text)), "the RM gets one panel notice");
r = await act(tokA, { action: "assignmany", rm: "u-rm1", ids: ["opp3abcdefgh"], why: "Bulk remapping from RM Two" });
ok(r.status === 200 && r.body.done.join() === "opp3abcdefgh" && opps.opp3abcdefgh.assignedTo === "u-rm1", "remapping moves an RM's client to another RM", JSON.stringify(r.body));
ok(JSON.parse(kv.get("notif:u-rm2") || "[]").some(n => /moved from your list to RM One/.test(n.text)), "the old RM is told the client moved");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
