"""QuantEdge API. Reads are open to any signed-in user; portfolios, views and runs belong to one user."""
import asyncio, hashlib, json
from contextlib import asynccontextmanager
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID
import psycopg
from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from pydantic import BaseModel, Field, model_validator
from . import VERSION, engine as E
from .db import APP_DSN, pool, session


@asynccontextmanager
async def life(_):
    pool.open(); yield; pool.close()

app = FastAPI(title="QuantEdge API", version=VERSION, lifespan=life, description="Portfolio research for Indian and global assets. Slow work is queued: POST returns a run, then poll GET /v1/runs/{id}.")
bearer = HTTPBearer(auto_error=False)


def me(t: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]) -> UUID:
    if t:
        with session() as c:
            u = c.execute("SELECT pf.user_for_token(%s) u", (hashlib.sha256(t.credentials.encode()).digest(),)).fetchone()["u"]
        if u:
            return u
    raise HTTPException(401, "A valid token is required.", {"WWW-Authenticate": "Bearer"})

User = Annotated[UUID, Depends(me)]
Limit = Annotated[int, Query(ge=1, le=500)]


@app.exception_handler(psycopg.errors.CheckViolation)
def bad_check(_, e): return JSONResponse({"detail": e.diag.message_primary}, 422)
@app.exception_handler(psycopg.errors.ForeignKeyViolation)
def bad_ref(_, e): return JSONResponse({"detail": "Something this refers to does not exist."}, 422)
@app.exception_handler(psycopg.errors.InsufficientPrivilege)
def not_yours(_, e): return JSONResponse({"detail": "Not found."}, 404)


def one(c, sql, *a):
    r = c.execute(sql, a).fetchone()
    if not r:
        raise HTTPException(404, "Not found.")
    return r


def ids_for(c, codes, need_eligible=False):
    codes = [x.upper() for x in codes]
    r = {x["code"]: x for x in c.execute("""SELECT i.id, i.code, e.eligible, e.reason FROM ref.instrument i LEFT JOIN LATERAL
        (SELECT * FROM ref.eligibility WHERE instrument_id = i.id ORDER BY as_of DESC LIMIT 1) e ON true WHERE i.code = ANY(%s)""", (codes,))}
    if miss := [x for x in codes if x not in r]:
        raise HTTPException(422, f"Unknown instrument: {', '.join(miss)}")
    if need_eligible and (bad := [f"{k} ({v['reason'].lower()})" for k, v in r.items() if v["eligible"] is False]):
        raise HTTPException(422, f"Not eligible for a portfolio: {', '.join(bad)}")
    return {k: v["id"] for k, v in r.items()}

# ---------------- models ----------------
Class = Literal["equity", "fund", "index", "commodity", "fx", "bond", "crypto"]
Weight = Annotated[float, Field(ge=0, le=1)]


class PortfolioIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    base_currency: Literal["INR"] = "INR"
    benchmark: str | None = "NIFTY50"


class Target(BaseModel):
    code: str
    weight: Weight
    min_weight: Weight = 0
    max_weight: Weight = 1


class VersionIn(BaseModel):
    weights: list[Target] = Field(min_length=1, max_length=500)
    cash_weight: Weight = 0
    note: str | None = Field(None, max_length=500)
    from_run: UUID | None = None

    @model_validator(mode="after")
    def distinct(self):
        if len({w.code.upper() for w in self.weights}) < len(self.weights):
            raise ValueError("each instrument may appear once")
        return self


class TransactionIn(BaseModel):
    kind: Literal["buy", "sell", "dividend", "deposit", "withdrawal", "fee"]
    traded_at: datetime
    code: str | None = None
    quantity: Decimal | None = Field(None, gt=0)
    price: Decimal | None = Field(None, ge=0)
    currency: str = Field("INR", pattern="^[A-Z]{3}$")
    fx_to_base: Decimal = Field(Decimal(1), gt=0)
    amount_base: Decimal | None = Field(None, ge=0)
    fees_base: Decimal = Field(Decimal(0), ge=0)
    idempotency_key: str | None = Field(None, max_length=80)

    @model_validator(mode="after")
    def complete(self):
        if self.kind in ("buy", "sell"):
            if self.code is None or self.quantity is None or self.price is None:
                raise ValueError("a trade needs code, quantity and price")
            self.amount_base = self.quantity * self.price * self.fx_to_base
        elif self.amount_base is None:
            raise ValueError("amount_base is required")
        return self


