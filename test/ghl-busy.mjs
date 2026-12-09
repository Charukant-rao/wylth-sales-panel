// When GHL says "too many requests" (429), the panel waits and retries instead of failing the mapping.
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
let busy = 4, created = 0, maxInFlight = 0, inFlight = 0;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase(), p = u.pathname;
  inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await new Promise(r => setTimeout(r, 5)); inFlight--;
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "rm1@wylth.com", roles: { role: "user" } }, { id: "u-rm2", name: "RM Two", email: "rm2@example.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: u.searchParams.get("contactId") === "c-9800000020" ? [{ id: "o-old", name: "Old lead", pipelineId: PL, status: "open", assignedTo: "u-rm2" }] : [], meta: {} });
  if (p === "/contacts/upsert") { if (busy > 0) { busy--; return json({ message: "Too many requests" }, 429); } return json({ new: body.phone !== "9800000020", contact: { id: "c-" + body.phone } }); }
  if (p === "/opportunities/" && m === "POST") { if (busy > 0) { busy--; return json({ message: "Too many requests" }, 429); } created++; return json({ opportunity: { id: "o" + created, ...body } }); }
  if (p === "/conversations/messages" && m === "POST") { mails.push(body); return json({ messageId: "m" + mails.length }); }
  return json({});
};
const mails = [];
const mfd = {}; for (let i = 0; i < 12; i++) mfd[String(1000 + i * 100 + 55)] = { name: "Partner " + i, city: "INDORE", phone: "98000000" + String(10 + i) };
const buckets = {}; for (const [arn, r] of Object.entries(mfd)) (buckets["mfd:" + arn.slice(-2)] ||= {})[arn] = r;
const kv = new Map([["cfg", JSON.stringify({ users: { "admin@example.com": { role: "admin" } } })], ...Object.entries(buckets).map(([k, v]) => [k, JSON.stringify(v)])]);
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tok = await panelSession(env, { app: "sales", sub: "u-admin", email: "admin@example.com", name: "Admin" });
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };
const t0 = Date.now();
const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify({ action: "citybatch", arns: Object.keys(mfd).slice(0, 10), to: "u-rm1", city: "Indore" }) }), env, { waitUntil() {} });
const j = await r.json().catch(() => ({}));
ok(r.status === 200 && (j.done || []).length === 10 && (j.failed || []).length === 0, "all 10 clients are mapped even though GHL said 'too many requests' 4 times", r.status + " done " + (j.done || []).length + " failed " + (j.failed || []).length + " " + (j.error || ""));
const snapRows = [...kv.entries()].filter(([k]) => /^snap:v1:\d+$/.test(k)).flatMap(([, v]) => Object.values(JSON.parse(v)));
ok(snapRows.length === 10 && snapRows.every(r => r[6] === "u-rm1"), "mapped clients go straight into the shared lead snapshot, so the RM sees them without waiting for the sync", snapRows.length + " rows");
ok(maxInFlight <= 8, "the panel never sends more than 8 GHL requests at once", "max " + maxInFlight);
ok(Date.now() - t0 < 15000, "retries finish quickly", (Date.now() - t0) + " ms");
const c0 = created; const arn10 = Object.keys(mfd)[10]; mfd[arn10].phone = "9800000020"; kv.set("mfd:" + arn10.slice(-2), JSON.stringify({ ...JSON.parse(kv.get("mfd:" + arn10.slice(-2))), [arn10]: mfd[arn10] }));
const r2 = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify({ action: "citybatch", arns: [arn10], to: "u-rm1", city: "Indore" }) }), env, { waitUntil() {} });
const j2 = await r2.json().catch(() => ({}));
ok(r2.status === 200 && created === c0 && (j2.held || []).includes(arn10) && j2.heldBy && j2.heldBy[0].owner === "RM Two", "a client who already has an RM in GHL is left with that RM (checked in GHL, not just the panel's copy)", JSON.stringify(j2).slice(0, 200));
// New-lead notices: one panel notice and one email per RM per sync run, not one per lead
const nlq = JSON.parse(kv.get("nlq") || "{}");
ok((nlq["u-rm1"] || []).length === 10, "the 10 mapped leads are queued for RM One's new-lead notice", JSON.stringify(Object.keys(nlq)));
const before = mails.length;
await worker.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil() {} });
const notif = JSON.parse(kv.get("notif:u-rm1") || "[]"), nm = mails.slice(before).filter(m => /new leads assigned/i.test(m.subject || ""));
ok(notif.some(n => /^10 new leads assigned to you/.test(n.text)), "RM One gets one panel notice: '10 new leads assigned to you'", JSON.stringify(notif).slice(0, 120));
ok(nm.length === 1 && nm[0].emailFrom === "rm1@wylth.com" && (nm[0].html.match(/<tr>/g) || []).length === 10, "and one email listing all 10 leads", nm.length + " emails");
ok(Object.keys(JSON.parse(kv.get("nlq") || "{}")).length === 0, "the queue is cleared, so nobody is told twice");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
