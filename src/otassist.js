// Onboarding tracker helpers that sit around worker.js (Arpit, 31 Dec 2026).
// 1. A client re-submits the onboarding form while it is still going through the steps: the steps start again from
//    desk creation. Before, the teams kept their old statuses, so (a) every team already open, operations included,
//    got an "(updated)" mail together with Ashutosh, and (b) Ashutosh's "Desk created" was already set, so marking it
//    again sent no mail to customer success. Now desk creation goes back to Not started (the portal link, user ID and
//    WhatsApp group stay filled in: they are kept in rec.welcome) and customer success, service RM, app support and operations go back to Waiting. Only Ashutosh
//    (the form mail) and the app / website teams (if bought) hear about the update; each next team is mailed when the
//    step before it is done, as for a new form. 1 Jan: also after the onboarding was finished: every submission is a
//    fresh start (app / website back to Not started, the welcome mail goes again at the end).
//    Done in core.js before worker.js sees the submission; if worker.js refuses it (bad link, missing fields), the
//    record is put back exactly as it was.
// 2. The team status page (/otu/...) asks "Your name": it now offers the team's people in a list, with the name used
//    last on this device (else the team's usual person) already chosen; "Someone else" lets them type a name.
export const FLOW_TEAMS = ["cs", "srm", "asup", "ops"];

export function restartFlow(rec, now) {
  if (!rec || !rec.teams || rec.flow !== 3 || !rec.teams.desk) return null;
  const t = rec.teams;
  // Arpit, 1 Jan: every submission is a fresh start, even after the onboarding was finished: nothing counts as done
  const moved = FLOW_TEAMS.concat(["app", "web"]).some(k => t[k] && !t[k].wait && t[k].s && t[k].s !== "Not started") || (t.desk.s && t.desk.s !== "Not started") || !!(rec.welcome && rec.welcome.sent);
  if (!moved) return null;
  t.desk = { s: "Not started", on: now };
  for (const k of FLOW_TEAMS) if (t[k]) t[k] = { s: "Waiting", wait: true };
  for (const k of ["app", "web"]) if (t[k]) t[k] = { s: "Not started", on: now }; // their own track, started again with the form
  if (rec.welcome) { delete rec.welcome.sent; delete rec.welcome.to; delete rec.welcome.from; } // the welcome mail goes again at the end
  rec.log = [{ at: now, by: "Panel", team: "", text: "Form submitted again: a fresh start. Every step is back to Not started / Waiting; Ashutosh (desk creation) goes first, then customer success with the service RMs, app support, operations" }].concat(rec.log || []);
  rec.stage = "With desk creation";
  return rec;
}

// core.js: call before worker.js handles POST /onboard/<id>.<sig>. Returns an undo function (or null).
export async function prepResubmit(env, u, method, bodyBuf) {
  if (method !== "POST" || !bodyBuf || !bodyBuf.length) return null;
  let a; try { a = JSON.parse(bodyBuf.toString("utf8")); } catch { return null; }
  if (!a || a.draft || !a.data || typeof a.data !== "object") return null; // a saved draft, a logo upload or anything else is not a submission
  const m = u.pathname.match(/^\/onboard\/([A-Za-z0-9]+)\.[A-Za-z0-9_-]+$/);
  if (!m || !env || !env.PANEL_KV) return null;
  const key = "ot:" + m[1];
  let raw = null; try { raw = await env.PANEL_KV.get(key, "text"); } catch { return null; }
  if (!raw) return null;
  let rec; try { rec = JSON.parse(raw); } catch { return null; }
  if (!restartFlow(rec, new Date().toISOString())) return null;
  await env.PANEL_KV.put(key, JSON.stringify(rec));
  return async () => { await env.PANEL_KV.put(key, raw); };
}

