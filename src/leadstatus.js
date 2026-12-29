// Lead status: one control for the panel's status (fresh, follow, hot, ...) and the GHL pipeline stage.
// Why (Arpit, 29 Dec): the lead page had "Stage" and "Call status" side by side, saved separately, so they disagreed
// (7,657 leads were "Follow-up" in the panel but "New lead" in GHL). RMs change the status from All leads.
// - One "Lead status" dropdown everywhere (lists and lead page). Each option sets both: e.g. "Follow-up · Not answered,
//   retry" = status follow + stage "Not answered – retry". The separate Stage dropdown is gone from the lead page.
// - Whatever is changed in the panel keeps the other in step: a status change moves the GHL stage to a matching one
//   (left alone when the current stage already fits), and a stage move sets the matching status.
// - Demo booked, Sold and Not interested still open their own windows (booking, sale, reason), as before.
// Page-only. Uses the panel's own /api/action "status" and "move" (same rights, notes and GHL writes as before).

export const OPTIONS = [
  ["fresh", "New lead", "Fresh prospect"],
  ["follow", "Contacted", "Follow-up \u00B7 Contacted"],
  ["follow", "Not answered \u2013 retry", "Follow-up \u00B7 Not answered, retry"],
  ["follow", "Callback scheduled", "Follow-up \u00B7 Callback scheduled"],
  ["hot", "Qualified", "Hot follow-up \u00B7 Qualified"],
  ["cold", "Contacted", "Cold follow-up"],
  ["booked", "Demo booked", "Demo booked"],
  ["follow", "Demo missed \u2013 reschedule", "Demo missed \u00B7 reschedule"],
  ["demo", "Demo done", "Demo done"],
  ["quote", "Quotation shared", "Quotation sent"],
  ["final", "Payment options shared", "Final stage \u00B7 Payment options shared"],
  ["sold", "Won", "Sold"]
];
// stages that already fit a status (then a status change leaves the stage alone)
export const FITS = {
  fresh: ["New lead", "Assigned"],
  follow: ["Contacted", "Not answered \u2013 retry", "Callback scheduled", "Demo missed \u2013 reschedule", "Qualified", "Lost \u2013 stay in touch"],
  hot: ["Qualified", "Contacted", "Callback scheduled", "Demo missed \u2013 reschedule"],
  cold: ["Contacted", "Not answered \u2013 retry", "Callback scheduled", "Lost \u2013 stay in touch", "Qualified"],
  booked: ["Demo booked"], demo: ["Demo done"], quote: ["Quotation shared"], final: ["Payment options shared"], sold: ["Won"]
};
export const DEFAULT_STAGE = { fresh: "New lead", follow: "Contacted", hot: "Qualified", cold: "Contacted", booked: "Demo booked", demo: "Demo done", quote: "Quotation shared", final: "Payment options shared", sold: "Won" };
const STAGE_STATUS = { "New lead": "fresh", "Assigned": "fresh", "Contacted": "follow", "Not answered \u2013 retry": "follow", "Callback scheduled": "follow", "Demo missed \u2013 reschedule": "follow", "Lost \u2013 stay in touch": "follow", "Qualified": "hot", "Demo booked": "booked", "Demo done": "demo", "Quotation shared": "quote", "Payment options shared": "final" };
const norm = s => String(s || "").toLowerCase().replace(/[\u2013\u2014-]/g, "-").replace(/\s+/g, " ").trim();
const inList = (list, name) => (list || []).some(x => norm(x) === norm(name));
// the stage a status change should move to, or "" to leave it
export function stageForStatus(status, curStage) { if (!DEFAULT_STAGE[status] || inList(FITS[status], curStage)) return ""; return DEFAULT_STAGE[status]; }
// the status a stage move should set, or "" to leave it (Won and Suppressed have their own flows)
export function statusForStage(stage, curStatus) {
  const hit = Object.keys(STAGE_STATUS).find(k => norm(k) === norm(stage)), s = hit ? STAGE_STATUS[hit] : "";
  if (!s || inList(FITS[curStatus], stage)) return "";
  return s === curStatus ? "" : s;
}
export function selectedOption(status, stage) {
  let i = OPTIONS.findIndex(o => o[0] === status && norm(o[1]) === norm(stage));
  if (i < 0) i = OPTIONS.findIndex(o => o[0] === status);
  return i;
}

