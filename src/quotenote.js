// Quotation comments, a shorter revision list, and quotation windows that keep their place.
// Arpit, 31 Dec 2026:
// 1. The quotation form gets a "Comments for the client" box. What the RM types there (points from the discussion,
//    terms agreed on the call) goes into the quotation email the client gets, right under the opening lines.
//    - The panel sends the form's fields as `meta` with action "quote"; the box is a data-qf="cnote" field, so the
//      panel itself puts it into meta.cnote. core.js saves it per lead and revision (KV "qnote:<lead id>") once the
//      quotation is made, and worker.js QNoteInto adds it to the email.
//    - A revision starts with the previous revision's comments, so they can be kept, changed or cleared.
// 2. A client's quotations show the latest 5 revisions (lead page "Quotations" and the quotation window's "Revision
//    history"); "Show all" lists the rest, "Show latest 5" folds them again.
// 3. Ticking a product or changing a quantity redraws the whole quotation window, which jumped back to the top each
//    time, so the RM had to scroll down again. Any panel window that is redrawn by a click or a typed change now keeps
//    its scroll position and the field that had the cursor.
// Page-only apart from the save in core.js. Served by core.js as /quotenote.js.
import { loadPanel } from "./leadviews.js";

const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (headers, name) => String((headers && (headers.get ? headers.get(name) : headers[name])) || "");
export const QNOTE_MAX = 1500;

export function cleanNote(v) {
  return String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\n{3,}/g, "\n\n").trim().slice(0, QNOTE_MAX);
}

// Called by core.js after a successful action "quote": keeps the comment for that revision.
export async function saveQuoteNote(env, id, rev, text, by) {
  id = String(id || ""); rev = Number(rev) || 0;
  if (!id || !rev || !env || !env.PANEL_KV) return null;
  const k = "qnote:" + id;
  let r = null; try { r = await env.PANEL_KV.get(k, "json"); } catch { r = null; }
  r = r && typeof r === "object" && r.revs ? r : { revs: {} };
  r.revs[rev] = { t: cleanNote(text), at: new Date().toISOString(), by: String(by || "").slice(0, 80) };
  await env.PANEL_KV.put(k, JSON.stringify(r));
  return r.revs[rev];
}

export async function getQuoteNotes(env, id) {
  let r = null; try { r = await env.PANEL_KV.get("qnote:" + String(id || ""), "json"); } catch { r = null; }
  return r && r.revs ? r : { revs: {} };
}

export function latestNote(r) {
  const revs = Object.keys((r && r.revs) || {}).map(Number).filter(Boolean).sort((a, b) => b - a);
  return revs.length ? { rev: revs[0], t: r.revs[revs[0]].t || "" } : { rev: 0, t: "" };
}

export async function quoteNoteRoute(env, u, method, headers, bodyBuf, panelFetch) {
  if (u.pathname === "/quotenote.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  if (u.pathname === "/api/quotenote" && method === "GET") {
    try {
      const id = u.searchParams.get("id") || "";
      const { leads } = await loadPanel(panelFetch, header(headers, "x-panel-session"), true);
      if (!(leads || []).some(x => x.id === id)) return out(403, { error: "That lead is not in your lists." });
      const r = await getQuoteNotes(env, id);
      return out(200, { latest: latestNote(r), revs: r.revs });
    } catch (e) { return out(e && e.status || 500, { error: e && e.message || "Could not load the comments." }); }
  }
  return null;
}

