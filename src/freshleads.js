// Fresh leads: a lead assigned to an RM shows up in their open panel without a reload, and is easy to find.
// Why: the panel loads its lead list once, when the page opens (and on "Refresh from GHL"). A lead reassigned while the
// RM already had the panel open (a web lead reassigned on 28 Dec) stayed invisible to them until a reload, and then
// sat at the bottom of thousands of rows because it had no follow-up date yet.
// - Every 2 minutes, while the page is visible and no dialog is open, the page asks the panel's own
//   /api/snap?delta=1&since=... (already scoped to the viewer) for what changed, and merges it into the list.
// - Leads newly in the viewer's own name raise a notice ("New lead assigned to you") with an Open button.
// - The Leads tab shows "Assigned to you, not worked yet": the viewer's open leads with no remark of their own yet
//   (empty, or only a system line such as "Reassigned to ...") that arrived in the last 7 days. Open puts them on the
//   lead page, where the RM logs the call, remark and next follow-up as usual.
// Page-only: no server change. Served by core.js as /freshleads.js.

export const SYSTEM_REMARK = /^(\d{1,2} [A-Za-z]{3} \d{4} \u00B7 [^:]{1,60}: )?(re)?(assigned to|mapped|claimed|imported|moved from|taken over|added from|returned to the lead pool)/i;
export function notWorked(l, now = Date.now()) {
  if (!l || l.gs !== "open" || l.sold) return false;
  const r = String(l.remark || "").trim();
  if (r && !SYSTEM_REMARK.test(r)) return false;
  const c = Date.parse(l.cat || "") || 0;
  return !!c && now - c <= 7 * 864e5;
}

