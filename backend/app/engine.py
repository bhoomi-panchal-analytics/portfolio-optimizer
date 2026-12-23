"""Estimation, optimisation, backtest and long-term projection. Pure functions on numpy arrays."""
import numpy as np
from scipy.optimize import linprog, minimize

PPY = 252
STRATEGIES = ("max_sharpe", "min_volatility", "black_litterman", "risk_parity", "entropy", "long_term")
# Yearly planning returns in rupees for the long-term mix. Assumptions, not forecasts: override them in the request.
LONG_RUN = {"equity": .115, "fund": .115, "index": .115, "bond": .07, "commodity": .06, "fx": .02, "crypto": .08, "cash": .055}


class Infeasible(ValueError):
    pass


def estimate(R, a):
    X = R[-min(len(R), int(a["window_years"] * PPY)):]
    V = np.cov(X, rowvar=False) * PPY
    if a["covariance"] == "shrunk" and V.shape[0] > 1:
        s = np.sqrt(np.diag(V)); C = V / np.outer(s, s); n = len(s)
        rho = (C.sum() - n) / (n * (n - 1)); T = np.full((n, n), rho); np.fill_diagonal(T, 1)
        V = np.outer(s, s) * (.6 * C + .4 * T)
    h = X.mean(0) * PPY
    return h + (h.mean() - h) * a["return_shrinkage"], V + 1e-8 * np.eye(len(V))


def limits(a, lo, hi, groups):
    n, s = len(lo), 1 - a["cash_weight"]
    hi = np.minimum(hi, a["max_weight"])
    A, b = [], []
    for name, cap in a["group_limits"].items():
        m = np.array([name in g for g in groups], float)
        if m.any():
            A.append(m); b.append(cap)
    A, b = (np.array(A), np.array(b)) if A else (np.zeros((0, n)), np.zeros(0))
    if (lo > hi + 1e-12).any():
        raise Infeasible("A minimum weight is higher than the maximum allowed.")
    x = linprog(np.zeros(n), A_ub=A if len(A) else None, b_ub=b if len(b) else None, A_eq=np.ones((1, n)), b_eq=[s], bounds=list(zip(lo, hi)))
    if x.status != 0:
        raise Infeasible("No portfolio meets every limit at once. Loosen a stock, group or cash limit.")
    return lo, hi, A, b, s, x.x


def _solve(f, g, L, x0):
    lo, hi, A, b, s, feasible = L
    cons = [{"type": "eq", "fun": lambda w: w.sum() - s, "jac": lambda w: np.ones_like(w)}]
    if len(A):
        cons.append({"type": "ineq", "fun": lambda w: b - A @ w, "jac": lambda w: -A})
    best = None
    for start in (x0, feasible):
        r = minimize(f, start, jac=g, bounds=list(zip(lo, hi)), constraints=cons, method="SLSQP", options={"maxiter": 400, "ftol": 1e-12})
        ok = abs(r.x.sum() - s) < 1e-5 and (not len(A) or (A @ r.x <= b + 1e-5).all())
        if ok and (best is None or r.fun < best.fun):
            best = r
    if best is None:
        raise Infeasible("The solver found no portfolio inside these limits.")
    w = np.clip(best.x, lo, hi); w[w < 1e-6] = 0
    return w


def max_sharpe(m, V, L, x0):
    def f(w):
        return -(m @ w) / np.sqrt(w @ V @ w)

    def g(w):
        q = V @ w; v = np.sqrt(w @ q)
        return -(m / v - (m @ w) * q / v ** 3)
    return _solve(f, g, L, x0)


def black_litterman(V, prior_w, delta, tau, views, rf):
    """views: (long index, short index or None, return, confidence). Returns excess returns."""
    pi = delta * V @ prior_w
    if not views:
        return pi
    P = np.zeros((len(views), len(V))); Q = np.zeros(len(views)); T = tau * V
    for k, (i, j, q, _) in enumerate(views):
        P[k, i] = 1; Q[k] = q - (0 if j is not None else rf)
        if j is not None:
            P[k, j] = -1
    O = np.diag([(1 / v[3] - 1) * P[k] @ T @ P[k] for k, v in enumerate(views)])
    return pi + T @ P.T @ np.linalg.solve(P @ T @ P.T + O, Q - P @ pi)


def weights(name, mu, V, a, lo, hi, groups, prior_w, views=(), classes=()):
    L = limits(a, lo, hi, groups); s = L[4]; n = len(mu); rf = a["risk_free"]
    x0 = np.clip(np.full(n, s / n), lo, L[1]); m = mu - rf
    vol = lambda w: w @ V @ w
    if name == "max_sharpe":
        return max_sharpe(m, V, L, x0)
    if name == "min_volatility":
        return _solve(vol, lambda w: 2 * V @ w, L, x0)
    if name == "black_litterman":
        return max_sharpe(black_litterman(V, prior_w, a["delta"], a["tau"], list(views), rf), V, L, x0)
    if name == "long_term":
        lr = {**LONG_RUN, **a.get("long_run_returns", {})}
        return max_sharpe(np.array([lr[c] for c in classes]) - lr["cash"], V, L, x0)
    if name == "risk_parity":
        w = 1 / np.sqrt(np.diag(V))
        for _ in range(300):
            for i in range(n):
                c = V[i] @ w - V[i, i] * w[i]; w[i] = (-c + np.sqrt(c * c + 4 * V[i, i] / n)) / (2 * V[i, i])
        t = w / w.sum() * s
        return _solve(lambda x: 1e3 * ((x - t) ** 2).sum(), lambda x: 2e3 * (x - t), L, x0)
    if name == "entropy":                               # mean-variance with a reward for spreading out
        k = a["entropy_strength"]
        return _solve(lambda w: 3 * w @ V @ w - m @ w + k * (np.maximum(w, 1e-9) * np.log(np.maximum(w, 1e-9))).sum(),
                      lambda w: 6 * V @ w - m + k * (np.log(np.maximum(w, 1e-9)) + 1), L, x0)
    raise ValueError(name)


