// Phone install: manifest and icons are served, and the Sales page links to them.
import { handle } from "../src/core.js";
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log("PASS", m); } else { fail++; console.log("FAIL", m); } };
const env = { GHL_SSO_KEY: "k", GHL_LOCATION_ID: "loc", PANEL_KV: { async get() { return null; }, async put() {} } };
const get = path => handle(env, "GET", "https://salespanel.example" + path, new Headers(), null);
const m = await get("/manifest.webmanifest"), j = JSON.parse(m.body.toString());
ok(m.status === 200 && m.headers["content-type"] === "application/manifest+json" && j.display === "standalone" && j.start_url === "/", "manifest served");
for (const src of [...j.icons.map(i => i.src), "/apple-touch-icon.png"]) {
  const r = await get(src); ok(r.status === 200 && r.body.subarray(1, 4).toString() === "PNG", "icon " + src);
}
const page = (await get("/")).body.toString();
ok(page.includes('rel="manifest"') && page.includes('rel="apple-touch-icon"'), "sales page has the phone app tags");
ok(page.includes('<script src="/conversion.js">'), "lead conversion script still loads");
ok(page.includes('<script src="/leadviews.js">'), "new assigned script loads");
console.log(pass + " passed, " + fail + " failed"); process.exit(fail ? 1 : 0);
