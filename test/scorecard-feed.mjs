// The panel pulls new call-scorecard days from the encrypted GitHub feed by itself (no import by hand).
const repo = new URL("..", import.meta.url).pathname;
const worker = (await import(repo + "/src/worker.js")).default;
const { panelSession } = await import(repo + "/src/ms-auth.js");
const LOC = "loc1", PL = "pl-sales";
const b = x => Buffer.from(x).toString("base64");
// Same format as tools/sc_encrypt.py: AES-256-GCM data key wrapped with the panel's RSA-OAEP public key
const enc = async (obj, pubB64) => {
  const pub = await crypto.subtle.importKey("spki", Buffer.from(pubB64, "base64"), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const k = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, k: b(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, pub, raw)), iv: b(iv), ct: b(ct) });
};
const other = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
const otherPub = b(await crypto.subtle.exportKey("spki", other.publicKey));
const bundle = d => ({ funnel: [{ stage: "Recordings", n: 341 }], reps: [{ person: "RM One", rating: 7.1, date: d }], feedback: [], outcomes: [], actions: [], concerns: [], flags: [], issues: [], history: [], rep_history: [] });
const feed = { "index.json": JSON.stringify(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]) };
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

let r = await act(tokR, { action: "scfeed", gen: true });
ok(r.status === 403 && !kv.has("scfeed:priv"), "only an admin can set up the feed key", r.status + "");
r = await act(tokA, { action: "scfeed", gen: true });
const pubB64 = r.body.publicKey;
ok(r.status === 200 && r.body.hasKey && pubB64 && kv.has("scfeed:priv") && !JSON.stringify(r.body).includes(kv.get("scfeed:priv")), "the panel makes its own key pair and only hands out the public key", r.status + "");
r = await act(tokA, { action: "scfeed", gen: true });
ok(r.status === 409, "an existing key is not replaced by accident", r.status + "");
feed["2026-12-01.enc"] = await enc({ date: "2026-12-01", bundle: bundle("2026-12-01") }, pubB64);
feed["2026-12-02.enc"] = await enc({ date: "2026-12-02", bundle: bundle("2026-12-02") }, pubB64);
feed["2026-12-03.enc"] = await enc({ date: "2026-12-03", bundle: bundle("2026-12-03") }, otherPub);
r = await act(tokA, { action: "scfeed", pull: true });
const ix = JSON.parse(kv.get("scard:index") || "[]");
ok(r.status === 200 && r.body.hasKey && ix.includes("2026-12-01") && ix.includes("2026-12-02"), "new days are pulled from the feed and stored", r.status + " " + JSON.stringify(r.body).slice(0, 200));
ok(!ix.includes("2026-12-03") && JSON.parse(kv.get("scard:2026-12-02")).reps[0].rating === 7.1, "a day that does not decrypt with the key is skipped; good days keep their data", JSON.stringify(ix));
ok(kv.get("scard:2026-11-30") === JSON.stringify(bundle("2026-11-30")), "days already in the panel are not touched");
const hits = feedHits; r = await act(tokR, { action: "scget" });
ok(r.status === 200 && r.body.date === "2026-12-02" && feedHits === hits, "an RM opening Call analysis sees the newest day; the feed is not fetched again within 10 minutes", r.status + " " + r.body.date + " hits " + (feedHits - hits));
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