class ViewIn(BaseModel):
    long: str
    short: str | None = None
    expected_return: float = Field(ge=-1, le=5, description="Yearly. Outperformance when short is given, otherwise total return.")
    confidence: float = Field(gt=0, lt=1)
    horizon_months: int = Field(12, ge=1, le=120)


class Assumptions(BaseModel):
    window_years: float = Field(3, ge=1, le=20)
    return_shrinkage: float = Field(.5, ge=0, le=1)
    covariance: Literal["sample", "shrunk"] = "shrunk"
    risk_free: float = Field(.065, ge=0, le=.25)
    max_weight: float = Field(.25, gt=0, le=1)
    cash_weight: float = Field(0, ge=0, lt=1)
    group_limits: dict[str, Weight] = Field({"commodity": .3, "fx": .2, "crypto": .05}, description="Asset class or sector name to its largest total weight.")
    delta: float = Field(2.5, gt=0, le=20)
    tau: float = Field(.05, gt=0, le=1)
    entropy_strength: float = Field(.02, ge=0, le=1)
    prior_weights: dict[str, Annotated[float, Field(ge=0)]] = Field({}, description="Market weights for Black-Litterman. Current weights are used where absent.")
    long_run_returns: dict[Literal["equity", "fund", "index", "commodity", "fx", "bond", "crypto", "cash"], Annotated[float, Field(ge=-.5, le=1)]] = {}


Strategy = Literal["max_sharpe", "min_volatility", "black_litterman", "risk_parity", "entropy", "long_term"]


class OptimiseIn(Assumptions):
    version_id: UUID
    strategies: list[Strategy] = Field(list(E.STRATEGIES), min_length=1)


class BacktestIn(Assumptions):
    version_id: UUID
    strategy: Strategy
    cost_bps: float = Field(20, ge=0, le=500)


class Plan(BaseModel):
    years: int = Field(15, ge=1, le=40)
    start: float = Field(ge=0)
    monthly: float = Field(0, ge=0)
    goal: float | None = Field(None, gt=0)
    inflation: float = Field(.05, ge=0, le=.3)


class PlanIn(Assumptions):
    version_id: UUID
    plan: Plan


class RiskIn(BaseModel):
    monthly_income: float = Field(gt=0)
    monthly_expenses: float = Field(ge=0)
    monthly_loans: float = Field(0, ge=0)
    reserve_months: float = Field(ge=0)
    horizon_years: float = Field(gt=0, le=60)
    needed_within_two_years: Weight = 0
    fall_reaction: Literal["sell_all", "sell_some", "wait", "keep_adding", "add_more"]


class OptionIn(BaseModel):
    spot: float = Field(gt=0)
    strike: float = Field(gt=0)
    years: float = Field(gt=0, le=30)
    rate: float = Field(ge=-.05, le=.5)
    volatility: float = Field(gt=0, le=5)
    steps: int = Field(200, ge=1, le=2000)
    type: Literal["call", "put"]
    exercise: Literal["american", "european"]

# ---------------- reference and markets ----------------


@app.get("/v1/health", tags=["System"], summary="Is the service up?")
def health():
    with session() as c:
        c.execute("SELECT 1")
    return {"status": "ok", "version": VERSION}