function pageMain() {
  var by = document.getElementById("by");
  if (!by || by.dataset.assist) return;
  by.dataset.assist = "1";
  var m = location.pathname.match(/\/otu\/[^.]+\.([a-z]+)\./), team = m ? m[1] : "";
  var DEF = { desk: ["Ashutosh Jadhav", "Aditya Mourya"], cs: ["Customer success team"], srm: [], asup: ["Abhijit"], ops: ["Amala"], app: ["Aditya Mourya", "Ankita Sawant", "Nikhil Kukreja"], web: ["Sachin Gawade", "Aamir Khan"] };
  var names = [], add = function (n) { n = String(n || "").replace(/\s+/g, " ").trim(); if (n && n.length <= 60 && !/^(panel|client)$/i.test(n) && !names.some(function (x) { var a = x.toLowerCase(), b = n.toLowerCase(); return a === b || a.split(" ")[0] === b || b.split(" ")[0] === a; })) names.push(n); }; // "ashutosh" typed once = "Ashutosh Jadhav"
  var saved = ""; try { saved = localStorage.getItem("ot_by_" + team) || ""; } catch (e) { saved = ""; }
  add(saved);
  if (team === "srm") { var st = document.body.innerText.match(/Service team:\s*([^\n]+)/); if (st) st[1].split(",").forEach(function (p) { add(p.replace(/\([^)]*\)/g, "")); }); }
  (DEF[team] || []).forEach(add);
  var h3 = document.querySelector("form h3"), step = h3 ? h3.textContent.replace(/^Update\s+/, "").trim() : "";
  document.querySelectorAll("table tr").forEach(function (tr) {
    var c = tr.children; if (c.length < 3 || !step) return;
    var who = (c[2].textContent || "").trim(), mm = who.match(/^(.*?)\s*\(([^)]*)\)\s*$/);
    if (mm && mm[2].trim() === step) add(mm[1].replace(/ for .*$/, ""));
  });
  if (!names.length) return;
  var sel = document.createElement("select"); sel.id = "bysel"; sel.setAttribute("aria-label", "Your name");
  sel.innerHTML = names.map(function (n) { return "<option>" + n.replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }) + "</option>"; }).join("") + '<option value="__other">Someone else (type the name)</option>';
  by.parentNode.insertBefore(sel, by);
  var sync = function () {
    if (sel.value === "__other") { by.style.display = ""; if (names.indexOf(by.value) >= 0) by.value = ""; by.focus(); }
    else { by.value = sel.value; by.style.display = "none"; }
  };
  sel.addEventListener("change", sync);
  sync();
  var f = by.form; if (f) f.addEventListener("submit", function () { try { if (by.value.trim()) localStorage.setItem("ot_by_" + team, by.value.trim()); } catch (e) { /* private mode */ } });
}
export const OT_PAGE_JS = "(" + pageMain.toString() + ")();";
// Service RMs are part of customer success: show one "Customer success and service RM" step, not two rows.
export function mergeSrmRow(html, rec) {
  const rows = html.match(/<tr>(?:(?!<\/tr>)[\s\S])*<\/tr>/g) || [];
  const cell = r => (r.match(/<td[^>]*>[\s\S]*?<\/td>/g) || []);
  const txt = c => c.replace(/<[^>]+>/g, "").trim();
  const srm = rows.find(r => { const c = cell(r); return c.length >= 3 && txt(c[0]) === "Service RM"; });
  const cs = rows.find(r => { const c = cell(r); return c.length >= 3 && txt(c[0]) === "Customer success"; });
  if (!srm || !cs) return html;
  const sc = cell(srm), cc = cell(cs), esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const r = rec && rec.srm, fromRec = r ? [["p", "primary"], ["s", "secondary"], ["e", "engagement"]].filter(x => r[x[0]]).map(x => esc(r[x[0]].n || r[x[0]].name || r[x[0]].k) + " (" + x[1] + ")").join(", ") : "";
  const who = fromRec || sc[1].replace(/^<td[^>]*>|<\/td>$/g, "").trim();
  let csNew = cs.replace(cc[0], cc[0].replace(/>Customer success</, ">Customer success and service RM<"));
  if (who && txt(sc[1]) !== "Service RM") csNew = csNew.replace(cc[1], cc[1].replace(/<\/td>$/, "<br><span style=\"color:#6b7280\">Service RMs: " + who + "</span></td>"));
  return html.replace(cs, csNew).replace(srm, "")
    .replace("Onboarding tracker · Customer success</header>", "Onboarding tracker · Customer success and service RM</header>")
    .replace(">Update Customer success</h3>", ">Update Customer success and service RM</h3>")
    .replace("app support (Abhijit) gets its part and the service RM is assigned.", "app support (Abhijit) gets its part. The welcome call, the WhatsApp group and the hand-over with the service RMs are part of this same step.");
}
export function injectPageJs(html, rec) {
  html = mergeSrmRow(html, rec);
  const tag = "<script>" + OT_PAGE_JS + "</script>";
  const i = html.lastIndexOf("</body>");
  return i >= 0 ? html.slice(0, i) + tag + html.slice(i) : html + tag;
}