function clientMain() {
  const G = n => { try { return (0, eval)(n); } catch (e) { return undefined; } };
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const KEEP = 5;
  const css = document.createElement("style");
  css.textContent = ".qcbox{margin:2px 0 12px}.qcbox textarea{width:100%;min-height:72px;resize:vertical;font:inherit;padding:8px 10px;border:1px solid #cbd5e1;border-radius:8px;box-sizing:border-box}.qcbox .qch{font-size:12px;color:#64748b;margin:2px 0 6px}.qmore{margin:8px 0 2px}.qhide{display:none!important}";
  (document.head || document.documentElement).appendChild(css);

  // 1. Comments for the client, in the quotation form
  const fetched = {};
  function prefill(S, box) {
    const lead = S.qf && S.qf.lead;
    if (!lead || fetched[lead] || S.qf.f.cnote !== undefined) return;
    fetched[lead] = 1;
    const api = G("api");
    if (typeof api !== "function") return;
    Promise.resolve(api("/api/quotenote?id=" + encodeURIComponent(lead))).then(j => {
      const S2 = G("S");
      if (!S2 || !S2.qf || S2.qf.lead !== lead || S2.qf.f.cnote !== undefined) return;
      const t = j && j.latest && j.latest.t || "";
      if (!t) return;
      S2.qf.f.cnote = t;
      const ta = document.getElementById("qfC");
      if (ta && !ta.value) ta.value = t;
    }).catch(() => {});
  }
  function addBox() {
    const n = document.getElementById("qfN");
    if (!n || document.getElementById("qfC")) return;
    const S = G("S");
    if (!S || !S.qf || !S.qf.f) return;
    const grid = n.closest(".grid2") || n.parentElement;
    const d = document.createElement("div");
    d.className = "qcbox";
    d.innerHTML = '<label class="f" for="qfC">Comments for the client (optional)</label><div class="qch">Shown in the quotation email, under the opening lines. Use it for what you discussed with the client.</div><textarea id="qfC" data-qf="cnote" maxlength="1500" placeholder="e.g. As discussed on the call, the first year includes free data migration and two training sessions."></textarea>';
    grid.parentNode.insertBefore(d, grid.nextSibling);
    const ta = d.querySelector("textarea");
    ta.value = S.qf.f.cnote || "";
    ta.addEventListener("input", () => { const S2 = G("S"); if (S2 && S2.qf && S2.qf.f) S2.qf.f.cnote = ta.value; });
    prefill(S, d);
  }

  // 2. Latest 5 revisions, "Show all" for the rest
  const open = {};
  function fold(rows, host, key, label) {
    if (rows.length <= KEEP) return;
    let btn = host.querySelector(":scope > .qmore");
    const all = !!open[key];
    rows.forEach((r, i) => { const h = !all && i >= KEEP; if (r.classList.contains("qhide") !== h) r.classList.toggle("qhide", h); });
    if (!btn) {
      btn = document.createElement("div");
      btn.className = "qmore";
      btn.innerHTML = '<button type="button" class="btn small"></button>';
      host.appendChild(btn);
      btn.firstChild.addEventListener("click", ev => { ev.stopPropagation(); open[key] = !open[key]; scan(); });
    }
    const txt = all ? "Show latest " + KEEP + " only" : "Show all " + rows.length + " " + label;
    if (btn.firstChild.textContent !== txt) btn.firstChild.textContent = txt; // only on a change: a write is a DOM change, and the observer would call us again
  }
  function folds() {
    document.querySelectorAll(".lpsec").forEach(sec => {
      const h = sec.querySelector(":scope > h3");
      if (!h || h.textContent.trim() !== "Quotations") return;
      const rows = [...sec.querySelectorAll(":scope > .trow")];
      const first = rows[0] && rows[0].textContent.split("\u00B7")[0].trim();
      fold(rows, sec, "lp:" + first, "quotations");
    });
    document.querySelectorAll("table.invtable").forEach(tb => {
      const hd = tb.querySelector("thead");
      if (!hd || !/^\s*REVISION/i.test(hd.textContent)) return;
      const rows = [...tb.querySelectorAll("tbody > tr")];
      const box = tb.closest(".tablebox") || tb.parentElement;
      const host = box.parentElement;
      const first = rows[0] && rows[0].textContent.slice(0, 40);
      let wrap = box.nextElementSibling && box.nextElementSibling.classList.contains("qmorewrap") ? box.nextElementSibling : null;
      if (rows.length > KEEP && !wrap) { wrap = document.createElement("div"); wrap.className = "qmorewrap"; host.insertBefore(wrap, box.nextSibling); }
      if (wrap) fold(rows, wrap, "rh:" + first, "revisions");
    });
  }

  // 3. A redrawn window keeps its scroll position and the field with the cursor
  let lastAct = 0, saved = null;
  const top = () => { const o = document.querySelectorAll("#modalRoot .overlay, .overlay"); return o.length ? o[o.length - 1] : null; };
  const title = o => { const h = o && o.querySelector("h2, h3"); return h ? h.textContent.trim().replace(/\(Rev \d+\)/, "") : ""; };
  function remember() {
    const o = top();
    if (!o) { saved = null; return; }
    const a = document.activeElement, inO = a && a !== document.body && o.contains(a) && a.id, t = title(o), now = Date.now();
    // while a field is being removed by a redraw it loses focus and fires "change": keep the field we had a moment ago
    const keep = !inO && saved && saved.id && saved.t === t && now - saved.at < 1000;
    saved = { t, at: now, y: o.scrollTop, y2: (o.querySelector(".modal") || o).scrollTop, id: inO ? a.id : keep ? saved.id : "", s: inO && "selectionStart" in a ? (() => { try { return [a.selectionStart, a.selectionEnd]; } catch (e) { return null; } })() : keep ? saved.s : null };
  }
  // (a field removed by the redraw still fires "change" as it loses focus: that one is ignored)
  ["pointerdown", "keydown", "input", "change"].forEach(ev => document.addEventListener(ev, e => { if (e.target && e.target.isConnected && e.target.closest && e.target.closest(".overlay")) { lastAct = Date.now(); remember(); } }, true));
  document.addEventListener("scroll", e => { if (e.target && e.target.classList && e.target.classList.contains("overlay") && saved && e.target === top()) saved.y = e.target.scrollTop; }, true);
  function restore() {
    if (!saved || Date.now() - lastAct > 1500) return;
    const o = top();
    if (!o || o.dataset.qkeep === "1") return;
    o.dataset.qkeep = "1";
    if (title(o) !== saved.t) return;
    if (saved.y && o.scrollTop !== saved.y) o.scrollTop = saved.y;
    const m = o.querySelector(".modal");
    if (m && saved.y2 && m.scrollTop !== saved.y2) m.scrollTop = saved.y2;
    const ae = document.activeElement; // just after a redraw it can still be the removed field
    if (saved.id && (!ae || ae === document.body || !ae.isConnected)) {
      const el = document.getElementById(saved.id);
      if (el && o.contains(el)) { try { el.focus({ preventScroll: true }); if (saved.s && "setSelectionRange" in el && /text|search|tel|url|password|textarea/i.test(el.type || el.tagName)) el.setSelectionRange(saved.s[0], saved.s[1]); } catch (e) { /* some inputs have no selection */ } }
    }
  }

  // Runs from a MutationObserver, so before the browser paints: a redrawn window never shows at the top first.
  // Our own changes (box, button) are DOM changes too: the observer is paused while we make them, and a guard stops
  // any run-away loop (at most 20 passes in a row without a gap).
  let runs = 0, lastRun = 0;
  const mo = new MutationObserver(() => scan());
  function scan() {
    const now = Date.now();
    runs = now - lastRun < 50 ? runs + 1 : 0; lastRun = now;
    if (runs > 20) return;
    mo.disconnect();
    try { addBox(); folds(); restore(); } catch (e) { console.error("quotenote", e); }
    mo.observe(document.documentElement, { childList: true, subtree: true });
  }
  scan();
}

export const CLIENT_JS = "(" + clientMain.toString() + ")();";
