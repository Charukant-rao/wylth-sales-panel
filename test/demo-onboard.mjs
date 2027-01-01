// Demo booking emails + reminders, the client onboarding form (link, submit, Excel to customer success) and employee profiles.
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const opps = [{ id: "opp1abcdefgh", name: "Sample Advisors · ARN-123456", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c1", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c1", name: "Sample Partner", email: "partner@client.test", phone: "+919800000001" } },
  { id: "opp2abcdefgh", name: "No Email Lead", pipelineId: PL, pipelineStageId: "s1", status: "open", contactId: "c2", assignedTo: "u-rm1", locationId: LOC, contact: { id: "c2", name: "No Email" } }];
const sent = [], deleted = [], puts = [], upserts = []; let rejectAll = false;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input, init = {}) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), m = (init.method || "GET").toUpperCase(), p = u.pathname;
  const body = init.body ? JSON.parse(init.body) : null;
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "rm1@wylth.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  if (p === "/opportunities/search") return json({ opportunities: opps, meta: {} });
  if (p === "/conversations/messages" && m === "POST") { sent.push(body); return json({ messageId: "m" + sent.length, emailMessageId: "em" + sent.length }); }
  if (/\/conversations\/messages\/email\/[^/]+\/schedule$/.test(p) && m === "DELETE") { deleted.push(p.split("/")[4]); return json({ ok: 1 }); }
  if (p === "/contacts/upsert") { upserts.push(body); return json({ contact: { id: "c-int" } }); }
  if (/\/contacts\/[^/]+\/(notes|tasks)$/.test(p)) return json(m === "GET" ? { tasks: [] } : { ok: 1 });
  if (/^\/opportunities\/[^/]+$/.test(p) && m === "PUT") { const dv = ((body && body.customFields) || []).find(c => c.id === "PzSkWqStqsJVoZj7KXY2"); const v = dv ? String(dv.field_value ?? dv.value ?? "") : ""; if (dv && v && (rejectAll || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(v))) return json({ message: "Please enter a valid date and time" }, 422); puts.push({ id: p.split("/")[2], body }); return json({ opportunity: {} }); }
  if (/^\/opportunities\/[^/]+$/.test(p)) { const o = opps.find(x => x.id === p.split("/")[2]); return o ? json({ opportunity: o }) : json({ message: "nf" }, 404); }
  return json({});
};
const kv = new Map();
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
// Most of this file tests the live flow (team mails on, reminders on). The hold mode (default) is tested at the end.
kv.set("cfg", JSON.stringify({ users: { "admin@example.com": { role: "admin" } }, onbHold: false, onbRemind: true }));
const tokA = await panelSession(env, { app: "sales", sub: "u-admin", email: "admin@example.com", name: "Admin" });
const tokR = await panelSession(env, { app: "sales", sub: "u-rm1", email: "rm1@wylth.com", name: "RM One" });
const act = async (tok, b) => { const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify(b) }), env, { waitUntil() {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };
const ist = ms => new Date(ms + 198e5).toISOString();
const day = ist(Date.now() + 3 * 864e5).slice(0, 10);

// ---- Demo booked
// ---- Preview before booking: nothing sent, nothing saved
{ const pr = await act(tokR, { action: "demobook", preview: true, id: "opp1abcdefgh", date: day, time: "15:30", link: "https://meet.example/abc" });
  ok(pr.status === 200 && pr.body.preview && /Your Wylth demo/.test(pr.body.preview.subject) && /meet\.example\/abc/.test(pr.body.preview.html) && pr.body.preview.to === "partner@client.test" && sent.length === 0 && puts.length === 0 && !kv.has("demo:opp1abcdefgh"), "Preview email shows the exact email and recipients without sending or saving anything", JSON.stringify(pr.body).slice(0, 160)); }
let r = await act(tokR, { action: "demobook", id: "opp1abcdefgh", date: day, time: "15:30", link: "https://meet.example/abc" });
const at = Date.parse(day + "T15:30:00+05:30");
ok(r.status === 200 && Date.parse(r.body.demoAt) === at && r.body.sent, "a demo booking is saved with its date and time", r.status + " " + JSON.stringify(r.body).slice(0, 200));
const cli = () => sent.filter(x => x.contactId === "c1"), conf = cli()[0];
const notices = () => JSON.parse(kv.get("notif:u-rm1") || "[]");
ok(cli().length === 1 && !sent.some(x => x.scheduledTimestamp), "only the invite goes out now; nothing relies on GHL's 'send later' (it sent reminders at once)", cli().length + " sent to the client");
ok(conf && conf.contactId === "c1" && conf.emailFrom === "rm1@wylth.com" && (conf.emailCc || []).includes("rm1@wylth.com"), "the invite is sent from the RM's own company email ID, RM in copy", JSON.stringify(conf || {}).slice(0, 200));
ok(conf && /wylth\.com/i.test(conf.html) && /meet\.example\/abc/.test(conf.html), "the email carries the meeting link and the Wylth website");
const rmMail = sent.find(x => x.contactId !== "c1" && /^Demo booked:/.test(x.subject || ""));
ok(rmMail && rmMail.contactId === "c-int" && /Sample Partner/.test(rmMail.html) && rmMail.emailFrom === conf.emailFrom, "the RM also gets a 'Demo booked' email with the client's details", JSON.stringify(rmMail || {}).slice(0, 160));
ok(notices().some(n => /^Demo booked: Sample Partner/.test(n.text)), "and a 'Demo booked' notice in the panel", JSON.stringify(notices()).slice(0, 120));
const remqAll = () => JSON.parse(kv.get("remq") || "[]"), remq = () => remqAll().filter(x => x.type !== "note"), notes = () => remqAll().filter(x => x.type === "note");
ok(notes().length === 1 && notes()[0].at === at - 18e5 && /starts in 30 minutes/.test(notes()[0].text) && notes()[0].uid === "u-rm1", "the RM's 'your demo starts in 30 minutes' panel notice is scheduled", JSON.stringify(notes()[0] || {}).slice(0, 160));
const sch = remq().map(x => x.at).sort();
ok(sch.length === 2 && sch[0] === Date.parse(day + "T09:00:00+05:30") && sch[1] === at - 18e5 && remq().every(x => x.lead === "opp1abcdefgh" && x.to === "partner@client.test"), "reminders wait in the panel's own queue for 9 am on the demo day and 30 minutes before", sch.map(ist).join(", "));
ok(kv.has("demo:opp1abcdefgh") && puts.some(x => x.id === "opp1abcdefgh"), "the booking is stored on the lead");
const n0 = cli().length;
r = await act(tokR, { action: "demobook", id: "opp1abcdefgh", date: day, time: "16:00" });
ok(r.status === 200 && cli().length === n0 + 1 && remq().length === 2 && remq().every(x => x.at !== at - 18e5) && notes().length === 1 && notes()[0].at !== at - 18e5, "rebooking replaces the queued reminders and the RM's notice (no duplicates) and sends one new invite", cli().length - n0 + " sent, queue " + remq().length + ", notes " + notes().length);
// the 5-minute job sends reminders that are due, and only those
const q = remqAll(), qi = q.findIndex(x => x.type !== "note"), nt = q.find(x => x.type === "note"); q[qi].at = Date.now() - 6e4; nt.at = Date.now() - 6e4; kv.set("remq", JSON.stringify(q)); const nq = cli().length, nn = notices().length;
await worker.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil() {} });
ok(cli().length === nq + 1 && remq().length === 1 && cli()[cli().length - 1].subject === q[qi].subject, "the panel's 5-minute job sends a reminder when it is due and keeps the later one", (cli().length - nq) + " sent, " + remq().length + " left");
ok(notices().length === nn + 1 && /starts in 30 minutes/.test(notices()[0].text) && notes().length === 0, "the RM's 30-minute notice appears in the panel at the right time", JSON.stringify(notices()[0]).slice(0, 160));
await worker.scheduled({ cron: "*/5 * * * *" }, env, { waitUntil() {} });
ok(cli().length === nq + 1 && notices().length === nn + 1, "a reminder is never sent twice");
{ const ml = await act(tokR, { action: "mlog", id: "opp1abcdefgh" }); const ns2 = sent.length;
  ok(ml.status === 200 && ml.body.mails.length >= 2 && ml.body.mails.some(m => m.kind === "Demo invite" && m.html.includes("Your Wylth demo")) && ml.body.mails.some(m => m.kind === "Reminder") && ml.body.queued.length >= 1, "the lead keeps a history of the emails sent (and the scheduled reminders) to preview", ml.body.mails.length + " sent, " + ml.body.queued.length + " scheduled");
  const rs = await act(tokR, { action: "mresend", id: "opp1abcdefgh", i: 0 });
  ok(rs.status === 200 && sent.length === ns2 + 1 && sent[sent.length - 1].subject === ml.body.mails[0].subject && sent[sent.length - 1].emailFrom === "rm1@wylth.com", "Resend sends the same email again from the RM's address", rs.status + " " + JSON.stringify(rs.body)); }
r = await act(tokR, { action: "demobook", id: "opp1abcdefgh", date: "2020-01-01", time: "10:00" });
ok(r.status === 400, "a demo time in the past is refused", r.status + "");
{ const nt = await act(tokR, { action: "demobook", id: "opp1abcdefgh", date: day, time: "03:00" });
  ok(nt.status === 400 && /3:00 AM/.test(nt.body.error || "") && /PM/.test(nt.body.error || ""), "a demo at 3:00 AM is stopped with a hint to pick PM (RMs had booked 2-3 AM by mistake)", nt.body.error || ""); }