@app.get("/v1/instruments", tags=["Instruments"], summary="Search and screen")
def instruments(_: User, q: str | None = None, asset_class: Class | None = None, sector: str | None = None, eligible: bool | None = None, limit: Limit = 50, after: int = 0):
    with session() as c:
        r = c.execute("""SELECT i.id, i.code, i.name, i.asset_class, i.isin, i.currency, i.size_band, s.name sector, e.eligible, e.reason, k.price, k.prev_close, k.as_of,
            (SELECT jsonb_object_agg(l.exchange, l.symbol) FROM ref.listing l WHERE l.instrument_id = i.id AND l.valid @> current_date) listings
          FROM ref.instrument i LEFT JOIN ref.company_sector cs ON cs.company_id = i.company_id AND cs.valid @> current_date LEFT JOIN ref.sector s ON s.id = cs.sector_id
          LEFT JOIN market.quote k ON k.instrument_id = i.id LEFT JOIN LATERAL (SELECT * FROM ref.eligibility WHERE instrument_id = i.id ORDER BY as_of DESC LIMIT 1) e ON true
          WHERE i.id > %(after)s AND (%(q)s::text IS NULL OR (i.code || ' ' || i.name) ILIKE '%%' || %(q)s || '%%' OR i.isin = upper(%(q)s) OR EXISTS (SELECT FROM ref.listing l WHERE l.instrument_id = i.id AND l.symbol = upper(%(q)s)))
            AND (%(cls)s::text IS NULL OR i.asset_class::text = %(cls)s) AND (%(sector)s::text IS NULL OR s.name = %(sector)s) AND (%(el)s::boolean IS NULL OR e.eligible = %(el)s)
          ORDER BY i.id LIMIT %(limit)s""", dict(q=q, cls=asset_class, sector=sector, el=eligible, limit=limit, after=after)).fetchall()
    return {"items": r, "next_after": r[-1]["id"] if len(r) == limit else None}


@app.get("/v1/instruments/{code}", tags=["Instruments"], summary="One instrument, its listings and terms")
def instrument(code: str, _: User):
    with session() as c:
        r = one(c, "SELECT i.*, k.price, k.as_of FROM ref.instrument i LEFT JOIN market.quote k ON k.instrument_id = i.id WHERE i.code = %s", code.upper())
        r["listings"] = c.execute("SELECT exchange, symbol, status, lower(valid) AS valid_from, upper(valid) AS valid_to FROM ref.listing WHERE instrument_id = %s", (r["id"],)).fetchall()
        for t in ("fx_pair", "commodity", "bond", "fund"):
            if x := c.execute(f"SELECT * FROM ref.{t} WHERE instrument_id = %s", (r["id"],)).fetchone():
                r["terms"] = x
    return r


@app.get("/v1/instruments/{code}/prices", tags=["Instruments"], summary="Daily prices, as known at a chosen moment")
def prices(code: str, _: User, start: date, end: date, adjusted: bool = True, dividends: bool = True, known_at: datetime | None = None):
    if end < start:
        raise HTTPException(422, "end is before start.")
    with session() as c:
        i = one(c, "SELECT id FROM ref.instrument WHERE code = %s", code.upper())["id"]
        if adjusted:
            return c.execute("SELECT * FROM market.price_adjusted(%s,%s,%s,COALESCE(%s, now()),%s)", (i, start, end, known_at, dividends)).fetchall()
        return c.execute("SELECT * FROM market.price_asof(%s,%s,%s,COALESCE(%s, now()))", (i, start, end, known_at)).fetchall()


@app.get("/v1/instruments/{code}/corporate-actions", tags=["Instruments"], summary="Splits, bonuses, dividends and more")
def actions(code: str, _: User):
    with session() as c:
        return c.execute("SELECT a.ex_date, a.kind, a.ratio, a.cash_amount, a.announced_at FROM market.corporate_action a JOIN ref.instrument i ON i.id = a.instrument_id WHERE i.code = %s ORDER BY ex_date DESC", (code.upper(),)).fetchall()


@app.get("/v1/instruments/{code}/fundamentals", tags=["Instruments"], summary="Reported figures; the latest filing known at a moment")
def fundamentals(code: str, _: User, known_at: datetime | None = None):
    with session() as c:
        return c.execute("""SELECT DISTINCT ON (f.period_end, f.period_type, f.basis, f.item) f.period_end, f.period_type, f.basis, f.item, f.value, f.unit, f.filed_at FROM research.statement_item f
            JOIN ref.instrument i ON i.company_id = f.company_id WHERE i.code = %s AND f.filed_at <= COALESCE(%s, now()) ORDER BY f.period_end DESC, f.period_type, f.basis, f.item, f.filed_at DESC""", (code.upper(), known_at)).fetchall()