function clientMain() {
  const SYSTEM_REMARK = /^(\d{1,2} [A-Za-z]{3} \d{4} \u00B7 [^:]{1,60}: )?(re)?(assigned to|mapped|claimed|imported|moved from|taken over|added from|returned to the lead pool)/i;
  const notWorked = (l, now) => { if (!l || l.gs !== "open" || l.sold) return false; const r = String(l.remark || "").trim(); if (r && !SYSTEM_REMARK.test(r)) return false; const c = Date.parse(l.cat || "") || 0; return !!c && now - c <= 7 * 864e5; };
  const G = n => { try { return eval(n); } catch (e) { return undefined; } }; // panel globals (leads, S, me, api, render, openLead)
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  let lastAt = 0, last = 0, mineSet = null, fresh = [], busy = false, running = false;
  const who = () => { try { return G("me")(); } catch (e) { return null; } };
  const L = () => { const l = G("leads"); return Array.isArray(l) ? l : []; };
  const own = (l, u) => !!u && l.rm === u.id;
  const key = () => { const u = who(); return u ? "fl:new:" + u.id : ""; };
  const loadFresh = () => { try { fresh = JSON.parse(localStorage.getItem(key()) || "[]"); } catch (e) { fresh = []; } };
  const saveFresh = () => { try { localStorage.setItem(key(), JSON.stringify(fresh.slice(-30))); } catch (e) { /* storage may be off */ } };
  const quiet = () => document.visibilityState === "visible" && !document.querySelector("#modalRoot .overlay") && !(document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && document.activeElement.id !== "q");

  async function tick(force) {
    const u = who(), api = G("api");
    if (running || !u || !L().length || typeof api !== "function") return;
    if (!force && (!quiet() || Date.now() - last < 110000)) return;
    running = true; last = Date.now();
    try {
      if (!lastAt) { lastAt = Date.now() - 180000; mineSet = new Set(L().filter(l => own(l, u)).map(l => l.id)); loadFresh(); }
      const t0 = Date.now(), d = await api("/api/snap?delta=1&since=" + lastAt);
      if (!d || !d.fresh) return;
      lastAt = t0 - 60000;
      const arr = L(), by = new Map(arr.map((l, i) => [l.id, i])), open = (G("S") || {}).leadPage;
      let changed = 0;
      for (const nl of d.leads || []) {
        const i = by.get(nl.id);
        if (i === undefined) { arr.push(nl); changed++; }
        else { const o = arr[i]; if (JSON.stringify([o.rm, o.st, o.gs, o.remark, o.next, o.status, o.phone, o.email]) !== JSON.stringify([nl.rm, nl.st, nl.gs, nl.remark, nl.next, nl.status, nl.phone, nl.email])) changed++; Object.assign(o, nl); }
      }
      for (const id of d.gone || []) { const i = arr.findIndex(l => l.id === id); if (i >= 0 && id !== open) { arr.splice(i, 1); changed++; } }
      const now = new Set(arr.filter(l => own(l, u)).map(l => l.id)), newOnes = [...now].filter(id => !mineSet.has(id));
      mineSet = now;
      if (newOnes.length) {
        newOnes.forEach(id => { if (!fresh.includes(id)) fresh.push(id); }); saveFresh();
        const first = arr.find(l => l.id === newOnes[0]);
        notice(newOnes.length === 1 ? "New lead assigned to you: " + (first ? first.name : "") : newOnes.length + " new leads assigned to you", newOnes);
      }
      if (changed) { try { eval("SOLDCID=null"); } catch (e) { /* not there */ } const r = G("render"); if (typeof r === "function") r(); }
    } catch (e) { /* try again next time */ } finally { running = false; }
  }
  function notice(text, ids) {
    let n = document.getElementById("fl-note");
    if (!n) { n = document.createElement("div"); n.id = "fl-note"; n.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:900;max-width:360px;background:#0f766e;color:#fff;border-radius:12px;padding:12px 14px;box-shadow:0 8px 24px rgba(0,0,0,.25);font-size:14px"; document.body.append(n); }
    n.innerHTML = "<b>" + esc(text) + '</b><div style="margin-top:8px;display:flex;gap:6px">' + (ids.length === 1 ? '<button class="btn small" data-flopen="' + esc(ids[0]) + '" style="background:#fff;color:#0f766e">Open it</button>' : '<button class="btn small" data-flleads style="background:#fff;color:#0f766e">See them</button>') + '<button class="btn small" data-flx style="background:transparent;color:#fff;border-color:#fff">Close</button></div>';
  }

  function box() {
    const S = G("S"), u = who(), view = document.getElementById("view");
    if (!S || !u || !view || S.tab !== "leads" || ["admin", "head"].includes(u.role)) { const b = document.getElementById("fl-box"); if (b) b.remove(); return; }
    const now = Date.now(), list = L().filter(l => own(l, u) && (notWorked(l, now) || (fresh.includes(l.id) && l.gs === "open" && !String(l.remark || "").trim()))).sort((a, b) => String(b.cat || "").localeCompare(String(a.cat || "")));
    let b = document.getElementById("fl-box");
    if (!list.length) { if (b) b.remove(); return; }
    if (!b || b.nextElementSibling !== view) { if (b) b.remove(); b = document.createElement("div"); b.id = "fl-box"; view.parentNode.insertBefore(b, view); }
    const h = '<div style="border:1px solid #fcd34d;background:#fffbeb;border-radius:12px;padding:10px 12px;margin:0 0 12px"><b>Assigned to you, not worked yet (' + list.length + ')</b> <span class="sub">New leads with no call or remark from you. Open one to log the call, the remark and the next follow-up.</span>' +
      list.slice(0, 8).map(l => '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;padding:6px 0;border-top:1px solid #fde68a"><span style="flex:1;min-width:200px"><b>' + esc(l.name) + "</b> \u00B7 " + esc(l.phone || "no phone") + (l.city ? " \u00B7 " + esc(l.city) : "") + ' <span class="sub">\u00B7 added ' + esc(String(l.cat || "").slice(0, 10)) + '</span></span><button class="btn small primary" data-flopen="' + esc(l.id) + '">Open</button></div>').join("") +
      (list.length > 8 ? '<div class="sub" style="padding-top:6px">' + (list.length - 8) + " more: type their name in the search box at the top.</div>" : "") + "</div>";
    if (b.dataset.h !== h) { b.dataset.h = h; b.innerHTML = h; }
  }

  document.addEventListener("click", e => {
    const t = e.target.closest && e.target.closest("[data-flopen],[data-flx],[data-flleads]"); if (!t) return;
    e.preventDefault(); e.stopPropagation();
    const n = document.getElementById("fl-note");
    if ("flx" in t.dataset) { if (n) n.remove(); return; }
    if ("flleads" in t.dataset) { if (n) n.remove(); try { const S = G("S"); S.tab = "leads"; S.status = "all"; G("render")(); } catch (x) { /* ignore */ } return; }
    const id = t.dataset.flopen; fresh = fresh.filter(x => x !== id); saveFresh(); if (n) n.remove();
    try { G("openLead")(id); } catch (x) { /* ignore */ }
  }, true);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") tick(); });
  setInterval(() => tick(), 30000);
  const start = () => new MutationObserver(() => { if (busy) return; busy = true; setTimeout(() => { try { box(); } finally { busy = false; } }, 50); }).observe(document.body, { childList: true, subtree: true });
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
  window.FL_TICK = tick; // for tests
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
export function freshLeadsRoute(u, method) {
  if (u.pathname === "/freshleads.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  return null;
}
