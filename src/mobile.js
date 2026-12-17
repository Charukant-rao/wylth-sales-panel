// Lets phones install the Sales Panel from salespanel.wylth.com ("Add to Home screen"): app manifest, icons and
// the head tags. No service worker, so nothing is cached on the phone and every open loads the live panel.
import { readFileSync } from "node:fs";

const icon = name => readFileSync(new URL("./icons/" + name + ".png", import.meta.url));
const ICONS = { "/icons/icon-192.png": icon("icon-192"), "/icons/icon-512.png": icon("icon-512"), "/apple-touch-icon.png": icon("apple-touch-icon") };
const COLOR = "#11a089";
const MANIFEST = Buffer.from(JSON.stringify({
  id: "/", name: "Wylth Sales Panel", short_name: "Wylth Sales", start_url: "/", scope: "/",
  display: "standalone", background_color: "#ffffff", theme_color: COLOR,
  icons: [192, 512].map(s => ({ src: "/icons/icon-" + s + ".png", sizes: s + "x" + s, type: "image/png", purpose: "any" }))
}));

export const MOBILE_HEAD = '<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png">'
  + '<meta name="theme-color" content="' + COLOR + '"><meta name="mobile-web-app-capable" content="yes">'
  + '<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Wylth Sales">'
  // narrow screens: lift the centred "Fill missing cities" button above "Claim by ARN" so the floating buttons do not overlap
  + '<style>@media (max-width:560px){button.btn[style*="left: 50%"]{left:14px!important;transform:none!important;bottom:64px!important}}</style>';

// Public static files only (no panel data); returns null for every other request.
export function mobileRoute(method, path) {
  if (method !== "GET" && method !== "HEAD") return null;
  const body = path === "/manifest.webmanifest" ? MANIFEST : Object.hasOwn(ICONS, path) ? ICONS[path] : null;
  if (!body) return null;
  const type = body === MANIFEST ? "application/manifest+json" : "image/png";
  return { status: 200, headers: { "content-type": type, "cache-control": "public, max-age=3600" }, body };
}