def stats(r, rf, bench=None):
    c = np.concatenate([[1], np.cumprod(1 + r)]); v = r.std(ddof=1) * PPY ** .5; q = np.quantile(r, .05)
    d = np.sqrt((np.minimum(r - rf / PPY, 0) ** 2).mean() * PPY); am = r.mean() * PPY; dd = (c / np.maximum.accumulate(c) - 1).min()
    o = dict(total_return=c[-1] - 1, cagr=c[-1] ** (PPY / len(r)) - 1, volatility=v, sharpe=(am - rf) / v, sortino=(am - rf) / d,
             max_drawdown=dd, var_95=-q, cvar_95=-r[r <= q].mean())
    if bench is not None:
        b = np.cov(r, bench); e = r - bench; te = e.std(ddof=1) * PPY ** .5
        o |= dict(beta=b[0, 1] / b[1, 1], tracking_error=te, information_ratio=e.mean() * PPY / te if te > 1e-9 else 0.)
    return {k: float(x) for k, x in o.items()}


def exposure(w, V):
    v = np.sqrt(w @ V @ w); rc = w * (V @ w) / v ** 2 if v > 0 else w * 0; p = w[w > 0] / w.sum() if w.sum() > 0 else np.ones(1)
    ev = np.linalg.eigh(V); share = (ev[1].T @ w) ** 2 * ev[0]; share = share[share > 1e-15] / share.sum() if v > 0 else np.ones(1)
    return dict(volatility=float(v), risk_share=rc.tolist(), entropy=float(-(p * np.log(p)).sum()), effective_holdings=float(1 / (p ** 2).sum()),
                independent_bets=float(np.exp(-(share * np.log(share)).sum())))


def backtest(name, R, a, lo, hi, groups, prior_w, classes, cost):
    """Walk-forward. Weights for a quarter use only rows before it starts. Views are left out: they did not exist then."""
    step, start = PPY // 4, int(a["window_years"] * PPY); out, h, turn, k = [], np.zeros(R.shape[1]), 0., 0
    if len(R) < start + step:
        raise Infeasible("Not enough history for this window. Shorten it.")
    for t in range(start, len(R), step):
        mu, V = estimate(R[:t], a); w = weights(name, mu, V, a, lo, hi, groups, prior_w, (), classes)
        d = np.abs(w - h).sum(); turn += d if k else 0; k += 1
        g = np.cumprod(1 + R[t:t + step], 0) * w; cash = (1 - w.sum()) * (1 + a["risk_free"] / PPY) ** np.arange(1, len(g) + 1)
        v = np.concatenate([[1], g.sum(1) + cash]); r = v[1:] / v[:-1] - 1; r[0] = (1 + r[0]) * (1 - d * cost) - 1
        out.append(r); h = g[-1] / v[-1]
    return np.concatenate(out), turn / max(1, k - 1) * 4


def project(R, w, yearly, years, start, monthly, goal, inflation, cash_return, paths=2000, seed=7):
    """Resample six-month blocks of real history, re-centred on the planning return."""
    n = PPY // 12; r = (R @ w + (1 - w.sum()) * cash_return / PPY)[-(len(R) // n) * n:].reshape(-1, n)
    m = np.log1p(r).sum(1); m = m - m.mean() + np.log1p(yearly) / 12; T = years * 12; g = np.random.default_rng(seed); B = min(6, len(m))
    first = g.integers(0, len(m), (paths, -(-T // B)))                # blocks wrap, so every month is equally likely
    x = m[(first[..., None] + np.arange(B)).reshape(paths, -1)[:, :T] % len(m)]
    v = np.full(paths, float(start)); marks = [np.quantile(v, [.1, .5, .9]).tolist()]
    for t in range(T):
        v = v * np.exp(x[:, t]) + monthly
        if t % 12 == 11:
            marks.append(np.quantile(v, [.1, .5, .9]).tolist())
    return dict(yearly_bands=marks, chance_of_goal=float((v >= goal).mean()) if goal else None, median_in_todays_money=float(np.median(v) / (1 + inflation) ** years))


def binomial(S, K, T, r, v, n, call, american):
    dt = T / n; u = np.exp(v * dt ** .5); d = 1 / u; p = (np.exp(r * dt) - d) / (u - d); q = np.exp(-r * dt)
    if not 0 < p < 1:
        raise Infeasible("The up-move probability is outside 0 to 1. Use more steps or a higher volatility.")
    pay = lambda s: np.maximum(0, s - K if call else K - s); j = np.arange(n + 1); V = pay(S * u ** (2 * j - n))
    for i in range(n - 1, -1, -1):
        V = q * (p * V[1:] + (1 - p) * V[:-1])
        if american:
            V = np.maximum(V, pay(S * u ** (2 * np.arange(i + 1) - i)))
    return float(V[0])
