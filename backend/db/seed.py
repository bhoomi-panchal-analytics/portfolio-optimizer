"""Loads the same SIMULATED sample the website uses. Every row is tagged source 'simulated'. Needs an owner connection (QE_OWNER_DSN)."""
import gzip, json, os, pathlib
from datetime import datetime, timezone
import psycopg

D = json.loads(gzip.open(pathlib.Path(__file__).with_name("sample.json.gz")).read())
days = [datetime.fromtimestamp(d / 1000, timezone.utc).date() for d in D["dates"]]
CLS = {"Equity": "equity", "Index fund": "fund", "World equity": "fund", "Bond": "bond", "Commodity": "commodity", "Currency": "fx", "Digital asset": "crypto"}
FAM = {"GOLD": "precious", "SILVER": "precious", "PLATINUM": "precious", "PALLADIUM": "precious", "BRENT": "energy", "NATGAS": "energy", "WHEAT": "agriculture", "CORN": "agriculture", "COTTON": "agriculture"}
FEEDS = [("Mint Markets", "https://www.livemint.com/rss/markets", "Indian markets"), ("Economic Times Markets", "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms", "Indian markets"),
         ("BBC Business", "https://feeds.bbci.co.uk/news/business/rss.xml", "Global economy"), ("RBI press releases", "https://www.rbi.org.in/pressreleases_rss.xml", "Central banks"), ("SEBI", "https://www.sebi.gov.in/sebirss.xml", "Regulation")]
with psycopg.connect(os.environ["QE_OWNER_DSN"]) as c:
    q = lambda s, *a: c.execute(s, a).fetchone()[0]
    src = q("INSERT INTO ref.source (code, name, licence, may_redistribute) VALUES ('simulated','Simulated sample','Generated; free to use',true) RETURNING id")
    for x in (("INR", "Indian rupee"), ("USD", "US dollar"), ("EUR", "Euro"), ("GBP", "Pound sterling"), ("JPY", "Japanese yen")): c.execute("INSERT INTO ref.currency VALUES (%s,%s)", x)
    for x in (("NSE", "National Stock Exchange of India"), ("BSE", "BSE")): c.execute("INSERT INTO ref.exchange VALUES (%s,%s,'IN','Asia/Kolkata','INR')", x)
    sec = {}
    with c.cursor() as k:
        for x in [*D["inst"], dict(s="NIFTY50", n="NIFTY 50", cls="index", r=D["bench"], flag="")]:
            cls = CLS.get(x["cls"], x["cls"]); co = None
            if cls == "equity":
                co = q("INSERT INTO ref.company (legal_name) VALUES (%s) RETURNING id", x["n"])
                if x["sec"] not in sec: sec[x["sec"]] = q("INSERT INTO ref.sector (name) VALUES (%s) RETURNING id", x["sec"])
                c.execute("INSERT INTO ref.company_sector (company_id, sector_id) VALUES (%s,%s)", (co, sec[x["sec"]]))
            i = q("INSERT INTO ref.instrument (asset_class, code, name, isin, company_id, currency, size_band) VALUES (%s,%s,%s,%s,%s,'INR',%s) RETURNING id", cls, x["s"], x["n"], x.get("isin") or None, co, x["size"].lower() if co else None)
            if cls == "fx": c.execute("INSERT INTO ref.fx_pair VALUES (%s,%s,'INR')", (i, x["s"][:3]))
            if cls == "commodity": c.execute("INSERT INTO ref.commodity VALUES (%s,%s,'index',NULL,%s)", (i, FAM.get(x["s"], "industrial"), x["carry"]))
            if cls == "bond": c.execute("INSERT INTO ref.bond (instrument_id, issuer) VALUES (%s,'Government of India')", (i,))
            if cls == "fund": c.execute("INSERT INTO ref.fund (instrument_id, expense_ratio_pct) VALUES (%s,%s)", (i, x["carry"]))
            if co:
                st = "suspended" if x["flag"] == "Suspended" else "active"
                c.execute("INSERT INTO ref.listing (instrument_id, exchange, symbol, status) VALUES (%s,'NSE',%s,%s)", (i, x["s"], st))
                if x["bse"]: c.execute("INSERT INTO ref.listing (instrument_id, exchange, symbol) VALUES (%s,'BSE',%s)", (i, x["bse"]))
                if x["E"] is not None: c.execute("INSERT INTO research.esg_score VALUES (%s,'simulated','v1','2026-03-31','2026-06-30',%s,%s,%s,%s,100,%s)", (co, x["E"], x["So"], x["G"], x["co2"], src))
                for item in ("pe", "pb", "roe", "roce", "de", "dy"):
                    if x.get(item) is not None: c.execute("INSERT INTO research.statement_item VALUES (%s,'2026-03-31','annual','consolidated',%s,%s,'ratio','2026-05-30',%s)", (co, item, x[item], src))
            c.execute("INSERT INTO ref.eligibility VALUES (%s,%s,%s,%s)", (i, days[-1], not x["flag"], x["flag"] or None))
            for al in {x["s"].lower(), x["n"].split(" (")[0].lower(), {"USDINR": "rupee", "BRENT": "crude", "GSEC": "government bonds"}.get(x["s"], x["n"].lower())} - {"titan", "lt", "sail", "grasim"[:0]}:
                c.execute("INSERT INTO ref.alias (alias, instrument_id) VALUES (%s,%s) ON CONFLICT DO NOTHING", (al, i))
            px, v = [], 100.0
            for d, r in zip(days, x["r"]): v *= 1 + r; px.append((i, d, src, 1, round(v, 6), datetime(d.year, d.month, d.day, 13, tzinfo=timezone.utc)))
            if x["flag"] == "Short history": px = px[-190:]
            with k.copy("COPY market.price_daily (instrument_id, day, source_id, revision, close, loaded_at) FROM STDIN") as cp:
                for r in px: cp.write_row(r)
            c.execute("INSERT INTO market.quote VALUES (%s,%s,%s,%s,%s)", (i, px[-1][4], px[-2][4], px[-1][5], src))
    words = {"Banking": ("banks", "lenders"), "Auto": ("carmakers", "car makers", "automakers"), "Metals": ("steelmakers", "metal prices")}  # phrases, so a game called Grand Theft Auto is not a car story
    for n, i in sec.items():
        for al in (n.lower() + " sector", n.lower() + " stocks", *words.get(n, ())): c.execute("INSERT INTO ref.alias (alias, sector_id) VALUES (%s,%s) ON CONFLICT DO NOTHING", (al, i))
    for f in D["flow"]:
        for w in ("fii", "dii"): c.execute("INSERT INTO market.institutional_flow (day, investor, net_cr, source_id) VALUES (%s,%s,%s,%s)", (datetime.fromtimestamp(f["d"] / 1000, timezone.utc).date(), w.upper(), f[w], src))
    for f in FEEDS: c.execute("INSERT INTO content.feed (name, url, category) VALUES (%s,%s,%s)", f)
    print(c.execute("SELECT count(*) FROM market.price_daily").fetchone()[0], "prices,", c.execute("SELECT count(*) FROM ref.instrument").fetchone()[0], "instruments")
