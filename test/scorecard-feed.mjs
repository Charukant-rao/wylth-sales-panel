// The panel pulls new call-scorecard days from the encrypted GitHub feed by itself (no import by hand).
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const keyRaw = crypto.getRandomValues(new Uint8Array(32)), keyB64 = Buffer.from(keyRaw).toString("base64");
const enc = async (obj, raw = keyRaw) => {
  const k = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(obj))));
  const all = new Uint8Array(12 + ct.length); all.set(iv); all.set(ct, 12); return Buffer.from(all).toString("base64");
};
const bundle = d => ({ funnel: [{ stage: "Recordings", n: 341 }], reps: [{ person: "RM One", rating: 7.1, date: d }], feedback: [], outcomes: [], actions: [], concerns: [], flags: [], issues: [], history: [], rep_history: [] });
const feed = { "index.json": JSON.stringify(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]),
  "2026-12-01.enc": await enc({ date: "2026-12-01", bundle: bundle("2026-12-01") }),
  "2026-12-02.enc": await enc({ date: "2026-12-02", bundle: bundle("2026-12-02") }),
  "2026-12-03.enc": await enc({ date: "2026-12-03", bundle: bundle("2026-12-03") }, crypto.getRandomValues(new Uint8Array(32))) };
let feedHits = 0;
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { "content-type": "application/json" } });
globalThis.fetch = async (input) => {
  const u = new URL(typeof input === "string" || input instanceof URL ? String(input) : input.url), p = u.pathname;
  if (u.hostname === "raw.githubusercontent.com") { feedHits++; const f = p.split("/feed/")[1]; return f in feed ? new Response(feed[f]) : new Response("nf", { status: 404 }); }
  if (p === "/users/") return json({ users: [{ id: "u-admin", name: "Admin", email: "admin@example.com", roles: { role: "admin" } }, { id: "u-rm1", name: "RM One", email: "rm1@example.com", roles: { role: "user" } }] });
  if (p === "/opportunities/pipelines") return json({ pipelines: [{ id: PL, name: "Wylth Sales Pipeline – TEST (Chitra & Arpit)", stages: [{ id: "s1", name: "Fresh prospect", position: 0 }] }] });
  return json({ opportunities: [], meta: {} });
};
const kv = new Map([["cfg", JSON.stringify({ users: { "admin@example.com": { role: "admin" } } })], ["scard:index", JSON.stringify(["2026-11-30"])], ["scard:2026-11-30", JSON.stringify(bundle("2026-11-30"))]]);
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: LOC, GHL_API_TOKEN: "t",
  PANEL_KV: { async get(k, t) { const v = kv.get(k); return v == null ? null : t === "json" ? JSON.parse(v) : v; }, async put(k, v) { kv.set(k, v); }, async delete(k) { kv.delete(k); }, async list() { return { keys: [], list_complete: true }; }, async getWithMetadata(k) { return { value: kv.get(k) ?? null, metadata: null }; } } };
const tokA = await panelSession(env, { app: "sales", sub: "u-admin", email: "admin@example.com", name: "Admin" });
const tokR = await panelSession(env, { app: "sales", sub: "u-rm1", email: "rm1@example.com", name: "RM One" });
const act = async (tok, body) => { const r = await worker.fetch(new Request("https://p/api/action", { method: "POST", headers: { "content-type": "application/json", "X-Panel-Session": tok }, body: JSON.stringify(body) }), env, { waitUntil() {} }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
let pass = 0, fail = 0; const ok = (c, m, x = "") => { c ? pass++ : fail++; console.log((c ? "PASS " : "FAIL ") + m + (x ? "  [" + x + "]" : "")); };

let r = await act(tokR, { action: "scfeed", key: keyB64 });
ok(r.status === 403 && !kv.has("scfeed:key"), "only an admin can set the feed key", r.status + "");
r = await act(tokA, { action: "scfeed", key: "short" });
ok(r.status === 400, "a malformed key is refused", r.status + "");
r = await act(tokA, { action: "scfeed", key: keyB64, pull: true });
const ix = JSON.parse(kv.get("scard:index") || "[]");
ok(r.status === 200 && r.body.hasKey && ix.includes("2026-12-01") && ix.includes("2026-12-02"), "new days are pulled from the feed and stored", r.status + " " + JSON.stringify(r.body).slice(0, 200));
ok(!ix.includes("2026-12-03") && JSON.parse(kv.get("scard:2026-12-02")).reps[0].rating === 7.1, "a day that does not decrypt with the key is skipped; good days keep their data", JSON.stringify(ix));
ok(kv.get("scard:2026-11-30") === JSON.stringify(bundle("2026-11-30")), "days already in the panel are not touched");
const hits = feedHits; r = await act(tokR, { action: "scget" });
ok(r.status === 200 && r.body.date === "2026-12-02" && feedHits === hits, "an RM opening Call analysis sees the newest day; the feed is not fetched again within 10 minutes", r.status + " " + r.body.date + " hits " + (feedHits - hits));
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
