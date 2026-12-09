// Demo booking on Microsoft Teams: meeting on the RM's Outlook calendar, Outlook sends the invite, panel schedules reminders with the join link.
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const opps = [{ id: "opp1abcdefgh", name: "Sample Advisors · ARN-123456", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c1", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c1", name: "Sample Partner", email: "partner@client.test" } },
  { id: "opp2abcdefgh", name: "No Email Lead", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c2", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c2", name: "No Email" } }];
const sent = [], graph = [], tokens = []; let denyGraph = false;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase(), p = u.pathname;
  if (u.hostname === "login.test") { tokens.push(String(init.body)); return json({ access_token: "gtok", expires_in: 3600 }); }
  if (u.hostname === "graph.test") {
    const body = init.body ? JSON.parse(init.body) : null; graph.push({ m, p, body, auth: init.headers && init.headers.Authorization });
    if (denyGraph) return json({ error: { code: "ErrorAccessDenied", message: "Access is denied." } }, 403);
    if (p.endsWith("/calendar/getSchedule")) return json({ value: [{ scheduleItems: [{ status: "busy", start: { dateTime: body.startTime.dateTime.slice(0, 11) + "11:00:00.0000000" }, end: { dateTime: body.startTime.dateTime.slice(0, 11) + "12:00:00.0000000" } }, { status: "free", start: { dateTime: "x" }, end: { dateTime: "y" } }] }] });
    if (p.endsWith("/cancel")) return new Response(null, { status: 202 });
    if (m === "POST") return json({ id: "ev1", webLink: "https://outlook.test/ev1", onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/abc" } });
    if (m === "PATCH") return json({ id: "ev1", onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/abc" } });
  }
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "RM1@wylth.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: opps, meta: {} });
  if (p === "/conversations/messages" && m === "POST") { sent.push(body); return json({ messageId: "m" + sent.length, emailMessageId: "em" + sent.length }); }
  if (/\/schedule$/.test(p) && m === "DELETE") return json({ ok: 1 });
  if (/\/contacts\/[^/]+\/(notes|tasks)$/.test(p)) return json(m === "GET" ? { tasks: [] } : { ok: 1 });
  if (/^\/opportunities\/[^/]+$/.test(p) && m === "PUT") { const o = opps.find(x => x.id === p.split("/")[2]); if (o && body && body.customFields) { o.customFields = (o.customFields || []).filter(c => !body.customFields.some(n => n.id === c.id)).concat(body.customFields.map(c => ({ id: c.id, value: c.field_value ?? c.value ?? c.fieldValue }))); } return json({ opportunity: {} }); }
  if (/^\/opportunities\/[^/]+$/.test(p)) { const o = opps.find(x => x.id === p.split("/")[2]); return o ? json({ opportunity: o }) : json({}, 404); }
  return json({});
};
const kv = new Map([["cfg", JSON.stringify({ users: { "admin@example.com": { role: "admin" } } })]]);
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t", MS_TENANT_ID: "tid", MS_CLIENT_ID: "cid", MS_CLIENT_SECRET: "sec", MS_AUTHORITY: "https://login.test", GRAPH_BASE: "https://graph.test/v1.0",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tokR = await panelSession(env, { app: "sales", sub: "u-rm1", email: "RM1@wylth.com", name: "RM One" });
const act = async b => { const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tokR }, body: JSON.stringify(b) }), env, { waitUntil() {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };
const day = new Date(Date.now() + 198e5 + 3 * 864e5).toISOString().slice(0, 10);

let r = await act({ action: "demofree", id: "opp1abcdefgh", date: day });
ok(r.status === 200 && r.body.on && r.body.busy.length === 1 && r.body.busy[0].s === "11:00" && r.body.busy[0].e === "12:00", "the pop-up shows the RM's busy times from Outlook that day", JSON.stringify(r.body));
r = await act({ action: "demobook", id: "opp1abcdefgh", date: day, time: "15:30", dur: 60 });
const ev = graph.find(g => g.m === "POST" && /\/users\/rm1%40wylth\.com\/events$/.test(g.p));
ok(r.status === 200 && r.body.teams && r.body.link === "https://teams.microsoft.com/l/meetup-join/abc", "a Teams meeting is created and its join link returned", r.status + " " + JSON.stringify(r.body).slice(0, 200));
ok(ev && ev.body.isOnlineMeeting && ev.body.onlineMeetingProvider === "teamsForBusiness" && ev.body.start.dateTime === day + "T15:30:00" && ev.body.end.dateTime === day + "T16:30:00" && ev.body.start.timeZone === "India Standard Time", "the meeting is on the RM's own calendar at the right IST time and length", JSON.stringify(ev && ev.body.start) + " " + JSON.stringify(ev && ev.body.end));
ok(ev && ev.body.attendees[0].emailAddress.address === "partner@client.test" && /wylth\.com/.test(ev.body.body.content) && ev.auth === "Bearer gtok", "the client is invited (Outlook sends the invite) and the invite carries the Wylth website");
ok(tokens[0] && /grant_type=client_credentials/.test(tokens[0]) && /graph\.microsoft\.com%2F\.default/.test(tokens[0]), "the panel signs in to Microsoft Graph with its own app (no user password)");
const rems = JSON.parse(kv.get("remq") || "[]").filter(x => x.type !== "note"), toClient = sent.filter(x => x.type === "Email" && x.contactId === "c1");
ok(toClient.length === 0 && rems.length === 2 && rems.every(x => x.html.includes("https://teams.microsoft.com/l/meetup-join/abc") && x.from === "rm1@wylth.com"), "no duplicate email invite; both queued reminders carry the Teams link", toClient.length + " emails, " + rems.length + " reminders");
ok(graph.some(g => g.p.endsWith("/sendMail") && /^Demo booked:/.test(g.body.message.subject) && g.body.message.toRecipients[0].emailAddress.address === "rm1@wylth.com" && g.body.message.body.content.includes("teams.microsoft.com")), "the RM gets a 'Demo booked' email from their own Outlook with the Teams link");
r = await act({ action: "demoget", id: "opp1abcdefgh" });
ok(r.body.demo && r.body.demo.teams && r.body.demo.link.includes("teams.microsoft.com") && r.body.demo.dur === 60, "the lead page can show the Teams link", JSON.stringify(r.body).slice(0, 160));
const g0 = graph.length;
r = await act({ action: "demobook", id: "opp1abcdefgh", date: day, time: "17:00", dur: 45 });
const g1 = graph.slice(g0);
ok(r.status === 200 && g1.some(g => g.m === "PATCH" && g.p.endsWith("/events/ev1")) && !g1.some(g => g.p.endsWith("/cancel")) && !g1.some(g => g.m === "POST" && g.p.endsWith("/events")), "rebooking moves the same Teams meeting (the client gets an update, not a second meeting)", g1.map(g => g.m + " " + g.p).join(", "));
const g2 = graph.length;
r = await act({ action: "status", id: "opp1abcdefgh", status: "follow" });
ok(r.status === 200 && graph.slice(g2).some(g => g.m === "POST" && g.p.endsWith("/events/ev1/cancel")) && !kv.has("demo:opp1abcdefgh"), "moving the lead back to Follow-up cancels the Teams meeting", r.status + " " + graph.slice(g2).map(g => g.p).join(","));
r = await act({ action: "demobook", id: "opp2abcdefgh", date: day, time: "11:00" });
ok(r.status === 200 && r.body.teams && r.body.link && /WhatsApp/.test(r.body.warn), "a lead without email still gets a Teams meeting on the RM's calendar, with a hint to share the link", JSON.stringify(r.body).slice(0, 200));
const n0 = sent.length;
r = await act({ action: "demobook", id: "opp1abcdefgh", date: day, time: "15:00", mode: "link", link: "https://meet.google.com/abc-defg-hij" });
const sm = graph.filter(g => g.p.endsWith("/sendMail") && g.body.message.toRecipients[0].emailAddress.address !== "rm1@wylth.com").pop();
ok(r.status === 200 && !r.body.teams && sm && /\/users\/rm1%40wylth\.com\/sendMail$/.test(sm.p) && sm.body.message.toRecipients[0].emailAddress.address === "partner@client.test" && sm.body.message.body.content.includes("meet.google.com") && sm.body.saveToSentItems, "own link (Google Meet etc.): the invite is sent from the RM's own Outlook mailbox and saved in their Sent Items", JSON.stringify(r.body).slice(0, 120));
ok(sent.slice(n0).some(x => x.type === "InternalComment" && /Outlook/.test(x.message)) && !sent.slice(n0).some(x => x.type === "Email"), "GHL gets a note on the conversation instead of a second email");
denyGraph = true; const n1 = sent.length;
r = await act({ action: "demobook", id: "opp1abcdefgh", date: day, time: "16:00" });
ok(r.status === 200 && !r.body.teams && /admin has to approve/.test(r.body.warn) && sent.slice(n1).some(x => !x.scheduledTimestamp), "if Microsoft refuses (not approved yet) the demo is still booked and the email invite goes out", JSON.stringify(r.body).slice(0, 220));
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
