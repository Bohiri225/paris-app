"""Rapprochement des matchs entre sources (ESPN, Statarea, football-data) :
heure de coup d'envoi (+-20 min) + similarite des noms normalises."""
import re, unicodedata, difflib, datetime as dt

ALIAS = {'utd': 'united', 'man': 'manchester', 'st': 'saint', 'internazionale': 'inter',
         'wolverhampton': 'wolves', 'psg': 'paris saint germain', 'nottm': 'nottingham'}
STOP = {'fc', 'cf', 'sc', 'ac', 'afc', 'cd', 'ud', 'sd', 'rc', 'fk', 'sk', 'if', 'bk', 'club', 'de', 'calcio',
        'the', 'cp', 'sv', 'vfl', 'vfb', 'tsg', 'ssc', 'as', 'us', 'ca', 'ec', 'se', 'sporting'}

def norm(name):
    s = unicodedata.normalize('NFKD', name).encode('ascii', 'ignore').decode().lower()
    s = re.sub(r'[^a-z0-9 ]', ' ', s)
    toks = [ALIAS.get(t, t) for t in s.split()]
    toks = [t for t in ' '.join(toks).split() if t not in STOP]
    return ' '.join(toks) or s.strip()

def sim(a, b):
    a, b = norm(a), norm(b)
    if a == b: return 1.0
    if a in b or b in a: return 0.9
    ta, tb = set(a.split()), set(b.split())
    j = len(ta & tb) / max(1, len(ta | tb))
    return max(j, difflib.SequenceMatcher(None, a, b).ratio())

def apparier(A, B, tol_min=20, seuil=1.2):
    """A, B : listes de dict avec 'dom', 'ext', 'ko' (datetime GMT). Renvoie [(i, j, score)]."""
    cands = []
    for i, a in enumerate(A):
        for j, b in enumerate(B):
            if abs((a['ko'] - b['ko']).total_seconds()) > tol_min * 60: continue
            sc = sim(a['dom'], b['dom']) + sim(a['ext'], b['ext'])
            inv = sim(a['dom'], b['ext']) + sim(a['ext'], b['dom'])
            if sc >= seuil: cands.append((sc, i, j, False))
            elif inv >= seuil + 0.3: cands.append((inv, i, j, True))  # dom/ext inverses (terrain neutre ?)
    cands.sort(reverse=True); ui, uj, out = set(), set(), []
    for sc, i, j, inv in cands:
        if i in ui or j in uj: continue
        ui.add(i); uj.add(j); out.append((i, j, round(sc, 2), inv))
    return out
