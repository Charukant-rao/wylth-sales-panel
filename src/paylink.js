// Payment link: one Wylth website payment page the client pays on.
// - The admin (or sales head) sets the link once, from any lead page ("Payment link" box → Set link).
// - Quotation emails carry a "Make the payment" button (worker.js PayInto), and the client's onboarding form shows it
//   above the payment details.
// - Every lead page gets a "Payment link" box: Copy link, Email it to the client (from the RM's own mailbox, RM and sales
//   head in copy, logged in the lead's email history so it can be previewed and resent), WhatsApp, Open.
// Scope comes from the panel's own /api/snap with the viewer's session: only a lead the panel shows to that person can be mailed.
import { loadPanel } from "./leadviews.js";
import { PayGet, PaySet, PayMailSend } from "./worker.js";

class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const out = (status, o) => ({ status, headers: { "content-type": "application/json", "cache-control": "private, no-store" }, body: Buffer.from(JSON.stringify(o)) });
const header = (headers, name) => String((headers && (headers.get ? headers.get(name) : headers[name])) || "");
const canSet = me => !!me && (me.role === "admin" || me.role === "head" || me.alsoHead === true);

export async function payLinkRoute(env, u, method, headers, bodyBuf, panelFetch, deps = { PayGet, PaySet, PayMailSend }) {
  if (u.pathname === "/paylink.js" && method === "GET") return { status: 200, headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }, body: Buffer.from(CLIENT_JS) };
  try {
    const token = header(headers, "x-panel-session");
    if (u.pathname === "/api/paylink" && method === "GET") {
      const { first } = await loadPanel(panelFetch, token, false);
      return out(200, { ...(await deps.PayGet(env)), canSet: canSet(first.me) });
    }
    if (method !== "POST") return out(404, { error: "Not found." });
    let a = {}; try { a = JSON.parse((bodyBuf || Buffer.from("{}")).toString("utf8") || "{}"); } catch { throw new HttpError(400, "Send JSON."); }
    if (u.pathname === "/api/paylink/set") {
      const { first } = await loadPanel(panelFetch, token, false);
      if (!canSet(first.me)) throw new HttpError(403, "Only the admin or the sales head can change the payment link.");
      try { return out(200, { url: await deps.PaySet(env, a.url, first.me.name || first.me.email || "") }); } catch (e) { throw new HttpError(400, e.message); }
    }
    if (u.pathname === "/api/paylink/send") {
      const { first, leads } = await loadPanel(panelFetch, token, true);
      if (first.me.agency) throw new HttpError(403, "Agency users cannot email clients.");
      const l = (leads || []).find(x => x.id === a.id);
      if (!l) throw new HttpError(403, "That lead is not in your lists.");
      try { return out(200, await deps.PayMailSend(env, { id: l.id, to: a.to || "", byName: first.me.name || "", byMail: first.me.email || "", origin: u.origin })); }
      catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, e && e.message || "Could not send."); }
    }
    return out(404, { error: "Not found." });
  } catch (e) {
    if (!e.status) console.error("paylink_error", e && e.message);
    return out(e.status || 500, { error: e.status ? e.message : "Something went wrong." });
  }
}