ok(puts.some(x => JSON.stringify(x.body).includes(day + " 16:00")) && kv.get("fmt:demoAt"), "GHL's date-time format is found (\"Please enter a valid date and time\" fixed) and remembered", kv.get("fmt:demoAt") + "");
rejectAll = true; const nRe = sent.length;
r = await act(tokR, { action: "demobook", id: "opp1abcdefgh", date: day, time: "17:00" });
ok(r.status === 502 && sent.length === nRe && /Nothing was sent/.test(r.body.error || ""), "if GHL refuses the time, nothing is emailed to the client", r.status + " " + (r.body.error || ""));
rejectAll = false;
r = await act(tokR, { action: "demobook", id: "opp2abcdefgh", date: day, time: "11:00" });
ok(r.status === 200 && !r.body.sent && r.body.warn, "a lead without an email is still booked, with a warning", JSON.stringify(r.body).slice(0, 160));

// ---- Onboarding link + form
r = await act(tokR, { action: "onblink", id: "opp1abcdefgh" });
const url = r.body.url || "";
ok(r.status === 200 && /^https:\/\/p\/onboard\/opp1abcdefgh\.[\w-]+$/.test(url), "the RM gets a signed onboarding link for the lead", url);
let g = await worker.fetch(new Request(url), env, { waitUntil() {} }), html = await g.text();
ok(g.status === 200 && /ARN-123456/.test(html) && /Payment details/.test(html) && !/Discount/i.test(html), "the form opens without signing in, pre-filled with the ARN, and has no discount field", g.status + "");
ok(!/id="f_clientType"/.test(html) && !/New client or existing client/i.test(html), "the client is not asked new or existing client any more (1 Jan)");
ok(!/(^|[^\]\w])fieldset:not\(:has\(\[data-f\]\)\)/.test(html) && /\[data-ent\] fieldset:not\(:has\(input,select,textarea\)\)\{display:none\}/.test(html), "only empty boxes inside an extra ARN are hidden: Payment details, You are and Primary ARN stay visible (1 Jan: the payment box was hidden, so New / existing client could not be picked)");
const fidM = html.match(/WYL-ONB-\d{4}-\d{4}/);
ok(!!fidM && r.body.fid === fidM[0], "every form has its own Form ID, shown on the form and in the panel", (fidM || [""])[0] + " / " + r.body.fid);
ok(/"partnerCat"/.test(html) && /"authName"/.test(html) && /"bsePass"/.test(html) && /"nseSecret"/.test(html) && /"mfuUser"/.test(html) && /"fnQ8"/.test(html), "the form carries the V3 fields: category-dependent ones, BSE / NSE / MFU details, RTA and Fundsnet logins");
g = await worker.fetch(new Request(url.replace(/\.[\w-]+$/, ".forged")), env, { waitUntil() {} });
ok(g.status === 404, "a link with a wrong signature is refused", g.status + "");
const post = b => worker.fetch(new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }), env, { waitUntil() {} });
g = await post({ data: { arnCode: "ARN-123456" } });
ok(g.status === 400, "a submission missing required fields is refused", g.status + "");
// partial fill: saved as a draft and filled back in next time
const ns0 = sent.length;
g = await post({ draft: 1, data: { kind: "arn", partnerCat: "Private Limited Company", entityName: "Sample Advisors Pvt Ltd", regNo: "U00000MH2020PTC000000", evil: "x" } });
ok(g.status === 200 && JSON.parse(kv.get("onbd:opp1abcdefgh") || "{}").data.regNo === "U00000MH2020PTC000000" && sent.length === ns0, "a half-filled form is saved as a draft (nothing emailed)", g.status + "");
html = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
ok(/U00000MH2020PTC000000/.test(html) && /Private Limited Company","entityName/.test(html.replace(/\\/g, "")) || /U00000MH2020PTC000000/.test(html), "opening the link again shows the saved answers", "");
r = await act(tokR, { action: "onblink", id: "opp1abcdefgh" });
ok(r.body.draft && r.body.draft.at && !r.body.sub, "the RM sees that the client has started the form", JSON.stringify(r.body.draft));
const LOGO_URL = (await (await post({ upload: 1, name: "logo.png", type: "image/png", data: "data:image/png;base64," + Buffer.from("PNGDATA").toString("base64") })).json()).url;
const idArn = n => ({ ["partnerCat_" + n]: "Individual", ["entityName_" + n]: "Second Holder " + String.fromCharCode(64 + n), ["arnName_" + n]: "Second Holder " + String.fromCharCode(64 + n), ["pan_" + n]: "ABCP" + String.fromCharCode(64 + n) + (1000 + n) + "K", ["dob_" + n]: "1980-01-" + String(n).padStart(2, "0"), ["nationality_" + n]: "Indian", ["mobile_" + n]: "98000001" + String(n).padStart(2, "0"), ["email_" + n]: "holder" + n + "@client.test", ["address_" + n]: n + " Second Road, Indore 452001", ["arnValidity_" + n]: "2029-01-01", ["euinName_" + n]: "Second Holder " + String.fromCharCode(64 + n), ["euinCode_" + n]: "E" + (200000 + n), ["sif_" + n]: "No", ["pms_" + n]: "No", ["aif_" + n]: "No", ["fnHas_" + n]: "No" });
const full = { kind: "arn", nEnt: "1", paidFor: "Platform, App", amount: "50000", payType: "Part payment", balance: "10000", discount: "999", partnerType: "Distributor", partnerCat: "Private Limited Company", entityName: "Sample Advisors Pvt Ltd", arnName: "Sample Advisors", pan: "abcce1234f", doi: "2020-04-01", regNo: "U00000MH2020PTC000000", authName: "Sample Director", authDesig: "Director", authPan: "ABCDE1234G", nationality: "Indian", mobile: "9800000001", email: "partner@client.test", address: "1 Test Road, Pune 411001", arnCode: "ARN-123456", arnValidity: "2028-08-22", sif: "No", pms: "Yes", aprn: "APRN00001", aprnValidity: "2027-01-01", aif: "No", plats: "BSE, NSE", platDefault: "NSE", bseVer: "BSE StAR MF 2.0", bseMember: "1234", bseUser: "bseuser", bsePass: "bse-secret", nseUser: "nseapi", nseMember: "1032333", nseKeyMember: "km-secret", nseSecret: "nse-secret", fnHas: "Yes", kfinPass: "kfin-secret", kfinOk: "Verified: I logged in to KFintech DSS with this user name and password", camsOk: "Registered: CAMS accepted this email", fnQ1: "Pune", invName: "Sample Advisors Pvt Ltd", invAddress: "1 Test Road, Pune 411001", invPan: "ABCCE1234F", euinName: "Sample Director", euinCode: "e123456", portalUrl: "samplewealth", kfinUser: "kuser", camsEmail: "cams@client.test", fnUser: "fnuser", fnPass: "fn-secret", fnQ2: "Nokia", fnQ3: "Hero", fnQ4: "Blue", fnQ5: "Titan", fnQ6: "SBI", fnQ7: "Tom", fnQ8: "May", authMobile: "9800000002", authEmail: "director@client.test", partners: "Sample Director", appColours: "Teal", appContact: "Sample 9800000003", webColours: "Teal", webAbout: "About us text", webContact: "1 Test Road, Pune 411001", prodApp: "Yes", prodWeb: "Yes", appName: "Sample Wealth", appPlay: "No", appApple: "No", webHasDomain: "Yes", webDomain: "samplewealth.test", webBizName: "Sample Wealth", webPages: "Home, About us", webCurrent: "www.oldsite.test", webServices: "Mutual funds", logo: LOGO_URL, evil: "x" };
g = await post({ data: Object.assign({}, full, { regNo: "", bsePass: "" }) });
ok(g.status === 400 && /Registration number/.test((await g.json()).error) , "fields that depend on the category or platform are required when they apply (CIN for a company, BSE password)", g.status + "");
g = await post({ data: Object.assign({}, full, { partnerCat: "Individual", dob: "", regNo: "", authName: "" }) });
ok(g.status === 400 && /Date of birth/.test((await g.json()).error), "an individual must give a date of birth instead", g.status + "");
{ // KFintech / CAMS must be verified by the client; a second ARN asks only its own details
  let gg = await post({ data: Object.assign({}, full, { kfinOk: "" }) }), jj = await gg.json();
  ok(gg.status === 400 && /Check your KFintech login/.test(jj.error), "the client must verify the KFintech login before submitting", jj.error);
  gg = await post({ data: Object.assign({}, full, { nEnt: "2", arnCode_2: "ARN-654321", plats_2: "None", kfinUser_2: "k2", kfinPass_2: "k2-secret" }) }); jj = await gg.json();
  ok(gg.status === 400 && /Partner category \(ARN 2\)/.test(jj.error) && /PAN \(ARN 2\)/.test(jj.error) && /Mobile number \(ARN 2\)/.test(jj.error) && !/Portal|Invoice/.test(jj.error), "ARN 2 is its own entity: it asks its own PAN, name, contact and registration as well as its logins (not the Wylth set-up or invoice)", jj.error);
  gg = await post({ data: Object.assign({}, full, idArn(2), { nEnt: "2", arnCode_2: "ARN-654321", plats_2: "None", kfinUser_2: "k2", kfinPass_2: "k2-secret", kfinOk_2: full.kfinOk, camsEmail_2: "cams2@client.test", camsOk_2: full.camsOk, pan_2: "ABCCE1234F" }) }); jj = await gg.json();
  ok(gg.status === 400 && /same PAN/.test(jj.error || ""), "ARN 2 cannot have the same PAN as ARN 1", jj.error || gg.status + "");
  gg = await post({ data: Object.assign({}, full, idArn(2), { nEnt: "2", arnCode_2: "ARN-654321", plats_2: "None", kfinUser_2: "k2", kfinPass_2: "k2-secret", kfinOk_2: full.kfinOk, camsEmail_2: "cams2@client.test", camsOk_2: full.camsOk, fnHas_2: "Yes" }) }); jj = await gg.json();
  ok(gg.status === 400 && /Fundsnet username \(ARN 2\)/.test(jj.error || ""), "ARN 2 has its own Fundsnet question and login", jj.error || gg.status + "");
  { const huf = Object.assign({}, full, idArn(2), { nEnt: "2", arnCode_2: "ARN-654321", plats_2: "None", kfinUser_2: "k2", kfinPass_2: "k2-secret", kfinOk_2: full.kfinOk, camsEmail_2: "cams2@client.test", camsOk_2: full.camsOk, partnerCat_2: "HUF (Hindu Undivided Family)", entityName_2: "Rakesh Kumar HUF", arnName_2: "Rakesh Kumar HUF", pan_2: "ABCHB1002K", dob_2: "", doi_2: "2005-04-01" });
    html = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
    ok(/HUF \(Hindu Undivided Family\)/.test(html) && /Karta name/.test(html), "the partner category list has HUF, with a Karta name field");
    gg = await post({ data: Object.assign({}, huf, { pan_2: "ABCPB1002K" }) }); jj = await gg.json();
    ok(gg.status === 400 && /Karta name \(ARN 2\)/.test(jj.error || ""), "an HUF asks for the Karta's name and PAN", jj.error || gg.status + "");
    gg = await post({ data: Object.assign({}, huf, { kartaName_2: "Rakesh Kumar", kartaPan_2: "ABCPR1234K", pan_2: "ABCPB1002K" }) }); jj = await gg.json();
    ok(gg.status === 400 && /4th letter should be H/.test(jj.error || ""), "an HUF with a personal (P) PAN is refused", jj.error || gg.status + "");
    gg = await post({ data: Object.assign({}, huf, { kartaName_2: "Rakesh Kumar", kartaPan_2: "ABCHR1234K" }) }); jj = await gg.json();
    ok(gg.status === 400 && /Karta.s personal PAN/.test(jj.error || ""), "the Karta PAN must be a personal (P) PAN", jj.error || gg.status + "");
    gg = await post({ data: Object.assign({}, huf, { kartaName_2: "Rakesh Kumar", kartaPan_2: "ABCPR1234K" }) }); jj = await gg.json();
    const dh = gg.status === 200 && JSON.parse(kv.get("onb:opp1abcdefgh")).data;
    ok(dh && dh.partnerCat_2 === "HUF (Hindu Undivided Family)" && dh.pan_2 === "ABCHB1002K" && dh.kartaName_2 === "Rakesh Kumar" && !dh.dob_2, "an HUF second ARN (H PAN, date formed, Karta) goes through", jj.error || gg.status + "");
    if (dh && process.env.XLSX_HUF) { const m = sent.filter(x => /NEW ONBOARDING DETAILS/.test(x.subject || "") && !/\| /.test(x.subject || "")).pop(); const u = m && (m.attachments || [])[0]; if (u) { const r2 = await worker.fetch(new Request(u), env, { waitUntil() {} }); (await import("node:fs")).writeFileSync(process.env.XLSX_HUF, Buffer.from(await r2.arrayBuffer())); } }
    kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index"); }
  gg = await post({ data: Object.assign({}, full, { kfinUser: "", kfinOk: "", camsEmail: "", camsOk: "", fnHas: "No", fnUser: "", fnPass: "", fnQ1: "" }) }); jj = await gg.json();
  ok(gg.status === 400 && /KFintech/.test(jj.error || "") && /CAMS/.test(jj.error || "") && !/Fundsnet/.test(jj.error || ""), "KFintech and CAMS stay compulsory (with verify); only Fundsnet can be answered No", jj.error || gg.status + "");
  gg = await post({ data: Object.assign({}, full, { fnHas: "No", fnUser: "", fnPass: "", fnQ1: "" }) }); jj = await gg.json();
  ok(gg.status === 200, "a partner without Fundsnet answers No and is not asked for Fundsnet details", jj.error || gg.status + "");
  kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index"); // undo that test submission for the checks below
  html = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
  ok(!/id="f_payType"/.test(html) && !/id="f_balance"/.test(html), "no payment type choice, and no balance box when the proposal has no instalments");
  gg = await post({ data: Object.assign({}, full, { payType: "", balance: "5000" }) }); jj = await gg.json();
  { const d0 = gg.status === 200 && JSON.parse(kv.get("onb:opp1abcdefgh")).data; ok(d0 && !d0.balance && d0.payType === "Full payment", "without instalments in the proposal the form is a full payment and keeps no balance", jj.error || gg.status + ""); }
  kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index");
  const qPrev = kv.get("quotes");
  kv.set("quotes", JSON.stringify({ seq: 9, by: { opp1abcdefgh: [{ no: "Q-1", pay: { paid: 30000, balance: 20000, sched: [{ d: "2026-12-30", a: 30000 }, { d: "2027-01-30", a: 20000 }] } }] } }));
  html = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
  ok(/id="f_balance"/.test(html) && /2 instalments/.test(html) && /value="20000"/.test(html), "with an instalment proposal the balance box shows, filled from the proposal");
  gg = await post({ data: Object.assign({}, full, { balance: "" }) }); jj = await gg.json();
  ok(gg.status === 400 && /balance pending/.test(jj.error || ""), "an instalment proposal needs the balance pending", jj.error || gg.status + "");
  gg = await post({ data: Object.assign({}, full, { balance: "20000" }) }); jj = await gg.json();
  { const d1 = gg.status === 200 && JSON.parse(kv.get("onb:opp1abcdefgh")).data; ok(d1 && d1.balance === "20000" && /Instalments/.test(d1.payType), "the instalment balance is kept", jj.error || gg.status + ""); }
  kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index");
  ok(/value="both"/.test(html) && /Both \(ARN and RIA\)/.test(html), "the form offers a third kind: Both (ARN and RIA)");
  gg = await post({ data: Object.assign({}, full, { kind: "both", balance: "20000" }) }); jj = await gg.json();
  ok(gg.status === 400 && /RIA registration number/.test(jj.error || ""), "Both asks for the RIA registration as well", jj.error || gg.status + "");
  gg = await post({ data: Object.assign({}, full, { kind: "both", balance: "20000", riaCodeB: "INA000012345", riaNameB: "Sample RIA" }) }); jj = await gg.json();
  { const d2 = gg.status === 200 && JSON.parse(kv.get("onb:opp1abcdefgh")).data; ok(d2 && d2.kind === "arn" && d2.alsoRia === "Yes" && d2.riaCodeB === "INA000012345", "Both is saved as an ARN partner that is also an RIA, with the RIA number", jj.error || gg.status + ""); }
  kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index");
  gg = await post({ data: Object.assign({}, full, { plats: "BSE, None", balance: "20000" }) }); jj = await gg.json();
  ok(gg.status === 400 && /None/.test(jj.error || ""), "platforms: None cannot be picked with BSE / NSE / MFU", jj.error || gg.status + "");
  gg = await post({ data: Object.assign({}, full, { plats: "None", platDefault: "", bseUser: "", bsePass: "", bseMember: "", nseUser: "", nseMember: "", nseSecret: "", balance: "20000" }) }); jj = await gg.json();
  ok(gg.status === 200, "platforms: None needs no platform logins or default platform", jj.error || gg.status + "");
  kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index");
  qPrev == null ? kv.delete("quotes") : kv.set("quotes", qPrev);
  kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index");
  // A form first submitted under the old flow (ops opened at once) and updated now: ops must wait for customer success
  { const t0 = new Date(Date.now() - 3 * 864e5).toISOString();
    kv.set("onb:opp1abcdefgh", JSON.stringify({ at: t0, n: 1, fid: "WYL-ONB-OLD", data: {} }));
    kv.set("ot:opp1abcdefgh", JSON.stringify({ id: "opp1abcdefgh", at: t0, flow: 1, teams: { cs: { s: "Not started", on: t0 }, ops: { s: "Not started", on: t0 } }, log: [] }));
    const n0 = sent.length; gg = await post({ data: full }); jj = await gg.json();
    const o1 = JSON.parse(kv.get("ot:opp1abcdefgh") || "{}"), sj = sent.slice(n0).map(x => x.subject || "");
    ok(gg.status === 200 && o1.flow === 3 && o1.teams.desk && !o1.teams.desk.wait && o1.teams.cs.wait && o1.teams.ops && o1.teams.ops.wait && !sj.some(s => /\| Operations/.test(s)) && sj.some(s => /^NEW ONBOARDING DETAILS-ARN-123456 \(updated\)$/.test(s)), "an update to an older form moves it to the 4-step order: desk (Ashutosh) first, operations waits", sj.join(" | ").slice(0, 300));
    kv.delete("onb:opp1abcdefgh"); kv.delete("ot:opp1abcdefgh"); kv.delete("ot:index"); }
  const html2 = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
  { kv.set("paylink", JSON.stringify({ url: "https://www.wylth.com/payment" })); const hp = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text(); kv.delete("paylink");
    ok(/Make the payment/.test(hp) && hp.includes('href="https://www.wylth.com/payment"') && !/Make the payment/.test(html2), "the onboarding form shows a Make the payment button above the payment details once the link is set"); }
  ok(/Open KFintech DSS to verify/.test(html2) && /dss\.kfintech\.com/.test(html2) && /Request-Mailback/.test(html2), "the form links to KFintech DSS and CAMS mailback so the client can verify"); }
for (const [patch, re, msg] of [
  [{ doi: "0083-05-01" }, /4-digit year/, "a 2-digit year (83 instead of 1983) is refused"],
  [{ mobile: "980000000" }, /10-digit mobile/, "a 9-digit mobile number is refused"],
  [{ entityName: "MFD Anil Sharma Nerul" }, /MFD/, "a name starting with MFD is refused"],
  [{ arnName: "114971" }, /not a number/, "an ARN name that is just the ARN number is refused"],
  [{ pan: "ABCPE1234F" }, /does not match the partner category/, "a PAN whose 4th letter does not fit the category is refused"],
  [{ euinCode: "123456" }, /E followed by 6 digits/, "an EUIN without the E is refused"],
  [{ arnValidity: "2020-01-01" }, /expired/, "an expired ARN validity is refused"],
  [{ address: "Pune" }, /full address/, "an address without PIN is refused"],
  [{ camsEmail: "not-an-email" }, /valid email/, "a bad CAMS email is refused"],
  [{ portalUrl: "my portal!" }, /one word/, "a bad portal URL is refused"]]) {
  const gg = await post({ data: Object.assign({}, full, patch) }), jj = await gg.json();
  ok(gg.status === 400 && re.test(jj.error || ""), msg, jj.error);
}
ok(/var ObChk=function ObChk/.test(html) || /var ObChk=/.test(html), "the same checks run in the browser while the client fills the form");
const ns = sent.length;
g = await post({ data: full });
const rec = JSON.parse(kv.get("onb:opp1abcdefgh") || "{}");
ok(g.status === 200 && rec.data && rec.data.amount === "50000" && rec.data.pan === "ABCCE1234F" && rec.data.partnerType === "Distributor" && rec.data.euinCode === "E123456" && !("discount" in rec.data) && !("evil" in rec.data) && rec.fid === fidM[0] && !kv.has("onbd:opp1abcdefgh"), "the submission is saved with its Form ID, keeping only the form's own fields (no discount), and the draft is cleared", g.status + " " + JSON.stringify(rec.data || {}).slice(0, 160));
const cs = sent.slice(ns).find(x => x.contactId === "c-int");
ok(cs && (cs.emailCc || []).includes("rm1@wylth.com") && (cs.emailCc || []).length >= 3 && cs.attachments && /\/xf\/[0-9a-f]{40}\//.test(cs.attachments[0]) && upserts.some(x => /^ashutosh@/i.test(x.email)) && (cs.emailCc || []).includes("customer.success@wylth.com") && (cs.emailCc || []).includes("aditya@wylth.com") && cs.subject === "NEW ONBOARDING DETAILS-ARN-123456" && cs.html.includes(fidM[0]), "the form goes to Ashutosh (desk creation) with the Excel and Form ID; Aditya, customer success (for the CS bot), the sales RM and the sales head in copy", JSON.stringify(cs || {}).slice(0, 260));
ok(cs && !/bse-secret|nse-secret/.test(cs.html), "passwords are only in the Excel file, not in the email text");
const fx = await worker.fetch(new Request(cs.attachments[0]), env, { waitUntil() {} }), bytes = new Uint8Array(await fx.arrayBuffer());
if (process.env.XLSX_OUT) (await import("node:fs")).writeFileSync(process.env.XLSX_OUT, bytes);
const xs = Buffer.from(bytes).toString("latin1");
ok(fx.status === 200 && bytes[0] === 0x50 && bytes[1] === 0x4b && xs.includes("50000") && xs.includes("Default onboarding platform (MFU/BSE/NSE)") && xs.includes("bse-secret") && xs.includes("U00000MH2020PTC000000") && xs.includes("ARN 1 (Primary)"), "the Excel file follows the V3 layout and holds the answers, platform logins included", fx.status + " " + bytes.length);
ok(puts.some(x => x.id === "opp1abcdefgh" && JSON.stringify(x.body).includes("Onboarding form " + fidM[0])), "a remark with the Form ID is written on the lead");
g = await post({ data: full });
ok(g.status === 429, "a second submission within a minute is held back", g.status + "");
r = await act(tokR, { action: "onblink", id: "opp1abcdefgh" });
ok(r.body.sub && r.body.sub.data.paidFor === "Platform, App" && r.body.sub.data.bsePass !== "bse-secret", "the lead page shows what the client sent, with passwords hidden", JSON.stringify(r.body.sub && r.body.sub.data.bsePass));
html = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
ok(!/bse-secret/.test(html) && /Leave blank to keep it/.test(html), "opening the link after submitting does not show the saved passwords again");
{ const k = kv.get("onb:opp1abcdefgh"); const o = JSON.parse(k); o.at = new Date(Date.now() - 12e4).toISOString(); kv.set("onb:opp1abcdefgh", JSON.stringify(o));
  g = await post({ data: Object.assign({}, full, { bsePass: "", nseSecret: "", amount: "60000" }) });
  const r2 = JSON.parse(kv.get("onb:opp1abcdefgh"));
  ok(g.status === 200 && r2.data.bsePass === "bse-secret" && r2.data.amount === "60000" && r2.n === 2, "an update without retyping passwords keeps the saved ones", g.status + ""); }
{ const nb = sent.length; const pv = await act(tokR, { action: "onbsend", id: "opp1abcdefgh", preview: true });
  ok(pv.status === 200 && pv.body.preview.to === "partner@client.test" && /onboard\//.test(pv.body.preview.html) && sent.length === nb, "Preview of the form email to the client");
  const sd = await act(tokR, { action: "onbsend", id: "opp1abcdefgh" });
  const m = sent[sent.length - 1];
  ok(sd.status === 200 && m.contactId === "c1" && m.emailFrom === "rm1@wylth.com" && /WYL-ONB-/.test(m.subject), "the RM can email the form link to the client from their own address", JSON.stringify(m).slice(0, 160)); }
{ const up = await post({ upload: 1, name: "logo.png", type: "image/png", data: "data:image/png;base64," + Buffer.from("PNGDATA").toString("base64") });
  const uj = await up.json(); ok(up.status === 200 && /\/xf\/[0-9a-f]{40}\//.test(uj.url), "the client can upload a logo", up.status + "");
  const bad = await post({ upload: 1, name: "x.exe", type: "application/x-msdownload", data: "data:application/x-msdownload;base64,AAAA" });
  ok(bad.status === 400, "other file types are refused"); }
// Onboarding tracker (staged flow: customer success -> service RM -> app support + ops -> welcome mail)
{ const ot = JSON.parse(kv.get("ot:opp1abcdefgh") || "null"); 
  ok(ot && ot.flow === 3 && ["desk", "app", "web"].every(k => ot.teams[k] && ot.teams[k].s === "Not started") && ["cs", "srm", "asup", "ops"].every(k => ot.teams[k] && ot.teams[k].wait) && JSON.parse(kv.get("ot:index")).includes("opp1abcdefgh"), "submitting the form opens desk creation (Ashutosh), app and website now; customer success, service RM, app support and ops wait their turn", JSON.stringify(ot && ot.teams));
  const subj = sent.map(x => x.subject || "");
  ok(["App team", "Website team"].every(n => subj.some(s => s.startsWith("NEW ONBOARDING DETAILS-ARN-123456 | ") && s.includes(n))) && !subj.some(s => /\| Operations/.test(s)), "the app team and the website team get their email at once; operations does not yet", subj.filter(s => /onboarding/i.test(s)).join(" | ").slice(0, 300));
  const web = sent.find(x => /Website team/.test(x.subject || "")), app = sent.find(x => /App team/.test(x.subject || ""));
  ok(web && /samplewealth\.test/.test(web.html) && !/bse-secret/.test(web.html) && /\/otu\/opp1abcdefgh\.web\./.test(web.html) && (web.emailCc || []).includes("rm1@wylth.com"), "the website team's email has the website requirements and its own update link, RM in copy, no passwords");
  ok(app && /Sample Wealth/.test(app.html) && !/samplewealth\.test/.test(app.html), "the app team's email has only the app requirements");
  ok(upserts.some(x => /^mobile\.app@wylth\.com$/i.test(x.email)) && (app.emailCc || []).some(c => /^aditya@/i.test(c)), "app mail goes to mobile.app@wylth.com with Aditya, Ankita and Nikhil in copy");
  ok(web && web.attachments && web.attachments.length === 2 && web.attachments.includes(LOGO_URL) && /Logo:/.test(web.html), "the website team gets an Excel of the website details and the logo file", JSON.stringify(web && web.attachments));
  { const wx = web.attachments.find(u => u !== LOGO_URL), fx2 = await worker.fetch(new Request(wx), env, { waitUntil() {} }), xs2 = Buffer.from(await fx2.arrayBuffer()).toString("latin1");
    ok(fx2.status === 200 && xs2.includes("Current website") && xs2.includes("www.oldsite.test") && xs2.includes("Services offered / products offered") && xs2.includes(LOGO_URL), "the website Excel has current website, services / products offered and the logo link"); }
  const csm = sent.filter(x => /^NEW ONBOARDING DETAILS-ARN-123456$/.test(x.subject || "")).pop();
  ok(csm && /\/otu\/opp1abcdefgh\.desk\./.test(csm.html) && (csm.emailCc || []).includes("rm1@wylth.com"), "the form mail has the desk creation update link and the sales RM in copy", JSON.stringify(csm && csm.emailCc));
  const go = (link, body) => worker.fetch(new Request(link, body ? { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body } : undefined), env, { waitUntil() {} });
  const linkOf = (m, tm) => m.html.match(new RegExp("https://[^\"]+/otu/[^\"]+\\." + tm + "\\.[^\"]+"))[0].replace(/&amp;/g, "&");
  const webLink = linkOf(web, "web"), deskLink = linkOf(csm, "desk");
  let g2 = await go(webLink); const page = await g2.text();
  ok(g2.status === 200 && /Website team/.test(page) && /Save update/.test(page) && !/bse-secret/.test(page), "the update link opens a status page for that team");
  ok((await go(webLink.replace(".web.", ".app."))).status === 404, "a link can't be reused for another team");
  const n0 = sent.length;
  g2 = await go(webLink, "by=Web+Person&s=Welcome+call+done&note=Domain+checked");
  let ot2 = JSON.parse(kv.get("ot:opp1abcdefgh"));
  const upd = sent.slice(n0).find(x => /Onboarding update/.test(x.subject || ""));
  ok(g2.status === 200 && ot2.teams.web.s === "Welcome call done" && ot2.stage === "With desk creation" && upd && /Domain checked/.test(upd.html) && JSON.parse(kv.get("notif:u-rm1") || "[]").some(n => /Website team marked Welcome call done/.test(n.text)), "a team update is saved, emailed to the RM and the sales head, and shown as a panel notice", (upd && upd.subject) || "");
  r = await act(tokR, { action: "otlist" });
  ok(r.status === 200 && r.body.items.length === 1 && r.body.items[0].teams.web.s === "Welcome call done" && r.body.items[0].teams.srm.wait && !r.body.items[0].file && !r.body.big, "the RM sees the client in the Onboarding tracker (without the Excel link)", JSON.stringify(r.body).slice(0, 160));
  r = await act(tokR, { action: "otupd", id: "opp1abcdefgh", team: "desk", s: "Desk created - partner registered" });
  ok(r.status === 403, "an RM can't change a team's status");
  r = await act(tokR, { action: "otupd", id: "opp1abcdefgh", team: "sales", note: "Client travelling till Monday" });
  ok(r.status === 200 && r.body.item.log[0].text === "Client travelling till Monday", "an RM can add a note for everyone");
  r = await act(tokA, { action: "otupd", id: "opp1abcdefgh", team: "ops", s: "QC done" });
  ok(r.status === 400 && /opens when/.test(r.body.error || ""), "a later step can't be updated before its turn", JSON.stringify(r.body));
  { // reminders every 2 hours go only to the steps that are open, and an overdue mail after 2 working days
    const o = JSON.parse(kv.get("ot:opp1abcdefgh")); const old = new Date(Date.now() - 5 * 864e5).toISOString();
    o.at = old; for (const k of Object.keys(o.teams)) { if (!o.teams[k].wait) o.teams[k].at = new Date(Date.now() - 3 * 36e5).toISOString(); delete o.teams[k].rem; }
    o.teams.app.s = "Pending with client"; kv.set("ot:opp1abcdefgh", JSON.stringify(o));
    const n1 = sent.length; let rr = await act(tokA, { action: "otremind" });
    const rem = sent.slice(n1).filter(x => /^REMINDER: NEW ONBOARDING DETAILS-ARN-123456 \| /.test(x.subject || "")), ovd = sent.slice(n1).filter(x => /^OVERDUE: /.test(x.subject || ""));
    ok(rr.status === 200 && rem.length === 3 && rem.some(x => /Desk creation/.test(x.subject) && /Update status/.test(x.html)) && !rem.some(x => /Operations|Service RM|App support|Customer success/.test(x.subject)) && ovd.length === 1, "open steps get a reminder with their update link, waiting steps don't, and the sales head gets one overdue mail", JSON.stringify(rr.body) + " " + rem.map(x => x.subject).join(" | "));
    ok(rem.find(x => /App team/.test(x.subject)) && /waiting on the partner/.test(rem.find(x => /App team/.test(x.subject)).html), "when a team is pending with the client, the reminder asks the RM to chase the client");
    rr = await act(tokA, { action: "otremind" });
    ok(rr.body.sent === 0 && rr.body.escalated === 0, "no second reminder within 2 hours, and the overdue mail goes once a day", JSON.stringify(rr.body)); }
  // 1. Desk creation (Ashutosh) -> 2. customer success second check -> 3. app support -> 4. operations; service RM alongside app support
  let pg = await (await go(deskLink)).text();
  ok(/Investor portal link/.test(pg) && /value="Arn123456"/.test(pg), "Ashutosh's desk page asks for the investor portal link and pre-fills the partner user ID");
  pg = await (await go(deskLink, "by=Ashutosh&s=Desk+created+-+partner+registered&note=Desk+ready")).text();
  ot2 = JSON.parse(kv.get("ot:opp1abcdefgh"));
  ok(/investor portal link/i.test(pg) && /class="err"/.test(pg) && ot2.teams.cs.wait, "the desk can't be marked created without the investor portal link");
  let n2 = sent.length;
  pg = await (await go(deskLink, "by=Ashutosh&s=Desk+created+-+partner+registered&note=Desk+ready&ipl=samplepartner.wylth.com&puid=Arn123456")).text();
  ot2 = JSON.parse(kv.get("ot:opp1abcdefgh"));
  const csM = sent.slice(n2).find(x => /\| Customer success$/.test(x.subject || "")), srmMail = sent.slice(n2).find(x => /\| Service RM$/.test(x.subject || ""));
  ok(!ot2.teams.cs.wait && !ot2.teams.srm.wait && ot2.teams.asup.wait && ot2.teams.ops.wait && ot2.stage === "With customer success" && ot2.welcome.ipl === "https://samplepartner.wylth.com" && !sent.slice(n2).some(x => /\| (App support|Operations)$/.test(x.subject || "")), "desk created: customer success and the service RMs (one team) get their mails together; Abhijit and Amala wait", ot2.stage);
  ok(ot2.srm && ot2.srm.p.k === "Deepali" && ot2.srm.s.k === "Dipa" && ot2.srm.e.k === "Ankita", "the service RMs are picked when the desk is created (primary, fixed-pair secondary, engagement)", JSON.stringify(ot2.srm && [ot2.srm.p.k, ot2.srm.s.k, ot2.srm.e && ot2.srm.e.k]));
  ok(csM && upserts.some(x => /^customer\.success@/i.test(x.email)) && csM.attachments && csM.attachments.length === 1 && /second verification/i.test(csM.html) && /RTA forwarding/.test(csM.html) && /Your step now/.test(csM.html) && /\/otu\/opp1abcdefgh\.cs\./.test(csM.html) && (csM.emailCc || []).includes("rm1@wylth.com"), "customer success gets the Excel and its update link for the second verification, sales RM in copy");
  ok(!srmMail && csM && /Service RMs for this client:<\/b> Deepali Shedge \(primary\), Dipa Swami \(secondary\), Ankita Sawant \(engagement\)/.test(csM.html.replace(/\s+/g, " ")) && /Sample Partner_123456 - Wylth_PR/.test(csM.html), "one mail for customer success and the service RMs (one team): the customer success mail names the service RMs and the WhatsApp group; no separate service RM mail", (csM && csM.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 300)) + " | srmMail:" + !!srmMail);
  ok(ot2.teams.srm.s === "Hand-over done" && /customer success/i.test(ot2.teams.srm.by || "") && ot2.welcome.wag === "Sample Partner_123456 - Wylth_PR", "no separate service RM step: it is part of customer success (the WhatsApp group name is filled in for the welcome mail)", JSON.stringify(ot2.teams.srm));
  r = await act(tokA, { action: "otupd", id: "opp1abcdefgh", team: "asup", s: "Done" });
  ok(r.status === 400 && /customer success/.test(r.body.error || ""), "app support cannot be updated before customer success confirms", JSON.stringify(r.body));
  const csLink = linkOf(csM, "cs"); n2 = sent.length;
  await go(csLink, "by=Chitra&s=Second+verification+done+-+credentials+confirmed&note=All+logins+checked");
  ot2 = JSON.parse(kv.get("ot:opp1abcdefgh"));
  const asM = sent.slice(n2).find(x => /\| App support$/.test(x.subject || ""));
  ok(!ot2.teams.asup.wait && ot2.teams.ops.wait && ot2.stage === "With app support" && !sent.slice(n2).some(x => /\| (Operations|Service RM)$/.test(x.subject || "")), "credentials confirmed: Abhijit (app support) gets his mail next; Amala still waits", ot2.stage);
  ok(asM && upserts.some(x => /^application\.support@/i.test(x.email)) && (asM.emailCc || []).includes("abhijit@wylth.com") && /ARN to email mapping/.test(asM.html) && asM.attachments && asM.attachments.length === 1, "app support mail: application.support@, Abhijit in copy, the Excel");
  n2 = sent.length; r = await act(tokA, { action: "otupd", id: "opp1abcdefgh", team: "asup", s: "Done", note: "Mapping checked" });
  ot2 = JSON.parse(kv.get("ot:opp1abcdefgh"));
  const opsM = sent.slice(n2).find(x => /\| Operations$/.test(x.subject || ""));
  ok(r.status === 200 && !ot2.teams.ops.wait && ot2.stage === "With operations", "app support done opens operations", ot2.stage);
  ok(opsM && opsM.attachments && opsM.attachments.length === 1 && /QC done/.test(opsM.html) && upserts.some(x => /^wylth\.operations@/i.test(x.email)), "operations gets the full Excel");
  // Operations QC done -> welcome mail to the partner
  const n4 = sent.length;
  r = await act(tokA, { action: "otupd", id: "opp1abcdefgh", team: "ops", s: "QC done", note: "Data uploaded and checked" });
  ot2 = JSON.parse(kv.get("ot:opp1abcdefgh"));
  const wm = sent.slice(n4).find(x => /^Welcome to Wylth \| ARN-123456/.test(x.subject || ""));
  ok(r.status === 200 && wm && wm.emailFrom === "ankitas@wylth.com" && wm.contactId && /Arn123456/.test(wm.html) && /https:\/\/samplepartner\.wylth\.com/.test(wm.html) && /Deepali Shedge/.test(wm.html) && /Dipa Swami/.test(wm.html) && /Ankita Sawant - 9925299584/.test(wm.html) && /Sample Partner_123456 - Wylth_PR/.test(wm.html) && /crm\.wylth\.com/.test(wm.html) && ["deepali@wylth.com", "dipa@wylth.com", "rm1@wylth.com"].every(c => (wm.emailCc || []).includes(c)) && ot2.welcome.sent, "QC done sends the welcome mail from Ankita's mailbox with logins, service team and WhatsApp group; service RMs and sales RM in copy", JSON.stringify(wm && { from: wm.emailFrom, cc: wm.emailCc, s: wm.subject }));
  ok(!/attached Welcome Deck/.test(wm.html) && !(wm.attachments || []).length, "with no Welcome Deck uploaded, the mail doesn't mention an attachment");
  r = await act(tokR, { action: "otdeck", name: "deck.pdf", data: "data:application/pdf;base64," + Buffer.from("%PDF-1.4 deck").toString("base64") });
  ok(r.status === 403, "only an admin can upload the Welcome Deck");
  r = await act(tokA, { action: "otdeck", name: "Wylth Welcome Deck.pdf", data: "data:application/pdf;base64," + Buffer.from("%PDF-1.4 deck").toString("base64") });
  ok(r.status === 200 && r.body.deck && r.body.deck.name === "Wylth Welcome Deck.pdf", "the admin uploads the standard Welcome Deck");
  const n5 = sent.length;
  r = await act(tokA, { action: "otwelcome", id: "opp1abcdefgh", preview: true });
  ok(r.status === 200 && /attached Welcome Deck/.test(r.body.preview.html) && r.body.preview.from === "ankitas@wylth.com" && sent.length === n5, "preview shows the welcome mail with the deck, without sending");
  r = await act(tokA, { action: "otwelcome", id: "opp1abcdefgh" });
  const wm2 = sent.slice(n5).find(x => /^Welcome to Wylth/.test(x.subject || ""));
  ok(r.status === 200 && wm2 && (wm2.attachments || []).length === 1 && r.body.item.welcome.n === 2, "the admin can send the welcome mail again, now with the deck attached");
  for (const k of ["asup", "app", "web"]) r = await act(tokA, { action: "otupd", id: "opp1abcdefgh", team: k, s: k === "web" ? "Website done and handed over to client" : "Done", note: k + " done" });
  const fin = sent.filter(x => /Onboarding complete/.test(x.subject || ""));
  ok(r.status === 200 && r.body.item.stage === "Live" && fin.length === 1, "when every step is done the client shows as Live and everyone gets one 'complete' email", r.body.item && r.body.item.stage);
  // Allocation by share: many desks created -> primaries follow the SRM Master File shares; secondary is the fixed pair
  const base = JSON.parse(kv.get("ot:opp1abcdefgh")), ix = JSON.parse(kv.get("ot:index"));
  for (let i = 0; i < 65; i++) { const id = "oppalloc" + String(i).padStart(4, "0"), c = JSON.parse(JSON.stringify(base)); c.id = id; delete c.srm; c.welcome = {}; c.teams = { cs: { s: "Not started", on: c.at }, srm: { s: "Waiting", wait: true }, asup: { s: "Waiting", wait: true }, ops: { s: "Waiting", wait: true } }; kv.set("ot:" + id, JSON.stringify(c)); ix.push(id); }
  kv.set("ot:index", JSON.stringify(ix));
  for (let i = 0; i < 65; i++) await act(tokA, { action: "otupd", id: "oppalloc" + String(i).padStart(4, "0"), team: "cs", s: "Second verification done - credentials confirmed" });
  const cnt = JSON.parse(kv.get("ot:srmcnt")), all = ix.filter(id => id.startsWith("oppalloc")).map(id => JSON.parse(kv.get("ot:" + id)).srm), tot = 66;
  const want = { Deepali: 15.15, Dipa: 15.15, Koyal: 15.15, Pooja: 15.15, Priyanka: 15.15, Siddhant: 12.12, Sujit: 12.12 };
  ok(Object.keys(want).every(k => Math.abs(cnt[k] - want[k] / 99.99 * tot) <= 1), "66 clients split by the Excel shares (15.15% x 5, 12.12% for Siddhant and Sujit)", JSON.stringify(cnt));
  const pairOk = all.every(m => ({ Deepali: "Dipa", Dipa: "Deepali", Koyal: "Siddhant", Pooja: "Priyanka", Priyanka: "Pooja", Siddhant: "Koyal", Sujit: "Farha" })[m.p.k] === m.s.k);
  const eng = all.map(m => m.e.k);
  ok(pairOk && eng.slice(0, 3).join() === "Riya,Sushila,Ankita" && eng.filter(x => x === "Ankita").length === 21, "the secondary is always the fixed partner, engagement RMs take turns", eng.slice(0, 6).join());
  r = await act(tokA, { action: "otsrm", id: "oppalloc0000", p: "Pooja" });
  ok(r.status === 200 && r.body.item.srm.p.k === "Pooja" && r.body.item.srm.s.k === "Priyanka" && r.body.mailed && r.body.item.srm.by === "admin", "the admin can change the service RM; the new one is emailed");
  r = await act(tokR, { action: "otsrmcfg", pairs: [], eng: [], dir: {} });
  ok(r.status === 403, "only an admin can change the allocation");
  r = await act(tokA, { action: "otsrmcfg", pairs: [["Deepali", "Dipa", 50], ["Dipa", "Deepali", 50]], eng: ["Riya"], dir: { Deepali: ["Deepali Shedge", "deepali@wylth.com", "9800000001"], Dipa: ["Dipa Swami", "dipa@gmail.com", ""], Riya: ["Riya Pandey", "riya@wylth.com", ""] } });
  ok(r.status === 400 && /wylth\.com/.test(r.body.error || ""), "allocation emails must be @wylth.com");
  r = await act(tokA, { action: "otsrmcfg", pairs: [["Deepali", "Dipa", 50], ["Dipa", "Deepali", 50]], eng: ["Riya"], dir: { Deepali: ["Deepali Shedge", "deepali@wylth.com", "9800000001"], Dipa: ["Dipa Swami", "dipa@wylth.com", ""], Riya: ["Riya Pandey", "riya@wylth.com", ""] }, viewers: ["amit@wylth.com", "rm1@wylth.com"] });
  ok(r.status === 200 && r.body.srmCfg.pairs.length === 2 && r.body.viewers.includes("rm1@wylth.com"), "the admin saves a new allocation and the view-access list");
  r = await act(tokR, { action: "otlist" });
  ok(r.status === 200 && r.body.big && r.body.items.length === 66 && !r.body.adm, "someone on the view-access list (e.g. Amit, Rishabh) sees every client, read-only", r.body.items && r.body.items.length + ""); }

// ---- Employee profiles
const rows = [{ name: "RM One", mail: "rm1@wylth.com", pos: "Sales Manager", joined: "2024-04-01", imei1: "111" }, { name: "Other Person", mail: "other@wylth.com", imei1: "222" }];
r = await act(tokR, { action: "empset", rows });
ok(r.status === 403, "only an admin can upload employee profiles", r.status + "");
r = await act(tokA, { action: "empset", rows });
ok(r.status === 200, "the admin uploads employee profiles", r.status + " " + JSON.stringify(r.body).slice(0, 120));
r = await act(tokR, { action: "empget" });
ok(r.status === 200 && r.body.me && r.body.me.imei1 === "111" && !r.body.all && !JSON.stringify(r.body).includes("222"), "an employee sees only their own profile", JSON.stringify(r.body).slice(0, 160));
r = await act(tokA, { action: "empget" });
ok(r.status === 200 && Array.isArray(r.body.all) && r.body.all.length === 2, "the admin can see every profile");
// Hold mode (the default until Arpit switches it off): only customer success gets the form; every other onboarding mail goes to the sales head only; reminders paused
{ kv.set("cfg", JSON.stringify({ users: { "admin@example.com": { role: "admin" } } }));
  const o = JSON.parse(kv.get("onb:opp1abcdefgh")); o.at = new Date(Date.now() - 12e4).toISOString(); kv.set("onb:opp1abcdefgh", JSON.stringify(o));
  kv.delete("ot:opp1abcdefgh");
  const h0 = sent.length;
  const gh = await post({ data: full });
  const hs = sent.slice(h0), csMail = hs.find(x => /^NEW ONBOARDING DETAILS-ARN-123456/.test(x.subject || "")), held = hs.filter(x => /^\[ON HOLD - would go to /.test(x.subject || ""));
  ok(gh.status === 200 && csMail && !/ON HOLD/.test(csMail.subject), "on hold: customer success still gets the onboarding form as normal", gh.status + " " + hs.map(x => x.subject).join(" | ").slice(0, 300));
  ok(held.length >= 1 && held.every(x => !(x.emailCc || []).length && /would have gone to/.test(x.html)), "on hold: the app / website team mails come to the sales head only, saying who they were for", held.map(x => x.subject).join(" | ").slice(0, 300));
  let rr = await act(tokA, { action: "otupd", id: "opp1abcdefgh", team: "app", s: "In progress", note: "test" });
  ok(rr.status === 400 && /Set an ETA/.test(rr.body.error || ""), "an in-progress status needs an ETA", JSON.stringify(rr.body));
  const eta1 = new Date(Date.now() + 2 * 864e5 + 198e5).toISOString().slice(0, 16);
  const h1 = sent.length; rr = await act(tokA, { action: "otupd", id: "opp1abcdefgh", team: "app", s: "In progress", note: "test", eta: eta1 });
  ok(rr.status === 200 && JSON.parse(kv.get("ot:opp1abcdefgh")).teams.app.eta && /ETA /.test(rr.body.item.teams.app.note), "the ETA is saved and shown with the step in the tracker", JSON.stringify(rr.body).slice(0, 200));
  const up = sent.slice(h1);
  ok(rr.status === 200 && up.length >= 1 && up.every(x => /^\[ON HOLD/.test(x.subject || "") && !(x.emailCc || []).length), "on hold: status update mails also come to the sales head only", up.map(x => x.subject).join(" | ").slice(0, 200)); }
{ // two ARNs: ARN 2 gives only its own details; the Excel fills its column from ARN 1 for the rest
  const o = JSON.parse(kv.get("onb:opp1abcdefgh")); o.at = new Date(Date.now() - 12e4).toISOString(); kv.set("onb:opp1abcdefgh", JSON.stringify(o));
  const v2 = { ...idArn(2), nEnt: "2", arnCode_2: "654321", plats_2: "MFU", platDefault_2: "MFU", mfuUser_2: "mfu2", mfuPass_2: "mfu2-secret", kfinUser_2: "k2", kfinPass_2: "k2-secret", kfinOk_2: full.kfinOk, camsEmail_2: "cams2@client.test", camsOk_2: full.camsOk };
  const n0 = sent.length, g2 = await post({ data: Object.assign({}, full, v2) }), j2 = await g2.json();
  const m2 = sent.slice(n0).find(x => /^NEW ONBOARDING DETAILS-ARN-123456, ARN-654321/.test(x.subject || ""));
  ok(g2.status === 200 && m2, "a 2-ARN form goes through with ARN 2's own details, subject lists both ARNs", g2.status + " " + JSON.stringify(j2).slice(0, 200));
  m2 && ok(/Second Holder B/.test(m2.html) && /ABCPB1002K|AB\*+2K/.test(m2.html), "the onboarding mail body shows ARN 2's own name and PAN", m2.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(300, 2500));
  if (m2) { const fx2 = await worker.fetch(new Request(m2.attachments[0]), env, { waitUntil() {} }), xb = Buffer.from(await fx2.arrayBuffer());
    if (process.env.XLSX_OUT2) (await import("node:fs")).writeFileSync(process.env.XLSX_OUT2, xb);
    const xs2 = xb.toString("latin1"), cnt = s => xs2.split(s).length - 1;
    ok(xs2.includes("ARN-654321") && xs2.includes("mfu2") && xs2.includes("ABCPB1002K") && xs2.includes("1980-01-02".split("-").reverse()[0]) && xs2.includes("Second Holder B") && xs2.includes("2 Second Road, Indore 452001"), "the Excel's ARN 2 column has ARN 2's own PAN, date of birth, name, address and logins"); } }
// ---- 29 Dec: primary ARN, up to 10 ARNs, BSE version, Fundsnet note, ETA-based reminders
const ageOnb = () => { const o = JSON.parse(kv.get("onb:opp1abcdefgh")); o.at = new Date(Date.now() - 12e4).toISOString(); kv.set("onb:opp1abcdefgh", JSON.stringify(o)); };
const perArn = n => ({ ...idArn(n), ["arnCode_" + n]: String(700000 + n), ["plats_" + n]: "None", ["kfinUser_" + n]: "k" + n, ["kfinPass_" + n]: "kp" + n, ["kfinOk_" + n]: full.kfinOk, ["camsEmail_" + n]: "c" + n + "@client.test", ["camsOk_" + n]: full.camsOk });
{ ageOnb(); const n0 = sent.length, g = await post({ data: Object.assign({}, full, perArn(2), { nEnt: "2", primary: "2" }) }), j = await g.json();
  const m = sent.slice(n0).find(x => /^NEW ONBOARDING DETAILS-/.test(x.subject || ""));
  ok(g.status === 200 && m && /^NEW ONBOARDING DETAILS-ARN-700002, ARN-123456/.test(m.subject) && /Primary ARN \(for operations mapping\)/.test(m.html) && /ARN-700002/.test(m.html), "with 2 ARNs the partner picks the primary: it leads the subject and is named in the customer success mail", (m && m.subject) + " " + JSON.stringify(j).slice(0, 120));
  if (m) { const xb = Buffer.from(await (await worker.fetch(new Request(m.attachments[0]), env, { waitUntil() {} })).arrayBuffer()).toString("latin1");
    ok(xb.includes("ARN 2 (Primary)") && !xb.includes("ARN 1 (Primary)") && xb.includes("BSE StAR MF 2.0"), "the Excel marks the chosen ARN as primary and has the BSE version"); }
  const ot = JSON.parse(kv.get("ot:opp1abcdefgh")); ok(/^ARN-700002/.test(ot.code), "the tracker uses the primary ARN first (portal user ID, WhatsApp group)", ot.code); }
{ ageOnb(); let d = Object.assign({}, full, { nEnt: "10", primary: "1" }); for (let n = 2; n <= 10; n++) Object.assign(d, perArn(n));
  const n0 = sent.length, g = await post({ data: d }), j = await g.json(), m = sent.slice(n0).find(x => /^NEW ONBOARDING DETAILS-/.test(x.subject || ""));
  ok(g.status === 200 && m && (m.subject.match(/ARN-\d+/g) || []).length === 10 && /ARN-700010/.test(m.subject), "a partner can give up to 10 ARNs in one form, with one customer success mail", (m && m.subject.slice(0, 120)) + " " + JSON.stringify(j).slice(0, 120));
  if (m) { const xr = Buffer.from(await (await worker.fetch(new Request(m.attachments[0]), env, { waitUntil() {} })).arrayBuffer()), xb = xr.toString("latin1"); if (process.env.XLSX_OUT10) (await import("node:fs")).writeFileSync(process.env.XLSX_OUT10, xr); ok(xb.includes("ARN 10") && xb.includes("c10@client.test"), "the Excel has a column for each of the 10 ARNs"); }
  ageOnb(); const g11 = await post({ data: Object.assign({}, d, { nEnt: "11" }) }); ok(g11.status === 200 && JSON.parse(kv.get("onb:opp1abcdefgh")).data.nEnt === "10", "more than 10 is capped at 10"); }
{ const pg = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
  ok(/statement of account/.test(pg) && /"max":10/.test(pg) && /BSE StAR MF version/.test(pg) && /Registration with CAMS and KFintech is mandatory/.test(pg) && /id="f_primary"/.test(pg), "the form has the BSE version, the no-Fundsnet warning, the CAMS / KFintech registration note, a primary ARN picker and room for 10 ARNs"); }
{ ageOnb(); const g = await post({ data: Object.assign({}, full, { camsOk: "Not registered: CAMS says this email is not registered" }) }), j = await g.json();
  ok(g.status === 400 && /not registered with CAMS/.test(j.error || ""), "a CAMS email that is not registered stops the form, with a red message", JSON.stringify(j).slice(0, 160));
  const pg = await (await worker.fetch(new Request(url), env, { waitUntil() {} })).text();
  ok(!/CAMS mailback password/.test(pg) && /Check on the CAMS mailback page/.test(pg) && /Is this email registered with CAMS/.test(pg), "CAMS asks only the email and whether CAMS shows it as registered (no password)"); }
{ kv.set("paylink", JSON.stringify({ url: "https://www.wylth.com/home/pay" })); ageOnb();
  const n0 = sent.length, rq = await act(tokA, { action: "onbsend", id: "opp1abcdefgh" }), mm = sent.slice(n0).find(x => x.type === "Email");
  ok(rq.status === 200 && mm && /Open the onboarding form/.test(mm.html) && mm.html.includes('href="https://www.wylth.com/home/pay"') && /even before you fill in the form/.test(mm.html) && !mm.html.includes("WYLPAY"), "the onboarding form email also has a Make the payment button, so the client can pay without filling the form", JSON.stringify(rq.body).slice(0, 120));
  kv.delete("paylink"); }
{ // Service RM allocation follows the SRM Master File: Approved partners per Pri SRM vs the shares (SRM-PERM Pivot, column D)
  const real = { Priyanka: 187, Pooja: 184, Dipa: 182, Koyal: 180, Deepali: 179, Siddhant: 114, Sujit: 109 }, pe = { Riya: 136, Ankita: 133, Sushila: 118 }, rows = [];
  for (const [k, n] of Object.entries(real)) for (let i = 0; i < n; i++) rows.push({ arn: k + i, priSrm: k, peRm: "", status: "Approved" });
  let i = 0; for (const [k, n] of Object.entries(pe)) for (let j = 0; j < n; j++) rows[i++].peRm = k;
  rows.push({ arn: "x1", priSrm: "Deepali", status: "Inactive" });
  kv.set("srmbase", JSON.stringify({ at: new Date(Date.now() - 864e5).toISOString(), rows })); kv.delete("ot:srmlog"); kv.delete("ot:srmcfg");
  const base = JSON.parse(kv.get("ot:opp1abcdefgh")), picks = [];
  for (let n = 0; n < 12; n++) { const id = "oppsrmbase" + String(n).padStart(2, "0"), c = JSON.parse(JSON.stringify(base)); c.id = id; c.flow = 3; delete c.srm; c.welcome = {}; c.teams = { desk: { s: "Desk created - partner registered" }, cs: { s: "Not started", on: c.at }, srm: { s: "Waiting", wait: true }, asup: { s: "Waiting", wait: true }, ops: { s: "Waiting", wait: true } }; kv.set("ot:" + id, JSON.stringify(c));
    await act(tokA, { action: "otupd", id, team: "cs", s: "Second verification done - credentials confirmed" }); const m = JSON.parse(kv.get("ot:" + id)).srm; picks.push(m && m.p.k + "/" + (m.e && m.e.k)); }
  ok(picks.every(p => /^(Sujit|Siddhant)\//.test(p)) && /^Sujit\//.test(picks[0]) && picks.filter(p => /^Sujit/.test(p)).length > picks.filter(p => /^Siddhant/.test(p)).length, "with today's SRM Master File counts, new clients go to the SRMs furthest below their share (Sujit first, then Siddhant)", picks.join(" "));
  ok(/\/Sushila$/.test(picks[0]) && picks.slice(0, 12).filter(p => /Sushila$/.test(p)).length >= 10, "the engagement RM with the fewest Approved partners (Sushila) gets the new ones", picks.join(" "));
  kv.delete("srmbase"); }
{ // Clients already in the tracker under the old order move to the 4-step order (like Ameer Ansari on 29 Dec)
  const base = JSON.parse(kv.get("ot:opp1abcdefgh")), mk = (id, flow, teams) => { const c = JSON.parse(JSON.stringify(base)); c.id = id; c.flow = flow; c.teams = teams; delete c.srm; kv.set("ot:" + id, JSON.stringify(c)); const ix = JSON.parse(kv.get("ot:index") || "[]"); ix.includes(id) || ix.push(id); kv.set("ot:index", JSON.stringify(ix)); };
  mk("oppoldflow1", 1, { cs: { s: "Done", by: "Ashutosh" }, ops: { s: "Not started" }, app: { s: "Done" } });
  mk("oppoldflow2", 2, { cs: { s: "Not started" }, srm: { s: "Waiting", wait: true }, asup: { s: "Waiting", wait: true }, ops: { s: "Waiting", wait: true } });
  mk("oppoldbusy", 1, { cs: { s: "Done" }, ops: { s: "Data upload in progress" } });
  const n0 = sent.length, r = await act(tokA, { action: "otlist" }), it = id => (r.body.items || []).find(x => x.id === id) || {};
  const a = it("oppoldflow1"), b = it("oppoldflow2"), c = it("oppoldbusy");
  ok(a.flow === 3 && a.teams.desk && a.teams.desk.dn && a.teams.cs.s === "Not started" && a.teams.ops.wait && a.teams.asup.wait && a.stage === "With customer success", "an older client whose customer success step was done: desk counts as done, customer success does the second check next, operations waits", JSON.stringify(a.teams && Object.fromEntries(Object.entries(a.teams).map(([k, t]) => [k, t.s]))));
  ok(b.flow === 3 && b.teams.desk && b.teams.desk.s === "Not started" && b.teams.cs.wait && b.teams.ops.wait && b.stage === "With desk creation", "an older client not started yet starts with Ashutosh (desk); everyone else waits", JSON.stringify(b.teams && Object.fromEntries(Object.entries(b.teams).map(([k, t]) => [k, t.s]))));
  ok(c.flow === 1 && !c.teams.desk, "a client where operations has already started work is left as it is");
  ok(!sent.slice(n0).some(x => /\| Operations/.test(x.subject || "")), "moving them sends no mail to operations");
  const n1 = sent.length, ru = await act(tokA, { action: "otupd", id: "oppoldflow1", team: "desk", s: "Desk created - partner registered", ipl: "old1.wylth.com", puid: "Old1" });
  const cm = sent.slice(n1).find(x => /\| Customer success$/.test(x.subject || ""));
  ok(cm && /RTA forwarding/.test(cm.html) && /Your step now/.test(cm.html), "a client moved to the new order: when Ashutosh marks the desk, customer success still gets its mail (the 29 Dec Ameer gap)", JSON.stringify(ru.body).slice(0, 200));
  const n3 = sent.length; await act(tokA, { action: "otupd", id: "oppoldflow1", team: "desk", s: "Desk created - partner registered", ipl: "old1.wylth.com", puid: "Old1" });
  ok(!sent.slice(n3).some(x => /\| Customer success$/.test(x.subject || "")), "customer success is not mailed twice"); }
{ // ETA: no reminder before it; one when it passes; then not again the same day
  const o = JSON.parse(kv.get("ot:opp1abcdefgh"));
  for (const k of Object.keys(o.teams)) if (k !== "app") { o.teams[k] = { s: "Waiting", wait: true }; }
  o.teams.app = { s: "In progress", at: new Date(Date.now() - 5 * 36e5).toISOString(), eta: new Date(Date.now() + 36e5).toISOString() }; kv.set("ot:opp1abcdefgh", JSON.stringify(o));
  let n0 = sent.length; await act(tokA, { action: "otremind" });
  ok(!sent.slice(n0).some(x => /^REMINDER: .*\| App team/.test(x.subject || "")), "no reminder while the ETA is still ahead, even hours after the last update");
  o.teams.app.eta = new Date(Date.now() - 6e4).toISOString(); kv.set("ot:opp1abcdefgh", JSON.stringify(o)); kv.delete("ot:remrun");
  n0 = sent.length; await act(tokA, { action: "otremind" }); const rm = sent.slice(n0).find(x => /REMINDER: .*\| App team/.test(x.subject || ""));
  ok(rm && /has passed/.test(rm.html), "once the ETA passes, the team gets a reminder saying so", sent.slice(n0).map(x => x.subject).join(" | ").slice(0, 200));
  kv.delete("ot:remrun"); n0 = sent.length; await act(tokA, { action: "otremind" });
  ok(!sent.slice(n0).some(x => /REMINDER: .*\| App team/.test(x.subject || "")), "after that, not again the same day"); }
{ // 31 Dec: the form submitted again while the steps are under way: the steps start again from desk creation
  const core = await import(repo + "/src/core.js");
  const viaCore = async (method, link, body, ct) => { const r = await core.handle(env, method, link, { "content-type": ct || "application/json" }, body == null ? null : Buffer.from(body)); const b = Buffer.isBuffer(r.body) ? r.body : Buffer.from(r.body || ""); return { status: r.status, text: (r.headers["content-encoding"] === "gzip" ? (await import("node:zlib")).gunzipSync(b) : b).toString("utf8") }; };
  const cfg0 = kv.get("cfg"); const c1 = JSON.parse(cfg0); c1.onbHold = false; kv.set("cfg", JSON.stringify(c1));
  const ID = "opp1abcdefgh", rec = () => JSON.parse(kv.get("ot:" + ID) || "null"), age = () => { const o = JSON.parse(kv.get("onb:" + ID)); o.at = new Date(Date.now() - 36e5).toISOString(); kv.set("onb:" + ID, JSON.stringify(o)); };
  kv.delete("onb:" + ID); kv.delete("ot:" + ID); kv.delete("ot:index"); kv.delete("onbd:" + ID);
  let rr = await viaCore("POST", url, JSON.stringify({ data: full }));
  ok(rr.status === 200 && rec() && rec().teams.desk.s === "Not started", "a first submission through the panel's route starts with desk creation", rr.text.slice(0, 160));
  await act(tokA, { action: "otupd", id: ID, team: "desk", s: "Desk created - partner registered", ipl: "sample.wylth.com", puid: "Arn123456" });
  { const csMail = sent.filter(x => /\| Customer success/.test(x.subject || "")).pop(), csLink = csMail.html.match(/https:\/\/[^"]+\/otu\/[^"]+\.cs\.[^"]+/)[0].replace(/&amp;/g, "&");
    const p = (await viaCore("GET", csLink, null)).text; (await import("fs")).writeFileSync("/tmp/otcs.html", p);
    const rowsOf = h => (h.match(/<tr>(?:(?!<\/tr>)[\s\S])*<\/tr>/g) || []).map(r => r.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"));
    const rs = rowsOf(p);
    ok(/>Update Customer success and service RM</.test(p) && !/service RM is assigned/.test(p), "the customer success update box is titled for customer success and service RM");
    ok(!rs.some(r => /^\|Service RM\|/.test(r)) && rs.some(r => /^\|Customer success and service RM\|/.test(r) && /\(primary\).*\(secondary\).*\(engagement\)/.test(r)), "the status page shows one 'Customer success and service RM' step, no separate Service RM row, with the service RMs named in it", rs.filter(r => /Customer|Service/.test(r)).join(" // ").slice(0, 400)); }
  await act(tokA, { action: "otupd", id: ID, team: "cs", s: "Second verification done - credentials confirmed" });
  await act(tokA, { action: "otupd", id: ID, team: "srm", s: "Hand-over done", wag: "Sample Partner_123456 - Wylth_PR" });
  await act(tokA, { action: "otupd", id: ID, team: "asup", s: "Done" });
  ok(!rec().teams.ops.wait, "(walked to operations: ops is open)");
  const before = kv.get("ot:" + ID);
  rr = await viaCore("POST", url.replace(/\.[\w-]+$/, ".forged"), JSON.stringify({ data: full }));
  ok(rr.status !== 200 && kv.get("ot:" + ID) === before, "a submission on a wrong link changes nothing", rr.status + "");
  rr = await viaCore("POST", url, JSON.stringify({ draft: 1, data: { entityName: "Sample Advisors Pvt Ltd" } }));
  ok(kv.get("ot:" + ID) === before, "saving a draft changes nothing");
  age(); let n0 = sent.length;
  rr = await viaCore("POST", url, JSON.stringify({ data: full }));
  const o = rec(), sj = sent.slice(n0).map(x => x.subject || "");
  ok(rr.status === 200 && o.teams.desk.s === "Not started" && /sample\.wylth\.com/.test((o.welcome || {}).ipl || "") && ["cs", "srm", "asup", "ops"].every(k => o.teams[k].wait) && o.stage === "With desk creation", "submitted again: desk creation starts again (portal link kept), customer success, service RM, app support and operations wait", JSON.stringify(o.teams).slice(0, 300));
  ok(sj.some(s => /^NEW ONBOARDING DETAILS-ARN-123456 \(updated\)$/.test(s)) && !sj.some(s => /\| (Operations|Customer success|App support|Service RM)/.test(s)), "only Ashutosh (the form mail) and the app / website teams hear about it; no mail to Amala or the others", sj.join(" | "));
  ok(/fresh start/.test(JSON.stringify(o.log.slice(0, 3))), "the tracker history says the steps started again");
  n0 = sent.length; await act(tokA, { action: "otupd", id: ID, team: "desk", s: "Desk created - partner registered", ipl: "sample.wylth.com", puid: "Arn123456" });
  ok(sent.slice(n0).some(x => /\| Customer success$/.test(x.subject || "")) && !sent.slice(n0).some(x => /\| (Operations|App support)/.test(x.subject || "")), "Ashutosh marks the desk created: customer success gets its mail, nobody further down", sent.slice(n0).map(x => x.subject).join(" | "));
  await act(tokA, { action: "otupd", id: ID, team: "cs", s: "Second verification done - credentials confirmed" });
  await act(tokA, { action: "otupd", id: ID, team: "srm", s: "Hand-over done", wag: "Sample Partner_123456 - Wylth_PR" });
  await act(tokA, { action: "otupd", id: ID, team: "asup", s: "Done" });
  await act(tokA, { action: "otupd", id: ID, team: "ops", s: "QC done" });
  const done = kv.get("ot:" + ID); age(); n0 = sent.length;
  rr = await viaCore("POST", url, JSON.stringify({ data: full }));
  ok(rr.status === 200 && rec().teams.ops.wait && rec().teams.desk.s === "Not started" && rec().teams.app.s === "Not started" && rec().teams.web.s === "Not started" && !rec().welcome.sent && /sample\.wylth\.com/.test(rec().welcome.ipl || "") && rec().srm && rec().srm.p, "even after the onboarding was finished, submitting again is a fresh start: every step back to the beginning, welcome mail to go again; portal link and service RMs kept", JSON.stringify(rec().teams).slice(0, 300));
  // team status page: "Your name" offers the team's people
  const link = (rec().links || {}).desk || null;
  const pg = await viaCore("GET", "https://p/otu/" + ID + ".desk.x", null);
  const { OT_PAGE_JS } = await import(repo + "/src/otassist.js");
  ok(OT_PAGE_JS.includes("Ashutosh Jadhav") && OT_PAGE_JS.includes("Someone else"), "the status page script offers the team's people, with 'Someone else' to type a name");
  kv.set("cfg", cfg0); }
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
