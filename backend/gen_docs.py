"""Regenerates openapi.json, and ../arch.js for the website, from the code and a live database (QE_OWNER_DSN)."""
import json, os, pathlib, psycopg
from app.main import app
here = pathlib.Path(__file__).parent; o = app.openapi(); (here / "openapi.json").write_text(json.dumps(o, indent=1))
desc = {"ref": "What exists: instruments, listings, currencies", "market": "Prices, corporate actions, flows", "research": "Fundamentals, ESG, macro", "pf": "Users, portfolios, trades, views", "quant": "Model runs and their inputs", "content": "Headlines, IPOs, deals"}
with psycopg.connect(os.environ["QE_OWNER_DSN"]) as c:
    cols = c.execute("""SELECT n.nspname, t.relname, a.attname, format_type(a.atttypid, a.atttypmod), EXISTS (SELECT FROM pg_index i WHERE i.indrelid = t.oid AND i.indisprimary AND a.attnum = ANY(i.indkey)),
      (SELECT rn.nspname || '.' || r.relname FROM pg_constraint k JOIN pg_class r ON r.oid = k.confrelid JOIN pg_namespace rn ON rn.oid = r.relnamespace WHERE k.contype = 'f' AND k.conrelid = t.oid AND k.conkey = array[a.attnum] LIMIT 1), t.relrowsecurity
      FROM pg_attribute a JOIN pg_class t ON t.oid = a.attrelid JOIN pg_namespace n ON n.oid = t.relnamespace WHERE n.nspname = ANY(%s) AND t.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped ORDER BY t.oid, a.attnum""", (list(desc),)).fetchall()
T = {}
for s, t, a, ty, pk, fk, rls in cols:
    T.setdefault(s, {}).setdefault(t, {"rls": rls, "c": []})["c"].append([a, ty.replace("timestamp with time zone", "timestamptz").replace("character", "char"), int(pk), fk or ""])
api = []
for p, ms in o["paths"].items():
    for m, x in ms.items():
        r = x.get("requestBody", {}).get("content", {}).get("application/json", {}).get("schema", {}).get("$ref", "").split("/")[-1]
        api.append([x["tags"][0], m.upper(), p, x.get("summary", ""), list(o["components"]["schemas"][r]["properties"]) if r else [a["name"] for a in x.get("parameters", []) if a["in"] == "query"]])
j = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
(here.parent / "arch.js").write_text("/* Generated from the running database and API. */\nconst ARCH=" + j({"desc": {k: desc[k] for k in desc}, "t": {k: T[k] for k in desc}, "api": api}) + ";\nconst SCHEMA_SQL=" + j((here / "db/001_schema.sql").read_text()) + ";\n")
print(sum(map(len, T.values())), "tables,", len(api), "endpoints")
