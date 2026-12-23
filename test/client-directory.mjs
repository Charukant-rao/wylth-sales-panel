// Client directory page: draws the SRM file merged with the panel's sold clients, and hides contacts from RMs
// except for the chosen city's 3 longest-standing Approved users. Runs the real page script with fake data.
import vm from "node:vm";
import { viewRows, CLIENT_JS } from "../src/clientbase.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };

const P = (arn, partner, city, status, since, phone, x) => ({ arn, code: "ARN-" + arn, partner, phone, email: partner.split(" ")[0].toLowerCase() + "@example.com", salesRm: "Asha", priSrm: "Ravi", secSrm: "Meera", peRm: "", status, since, city, state: "Maharashtra", platform: "BSE", arns: 1, x: x || {} });
const SRM = { rows: [
  P("101", "Oldest Pune", "Pune", "Approved", "2019-01-01", "+91 9000000101", { "Wylth AI": "Interested", Remarks: "call 9876543210" }),
  P("102", "Second Pune", "Pune", "Approved", "2020-01-01", "+91 9000000102"),
  P("103", "Third Pune", "Pune", "Approved", "2021-01-01", "+91 9000000103"),
  P("104", "Fourth Pune", "Pune", "Approved", "2022-01-01", "+91 9000000104"),
  P("105", "Old Inactive Pune", "Pune", "Inactive", "2018-01-01", "+91 9000000105"),
  P("201", "Only Jaipur", "Jaipur", "Approved", "2023-05-01", "+91 9000000201"),
  P("301", "No City Partner", "Null", "Approved", "2015-01-01", "+91 9000000301")
], xcols: ["Wylth AI", "Remarks"] };
const DIRROWS = [{ name: "Fourth Pune", arn: "ARN-104", city: "pune", state: "Maharashtra", date: "2024-02-02", src: "Panel" },
  { name: "Sold Not In File", arn: "ARN-999", city: "poona", state: "maharashtra", phone: "+91 9000000999", email: "sold@example.com", date: "2025-03-03", src: "Panel" }];

function page(role, realAdmin) {
  const listJson = Object.assign({ rows: viewRows(SRM, realAdmin), admin: realAdmin, xcols: SRM.xcols, file: "SRM Master File.xlsx", sheet: "Master File_New", at: "2026-12-23T08:00:00Z", today: "2026-12-23" });
  const listeners = { click: [], change: [] };
  const doc = { addEventListener: (t, f) => (listeners[t] || (listeners[t] = [])).push(f), getElementById: () => null, createElement: () => ({ append() {}, set textContent(v) {}, className: "" }), head: { append() {} }, body: { append() {} } };
  const ctx = { document: doc, Headers, URL, Blob: class {}, setTimeout, clearTimeout, console, Promise, JSON, Date, Map, Set, Object, String, Number, Array, Math, RegExp, Error,
    S: { q: "" }, leads: [], DIR: { rows: role === "nodir" ? [] : DIRROWS, full: realAdmin }, me: () => ({ role }), renders: 0 };
  ctx.render = () => { ctx.renders++; };
  ctx.window = ctx;
  ctx.fetch = async () => ({ ok: true, json: async () => listJson });
  vm.createContext(ctx); new vm.Script(CLIENT_JS).runInContext(ctx);
  return { ctx, fire: async (type, dataset, value) => { const t = { dataset, value, closest: () => t }; (listeners[type] || []).forEach(f => f({ target: t, preventDefault() {}, stopPropagation() {} })); await new Promise(r => setTimeout(r, 5)); } };
}
async function boot(role, realAdmin) {
  const p = page(role, realAdmin);
  await p.ctx.window.fetch("/api/state", { headers: { "X-Panel-Session": "tok" } });
  await new Promise(r => setTimeout(r, 20));
  return p;
}
const phones = h => (h.match(/\+91 9000000\d{3}/g) || []);

// ---- an RM ----
let p = await boot("rm", false), h = p.ctx.window.CB_DIR_HTML();
ok(h.includes("Oldest Pune") && h.includes("Sold Not In File") && h.includes("Only Jaipur"), "RM: one list with SRM partners and sold clients not in the file");
ok((h.match(/Fourth Pune/g) || []).length === 1, "a sold client that is in the SRM file shows once (merged by ARN)");
ok(h.includes("SRM file + Sold list") && h.includes("Not in SRM file"), "source and Wylth status show for each row");
ok(phones(h).length === 0 && !h.includes("@example.com"), "RM: no phone or email anywhere before picking a city");
ok(!/<th>Phone<\/th>/.test(h), "RM: no Phone column");
ok(h.includes("[number hidden]") || !h.includes("9876543210"), "RM: number inside a remark is hidden");
ok(!h.includes('type="search"'), "no search box inside the directory (the top box filters it)");
await p.fire("change", { cbdf: "city" }, "Pune"); h = p.ctx.window.CB_DIR_HTML();
ok(h.includes("Longest-standing Wylth users in Pune"), "RM: picking Pune shows its references card");
const card = h.slice(h.indexOf("Longest-standing Wylth users in Pune"), h.indexOf('class="gridbar"'));
ok(["9000000101", "9000000102", "9000000103"].every(n => card.includes(n)) && !card.includes("9000000104") && !card.includes("9000000105"), "RM: contacts only for Pune's 3 oldest Approved users (not the 4th, not Inactive)");
ok(phones(h).length === 3, "RM: those 3 are the only phones on the page");
ok(!/>Null \(/.test(h), "a city stored as NULL is left blank, not listed as a city");
ok(h.includes("Sold Not In File"), "a sold client spelt \"poona\" counts as Pune");
await p.fire("click", { cbdst: "Approved" }); h = p.ctx.window.CB_DIR_HTML();
ok(h.includes("Second Pune") && !h.includes("Old Inactive Pune") && !h.includes("Sold Not In File"), "Approved card filters to Approved users only");
p.ctx.S.q = "second"; h = p.ctx.window.CB_DIR_HTML(); const tbl = h.slice(h.indexOf('class="gridbar"'));
ok(tbl.includes("Second Pune") && !tbl.includes("Third Pune") && tbl.includes("1 of 8 shown"), "the top search box filters the directory table");

// ---- the admin ----
p = await boot("admin", true); h = p.ctx.window.CB_DIR_HTML();
ok(phones(h).includes("+91 9000000104") && h.includes("sold@example.com") && /<th>Phone<\/th>/.test(h), "admin: every phone and email, with Phone / Email columns");
ok(h.includes("Upload a newer SRM Master File") && h.includes('id="upSup"'), "admin: SRM upload and support-list upload in the same tab");
ok(h.includes("Show all SRM columns (2)"), "button to show the other SRM columns");
await p.fire("click", { cbdcols: "" }); h = p.ctx.window.CB_DIR_HTML();
ok(h.includes("<th>Wylth AI</th>") && h.includes("Interested") && h.includes("call 9876543210"), "admin: other SRM columns shown in full");

// ---- the admin using View as an RM: sees what the RM sees ----
p = await boot("rm", true); h = p.ctx.window.CB_DIR_HTML();
ok(!/<th>Phone<\/th>/.test(h) && !h.includes("+91 9000000104") && !h.includes("sold@example.com"), "View as an RM: contacts hidden as for the RM");
ok(!h.includes("data-cbdup") && !h.includes('id="upSup"'), "View as an RM: no admin upload buttons");
await p.fire("change", { cbdf: "city" }, "Pune"); h = p.ctx.window.CB_DIR_HTML();
ok(phones(h).length === 3 && !h.includes("9000000104"), "View as an RM: only the city's 3 references have contacts");

console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