@app.get("/v1/instruments/{code}/esg", tags=["Instruments"], summary="Every provider's score, never averaged")
def esg(code: str, _: User):
    with session() as c:
        r = c.execute("SELECT s.provider, s.method_version, s.as_of, s.e, s.s, s.g, s.carbon_intensity, s.coverage_pct FROM research.esg_score s JOIN ref.instrument i ON i.company_id = s.company_id WHERE i.code = %s ORDER BY as_of DESC", (code.upper(),)).fetchall()
    return {"disclosed": bool(r), "scores": r}


@app.get("/v1/markets/snapshot", tags=["Markets"], summary="Latest price and change, with delay and source")
def snapshot(_: User, asset_class: Class | None = None):
    with session() as c:
        return c.execute("""SELECT i.code, i.name, i.asset_class, q.price, round(q.price / NULLIF(q.prev_close, 0) - 1, 6) AS change, q.as_of, s.name AS source, s.delay_minutes
            FROM market.quote q JOIN ref.instrument i ON i.id = q.instrument_id JOIN ref.source s ON s.id = q.source_id WHERE %s::text IS NULL OR i.asset_class::text = %s ORDER BY i.asset_class, i.code""", (asset_class, asset_class)).fetchall()


@app.get("/v1/markets/flows", tags=["Markets"], summary="Foreign and domestic institutional flows")
def flows(_: User, days: Annotated[int, Query(ge=1, le=1000)] = 20):
    with session() as c:
        return c.execute("SELECT day, investor, segment, net_cr FROM market.institutional_flow WHERE day IN (SELECT DISTINCT day FROM market.institutional_flow ORDER BY day DESC LIMIT %s) ORDER BY day, investor", (days,)).fetchall()


@app.get("/v1/markets/yield-curve/{country}", tags=["Markets"], summary="Government yield curve")
def yields(country: str, _: User, day: date | None = None):
    with session() as c:
        return c.execute("SELECT day, tenor_months, yield_pct FROM market.yield_curve WHERE country = %s AND day = (SELECT max(day) FROM market.yield_curve WHERE country = %s AND day <= COALESCE(%s, current_date)) ORDER BY tenor_months", (country.upper(), country.upper(), day)).fetchall()


@app.get("/v1/macro/{code}", tags=["Markets"], summary="An economic series as first known at a moment")
def macro(code: str, _: User, known_at: datetime | None = None):
    with session() as c:
        return one(c, "SELECT * FROM research.macro_series WHERE code = %s", code) | {"values": c.execute("SELECT DISTINCT ON (period) period, value, released_at FROM research.macro_value WHERE code = %s AND released_at <= COALESCE(%s, now()) ORDER BY period, released_at DESC", (code, known_at)).fetchall()}

# ---------------- headlines and events ----------------
HEAD = """SELECT a.id, a.title, a.summary, a.url, a.publisher, a.category, a.published_at, COALESCE((SELECT jsonb_agg(COALESCE(i.code, s.name)) FROM content.article_link l
  LEFT JOIN ref.instrument i ON i.id = l.instrument_id LEFT JOIN ref.sector s ON s.id = l.sector_id WHERE l.article_id = a.id), '[]') links FROM content.article a """


@app.get("/v1/headlines", tags=["Headlines"], summary="Newest first; filter by instrument, category or words")
def headlines(_: User, code: str | None = None, category: str | None = None, q: str | None = None, before: datetime | None = None, limit: Limit = 50):
    with session() as c:
        return c.execute(HEAD + """WHERE (%(code)s::text IS NULL OR EXISTS (SELECT FROM content.article_link l JOIN ref.instrument i ON i.id = l.instrument_id WHERE l.article_id = a.id AND i.code = upper(%(code)s)))
            AND (%(cat)s::text IS NULL OR a.category = %(cat)s) AND (%(q)s::text IS NULL OR to_tsvector('english', a.title || ' ' || COALESCE(a.summary, '')) @@ websearch_to_tsquery('english', %(q)s))
            AND (%(b)s::timestamptz IS NULL OR a.published_at < %(b)s) ORDER BY a.published_at DESC LIMIT %(n)s""", dict(code=code, cat=category, q=q, b=before, n=limit)).fetchall()


