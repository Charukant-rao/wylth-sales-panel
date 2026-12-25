// Client directory (SRM Master File merged in): reader, extra columns, city top 3, contact masking, admin upload, blob pickup, page.
import fs from "node:fs";
import vm from "node:vm";
import { parseSrmMaster, excelDate, cityName, rankTop, viewRows, hideContacts, clientBaseRoute, loadSrm, _resetForTests, CLIENT_JS } from "../src/clientbase.js";
import { makeEnv, handle } from "../src/core.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };
const buf = fs.readFileSync(new URL("./fixtures/srm-master.xlsx", import.meta.url));

const { sheet, rows, xcols } = parseSrmMaster(buf);
ok(sheet === "Master File_New", "reads the Master File_New sheet, not the old Master File");
ok(rows.length === 7, "one row per ARN, blank and duplicate ARNs skipped (" + rows.length + ")");

{ const a1 = rows.find(r => r.arn === "10001");
  ok(xcols.includes("Fam CD") && xcols.includes("FD calling status") && a1.x["Fam CD"] === "1" && a1.x["FD calling status"] === "x", "other SRM columns kept (Fam CD, second Status column) (" + xcols.join(", ") + ")");
  ok(!("Partner Name" in a1.x) && !("City" in a1.x), "known columns are not repeated in the extras");
  ok(hideContacts("call 98765 43210 or a@b.co, ref 2024") === "call [number hidden] or [email hidden], ref 2024", "numbers and emails hidden in remarks, short numbers kept");
  const rv = viewRows({ rows: [Object.assign({}, a1, { x: { Remarks: "spoke on 9876543210" } })] }, false)[0];
  ok(rv.x.Remarks === "spoke on [number hidden]", "an RM gets remarks without the number");
}
const a = rows.find(r => r.arn === "10001");
ok(a && a.partner === "Alpha Advisors & Co" && a.status === "Approved" && a.since === "2021-03-05" && a.city === "Pune" && a.peRm === "Riya" && a.platform === "BSE" && a.code === "ARN-10001", "row mapped (first Status column, OB date, city in title case, entities)");
ok(rows.find(r => r.arn === "10003").phone === "+91 9000000013", "phone normalised to +91 and 10 digits");
ok(cityName("BANGALORE") === "Bengaluru" && cityName("Mumbai Suburban") === "Mumbai" && cityName("navi mumbai") === "Navi Mumbai", "city spellings merged"); ok(excelDate(45000) === "2023-03-15" && excelDate("26/11/2025") === "2025-11-26" && excelDate("") === "", "Excel day numbers and dd/mm/yyyy dates");

const rank = rankTop(rows);
ok(rank.get("10001") === 1 && rank.get("10002") === 2 && rank.get("10003") === 3 && !rank.has("10004"), "Pune top 3 = the 3 oldest Approved users");
ok(!rank.has("10005") && !rank.has("10006"), "Inactive and Rejected users are never in the top 3, however old");
ok(rank.get("10007") === 1, "each city ranked on its own (Jaipur)");
const rmView = viewRows({ rows }, false), adminView = viewRows({ rows }, true);
ok(rmView.find(r => r.arn === "10001").phone && !rmView.find(r => r.arn === "10004").phone && !rmView.find(r => r.arn === "10005").phone, "RM sees phone only for city top 3");
ok(adminView.every(r => r.phone), "admin sees every phone");