function clientMain() {
  const realFetch = window.fetch.bind(window);
  let token = "", cfg = null, loading = null, busy = false;
  window.fetch = function (input, init) {
    try { const h = new Headers((init && init.headers) || (input && input.headers) || {}).get("x-panel-session"); if (h) token = h; } catch (e) { /* never get in the panel's way */ }
    return realFetch(input, init);
  };
  const G = n => { try { return eval(n); } catch (e) { return undefined; } }; // panel globals (S, leads, toast, copyText)
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const say = m => { const t = G("toast"); typeof t === "function" ? t(m) : alert(m); };
  const api = async (path, body) => {
    const r = await realFetch(path, body ? { method: "POST", headers: { "X-Panel-Session": token, "content-type": "application/json" }, body: JSON.stringify(body) } : { headers: { "X-Panel-Session": token } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Request failed (" + r.status + ")");
    return j;
  };
  const tok = () => { if (!token) { const t = G("TOKEN"); if (typeof t === "string" && t) token = t; } return token; };
  const load = (force) => { if (!tok()) return Promise.resolve(null); if (cfg && !force) return Promise.resolve(cfg); if (loading && !force) return loading; loading = api("/api/paylink").then(j => (cfg = j)).catch(() => null).finally(() => { loading = null; }); return loading; };
  const lead = () => { const S = G("S"), id = S && S.leadPage, L = G("leads"); return id && Array.isArray(L) ? L.find(x => x.id === id) : null; };
  const copy = v => { const c = G("copyText"); if (typeof c === "function") return c(v); try { navigator.clipboard.writeText(v); say("Link copied"); } catch (e) { prompt("Copy the link", v); } };

  function boxHtml(l) {
    const u = cfg && cfg.url, ph = String(l.phone || "").replace(/\D/g, ""), wa = ph.length === 10 ? "91" + ph : ph;
    const msg = "Hello " + String(l.name || "").split(" ")[0] + ",\n\nPlease use this link to make the payment for your Wylth subscription:\n" + (u || "") + "\n\nRegards";
    return '<div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center"><b style="margin-right:4px">Payment link</b>' +
      (u ? '<input type="text" readonly value="' + esc(u) + '" style="flex:1;min-width:200px" aria-label="Payment link">' +
        '<button class="btn small" data-plcopy>Copy link</button>' +
        '<button class="btn small primary" data-plsend="' + esc(l.id) + '"' + (l.email ? "" : " disabled title=\"No email on this client\"") + ">Email to client</button>" +
        (wa ? '<a class="btn small" target="_blank" rel="noopener" href="https://wa.me/' + esc(wa) + "?text=" + encodeURIComponent(msg) + '">WhatsApp</a>' : "") +
        '<a class="btn small" target="_blank" rel="noopener" href="' + esc(u) + '">Open</a>'
        : '<span class="sub" style="flex:1">No payment link set yet.' + (cfg && cfg.canSet ? "" : " Ask the admin to add it.") + "</span>") +
      (cfg && cfg.canSet ? '<button class="btn small" data-plset>' + (u ? "Change link" : "Set link") + "</button>" : "") + "</div>" +
      (u ? '<div class="sub" style="margin-top:4px">Also in every quotation email and on the onboarding form. "Email to client" sends it' + (l.email ? " to " + esc(l.email) : "") + ' from the RM\'s mailbox, with the RM and the sales head in copy. Every send is in "Emails sent", where it can be resent.</div>' : "");
  }
  function decorate() {
    const root = document.getElementById("modalRoot"), l = lead(); if (!root || !l) return;
    const dlg = root.querySelector(".overlay .modal"); if (!dlg || dlg.querySelector("#pl-box")) return;
    if (!cfg) { load().then(c => { if (c) decorate(); }); return; }
    const b = document.createElement("div"); b.id = "pl-box"; b.dataset.lead = l.id;
    b.style.cssText = "border:1px solid #99f6e4;background:#f0fdfa;border-radius:10px;padding:8px 10px;margin:10px 0";
    b.innerHTML = boxHtml(l);
    const h = dlg.querySelector("h2"); h && h.parentNode === dlg ? h.after(b) : dlg.prepend(b);
  }
  const redraw = () => { const b = document.getElementById("pl-box"); if (b) b.remove(); decorate(); };
  document.addEventListener("click", async e => {
    const t = e.target.closest && e.target.closest("[data-plcopy],[data-plsend],[data-plset]"); if (!t) return;
    e.preventDefault(); e.stopPropagation();
    if ("plcopy" in t.dataset) return copy(cfg && cfg.url || "");
    if ("plset" in t.dataset) {
      const v = prompt("Payment link on the Wylth website (starts with https://). Leave empty to remove it.", cfg && cfg.url || "");
      if (v === null) return;
      try { await api("/api/paylink/set", { url: v.trim() }); await load(true); say(v.trim() ? "Payment link saved" : "Payment link removed"); redraw(); } catch (x) { say(x.message); }
      return;
    }
    const l = lead(); if (!l) return;
    if (!confirm("Email the payment link to " + (l.email || "the client") + "?")) return;
    t.disabled = true; const was = t.textContent; t.textContent = "Sending\u2026";
    try { const j = await api("/api/paylink/send", { id: t.dataset.plsend }); say("Payment link emailed to " + j.to); t.textContent = "Sent \u00B7 send again"; }
    catch (x) { say(x.message); t.textContent = was; }
    finally { t.disabled = false; }
  }, true);
  const start = () => new MutationObserver(() => { if (busy) return; busy = true; requestAnimationFrame(() => { try { decorate(); } finally { busy = false; } }); }).observe(document.body, { childList: true, subtree: true });
  document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", start) : start();
}
export const CLIENT_JS = "(" + clientMain.toString() + ")();";
