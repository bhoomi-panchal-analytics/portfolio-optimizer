"""Runs queued jobs. Start as many as you like: SKIP LOCKED keeps two workers off one job."""
import argparse, time, traceback
import numpy as np
import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from . import engine as E
from .db import WORKER_DSN


def load(c, ids, known_at):
    """Rupee returns on days every holding has a price, as known at `known_at`."""
    rows = c.execute("""SELECT i.id, i.currency, p.day, p.adjusted::float8 px FROM ref.instrument i,
        LATERAL market.price_adjusted(i.id, '1990-01-01', (%s)::date, %s) p WHERE i.id = ANY(%s)""", (known_at, known_at, ids)).fetchall()
    fx = {}
    for r in c.execute("""SELECT f.base, p.day, p.close::float8 px FROM ref.fx_pair f, LATERAL market.price_asof(f.instrument_id, '1990-01-01', (%s)::date, %s) p
        WHERE f.quote = 'INR'""", (known_at, known_at)):
        fx.setdefault(r["base"].strip(), {})[r["day"]] = r["px"]
    s = {i: {} for i in ids}
    for r in rows:
        cur = r["currency"].strip(); k = 1 if cur == "INR" else fx.get(cur, {}).get(r["day"])
        if k:
            s[r["id"]][r["day"]] = r["px"] * k
    days = sorted(set.intersection(*(set(v) for v in s.values()))) if s else []
    if len(days) < E.PPY + 1:
        raise E.Infeasible("These holdings share less than a year of price history.")
    P = np.array([[s[i][d] for i in ids] for d in days])
    return P[1:] / P[:-1] - 1, days


def context(c, run):
    h = c.execute("""SELECT t.instrument_id id, i.code, i.asset_class::text cls, t.weight::float8 w, t.min_weight::float8 lo, t.max_weight::float8 hi,
        (SELECT s.name FROM ref.company_sector cs JOIN ref.sector s ON s.id = cs.sector_id WHERE cs.company_id = i.company_id AND cs.valid @> (%s)::date) sector
        FROM pf.target_weight t JOIN ref.instrument i ON i.id = t.instrument_id WHERE t.version_id = %s ORDER BY t.instrument_id""",
                  (run["data_as_of"], run["version_id"])).fetchall()
    a = run["assumptions"]; R, days = load(c, [x["id"] for x in h], run["data_as_of"])
    lo, hi, w = (np.array([x[k] for x in h]) for k in ("lo", "hi", "w"))
    prior = np.array([a.get("prior_weights", {}).get(x["code"], x["w"]) for x in h]); prior = prior / prior.sum() if prior.sum() > 0 else np.full(len(h), 1 / len(h))
    return h, a, R, days, lo, hi, w, [(x["cls"], x["sector"]) for x in h], prior


def execute(c, run):
    h, a, R, days, lo, hi, w0, groups, prior = context(c, run); cls = [x["cls"] for x in h]; mu, V = E.estimate(R, a); rf = a["risk_free"]
    base = dict(first_day=str(days[0]), last_day=str(days[-1]), rows=len(R), codes=[x["code"] for x in h])
    if run["kind"] == "optimise":
        at = {x["id"]: k for k, x in enumerate(h)}
        views = [(at[v["long_id"]], at.get(v["short_id"]), float(v["expected_return"]), float(v["confidence"])) for v in c.execute(
            """SELECT w.* FROM pf.investor_view w JOIN pf.version v ON v.portfolio_id = w.portfolio_id WHERE v.id = %s AND w.created_at <= %s
               AND (w.withdrawn_at IS NULL OR w.withdrawn_at > %s)""", (run["version_id"], run["data_as_of"], run["data_as_of"]))
                 if v["long_id"] in at and (v["short_id"] is None or v["short_id"] in at)]
        out, stored = {}, []
        for s in a["strategies"]:
            try:
                w = E.weights(s, mu, V, a, lo, hi, groups, prior, views, cls)
            except E.Infeasible as e:
                out[s] = dict(infeasible=str(e)); continue
            x = E.exposure(w, V); er = float(mu @ w + (1 - w.sum()) * rf)
            out[s] = dict(weights={i["code"]: round(float(k), 6) for i, k in zip(h, w)}, expected_return=er, sharpe=(er - rf) / x["volatility"],
                          turnover=float(np.abs(w - w0).sum()), **{k: v for k, v in x.items() if k != "risk_share"})
            stored += [(run["id"], s, i["id"], round(float(k), 6), round(float(q), 6)) for i, k, q in zip(h, w, x["risk_share"])]
        if all("infeasible" in v for v in out.values()):
            raise E.Infeasible(next(iter(out.values()))["infeasible"])
        c.execute("DELETE FROM quant.run_weight WHERE run_id = %s", (run["id"],))
        with c.cursor() as k:
            k.executemany("INSERT INTO quant.run_weight VALUES (%s,%s,%s,%s,%s)", stored)
        return base | dict(strategies=out, views_used=len(views))
    if run["kind"] == "backtest":
        r, turn = E.backtest(a["strategy"], R, a, lo, hi, groups, prior, cls, a["cost_bps"] / 1e4)
        return base | dict(strategy=a["strategy"], turnover_per_year=turn, out_of_sample=E.stats(r, rf), views_used=0)
    p = a["plan"]; lr = {**E.LONG_RUN, **a.get("long_run_returns", {})}; m = np.array([lr[x] for x in cls]); out = {}
    for name, w in (("current", w0), ("long_term", E.weights("long_term", mu, V, a, lo, hi, groups, prior, (), cls))):
        y = float(m @ w + (1 - w.sum()) * lr["cash"])
        out[name] = dict(weights={i["code"]: round(float(k), 6) for i, k in zip(h, w)}, planning_return=y, **E.exposure(w, V),
                         **E.project(R, w, y, p["years"], p["start"], p["monthly"], p["goal"], p["inflation"], lr["cash"]))
    return base | dict(plans=out)


def step(c):
    with c.transaction():
        run = c.execute("""UPDATE quant.run SET status = 'running', started_at = now(), attempts = attempts + 1 WHERE id =
            (SELECT id FROM quant.run WHERE (status = 'queued') OR (status = 'running' AND started_at < now() - interval '15 minutes' AND attempts < 3)
             ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *""").fetchone()
    if not run:
        return False
    try:
        with c.transaction():
            res, st, msg = execute(c, run), "done", None
    except E.Infeasible as e:
        res, st, msg = None, "infeasible", str(e)
    except Exception:
        traceback.print_exc(); res, st, msg = None, "failed", "The run failed. The worker log has the details."
    c.execute("UPDATE quant.run SET status = %s, result = %s, message = %s, finished_at = now() WHERE id = %s", (st, Jsonb(res) if res else None, msg, run["id"]))
    return True


def main(once=False):
    with psycopg.connect(WORKER_DSN, autocommit=True, row_factory=dict_row) as c:
        while True:
            if not step(c):
                if once:
                    return
                time.sleep(1)


if __name__ == "__main__":
    p = argparse.ArgumentParser(); p.add_argument("--once", action="store_true"); main(p.parse_args().once)
