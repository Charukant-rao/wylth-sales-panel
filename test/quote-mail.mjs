// Quotation emails: sent from the lead's RM, with the RM and the sales head in CC; through Outlook (PDF attached) once approved.
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const opp = { id: "oq1abcdefghij", name: "Sample Advisors · ARN-123456", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c1", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c1", name: "Sample Partner", email: "partner@client.test", phone: "+919800000001" } };
const sent = [], graph = []; let graphOk = false;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase(), p = u.pathname;
  if (u.hostname === "login.test") return json({ access_token: "gtok", expires_in: 3600 });
  if (u.hostname === "graph.test") { graph.push({ m, p, body: init.body ? JSON.parse(init.body) : null }); return graphOk ? new Response(null, { status: 202 }) : json({ error: { code: "ErrorAccessDenied" } }, 403); }
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "ops@wylth.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "RM1@wylth.com", roles: { role: "user" } }, { id: "u-tl", name: "Team Lead", email: "tl@wylth.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: [opp], meta: {} });
  if (p === "/conversations/messages" && m === "POST") { sent.push(body); return json({ messageId: "m" + sent.length }); }
  if (/^\/opportunities\/[^/]+$/.test(p)) return m === "GET" ? json({ opportunity: opp }) : json({ opportunity: {} });
  return json({});
};
const kv = new Map([["cfg", JSON.stringify({ users: { "ops@wylth.com": { role: "admin" } } })], ["plans", JSON.stringify([{ id: "p1", name: "Primary ARN", plan: "Platform", yearly: 10000, renewal: 10000, active: true }])]]);
const mkEnv = extra => ({ GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t", ...extra,
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(typeof v === "string" ? v : "null") : v; }, async put(k, v, o) { kv.set(k, v); o && o.metadata && kv.set(k + "#meta", o.metadata); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k, t) { const v = kv.get(k); return { value: v == null ? null : t === "arrayBuffer" && v instanceof Uint8Array ? v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) : v, metadata: kv.get(k + "#meta") || null }; } } });
let env = mkEnv({});
const tokTL = await panelSession(env, { app: "sales", sub: "u-admin", email: "ops@wylth.com", name: "Admin" });
const act = async b => { const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tokTL }, body: JSON.stringify(b) }), env, { waitUntil() {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };

let r = await act({ action: "quote", id: opp.id, items: [{ id: "p1", qty: 1 }], state: "Maharashtra" });
ok(r.status === 400 && /state/i.test(r.body.error || ""), "GST: a proforma without the buyer's state (Place of Supply) is refused", r.status + " " + JSON.stringify(r.body).slice(0, 160));
r = await act({ action: "quote", id: opp.id, items: [{ id: "p1", qty: 1 }], meta: { state: "10", addr: "12 Sample Road, Boring Canal Road, Patna" } });
ok(r.status === 400 && /PIN/.test(r.body.error || ""), "GST: a proforma without a 6-digit PIN code is refused", r.status + " " + JSON.stringify(r.body).slice(0, 160));
r = await act({ action: "quote", id: opp.id, items: [{ id: "p1", qty: 1 }], meta: { state: "10", addr: "12 Sample Road, Boring Canal Road, Patna", pin: "800001", gstin: "27AAAAA0000A1Z5" } });
ok(r.status === 400 && /GSTIN/.test(r.body.error || ""), "GST: a GSTIN from another state is refused", r.status + " " + JSON.stringify(r.body).slice(0, 160));
r = await act({ action: "quote", id: opp.id, items: [{ id: "p1", qty: 1 }], meta: { state: "10", addr: "12 Sample Road, Boring Canal Road, Patna", pin: "800001" } });
ok(r.status === 200, "a quotation is made", r.status + " " + JSON.stringify(r.body).slice(0, 200));
ok(r.body.quote && r.body.quote.pin === "800001" && r.body.quote.state === "10" && r.body.quote.no.indexOf("Rev") < 0, "the proforma keeps the PIN and state; the number has no revision suffix", JSON.stringify(r.body.quote && { no: r.body.quote.no, pin: r.body.quote.pin, state: r.body.quote.state }));
const rev = (r.body.quote && r.body.quote.rev) || r.body.rev || 1;
const pdf = Buffer.from("%PDF-1.4\n% test proforma\n").toString("base64");
r = await act({ action: "pdf", id: opp.id, rev, data: pdf, name: "Proforma-test.pdf" });
ok(r.status === 200 && /\/pdf\/[0-9a-f]{40}\//.test(r.body.url || ""), "the PDF is stored", r.status + " " + JSON.stringify(r.body).slice(0, 160));
const url = r.body.url;
r = await act({ action: "qsend", id: opp.id, rev, channel: "email", url, text: "Hello,\nPlease find the proforma attached.", subject: "Proforma invoice from Wylth" });
const em = sent.find(x => x.type === "Email");
ok(r.status === 200 && em, "the quotation email goes out", r.status + " " + JSON.stringify(r.body).slice(0, 160));
ok(em && em.emailFrom === "rm1@wylth.com", "it is sent from the lead's RM's company email ID, even when someone else clicks Send", em && em.emailFrom);
ok(em && (em.emailCc || []).includes("rm1@wylth.com") && (em.emailCc || []).includes("arpit@wylth.com"), "the RM and the sales head are in CC", JSON.stringify(em && em.emailCc));
ok(em && (em.emailCc || []).includes("ops@wylth.com"), "whoever sent it on the RM's behalf is in CC too");
ok(em && em.attachments && em.attachments[0] === url, "the proforma PDF is attached");
ok(em && /Your quotation/.test(em.html) && /Total payable \(incl\. GST\)/.test(em.html) && /<table/.test(em.html) && /100% yours/.test(em.html) && /onboard\//.test(em.html) && /WYL\/PI\//.test(em.html) && /Thanks &amp; Regards/.test(em.html), "the email is the full proposal: quotation table, revenue model, next steps with the onboarding form, RM signature");
if (process.env.HTML_OUT) (await import("node:fs")).writeFileSync(process.env.HTML_OUT, em.html);
// Once Microsoft approval is in: sent from the RM's own Outlook with the PDF attached
env = mkEnv({ MS_TENANT_ID: "tid", MS_CLIENT_ID: "cid", MS_CLIENT_SECRET: "sec", MS_AUTHORITY: "https://login.test", GRAPH_BASE: "https://graph.test/v1.0" }); graphOk = true; const n0 = sent.length;
r = await act({ action: "qsend", id: opp.id, rev, channel: "email", url, text: "Hello again", subject: "Proforma invoice from Wylth" });
const sm = graph.filter(g => g.p.endsWith("/sendMail")).pop();
ok(r.status === 200 && sm && /\/users\/rm1%40wylth\.com\/sendMail$/.test(sm.p) && sm.body.message.ccRecipients.some(c => c.emailAddress.address === "arpit@wylth.com") && sm.body.message.attachments && sm.body.message.attachments[0].name === "Proforma-test.pdf" && Buffer.from(sm.body.message.attachments[0].contentBytes, "base64").toString().startsWith("%PDF"), "with Microsoft approval it goes from the RM's own Outlook, sales head in CC, PDF attached", JSON.stringify(sm && sm.body.message.ccRecipients));
ok(!sent.slice(n0).some(x => x.type === "Email"), "no second copy through GHL");
ok(sm && sm.body.message.ccRecipients.some(c => c.emailAddress.address === "rm1@wylth.com"), "the sender also gets a copy in their inbox (so the sales head gets one when he sends himself)");
r = await act({ action: "mresend", id: opp.id, i: 0 });
const rs = graph.filter(g => g.p.endsWith("/sendMail")).pop();
ok(r.status === 200 && rs !== sm && rs.body.message.attachments && rs.body.message.attachments[0].name === "Proforma-test.pdf" && rs.body.message.ccRecipients.some(c => c.emailAddress.address === "arpit@wylth.com"), "Resend from Emails sent keeps the PDF attachment and the sales head copy", JSON.stringify(rs && rs.body.message.ccRecipients));
{ const k = "mlog:" + opp.id, ml = JSON.parse(await env.PANEL_KV.get(k)); ml.forEach(m => delete m.att); await env.PANEL_KV.put(k, JSON.stringify(ml));
  const i = ml.findIndex(m => m.kind === "Quotation"); r = await act({ action: "mresend", id: opp.id, i });
  const r2 = graph.filter(g => g.p.endsWith("/sendMail")).pop();
  ok(r.status === 200 && r2.body.message.attachments && r2.body.message.attachments[0].name === "Proforma-test.pdf", "an older quotation email (sent before this fix) is resent with the latest proforma attached", r.status + ""); }
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
