// Quotation comments for the client (31 Dec): saved per revision through core.js, shown in the quotation email.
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


const core = await import(repo + "/src/core.js");
const Q = await import(repo + "/src/quotenote.js");
ok(Q.cleanNote("  a\r\n\n\n\nb\u0007 ") === "a\n\nb" && Q.cleanNote("x".repeat(2000)).length === 1500, "comments are tidied (line breaks, control characters) and capped at 1,500 characters");
const viaCore = async b => { const r = await core.handle(env, "POST", "https://p/api/action", { "content-type": "application/json", "x-panel-session": tokTL }, Buffer.from(JSON.stringify(b))); const t = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body || ""); let j = {}; try { j = JSON.parse((r.headers["content-encoding"] === "gzip" ? (await import("node:zlib")).gunzipSync(t) : t).toString("utf8")); } catch { } return { status: r.status, body: j }; };
let r = await viaCore({ action: "quote", id: opp.id, items: [{ id: "p1", qty: 1 }], meta: { state: "Maharashtra", valid: "2027-01-30", note: "internal reason", cnote: "As discussed: <b>free</b> data migration\nand 2 training sessions." } });
ok(r.status === 200 && r.body.quote && r.body.quote.rev === 1, "a quotation made through the panel's own route still works", r.status + " " + JSON.stringify(r.body).slice(0, 160));
let N = JSON.parse(kv.get("qnote:" + opp.id) || "null");
ok(N && N.revs[1] && /free<\/b> data migration\nand 2 training/.test(N.revs[1].t), "the comment is kept for revision 1", JSON.stringify(N));
const pdf = Buffer.from("%PDF-1.4\n% test proforma\n").toString("base64");
r = await act({ action: "pdf", id: opp.id, rev: 1, data: pdf, name: "Proforma-test.pdf" }); const url = r.body.url;
let n0 = sent.length; r = await act({ action: "qsend", id: opp.id, rev: 1, channel: "email", url, text: "Hello", subject: "Proforma invoice from Wylth" });
let em = sent.slice(n0).find(x => x.type === "Email"), h = em ? em.html : "";
const iA = h.indexOf("the proforma invoice attached."), iN = h.indexOf("Notes from our discussion"), iQ = h.indexOf("Your quotation");
ok(em && iN > iA && iN < iQ && h.includes("As discussed: &lt;b&gt;free&lt;/b&gt; data migration<br>and 2 training sessions."), "the client's email shows the comment under the opening lines, before the quotation (HTML escaped, line breaks kept)", String([iA, iN, iQ]));
ok((h.match(/Notes from our discussion/g) || []).length === 1, "it appears once");
if (process.env.HTML_OUT) (await import("node:fs")).writeFileSync(process.env.HTML_OUT, h);
r = await viaCore({ action: "quote", id: opp.id, items: [{ id: "p1", qty: 2 }], meta: { state: "Maharashtra", valid: "2027-01-30", cnote: "" } });
N = JSON.parse(kv.get("qnote:" + opp.id));
ok(r.status === 200 && r.body.quote.rev === 2 && N.revs[2] && N.revs[2].t === "" && N.revs[1].t, "a revision with the box cleared keeps no comment; revision 1's stays", JSON.stringify(N.revs).slice(0, 200));
r = await act({ action: "pdf", id: opp.id, rev: 2, data: pdf, name: "Proforma-test2.pdf" });
n0 = sent.length; await act({ action: "qsend", id: opp.id, rev: 2, channel: "email", url: r.body.url, text: "Hello", subject: "Proforma invoice from Wylth" });
em = sent.slice(n0).find(x => x.type === "Email");
ok(em && !/Notes from our discussion/.test(em.html), "the revision 2 email has no comment box");
r = await viaCore({ action: "quote", id: opp.id, items: [{ id: "p1", qty: 1 }], meta: { state: "Maharashtra", valid: "2027-01-30" } });
N = JSON.parse(kv.get("qnote:" + opp.id));
ok(r.status === 200 && r.body.quote.rev === 3 && !N.revs[3], "a quotation made without the box (older page) saves nothing");
{ kv.set("qnote:" + opp.id, JSON.stringify({ revs: { 3: { t: "Outlook note" } } }));
  r = await act({ action: "pdf", id: opp.id, rev: 3, data: pdf, name: "Proforma-test3.pdf" }); const u3 = r.body.url;
  env = mkEnv({ MS_TENANT_ID: "tid", MS_CLIENT_ID: "cid", MS_CLIENT_SECRET: "sec", MS_AUTHORITY: "https://login.test", GRAPH_BASE: "https://graph.test/v1.0" }); graphOk = true;
  await act({ action: "qsend", id: opp.id, rev: 3, channel: "email", url: u3, text: "Hello", subject: "Proforma invoice from Wylth" });
  const sm = graph.filter(g => g.p.endsWith("/sendMail")).pop();
  ok(sm && /Notes from our discussion/.test(sm.body.message.body.content) && /Outlook note/.test(sm.body.message.body.content), "sent from the RM's Outlook, the email has the comment too");
  n0 = graph.length; await act({ action: "mresend", id: opp.id, i: 0 });
  const rs = graph.slice(n0).filter(g => g.p.endsWith("/sendMail")).pop();
  ok(rs && (rs.body.message.body.content.match(/Notes from our discussion/g) || []).length <= 1, "a resend never shows the comment twice"); }
const lt = Q.latestNote({ revs: { 1: { t: "one" }, 4: { t: "four" }, 2: { t: "two" } } });
ok(lt.rev === 4 && lt.t === "four", "the form starts a revision with the latest revision's comment");
ok(/qfC/.test(Q.CLIENT_JS) && /data-qf="cnote"/.test(Q.CLIENT_JS), "the page script adds the comments box as a form field the panel sends with the quotation");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