@app.get("/v1/headlines/stream", tags=["Headlines"], summary="Server-sent events: each headline as it is stored")
async def stream(request: Request, _: User):
    async def events():
        async with await psycopg.AsyncConnection.connect(APP_DSN, autocommit=True, row_factory=dict_row) as c:
            await c.execute("LISTEN headline"); yield ": connected\n\n"
            while not await request.is_disconnected():
                got = False
                async for n in c.notifies(timeout=15, stop_after=1):
                    got = True; ident = n.payload
                if not got:
                    yield ": still here\n\n"; continue
                await asyncio.sleep(0)
                r = await (await c.execute(HEAD + "WHERE a.id = %s", (int(ident),))).fetchone()
                if r:
                    yield f"id: {r['id']}\nevent: headline\ndata: {json.dumps(r, default=str)}\n\n"
    return StreamingResponse(events(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.get("/v1/ipos", tags=["Events"], summary="IPOs with subscription by investor type")
def ipos(_: User, stage: str | None = None):
    with session() as c:
        return c.execute("""SELECT i.*, (SELECT jsonb_object_agg(x.investor, x.times) FROM (SELECT DISTINCT ON (investor) investor, times FROM content.ipo_subscription WHERE ipo_id = i.id ORDER BY investor, observed_at DESC) x) subscription
            FROM content.ipo i WHERE %s::text IS NULL OR stage = %s ORDER BY opens DESC NULLS LAST""", (stage, stage)).fetchall()


@app.get("/v1/deals", tags=["Events"], summary="Mergers and acquisitions with latest status")
def deals(_: User):
    with session() as c:
        return c.execute("SELECT d.*, (SELECT status FROM content.deal_event e WHERE e.deal_id = d.id ORDER BY happened_on DESC LIMIT 1) status FROM content.deal d ORDER BY announced_on DESC").fetchall()

# ---------------- portfolios ----------------


@app.post("/v1/portfolios", status_code=201, tags=["Portfolios"], summary="Create a portfolio")
def new_portfolio(b: PortfolioIn, u: User):
    with session(u) as c:
        k = ids_for(c, [b.benchmark])[b.benchmark.upper()] if b.benchmark else None
        return c.execute("INSERT INTO pf.portfolio (user_id, name, base_currency, benchmark_id) VALUES (%s,%s,%s,%s) RETURNING id, name, base_currency, created_at", (u, b.name, b.base_currency, k)).fetchone()


@app.get("/v1/portfolios", tags=["Portfolios"], summary="List your portfolios")
def portfolios(u: User):
    with session(u) as c:
        return c.execute("SELECT p.id, p.name, p.base_currency, p.created_at, (SELECT max(number) FROM pf.version v WHERE v.portfolio_id = p.id) latest_version FROM pf.portfolio p ORDER BY created_at DESC").fetchall()


@app.delete("/v1/portfolios/{pid}", status_code=204, tags=["Portfolios"], summary="Delete a portfolio")
def drop_portfolio(pid: UUID, u: User):
    with session(u) as c:
        one(c, "DELETE FROM pf.portfolio WHERE id = %s RETURNING id", pid)
    return Response(status_code=204)


def read_version(c, vid):
    v = one(c, "SELECT id, portfolio_id, number, cash_weight::float8, note, from_run, created_at FROM pf.version WHERE id = %s", vid)
    v["weights"] = c.execute("SELECT i.code, i.name, i.asset_class, t.weight::float8, t.min_weight::float8, t.max_weight::float8 FROM pf.target_weight t JOIN ref.instrument i ON i.id = t.instrument_id WHERE version_id = %s ORDER BY t.weight DESC, i.code", (vid,)).fetchall()
    return v


@app.post("/v1/portfolios/{pid}/versions", status_code=201, tags=["Portfolios"], summary="Save weights and limits; versions are never edited")
def new_version(pid: UUID, b: VersionIn, u: User):
    with session(u) as c:
        one(c, "SELECT id FROM pf.portfolio WHERE id = %s FOR UPDATE", pid); ids = ids_for(c, [w.code for w in b.weights], True)
        v = c.execute("INSERT INTO pf.version (portfolio_id, number, cash_weight, note, from_run) VALUES (%s, (SELECT COALESCE(max(number), 0) + 1 FROM pf.version WHERE portfolio_id = %s), %s, %s, %s) RETURNING id", (pid, pid, b.cash_weight, b.note, b.from_run)).fetchone()["id"]
        with c.cursor() as k:
            k.executemany("INSERT INTO pf.target_weight VALUES (%s,%s,%s,%s,%s)", [(v, ids[w.code.upper()], w.weight, w.min_weight, w.max_weight) for w in b.weights])
        c.execute("SET CONSTRAINTS ALL IMMEDIATE")
        return read_version(c, v)


@app.get("/v1/portfolios/{pid}/versions", tags=["Portfolios"], summary="List saved versions")
def versions(pid: UUID, u: User):
    with session(u) as c:
        one(c, "SELECT id FROM pf.portfolio WHERE id = %s", pid)
        return c.execute("SELECT id, number, cash_weight::float8, note, from_run, created_at FROM pf.version WHERE portfolio_id = %s ORDER BY number DESC", (pid,)).fetchall()


@app.get("/v1/versions/{vid}", tags=["Portfolios"], summary="One version with its weights")
def version(vid: UUID, u: User):
    with session(u) as c:
        return read_version(c, vid)


@app.post("/v1/portfolios/{pid}/transactions", status_code=201, tags=["Portfolios"], summary="Safe to retry with the same idempotency_key")
def new_transaction(pid: UUID, b: TransactionIn, u: User):
    with session(u) as c:
        one(c, "SELECT id FROM pf.portfolio WHERE id = %s FOR UPDATE", pid); i = ids_for(c, [b.code])[b.code.upper()] if b.code else None
        if b.idempotency_key and (r := c.execute("SELECT id, kind, amount_base FROM pf.transaction WHERE portfolio_id = %s AND idempotency_key = %s", (pid, b.idempotency_key)).fetchone()):
            return r
        if b.kind == "sell":
            h = c.execute("SELECT quantity FROM pf.holding WHERE portfolio_id = %s AND instrument_id = %s", (pid, i)).fetchone()
            if not h or h["quantity"] < b.quantity:
                raise HTTPException(422, "You cannot sell more than you hold.")
        return c.execute("""INSERT INTO pf.transaction (portfolio_id, instrument_id, traded_at, kind, quantity, price, currency, fx_to_base, amount_base, fees_base, idempotency_key)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id, kind, amount_base""", (pid, i, b.traded_at, b.kind, b.quantity, b.price, b.currency, b.fx_to_base, b.amount_base, b.fees_base, b.idempotency_key)).fetchone()


@app.get("/v1/portfolios/{pid}/holdings", tags=["Portfolios"], summary="Quantity, average cost and latest price")
def holdings(pid: UUID, u: User):
    with session(u) as c:
        one(c, "SELECT id FROM pf.portfolio WHERE id = %s", pid)
        return c.execute("SELECT i.code, i.name, i.asset_class, h.quantity, round(h.average_cost, 4) average_cost, q.price, i.currency, q.as_of FROM pf.holding h JOIN ref.instrument i ON i.id = h.instrument_id LEFT JOIN market.quote q ON q.instrument_id = i.id WHERE h.portfolio_id = %s ORDER BY i.code", (pid,)).fetchall()


@app.post("/v1/portfolios/{pid}/views", status_code=201, tags=["Portfolios"], summary="Log a dated Black-Litterman view")
def new_view(pid: UUID, b: ViewIn, u: User):
    with session(u) as c:
        one(c, "SELECT id FROM pf.portfolio WHERE id = %s", pid); k = ids_for(c, [x for x in (b.long, b.short) if x])
        return c.execute("INSERT INTO pf.investor_view (portfolio_id, long_id, short_id, expected_return, confidence, horizon_months) VALUES (%s,%s,%s,%s,%s,%s) RETURNING id, created_at", (pid, k[b.long.upper()], k[b.short.upper()] if b.short else None, b.expected_return, b.confidence, b.horizon_months)).fetchone()


@app.delete("/v1/views/{vid}", status_code=204, tags=["Portfolios"], summary="Withdraw a view; the record stays")
def withdraw(vid: int, u: User):
    with session(u) as c:
        one(c, "UPDATE pf.investor_view SET withdrawn_at = now() WHERE id = %s AND withdrawn_at IS NULL RETURNING id", vid)
    return Response(status_code=204)

# ---------------- model runs ----------------


def queue(u, vid, kind, a):
    with session(u) as c:
        one(c, "SELECT id FROM pf.version WHERE id = %s", vid)
        return c.execute("INSERT INTO quant.run (user_id, version_id, kind, assumptions, code_version) VALUES (%s,%s,%s,%s,%s) RETURNING id, kind, status, created_at", (u, vid, kind, Jsonb(a), VERSION)).fetchone()


@app.post("/v1/optimisations", status_code=202, tags=["Models"], summary="Solve several strategies under one set of limits")
def optimise(b: OptimiseIn, u: User): return queue(u, b.version_id, "optimise", b.model_dump(mode="json", exclude={"version_id"}))
@app.post("/v1/backtests", status_code=202, tags=["Models"], summary="Walk-forward test, after costs")
def backtest(b: BacktestIn, u: User): return queue(u, b.version_id, "backtest", b.model_dump(mode="json", exclude={"version_id"}))
@app.post("/v1/plans", status_code=202, tags=["Models"], summary="Long-term mix and goal odds")
def plan(b: PlanIn, u: User): return queue(u, b.version_id, "plan", b.model_dump(mode="json", exclude={"version_id"}))


@app.get("/v1/runs", tags=["Models"], summary="List your runs")
def runs(u: User, limit: Limit = 50):
    with session(u) as c:
        return c.execute("SELECT id, version_id, kind, status, message, created_at, finished_at FROM quant.run ORDER BY created_at DESC LIMIT %s", (limit,)).fetchall()


@app.get("/v1/runs/{rid}", tags=["Models"], summary="Result, with the assumptions and data date behind it")
def run(rid: UUID, u: User):
    with session(u) as c:
        return one(c, "SELECT id, version_id, kind, status, message, assumptions, data_as_of, code_version, result, created_at, finished_at FROM quant.run WHERE id = %s", rid)


@app.post("/v1/risk-profiles", status_code=201, tags=["Models"], summary="Suitability limits for the optimiser")
def risk(b: RiskIn, u: User):
    clip = lambda v: float(min(100, max(0, v)))
    cap = (clip((b.monthly_income - b.monthly_expenses - b.monthly_loans) / b.monthly_income * 250) + clip(b.reserve_months / 6 * 100) + clip(100 - b.monthly_loans / b.monthly_income * 200) + clip(100 - b.needed_within_two_years * 150)) / 4
    tol = dict(sell_all=0, sell_some=25, wait=50, keep_adding=75, add_more=100)[b.fall_reaction]; hz = clip((b.horizon_years - 1) / 11 * 100); k = 0 if b.horizon_years < 3 else min(4, int(min(cap, tol, hz) // 20))
    cat = ("conservative", "moderately_conservative", "moderate", "moderately_aggressive", "aggressive")[k]; lim = dict(cash_weight=(.8, .6, .4, .2, .05)[k], max_weight=(.1, .12, .15, .2, .25)[k], max_volatility=(.05, .08, .11, .14, .18)[k])
    with session(u) as c:
        return c.execute("INSERT INTO pf.risk_profile (user_id, answers, capacity, tolerance, horizon, category, limits) VALUES (%s,%s,%s,%s,%s,%s,%s) RETURNING id, category, capacity::float8, tolerance::float8, horizon::float8, limits, created_at", (u, Jsonb(b.model_dump()), cap, tol, hz, cat, Jsonb(lim))).fetchone()


@app.post("/v1/options/price", tags=["Models"], summary="Binomial price and Greeks")
def option(b: OptionIn, _: User):
    f = lambda **k: E.binomial(**{**dict(S=b.spot, K=b.strike, T=b.years, r=b.rate, v=b.volatility, n=b.steps, call=b.type == "call", american=b.exercise == "american"), **k})
    try:
        p = f(); h = b.spot * .02; up, dn = f(S=b.spot + h), f(S=b.spot - h); e = min(1 / 365, b.years / 4)
        return dict(price=p, delta=(up - dn) / 2 / h, gamma=(up - 2 * p + dn) / h ** 2, theta_per_day=(f(T=b.years - e) - p) / (e * 365), vega_per_point=f(v=b.volatility + .01) - p, rho_per_point=f(r=b.rate + .01) - p)
    except E.Infeasible as x:
        raise HTTPException(422, str(x))