// routes
const store = new Map(), kv = { async get(k, t) { const v = store.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { store.set(k, v); } };
store.set("mfd:01", JSON.stringify({ "10001": { email: "Partner.One@example.com" } }));
const env = { PANEL_KV: kv };
const snapAs = role => async () => new Response(JSON.stringify({ me: { id: "u1", role }, leads: [], parts: 1, pipelines: [{ name: "Wylth Sales Pipeline - TEST" }] }));
const H = new Headers({ "x-panel-session": "tok", "x-file-name": "SRM%20Master%20File.xlsx" });
const call = async (role, path, method = "GET", body = null) => { const r = await clientBaseRoute(env, new URL("https://x" + path), method, H, body, snapAs(role), async () => new Response("", { status: 404 })); return { status: r.status, j: JSON.parse(r.body.toString("utf8")) }; };
_resetForTests();
let r = await call("admin", "/api/clientbase/list");
ok(r.status === 200 && r.j.empty === true && r.j.admin === true, "empty before any upload");
r = await call("rm", "/api/clientbase/upload", "POST", buf);
ok(r.status === 403, "an RM cannot upload");
r = await call("admin", "/api/clientbase/upload", "POST", buf);
ok(r.status === 200 && r.j.rows === 7 && r.j.byStatus.Approved === 5 && r.j.withEmail === 1, "admin upload stored, emails taken from the AMFI list");
r = await call("rm", "/api/clientbase/list");
const top = r.j.rows.find(x => x.arn === "10001"), other = r.j.rows.find(x => x.arn === "10004");
ok(top.top === 1 && top.email === "partner.one@example.com" && top.phone, "RM gets contact for a top-3 user");
ok(other.top === 0 && other.phone === "" && other.email === "", "RM gets no contact for other users");
r = await call("admin", "/api/clientbase/upload", "POST", Buffer.from("not a spreadsheet at all, just text that is long enough to pass the size check ........................"));
ok(r.status >= 400, "a wrong file is refused and the old data kept");
ok((await call("rm", "/api/clientbase/list")).j.rows.length === 7, "old data still there");
ok((await clientBaseRoute(env, new URL("https://x/api/clientbase/list"), "GET", new Headers(), null, snapAs("rm"))).status === 401, "no session: 401");

// blob pickup through the container SAS
_resetForTests(); const store2 = new Map(), kv2 = { async get(k, t) { const v = store2.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { store2.set(k, v); } };
let seen = "", calls = 0;
const fake = async u => { calls++; seen = String(u); return new Response(buf, { headers: { etag: '"v1"' } }); };
const env2 = { PANEL_KV: kv2, TRACKER_CONTAINER_SAS_URL: "https://acct.blob.core.windows.net/list?sp=r&sig=abc" };
const d = await loadSrm(env2, fake);
ok(d && d.rows.length === 7 && d.source === "blob", "file picked up from the blob container");
ok(seen === "https://acct.blob.core.windows.net/list/SRM%20Master%20File.xlsx?sp=r&sig=abc", "blob URL built from the container SAS");
await loadSrm(env2, fake); ok(calls === 1, "blob checked at most every 10 minutes");

// page: script compiles, is loaded, and the Sold list carries the hooks
ok((() => { try { new vm.Script(CLIENT_JS); return true; } catch (e) { console.log(e.message); return false; } })(), "page script compiles");
const kvE = { async get() { return null; }, async getWithMetadata() { return { value: null, metadata: null }; }, async put() {}, async delete() {} };
const page = await handle(makeEnv(kvE), "GET", "https://example.azurewebsites.net/", new Headers(), null);
const html = page.body.toString("utf8"), scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x => x[1]);
let compiled = true; for (const s of scripts) { try { new vm.Script(s); } catch (e) { compiled = false; console.log(e.message); } }
ok(scripts.length > 0 && compiled, "panel scripts still compile");
ok(html.includes('<script src="/clientbase.js"></script>'), "page loads /clientbase.js");
ok(html.includes("window.CB_SOLD_SPECS()") && html.includes("window.CB_SOLD_KEEP(l)") && html.includes("window.CB_SOLD_BAR(all0)"), "Sold list has the Wylth status hooks");
ok(CLIENT_JS.includes("In pipeline, not marked sold") && CLIENT_JS.includes("Not in the sales panel") && CLIENT_JS.includes("openLead(d.cbdlead)"), "the directory shows where each partner sits in the sales panel");
ok(!CLIENT_JS.includes("Existing users") && !CLIENT_JS.includes("cb-tab"), "no separate Existing users tab any more");
ok(html.includes('if(typeof window.CB_DIR_HTML==="function")return window.CB_DIR_HTML()'), "the Client directory tab draws the merged directory");
ok(!html.includes('searchBar("leadQ"'), "All leads has no search box of its own");
const js = await handle(makeEnv(kvE), "GET", "https://example.azurewebsites.net/clientbase.js", new Headers(), null);
ok(js.status === 200 && /javascript/.test(js.headers["content-type"]), "/clientbase.js served");
// 25 Dec: the Client directory's onboarding date is the sale date in the Sold list (matched by ARN only)
ok(CLIENT_JS.includes("window.CB_SINCE") && CLIENT_JS.includes("applySince()"), "Client directory hands its onboarding dates to the Sold list");
ok(CLIENT_JS.includes("r.soldOn = r.since || d.date"), "Client directory shows the same sold date as the Sold list");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
