// Payment link: the admin sets it once; quotation emails and the onboarding form carry it; the lead page can copy it or
// email it to the client (RM's mailbox, RM and sales head in copy, logged in the lead's email history).
const repo = new URL("..", import.meta.url).pathname;
const W = await import(repo + "/src/worker.js"), worker = W.default;
const { payLinkRoute, CLIENT_JS } = await import(repo + "/src/paylink.js");
const LOC = "loc1", PL = "pl-sales";
const opps = [{ id: "opp1abcdefgh", name: "Sample Advisors · ARN-123456", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c1", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c1", name: "Sample Partner", email: "partner@client.test", phone: "+919800000001" } },
  { id: "opp2abcdefgh", name: "No Email Lead", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c2", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c2", name: "No Email" } }];
const sent = [], notes = [];
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase(), p = u.pathname;
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@example.com" }, { id: "u-rm1", name: "RM One", email: "rm1@wylth.com" }] });
  if (p === "/conversations/messages" && m === "POST") { sent.push(body); return json({ messageId: "m" + sent.length }); }
  if (/\/contacts\/[^/]+\/notes$/.test(p)) { notes.push(body); return json({ ok: 1 }); }
  if (/^\/opportunities\/[^/]+$/.test(p)) { const o = opps.find(x => x.id === p.split("/")[2]); return o ? json({ opportunity: o }) : json({ message: "nf" }, 404); }
  return json({});
};
const kv = new Map();
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
kv.set("cfg", JSON.stringify({ users: {} }));
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };

// ---- no link yet
{ let er = ""; try { await W.PayMailSend(env, { id: "opp1abcdefgh" }); } catch (x) { er = x.message; }
  ok(/No payment link/.test(er) && sent.length === 0, "with no link set, the payment link email is refused and nothing is sent", er);
  let e2 = ""; try { await W.PaySet(env, "http://not-secure.example/pay"); } catch (x) { e2 = x.message; }
  ok(/https/.test(e2), "only an https link can be saved", e2); }
await W.PaySet(env, "https://www.wylth.com/payment", "Admin");
{ const g = await W.PayGet(env); ok(g.url === "https://www.wylth.com/payment" && g.by === "Admin", "the admin saves the payment link", JSON.stringify(g)); }

// ---- email from the lead page
{ const r = await W.PayMailSend(env, { id: "opp1abcdefgh", byName: "Admin", byMail: "admin@example.com", origin: "https://p" }), m = sent.find(x => x.type === "Email");
  ok(r.ok && m && m.contactId === "c1" && /Wylth payment link/.test(m.subject) && m.html.includes('href="https://www.wylth.com/payment"') && /Make the payment/.test(m.html), "the client gets an email with a Make the payment button to the Wylth payment page", JSON.stringify(m || {}).slice(0, 200));
  ok(m && m.emailFrom === "rm1@wylth.com" && (m.emailCc || []).includes("rm1@wylth.com") && (m.emailCc || []).length >= 2, "it goes from the RM's own mailbox with the RM and the sales head in copy", JSON.stringify([m && m.emailFrom, (m && m.emailCc || []).length]));
  ok(m && /\/onboard\/opp1abcdefgh\./.test(m.html), "it also links the client's onboarding form");
  const log = JSON.parse(kv.get("mlog:opp1abcdefgh") || "[]");
  ok(log[0] && log[0].kind === "Payment link", "it is saved in the lead's email history, so it can be previewed and resent");
  ok(notes.some(n => /Payment link emailed/.test(n.body || "")), "a note is added on the GHL contact"); }
{ let er = ""; try { await W.PayMailSend(env, { id: "opp2abcdefgh" }); } catch (x) { er = x.message; }
  ok(/no email/.test(er), "a client with no email is told to copy the link instead", er); }

// ---- the route: only admin / head can set; an RM can send only for leads in their lists
{ const snapOf = (me, leads) => ({ me, users: [], pipelines: [{ id: PL, name: "Wylth Sales Pipeline", stages: [] }], leads, parts: 1 });
  const pf = me => async () => new Response(JSON.stringify(snapOf(me, [{ id: "opp1abcdefgh", rm: me.id }])), { status: 200, headers: { "content-type": "application/json" } });
  const calls = [], deps = { PayGet: async () => ({ url: "https://www.wylth.com/payment" }), PaySet: async (e, u) => { calls.push(["set", u]); return u; }, PayMailSend: async (e, a) => { calls.push(["send", a.id]); return { ok: true, to: "x@y.z" }; } };
  const H = { "x-panel-session": "tok" }, B = o => Buffer.from(JSON.stringify(o));
  const rm = { id: "u-rm1", role: "rm", name: "RM One" }, ad = { id: "u-admin", role: "admin", name: "Admin" };
  let r = await payLinkRoute(env, new URL("https://p/api/paylink/set"), "POST", H, B({ url: "https://www.wylth.com/x" }), pf(rm), deps);
  ok(r.status === 403 && !calls.length, "an RM cannot change the payment link", String(r.status));
  r = await payLinkRoute(env, new URL("https://p/api/paylink/set"), "POST", H, B({ url: "https://www.wylth.com/pay2" }), pf(ad), deps);
  ok(r.status === 200 && calls[0][1] === "https://www.wylth.com/pay2", "the admin can change it", String(r.status));
  r = await payLinkRoute(env, new URL("https://p/api/paylink/send"), "POST", H, B({ id: "opp1abcdefgh" }), pf(rm), deps);
  ok(r.status === 200 && calls.some(c => c[0] === "send"), "the RM can email the link for their own lead", String(r.status));
  r = await payLinkRoute(env, new URL("https://p/api/paylink/send"), "POST", H, B({ id: "someone-else" }), pf(rm), deps);
  ok(r.status === 403, "not for a lead outside their lists", String(r.status));
  r = await payLinkRoute(env, new URL("https://p/api/paylink"), "GET", H, null, pf(rm), deps);
  ok(r.status === 200 && JSON.parse(r.body).canSet === false && !!JSON.parse(r.body).url, "the RM sees the link but cannot set it");
  ok(/data-plsend/.test(CLIENT_JS) && /data-plcopy/.test(CLIENT_JS), "the lead page script has Copy link and Email to client"); }
void worker;
console.log(pass + " passed, " + fail + " failed"); if (fail) process.exit(1);
