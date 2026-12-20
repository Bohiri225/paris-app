"""Probabilites de marche : lambda dom / ext tires des cotes 1X2 + over/under (Poisson).

Methode : mu = lambda_dom + lambda_ext est fixe par la cote over/under (la loi du total
ne depend que de mu), puis la part s = lambda_dom / mu par l'ecart P(dom) - P(ext) des
cotes 1X2 (debarrassees de la marge). Tout est vectorise (numpy, bissection).
"""
import numpy as np
from math import lgamma

G = 16  # buts max par equipe
_K = np.arange(G)
_LF = np.array([lgamma(k + 1) for k in range(G)])


def pois(lam):
    lam = np.asarray(lam, float)[..., None]
    return np.exp(_K * np.log(np.maximum(lam, 1e-9)) - lam - _LF)


def p_total_over(mu, line):
    """P(over line) pour une ligne x.5, x.0 (push exclu) ou x.25/x.75 (moyenne des 2)."""
    mu = np.asarray(mu, float)
    line = np.broadcast_to(np.asarray(line, float), mu.shape)
    pm = pois(mu)  # loi du total (Poisson mu), tronquee a 15
    cdf = np.cumsum(pm, axis=-1)

    def one(L):
        fl = np.floor(L + 1e-9).astype(int)
        frac = L - fl
        out = np.empty(mu.shape)
        half = np.abs(frac - 0.5) < 1e-6
        # x.5 : over = total >= fl+1
        under = np.take_along_axis(cdf, np.clip(fl, 0, G - 1)[..., None], -1)[..., 0]
        out[half] = 1 - under[half]
        integ = np.abs(frac) < 1e-6
        if integ.any():
            push = np.take_along_axis(pm, np.clip(fl, 0, G - 1)[..., None], -1)[..., 0]
            und = under - push  # total < fl
            ov = 1 - under
            out[integ] = (ov / (ov + und))[integ]
        return out, half | integ

    res, ok = one(line)
    q = ~ok
    if q.any():  # lignes asiatiques en quart : moyenne des deux demi-lignes
        a, _ = one(line - 0.25)
        b, _ = one(line + 0.25)
        res[q] = ((a + b) / 2)[q]
    return res


def devig(*odds):
    inv = [1 / np.asarray(o, float) for o in odds]
    s = sum(inv)
    return [i / s for i in inv]


def _bisect(f, target, lo, hi, n=40):
    lo = np.full_like(target, lo, dtype=float)
    hi = np.full_like(target, hi, dtype=float)
    for _ in range(n):
        mid = (lo + hi) / 2
        v = f(mid)
        up = v < target  # f croissante
        lo = np.where(up, mid, lo)
        hi = np.where(up, hi, mid)
    return (lo + hi) / 2


def lambdas(oh, od, oa, oo, ou, line=2.5):
    """Cotes 1X2 + over/under -> (lambda_dom, lambda_ext)."""
    ph, pd, pa = devig(oh, od, oa)
    po, _ = devig(oo, ou)
    line = np.broadcast_to(np.asarray(line, float), np.shape(po)).copy()
    mu = _bisect(lambda m: p_total_over(m, line), po, 0.2, 8.0)
    diff = ph - pa

    def f(s):
        A = pois(mu * s)
        B = pois(mu * (1 - s))
        M = A[..., :, None] * B[..., None, :]
        hw = np.tril(np.ones((G, G)), -1)
        return (M * hw).sum((-2, -1)) - (M * hw.T).sum((-2, -1))

    s = _bisect(f, diff, 0.03, 0.97)
    return mu * s, mu * (1 - s)


def probas(lh, la):
    """Probas Poisson brutes : over 1.5, under 3.5, BTTS, 1, X, 2, P(dom 0), P(ext 0)."""
    A, B = pois(lh), pois(la)
    M = A[..., :, None] * B[..., None, :]
    tot = _K[:, None] + _K[None, :]
    return dict(
        o15=(M * (tot >= 2)).sum((-2, -1)),
        u35=(M * (tot <= 3)).sum((-2, -1)),
        btts=(1 - A[..., 0]) * (1 - B[..., 0]),
        p1=(M * np.tril(np.ones((G, G)), -1)).sum((-2, -1)),
        px=(M * np.eye(G)).sum((-2, -1)),
        p2=(M * np.triu(np.ones((G, G)), 1)).sum((-2, -1)),
    )


def logit(p):
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return np.log(p / (1 - p))


def expit(x):
    return 1 / (1 + np.exp(-x))


def fit_logit(X, y, iters=50, l2=1e-6):
    """Regression logistique (Newton). X sans constante ; renvoie [const, coefs...]."""
    X = np.column_stack([np.ones(len(X)), X])
    w = np.zeros(X.shape[1])
    for _ in range(iters):
        p = expit(X @ w)
        g = X.T @ (p - y) + l2 * w
        H = (X * (p * (1 - p))[:, None]).T @ X + l2 * np.eye(len(w))
        w -= np.linalg.solve(H, g)
    return w


def predict_logit(w, X):
    X = np.column_stack([np.ones(len(X)), X])
    return expit(X @ w)


# Calibrations (refaites le 20/12/2026, voir backtest/reanalyse-2026-12-20.md)
# Calibrations (backtest 2019-24, cotes moyennes de cloture ; voir depot paris, backtest/)
CALIB = {'o15': (-0.079, 1.104), 'u35': (-0.067, 1.091), 'btts': (0.056, 1.040),
         'o25': (0.008, 1.120), '1': (0.042, 1.114), '2': (0.077, 1.121)}
SEUIL = {'o15': 0.82, 'u35': 0.78, 'btts': 0.60}


def calibre(k, p):
    a, b = CALIB[k]
    return expit(a + b * logit(p))
