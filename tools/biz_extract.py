#!/usr/bin/env python3
"""Pull the per-RM sales figures out of the "Wylth Dashboard" artifact HTML.

Usage: python3 biz_extract.py <dashboard.html> <out.json>

Reads the data the dashboard draws its "Sales sold against target by person" charts from:
  RMD  current month so far: [name, role, sold Rs, monthly target Rs]   (Sales_Performance_Dashboard Revenue sheet)
  TGW  current month targets by first name (overrides RMD targets, as the dashboard does)
  RDD  current month by first name: [demos done, onboarded]
  RM   previous month: [name, role, sold Rs, target Rs]
  RDW  previous month by first name: [conversations, demos done, closures]
and the "last updated <d Mon>, <hh:mm> IST" stamp. Treats the HTML as data only.
Exits non-zero with a message if anything expected is missing, so the scheduled task can report it.
"""
import json, re, sys, datetime

MONTHS = {m: i + 1 for i, m in enumerate("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split())}


def js_obj(src):
    """{Akash:100000,Debobroto:[7,5]} -> dict (keys are bare identifiers in the dashboard code)."""
    return json.loads(re.sub(r'([{,])\s*([A-Za-z_][A-Za-z0-9_]*)\s*:', r'\1"\2":', src))


def grab(html, name, kind):
    pat = r'const\s+' + name + r'\s*=\s*(' + (r'\[\[.*?\]\]' if kind == "list" else r'\{[^{}]*\}') + r')\s*[;,]'
    m = re.search(pat, html, re.S)
    if not m:
        raise SystemExit("Could not find " + name + " in the dashboard (its layout may have changed).")
    return json.loads(m.group(1)) if kind == "list" else js_obj(m.group(1))


def first(name):
    return re.sub(r'[^a-z]', '', str(name).split()[0].lower()) if str(name).split() else ""


def main(src, out):
    html = open(src, encoding="utf-8").read()
    # The dashboard now keeps its date in `const LAST_UPD='22 Dec, 10:15 IST'`; older copies said "last updated 9 Dec, 09:47 IST"
    stamp = r'(\d{1,2})\s+([A-Z][a-z]{2}),?\s*(\d{1,2}:\d{2})\s*IST'
    st = re.search(r"const\s+LAST_UPD\s*=\s*['\"]" + stamp, html) or re.search(r'last updated\s+' + stamp, html)
    if not st:
        raise SystemExit("Could not find the 'last updated' stamp in the dashboard.")
    ist = datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=5, minutes=30)
    d = datetime.date(ist.year, MONTHS[st.group(2)], int(st.group(1)))
    if d > ist.date() + datetime.timedelta(days=1):  # a December stamp read in January
        d = d.replace(year=d.year - 1)
    month = d.strftime("%Y-%m")
    pm = (d.replace(day=1) - datetime.timedelta(days=1)).strftime("%Y-%m")

    rmd, rm = grab(html, "RMD", "list"), grab(html, "RM", "list")
    tgw, rdd, rdw = grab(html, "TGW", "obj"), grab(html, "RDD", "obj"), grab(html, "RDW", "obj")
    tg = {first(k): v for k, v in tgw.items()}
    dd = {first(k): v for k, v in rdd.items()}
    dw = {first(k): v for k, v in rdw.items()}

    def num(v):
        return int(round(float(v))) if isinstance(v, (int, float)) else 0

    cur = []
    for r in rmd:
        k = first(r[0])
        x = dd.get(k, [0, 0])
        cur.append({"name": r[0], "role": r[1], "sold": num(r[2]), "target": num(tg.get(k, r[3])),
                    "demos": num(x[0]), "onboarded": num(x[1])})
    prev = []
    for r in rm:
        x = dw.get(first(r[0]), [0, 0, 0])
        prev.append({"name": r[0], "role": r[1], "sold": num(r[2]), "target": num(r[3]),
                     "conversations": num(x[0]), "demos": num(x[1]), "closures": num(x[2])})
    if not cur:
        raise SystemExit("No RMs found for the current month.")
    data = {"v": 1, "source": "Wylth Dashboard artifact", "date": d.isoformat(),
            "updated": st.group(1) + " " + st.group(2) + ", " + st.group(3) + " IST",
            "month": month, "rms": cur, "prev": {"month": pm, "rms": prev}}
    json.dump(data, open(out, "w"))
    print("Extracted", d.isoformat(), "-", len(cur), "RMs for", month, "and", len(prev), "for", pm)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2])