function clientMain(OPTIONS, FITS, DEFAULT_STAGE, STAGE_STATUS) {
  // the panel's own globals, read in the page's global scope (a plain eval here would find this script's own helpers first)
  const G = n => { try { return (0, eval)(n); } catch (e) { return undefined; } };
  const setG = (n, v) => { window.__lsTmp = v; try { (0, eval)(n + " = window.__lsTmp"); return true; } catch (e) { return false; } finally { delete window.__lsTmp; } };
  const norm = s => String(s || "").toLowerCase().replace(/[\u2013\u2014-]/g, "-").replace(/\s+/g, " ").trim();
  const inList = (list, name) => (list || []).some(x => norm(x) === norm(name));
  const stageForStatus = (status, cur) => (!DEFAULT_STAGE[status] || inList(FITS[status], cur)) ? "" : DEFAULT_STAGE[status];
  const statusForStage = (stage, cur) => { const hit = Object.keys(STAGE_STATUS).find(k => norm(k) === norm(stage)), s = hit ? STAGE_STATUS[hit] : ""; return !s || inList(FITS[cur], stage) || s === cur ? "" : s; };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const stageName = id => { try { return G("stageName")(id) || ""; } catch (e) { return ""; } };
  const stageId = (l, name) => { try { const P = G("pipeById")(l.pl) || (G("PIPES") || [])[0]; const s = P && P.stages.find(x => norm(x.name) === norm(name)); return s ? s.id : ""; } catch (e) { return ""; } };
  const lead = id => (G("leads") || []).find(x => x.id === id);
  const can = k => { try { return G("can")(k); } catch (e) { return false; } };
  const redraw = () => { try { G("render")(); if (G("S").leadPage && document.getElementById("leadpage")) G("drawLead")(); } catch (e) { /* ignore */ } };
  const say = m => { try { G("toast")(m); } catch (e) { /* ignore */ } };
  const label = l => { const i = OPTIONS.findIndex(o => o[0] === l.status && norm(o[1]) === norm(stageName(l.st))); return i >= 0 ? OPTIONS[i][2] : ((G("SL") || {})[l.status] || l.status); };
  window.LS_LABEL = label;

  // one dropdown: each option = status + stage
  function install() {
    if (typeof G("statusSelect") !== "function" || window.__lsDone) return !!window.__lsDone;
    window.__lsDone = true;
    const orig = G("statusSelect");
    const mine = function (l) {
      if (!can("status")) return orig(l);
      const cur = stageName(l.st);
      let sel = OPTIONS.findIndex(o => o[0] === l.status && norm(o[1]) === norm(cur)); if (sel < 0) sel = OPTIONS.findIndex(o => o[0] === l.status);
      return '<select class="st s-' + esc(l.status) + '" data-id="' + esc(l.id) + '" data-ls="1" aria-label="Lead status for ' + esc(l.name) + '">' +
        OPTIONS.map((o, i) => '<option value="' + esc(o[0] + "|" + o[1]) + '"' + (i === sel ? " selected" : "") + ">" + esc(o[2]) + "</option>").join("") +
        '<option value="__ni">Not interested (return to pool)</option></select>';
    };
    if (!setG("statusSelect", mine)) { window.__lsDone = false; return false; }
    // keep status and stage in step whatever changed them
    const act0 = G("act");
    const wrapped = async function (payload, btn) {
      const j = await act0(payload, btn);
      try { if (payload && !payload._ls && (payload.action === "status" || payload.action === "move")) await follow(payload); } catch (e) { /* the main change is saved; the other half is best effort */ }
      return j;
    };
    setG("act", wrapped); // if this fails the lists still work, without the sync
    return true;
  }
  async function follow(p) {
    const l = lead(p.id); if (!l) return;
    const api = G("api");
    if (p.action === "status") {
      const want = p._stage || stageForStatus(p.status, stageName(l.st)); if (!want || norm(want) === norm(stageName(l.st))) return;
      const sid = stageId(l, want); if (!sid) return;
      let fu = ""; try { const r = G("ruleOf")(sid); if (r && r.followup) fu = l.next || G("plusDays")(1); } catch (e) { /* no rule */ }
      await api("/api/action", { action: "move", id: l.id, stage: sid, remark: "Lead status: " + label(Object.assign({}, l, { st: sid })), followup: fu, _ls: 1 });
      l.st = sid;
    } else {
      const s = statusForStage(stageName(p.stage), l.status); if (!s || s === "sold") return;
      await api("/api/action", { action: "status", id: l.id, status: s, _ls: 1 });
      l.status = s;
    }
    redraw();
  }
  // a combined option was picked
  document.addEventListener("change", e => {
    const t = e.target; if (!t || !t.classList || !t.classList.contains("st") || !t.dataset.ls) return;
    const v = t.value; if (v === "__ni" || v.indexOf("|") < 0) return; // Not interested: the panel's own window
    e.stopPropagation();
    const [status, stage] = v.split("|"), l = lead(t.dataset.id); if (!l) return;
    if (status === "booked" && l.status !== "booked") { try { G("openDemoBook")(l); G("render")(); } catch (x) { /* ignore */ } return; }
    if (status === "sold") { try { G("openSold")(l); G("render")(); } catch (x) { /* ignore */ } return; }
    if (l.status === "sold" && !confirm(l.name + " is sold. Changing the lead status takes this sale out of the Sold list and every sales figure. Change it anyway?")) { redraw(); return; }
    t.disabled = true;
    (async () => {
      try {
        const api = G("api");
        if (status !== l.status) {
          const j = await G("act")({ action: "status", id: l.id, status, _stage: stage, _ls: 1 });
          l.status = status; l.sold = null; if (j && j.remark) l.remark = j.remark;
        }
        if (norm(stage) !== norm(stageName(l.st))) { const sid = stageId(l, stage); if (sid) { let fu = ""; try { const r = G("ruleOf")(sid); if (r && r.followup) fu = l.next || G("plusDays")(1); } catch (x) { /* no rule */ } await api("/api/action", { action: "move", id: l.id, stage: sid, remark: "Lead status: " + label({ status, st: sid }), followup: fu, _ls: 1 }); l.st = sid; } }
        try { G("addLocalNote")(l, "Lead status changed to " + label(l) + "."); } catch (x) { /* ignore */ }
        say("Lead status saved: " + label(l));
      } catch (x) { say(x.message || "Could not save the lead status"); }
      redraw();
    })();
  }, true);
  const tryInstall = () => { if (!install()) setTimeout(tryInstall, 500); };
  tryInstall();
}
export const CLIENT_JS = "(" + clientMain.toString() + ")(" + JSON.stringify(OPTIONS) + "," + JSON.stringify(FITS) + "," + JSON.stringify(DEFAULT_STAGE) + "," + JSON.stringify(STAGE_STATUS) + ");";
export function leadStatusRoute(u, method) {
  if (u.pathname === "/leadstatus.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  return null;
}
