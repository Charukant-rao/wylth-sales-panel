// node test/mapguard.mjs — city / bulk mapping guard (made-up names and ids only)
import { verdict, guardAction, CLIENT_JS, mapGuardRoute } from "../src/mapguard.js";
import vm from "node:vm";

let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.error("FAIL:", m); } };
const now = Date.parse("2026-12-29T10:00:00Z"), ago = n => new Date(now - n * 864e5).toISOString();
const rm = { id: "rmA", name: "Test Rm" };

// verdict
ok(verdict({ notes: [] }, rm, now).skip === false, "no notes: can map");
ok(verdict({ notes: [{ at: ago(10), body: "Not interested: Not active. Returned to the lead pool by Test Rm." }] }, rm, now).why === "ni", "NI by same RM 10 days ago");
ok(verdict({ notes: [{ at: ago(120), body: "Not interested: Other. Returned to the lead pool by Test Rm." }] }, rm, now).why === "ni", "NI by same RM 4 months ago still blocks");
ok(verdict({ notes: [{ at: ago(200), body: "Not interested: Other. Returned to the lead pool by Test Rm." }] }, rm, now).skip === false, "NI by same RM over 6 months ago: can map");
ok(verdict({ notes: [{ at: ago(120), body: "Not interested: Other. Returned to the lead pool by Someone Else." }] }, rm, now).skip === false, "NI by another RM 4 months ago: can map");
ok(verdict({ notes: [{ at: ago(20), body: "Not interested: Other. Returned to the lead pool by Someone Else." }] }, rm, now).why === "active", "NI by another RM 20 days ago: active");
ok(verdict({ notes: [{ at: ago(30), body: "Status changed to Cold follow-up." }] }, rm, now).why === "active", "status change 30 days ago: active");
ok(verdict({ notes: [{ at: ago(59), body: "Follow-up set." }] }, rm, now).skip === true, "59 days: active");
ok(verdict({ notes: [{ at: ago(61), body: "Follow-up set." }] }, rm, now).skip === false, "61 days: can map");
ok(verdict({ notes: [{ at: ago(3), body: "Mapped by city from the MFD list." }, { at: ago(3), body: "Claimed from the lead pool." }] }, rm, now).skip === false, "system notes are not work");
ok(verdict({ notes: [{ at: ago(5), body: "Not interested: x", userId: "rmA" }] }, rm, now).why === "ni", "NI matched by user id");

// guardAction with a fake GHL
const leads = [
  { id: "o1", cid: "c1", rm: "", arn: "11111", name: "Alpha" },
  { id: "o2", cid: "c2", rm: "", arn: "22222", name: "Beta" },
  { id: "o3", cid: "c3", rm: "", arn: "33333", name: "Gamma" },
  { id: "o4", cid: "c4", rm: "rmB", arn: "44444", name: "Delta" }
];
const real = Date.now; Date.now = () => now;
const notes = {
  c1: [{ dateAdded: ago(15), body: "Not interested: Not active. Returned to the lead pool by Test Rm.\n\u2014 Test Rm (Sales Panel)", userId: "u" }],
  c2: [{ dateAdded: ago(90), body: "Follow-up set.\n\u2014 Other (Sales Panel)" }],
  c3: [{ dateAdded: ago(25), body: "Call: no answer\n\u2014 Other (Sales Panel)" }],
  c4: [{ dateAdded: ago(1), body: "Call\n\u2014 Other (Sales Panel)" }]
};
let calls = 0;
const fakeFetch = async u => { calls++; const m = String(u).match(/contacts\/([^/]+)\/notes/); return { ok: true, status: 200, json: async () => ({ notes: m ? notes[m[1]] || [] : [] }) }; };
const env = { GHL_API_TOKEN: "x" };
const g1 = await guardAction(env, { action: "assignmany", rm: "rmA", ids: ["o1", "o2", "o3", "o4"], onlyFree: true, why: "City mapping (X)" }, { rmName: "Test Rm", leads }, fakeFetch);
ok(g1 && g1.body.ids.join() === "o2,o4", "assignmany keeps o2 (old) and o4 (not free); got " + (g1 && g1.body.ids));
ok(g1.skipped.find(s => s.id === "o1").why === "ni" && g1.skipped.find(s => s.id === "o3").why === "active", "reasons");
ok(!g1.skipped.some(s => s.id === "o4"), "leads with an RM are left alone");
const g2 = await guardAction(env, { action: "citybatch", to: "rmA", arns: ["011111", "22222", "99999"], city: "X" }, { rmName: "Test Rm", leads }, fakeFetch);
ok(g2 && g2.body.arns.join() === "22222,99999", "citybatch drops the NI ARN, keeps unknown ARN; got " + (g2 && g2.body.arns));
const g3 = await guardAction(env, { action: "assignmany", rm: "rmA", ids: ["o2"] }, { rmName: "Test Rm", leads }, fakeFetch);
ok(g3 === null, "nothing to skip: untouched");
ok(await guardAction(env, { action: "status", id: "o1" }, { leads }, fakeFetch) === null, "other actions untouched");
Date.now = real;

// page script parses, route serves it
ok((() => { try { new vm.Script(CLIENT_JS); return true; } catch { return false; } })(), "client script parses");
ok(mapGuardRoute(new URL("https://x/mapguard.js"), "GET").status === 200, "route serves script");
ok(mapGuardRoute(new URL("https://x/other"), "GET") === null, "route ignores other paths");

console.log(`mapguard: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
