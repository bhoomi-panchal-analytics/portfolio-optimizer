"""End to end against a real PostgreSQL loaded with db/001_schema.sql and db/seed.py. Set QE_OWNER_DSN, QE_APP_DSN and QE_WORKER_DSN."""
import hashlib, json, os, threading, time
import numpy as np, psycopg, pytest, uvicorn, httpx
from fastapi.testclient import TestClient
from psycopg.rows import dict_row
from app import engine as E, feeds, worker
from app.main import app

OWNER = os.environ["QE_OWNER_DSN"]
W = [("RELIANCE", .15), ("HDFCBANK", .15), ("TCS", .1), ("GOLD", .15), ("GSEC", .25), ("SP500", .1), ("USDINR", .05)]


def token(name):
    with psycopg.connect(OWNER) as c:
        c.execute("DELETE FROM pf.app_user WHERE email = %s", (name + "@example.test",))
        u = c.execute("INSERT INTO pf.app_user (email) VALUES (%s) RETURNING id", (name + "@example.test",)).fetchone()[0]
        c.execute("INSERT INTO pf.api_token VALUES (%s,%s,'test',now(),now() + interval '1 hour')", (hashlib.sha256(name.encode()).digest(), u))
    return {"Authorization": "Bearer " + name}


@pytest.fixture(scope="session")
def api():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def ann(): return token("ann")
@pytest.fixture(scope="session")
def bob(): return token("bob")


@pytest.fixture(scope="session")
def ver(api, ann):
    p = api.post("/v1/portfolios", json={"name": "Core"}, headers=ann).json()["id"]
    r = api.post(f"/v1/portfolios/{p}/versions", json={"weights": [{"code": c, "weight": w} for c, w in W], "cash_weight": .05}, headers=ann)
    assert r.status_code == 201, r.text
    return r.json()


def finish(api, h, path, body):
    r = api.post(path, json=body, headers=h); assert r.status_code == 202, r.text
    worker.main(once=True)
    return api.get("/v1/runs/" + r.json()["id"], headers=h).json()


def test_needs_token(api):
    assert api.get("/v1/instruments").status_code == 401
    assert api.get("/v1/instruments", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert api.get("/v1/health").status_code == 200


def test_search(api, ann):
    g = lambda **k: [x["code"] for x in api.get("/v1/instruments", params=k, headers=ann).json()["items"]]
    assert g(q="reliance") == ["RELIANCE"] == g(q="INE002A01018") == g(q="500325")
    assert {"GOLD", "BRENT"} <= set(g(asset_class="commodity")) and "USDINR" in g(asset_class="fx")
    assert set(g(eligible=False)) == {"ARVMICRO", "KONKANSH", "DECCANEV"}


def test_version_rules(api, ann):
    p = api.post("/v1/portfolios", json={"name": "Rules"}, headers=ann).json()["id"]; u = f"/v1/portfolios/{p}/versions"
    post = lambda *w: api.post(u, json={"weights": [{"code": c, "weight": x} for c, x in w]}, headers=ann)
    assert post(("TCS", .5), ("GOLD", .4)).status_code == 422
    assert "illiquid" in post(("TCS", .5), ("ARVMICRO", .5)).json()["detail"]
    assert post(("TCS", .5), ("tcs", .5)).status_code == 422 and post(("NOPE", 1)).status_code == 422
    assert api.get(u, headers=ann).json() == []                         # failures left nothing behind
    a, b = post(("TCS", 1)).json(), post(("GOLD", 1)).json(); assert (a["number"], b["number"]) == (1, 2)
    with psycopg.connect(OWNER) as c, pytest.raises(psycopg.errors.CheckViolation):
        c.execute("UPDATE pf.target_weight SET weight = .5 WHERE version_id = %s", (a["id"],))


def test_users_are_isolated(api, ann, bob, ver):
    for path in (f"/v1/versions/{ver['id']}", f"/v1/portfolios/{ver['portfolio_id']}/holdings", f"/v1/portfolios/{ver['portfolio_id']}/versions"):
        assert api.get(path, headers=bob).status_code == 404
    assert api.post("/v1/optimisations", json={"version_id": ver["id"]}, headers=bob).status_code == 404
    assert api.delete(f"/v1/portfolios/{ver['portfolio_id']}", headers=bob).status_code == 404
    assert api.get("/v1/portfolios", headers=bob).json() == []
    with psycopg.connect(os.environ["QE_APP_DSN"]) as c:                # the database refuses even without the API
        assert c.execute("SELECT count(*) FROM pf.portfolio").fetchone()[0] == 0
        with pytest.raises(psycopg.errors.InsufficientPrivilege): c.execute("SELECT * FROM pf.api_token")


def test_point_in_time_and_splits(api, ann):
    with psycopg.connect(OWNER) as c:
        i, s = c.execute("SELECT id, (SELECT id FROM ref.source WHERE code = 'simulated') FROM ref.instrument WHERE code = 'WIPRO'").fetchone()
        c.execute("DELETE FROM market.price_daily WHERE instrument_id = %s AND day < '2000-01-01'", (i,)); c.execute("DELETE FROM market.corporate_action WHERE instrument_id = %s", (i,))
        for d, r, px, at in (("1999-03-01", 1, 100, "1999-03-01"), ("1999-03-02", 1, 104, "1999-03-02"), ("1999-03-02", 2, 102, "1999-03-09"), ("1999-03-03", 1, 51, "1999-03-03")):
            c.execute("INSERT INTO market.price_daily (instrument_id, day, source_id, revision, close, loaded_at) VALUES (%s,%s,%s,%s,%s,%s)", (i, d, s, r, px, at))
        c.execute("INSERT INTO market.corporate_action (instrument_id, ex_date, kind, ratio, announced_at, source_id) VALUES (%s,'1999-03-03','split',2,'1999-02-01',%s)", (i, s))
    g = lambda **k: api.get("/v1/instruments/WIPRO/prices", params={"start": "1999-03-01", "end": "1999-03-03", **k}, headers=ann).json()
    assert [float(x["close"]) for x in g(adjusted=False)] == [100, 102, 51]
    assert [float(x["close"]) for x in g(adjusted=False, known_at="1999-03-05T00:00:00Z")] == [100, 104, 51]    # before the correction
    assert [float(x["adjusted"]) for x in g()] == [50, 51, 51]
    with psycopg.connect(OWNER) as c: c.execute("DELETE FROM market.price_daily WHERE instrument_id = %s AND day < '2000-01-01'", (i,)); c.execute("DELETE FROM market.corporate_action WHERE instrument_id = %s", (i,))


def test_trades(api, ann, ver):
    u = f"/v1/portfolios/{ver['portfolio_id']}/transactions"; t = dict(kind="buy", traded_at="2026-12-01T05:00:00Z", code="TCS", quantity=10, price=100, idempotency_key="a1")
    a = api.post(u, json=t, headers=ann).json(); assert api.post(u, json=t, headers=ann).json()["id"] == a["id"]
    assert api.post(u, json={**t, "kind": "sell", "quantity": 11, "idempotency_key": "a2"}, headers=ann).status_code == 422
    assert api.post(u, json={**t, "kind": "sell", "quantity": 4, "idempotency_key": "a3"}, headers=ann).status_code == 201
    h = api.get(f"/v1/portfolios/{ver['portfolio_id']}/holdings", headers=ann).json(); assert float(h[0]["quantity"]) == 6 and float(h[0]["average_cost"]) == 100


def test_optimise(api, ann, ver):
    api.post(f"/v1/portfolios/{ver['portfolio_id']}/views", json=dict(long="HDFCBANK", short="TCS", expected_return=.04, confidence=.6), headers=ann)
    r = finish(api, ann, "/v1/optimisations", {"version_id": ver["id"]}); assert r["status"] == "done", r
    s = r["result"]["strategies"]; assert set(s) == set(E.STRATEGIES) and r["result"]["views_used"] == 1
    for k, v in s.items():
        w = v["weights"]; assert abs(sum(w.values()) - 1) < 1e-3, k; assert max(w.values()) <= .2501 and w["USDINR"] <= .2001 and w["GOLD"] <= .3
    assert s["min_volatility"]["volatility"] <= min(v["volatility"] for v in s.values()) + 1e-6
    assert s["max_sharpe"]["sharpe"] >= max(v["sharpe"] for v in s.values()) - 1e-4
    r = finish(api, ann, "/v1/optimisations", {"version_id": ver["id"], "max_weight": .1}); assert r["status"] == "infeasible" and "limit" in r["message"]


def test_backtest_and_plan(api, ann, ver):
    r = finish(api, ann, "/v1/backtests", {"version_id": ver["id"], "strategy": "risk_parity"}); assert r["status"] == "done", r
    assert 0 < r["result"]["out_of_sample"]["volatility"] < .5
    r = finish(api, ann, "/v1/plans", {"version_id": ver["id"], "plan": {"years": 10, "start": 1e6, "monthly": 1e4, "goal": 3e6}}); assert r["status"] == "done", r
    p = r["result"]["plans"]; assert len(p["current"]["yearly_bands"]) == 11 and 0 <= p["long_term"]["chance_of_goal"] <= 1
    lo, mid, hi = p["current"]["yearly_bands"][-1]; assert lo < mid < hi


def test_backtest_cannot_see_the_future():
    g = np.random.default_rng(1); R = g.normal(.0004, .01, (1400, 4)); a = dict(window_years=2, covariance="shrunk", return_shrinkage=.5, risk_free=.06, max_weight=.6, cash_weight=0, group_limits={}, delta=2.5, tau=.05, entropy_strength=.02)
    f = lambda X: E.backtest("max_sharpe", X, a, np.zeros(4), np.ones(4), [("equity", None)] * 4, np.full(4, .25), ["equity"] * 4, .002)[0]
    Y = R.copy(); Y[1000:] *= -3; cut = 504 + (1000 - 504) // 63 * 63 - 504
    assert np.allclose(f(R)[:cut], f(Y)[:cut])


def test_black_litterman_textbook():
    g = np.random.default_rng(2); X = g.normal(0, .01, (900, 4)); V = np.cov(X, rowvar=False) * 252; w = np.array([.4, .3, .2, .1]); P = np.array([[1, -1, 0, 0]]); c = .6
    T = .05 * V; pi = 2.5 * V @ w; O = (1 / c - 1) * P @ T @ P.T; inv = np.linalg.inv
    assert np.allclose(E.black_litterman(V, w, 2.5, .05, [(0, 1, .03, c)], .06), inv(inv(T) + P.T @ inv(O) @ P) @ (inv(T) @ pi + P.T @ inv(O) @ [.03]))


def test_projection_centres_on_the_planning_return():
    g = np.random.default_rng(3); R = g.normal(0, .01, (2500, 1)); R[-126:] += .003              # a freak final half-year must not leak in
    p = E.project(R, np.ones(1), .1, 10, 100, 0, 200, 0, .05, paths=8000); assert abs(p["yearly_bands"][-1][1] / (100 * 1.1 ** 10) - 1) < .04


def test_risk_and_options(api, ann):
    b = dict(monthly_income=1e5, monthly_expenses=4e4, reserve_months=12, horizon_years=20, fall_reaction="add_more")
    assert api.post("/v1/risk-profiles", json=b, headers=ann).json()["category"] == "aggressive"
    assert api.post("/v1/risk-profiles", json={**b, "horizon_years": 2}, headers=ann).json()["category"] == "conservative"
    o = dict(spot=100, strike=100, years=1, rate=.05, volatility=.2, steps=500, type="call", exercise="european"); r = api.post("/v1/options/price", json=o, headers=ann).json()
    assert abs(r["price"] - 10.4506) < .01 and abs(r["delta"] - .6368) < .01
    assert api.post("/v1/options/price", json={**o, "rate": .5, "volatility": .01, "steps": 1}, headers=ann).status_code == 422


RSS = b"""<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>%s</channel></rss>"""
ITEM = "<item><title>%s</title><link>%s</link><description>&lt;b&gt;Body&lt;/b&gt;</description><pubDate>Mon, 21 Dec 2026 05:00:00 GMT</pubDate></item>"


def put(url, title):
    with psycopg.connect(os.environ["QE_WORKER_DSN"], autocommit=True, row_factory=dict_row) as c:
        f = c.execute("SELECT * FROM content.feed LIMIT 1").fetchone(); al = c.execute("SELECT * FROM ref.alias").fetchall()
        return feeds.store(c, f, RSS % (ITEM % (title, url)).encode(), al)


def test_headlines(api, ann):
    with psycopg.connect(OWNER) as c: c.execute("DELETE FROM content.article WHERE url LIKE 'https://example.test/%'")
    assert put("https://example.test/1", "Test: Infosys and gold rise against the rupee") == 1 and put("https://example.test/1", "again") == 0
    assert put("javascript:alert(1)", "bad link") == 0
    x = api.get("/v1/headlines", params={"code": "INFY"}, headers=ann).json(); assert x[0]["summary"] == "Body" and set(x[0]["links"]) == {"INFY", "GOLD", "USDINR"}
    assert api.get("/v1/headlines", params={"q": "gold -infosys"}, headers=ann).json() == []


def test_real_feed_quirks():
    p = lambda s: feeds.published({"published": s}).isoformat()
    assert p("Wed, 23 Dec 2026 15:40:00") == "2026-12-23T15:40:00+05:30" and p("22 Dec, 2026 +0530") == "2026-12-22T00:00:00+05:30"
    with psycopg.connect(OWNER, row_factory=dict_row) as c: al = c.execute("SELECT * FROM ref.alias").fetchall()
    assert feeds.link("Huge demand for Grand Theft Auto VI", al) == [] and [a["alias"] for a in feeds.link("Carmakers fall", al)] == ["carmakers"]


def test_live_stream(ann):
    s = uvicorn.Server(uvicorn.Config(app, port=8765, log_level="error")); th = threading.Thread(target=s.run, daemon=True); th.start()
    while not s.started: time.sleep(.05)
    try:
        with httpx.stream("GET", "http://127.0.0.1:8765/v1/headlines/stream", headers=ann, timeout=10) as r:
            it = r.iter_lines(); assert next(it) == ": connected"; put("https://example.test/live", "Test: TCS live"); t = time.time()
            d = next(json.loads(l[6:]) for l in it if l.startswith("data: ")); assert d["title"] == "Test: TCS live" and time.time() - t < 3
    finally:
        s.should_exit = True; th.join(20)
        with psycopg.connect(OWNER) as c: c.execute("DELETE FROM content.article WHERE url LIKE 'https://example.test/%'")
