"""Robot « Paris de valeur » : collecte les matchs et les cotes du jour et du lendemain,
calcule la probabilité juste de chaque marché, puis publie un fichier chiffré pour l'appli.

Usage : APP_PASSWORD=... python moteur/run.py [--site site] [--archive archive] [--date AAAA-MM-JJ]

Sources : football-data.co.uk (fixtures.csv : cotes moyennes de ~10 bookmakers, source n° 1),
ESPN (cotes DraftKings 'close', matchs pas encore commencés, + résultats).
"""
import argparse, csv, datetime as dt, gzip, io, json, os, sys, time, urllib.request
from zoneinfo import ZoneInfo

import numpy as np

ICI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ICI)
import marche as m
import rapprochement as R
from chiffrement import chiffrer, dechiffrer

UTC = dt.timezone.utc
LONDRES = ZoneInfo('Europe/London')
UA = {'User-Agent': 'Mozilla/5.0'}
LIGUES_ESPN = json.load(open(os.path.join(ICI, 'ligues_espn.json')))

DIV_FD = {'E0': 'Angleterre - Premier League', 'E1': 'Angleterre - Championship', 'E2': 'Angleterre - League One',
          'E3': 'Angleterre - League Two', 'EC': 'Angleterre - National League', 'SC0': 'Écosse - Premiership',
          'SC1': 'Écosse - Championship', 'SC2': 'Écosse - League One', 'SC3': 'Écosse - League Two',
          'D1': 'Allemagne - Bundesliga', 'D2': 'Allemagne - 2. Bundesliga', 'I1': 'Italie - Serie A',
          'I2': 'Italie - Serie B', 'SP1': 'Espagne - LaLiga', 'SP2': 'Espagne - LaLiga 2', 'F1': 'France - Ligue 1',
          'F2': 'France - Ligue 2', 'N1': 'Pays-Bas - Eredivisie', 'B1': 'Belgique - Pro League',
          'P1': 'Portugal - Liga', 'T1': 'Turquie - Süper Lig', 'G1': 'Grèce - Super League'}
TOP_FD = {'E0', 'SP1', 'I1', 'D1', 'F1'}
TOP_ESPN = {'eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1', 'uefa.champions', 'uefa.europa', 'uefa.europa.conf',
            'caf.nations', 'fifa.world', 'uefa.euro'}
MOTS_FEMININ = ('women', 'womens', 'wsl', 'nwsl', 'vrouwen', 'frauen', 'femenin', 'feminin', 'reina', 'shebelieves',
                'wchampions', 'wwc', 'weuro', 'pinatar', 'arnold.clark', 'girls')

# Marchés : code -> (libellé, type). « direct » = cote du marché elle-même ; « derive » = modèle de Poisson.
MARCHES = [('1', '1 (dom gagne)', 'direct'), ('X', 'X (nul)', 'derive'), ('2', '2 (ext gagne)', 'direct'),
           ('1X', 'DC 1X', 'direct'), ('X2', 'DC X2', 'direct'), ('12', 'DC 12', 'direct'),
           ('O15', 'Over 1,5', 'derive'), ('U15', 'Under 1,5', 'derive'),
           ('O25', 'Over 2,5', 'direct'), ('U25', 'Under 2,5', 'direct'),
           ('O35', 'Over 3,5', 'derive'), ('U35', 'Under 3,5', 'derive'),
           ('BTTS', 'BTTS Oui', 'derive'), ('NBTTS', 'BTTS Non', 'derive')]
# Marge de sécurité exigée au-dessus de la cote juste, selon la source et le type de marché
MARGE = {('FD', 'direct'): 0.02, ('FD', 'derive'): 0.03, ('DK', 'direct'): 0.03, ('DK', 'derive'): 0.04}


def get(url, essais=3, binaire=False):
    for i in range(essais):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=30) as r:
                b = r.read()
                return b if binaire else b.decode('utf-8-sig', errors='replace')
        except Exception as e:  # réseau capricieux : on réessaie
            err = e
            time.sleep(2 * (i + 1))
    print(f'  ! échec {url} : {err}', file=sys.stderr)
    return None


def fnum(x):
    try:
        v = float(x)
        return v if v > 1.0 else None
    except (TypeError, ValueError):
        return None


def americain(s):
    if s is None:
        return None
    s = str(s).strip().upper()
    if s in ('EVEN', 'EV', 'PK'):
        return 2.0
    try:
        v = float(s)
    except ValueError:
        return None
    if v == 0:
        return None
    return 1 + v / 100 if v > 0 else 1 + 100 / abs(v)


# ---------------------------------------------------------------- ESPN
def espn_jour(d):
    t = get(f'https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard?dates={d:%Y%m%d}')
    return json.loads(t).get('events', []) if t else []


def ligue_espn(e):
    lid = e.get('uid', '').split('~l:')[-1].split('~')[0]
    info = LIGUES_ESPN.get(lid, {})
    return info.get('slug', ''), info.get('nom', '') or e.get('season', {}).get('slug', '')


def est_feminin(slug, nom):
    t = f'{slug} {nom}'.lower()
    return '.w.' in slug or slug.endswith('.w') or any(k in t for k in MOTS_FEMININ)


def cotes_espn(comp):
    """Cotes DraftKings 'close' (dernières avant match), chaque ligne avec SA cote."""
    od = [o for o in (comp.get('odds') or []) if o]
    if not od:
        return None
    o = od[0]
    ml, tt = o.get('moneyline') or {}, o.get('total') or {}

    def bloc(d, cote_key='odds'):
        if not isinstance(d, dict):
            return None
        return d.get('close') or d.get('open')

    try:
        h, a = bloc(ml.get('home')), bloc(ml.get('away'))
        dr = bloc(ml.get('draw')) or ({'odds': (o.get('drawOdds') or {}).get('moneyLine')})
        ov, un = bloc(tt.get('over')), bloc(tt.get('under'))
        oh, od_, oa = americain(h['odds']), americain(dr['odds']), americain(a['odds'])
        lo, lu = float(ov['line'][1:]), float(un['line'][1:])
        oo, ou = americain(ov['odds']), americain(un['odds'])
    except (TypeError, KeyError, ValueError, IndexError):
        return None
    if not all((oh, od_, oa, oo, ou)) or lo != lu:
        return None
    return dict(h=oh, d=od_, a=oa, o=oo, u=ou, ligne=lo)


def evenements_espn(jours):
    """Tous les matchs ESPN (hommes) dont le coup d'envoi GMT tombe dans `jours`."""
    vus = {}
    for d in sorted({j + dt.timedelta(days=k) for j in jours for k in (-1, 0)}):
        for e in espn_jour(d):
            vus[e['id']] = e
    out = []
    for e in vus.values():
        ko = dt.datetime.strptime(e['date'], '%Y-%m-%dT%H:%MZ').replace(tzinfo=UTC)
        slug, nom = ligue_espn(e)
        if est_feminin(slug, nom):
            continue
        c = e['competitions'][0]
        eq = {t['homeAway']: t for t in c['competitors']}
        if 'home' not in eq or 'away' not in eq:
            continue
        st = e['status']['type']
        score = None
        if st.get('state') == 'post' and st.get('completed', True):
            try:
                score = [int(eq['home']['score']), int(eq['away']['score'])]
            except (TypeError, ValueError, KeyError):
                pass
        out.append(dict(id=e['id'], ko=ko, slug=slug, ligue=nom, dom=eq['home']['team']['displayName'],
                        ext=eq['away']['team']['displayName'], etat=st.get('state'), statut=st.get('description', ''),
                        cotes=cotes_espn(c) if st.get('state') == 'pre' else None, score=score))
    return out


# ---------------------------------------------------------------- football-data
def fixtures_fd():
    out = []
    t = get('https://www.football-data.co.uk/fixtures.csv')
    if t:
        for r in csv.DictReader(io.StringIO(t)):
            try:
                ko = dt.datetime.strptime(f"{r['Date']} {r['Time']}", '%d/%m/%Y %H:%M').replace(tzinfo=LONDRES).astimezone(UTC)
            except (KeyError, ValueError):
                continue
            c = dict(h=fnum(r.get('AvgH')), d=fnum(r.get('AvgD')), a=fnum(r.get('AvgA')),
                     o=fnum(r.get('Avg>2.5')), u=fnum(r.get('Avg<2.5')), ligne=2.5)
            mx = {'1': fnum(r.get('MaxH')), 'X': fnum(r.get('MaxD')), '2': fnum(r.get('MaxA')),
                  'O25': fnum(r.get('Max>2.5')), 'U25': fnum(r.get('Max<2.5'))}
            out.append(dict(div=r.get('Div'), ligue=DIV_FD.get(r.get('Div'), r.get('Div')), ko=ko, dom=r['HomeTeam'],
                            ext=r['AwayTeam'], cotes=c, max=mx, top=r.get('Div') in TOP_FD))
    t = get('https://www.football-data.co.uk/new_league_fixtures.csv')
    if t:
        for r in csv.DictReader(io.StringIO(t)):
            try:
                ko = dt.datetime.strptime(f"{r['Date']} {r['Time']}", '%d/%m/%Y %H:%M').replace(tzinfo=LONDRES).astimezone(UTC)
            except (KeyError, ValueError):
                continue
            c = dict(h=fnum(r.get('AvgH')), d=fnum(r.get('AvgD')), a=fnum(r.get('AvgA')), o=None, u=None, ligne=None)
            mx = {'1': fnum(r.get('MaxH')), 'X': fnum(r.get('MaxD')), '2': fnum(r.get('MaxA'))}
            out.append(dict(div=r.get('League'), ligue=f"{r.get('Country', '')} - {r.get('League', '')}", ko=ko,
                            dom=r['Home'], ext=r['Away'], cotes=c, max=mx, top=False))
    return out


# ---------------------------------------------------------------- probabilités justes
def probas(c):
    """Cotes (h, d, a, o, u, ligne) -> {code: p juste calibrée}, type de chaque marché."""
    ph, pd, pa = m.devig(c['h'], c['d'], c['a'])
    p1 = float(m.calibre('1', ph)); p2 = float(m.calibre('2', pa))
    p1, p2 = min(p1, 0.97), min(p2, 0.97)
    px = max(0.02, 1 - p1 - p2)
    s = p1 + px + p2; p1, px, p2 = p1 / s, px / s, p2 / s
    P = {'1': p1, 'X': px, '2': p2, '1X': p1 + px, 'X2': px + p2, '12': p1 + p2}
    lh = la = None
    if c.get('o') and c.get('u') and c.get('ligne'):
        lh, la = m.lambdas(np.array([c['h']]), np.array([c['d']]), np.array([c['a']]),
                           np.array([c['o']]), np.array([c['u']]), c['ligne'])
        pr = m.probas(lh, la)
        lh, la = float(lh[0]), float(la[0])
        if abs(c['ligne'] - 2.5) < 1e-9:
            po, _ = m.devig(c['o'], c['u'])
            o25 = float(m.calibre('o25', po))
        else:
            o25 = float(m.calibre('o25', m.p_total_over(np.array([lh + la]), 2.5)[0]))
        o15 = float(m.calibre('o15', pr['o15'][0]))
        u35 = float(m.calibre('u35', pr['u35'][0]))
        bt = float(m.calibre('btts', pr['btts'][0]))
        o15 = max(o15, o25)  # cohérence : P(over 1,5) >= P(over 2,5)
        u35 = max(u35, 1 - o25)
        P.update({'O15': o15, 'U15': 1 - o15, 'O25': o25, 'U25': 1 - o25, 'O35': 1 - u35, 'U35': u35,
                  'BTTS': bt, 'NBTTS': 1 - bt})
    return P, lh, la


def fiche(base, src, c, mx):
    P, lh, la = probas(c)
    marches = {}
    for code, _, typ in MARCHES:
        if code not in P:
            continue
        p = P[code]
        if not (0.03 < p < 0.995):
            continue
        typ2 = 'derive' if (typ == 'direct' and code in ('O25', 'U25') and abs((c.get('ligne') or 2.5) - 2.5) > 1e-9) else typ
        marge = MARGE[(src, typ2)]
        f = {'p': round(p, 4), 'm': round((1 + marge) / p, 3)}
        if mx and mx.get(code):
            f['ail'] = mx[code]
        marches[code] = f
    return dict(base, src=src, lh=None if lh is None else round(lh, 2), la=None if la is None else round(la, 2),
                marches=marches)


# ---------------------------------------------------------------- archive (chiffrée)
def charger_archive(dossier, jour, mdp):
    f = os.path.join(dossier, f'{jour}.enc')
    if not os.path.exists(f):
        return {}
    try:
        return json.loads(dechiffrer(open(f).read(), mdp))
    except Exception as e:
        print(f'  ! archive {jour} illisible : {e}', file=sys.stderr)
        return {}


def sauver_archive(dossier, jour, data, mdp):
    os.makedirs(dossier, exist_ok=True)
    open(os.path.join(dossier, f'{jour}.enc'), 'w').write(chiffrer(json.dumps(data, ensure_ascii=False, sort_keys=True), mdp))


# ---------------------------------------------------------------- programme principal
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--site', default='site')
    ap.add_argument('--archive', default='archive')
    ap.add_argument('--date', default=None, help='jour GMT de référence (défaut : aujourd’hui)')
    a = ap.parse_args()
    mdp = os.environ.get('APP_PASSWORD')
    if not mdp:
        sys.exit('APP_PASSWORD manquant')
    maintenant = dt.datetime.now(UTC)
    j0 = dt.date.fromisoformat(a.date) if a.date else maintenant.date()
    jours = [j0, j0 + dt.timedelta(days=1)]

    print('Collecte ESPN…')
    ev = evenements_espn(jours)
    ev_res = evenements_espn([j0 - dt.timedelta(days=k) for k in range(1, 11)])
    print(f'  {len(ev)} matchs ESPN (jour et lendemain)')
    print('Collecte football-data…')
    fd = [f for f in fixtures_fd() if f['ko'].date() in jours]
    print(f'  {len(fd)} matchs football-data avec cotes moyennes')

    # Rapprochement football-data <-> ESPN (heure ±60 min, les deux équipes)
    A = [dict(dom=e['dom'], ext=e['ext'], ko=e['ko']) for e in ev]
    B = [dict(dom=f['dom'], ext=f['ext'], ko=f['ko']) for f in fd]
    paires = {j: i for i, j, sc, inv in R.apparier(A, B, tol_min=60) if not inv}
    print(f'  {len(paires)} matchs football-data retrouvés dans ESPN')

    sortie = {}
    for jour in jours:
        arch = charger_archive(a.archive, jour.isoformat(), mdp)
        sortie[jour.isoformat()] = arch
    vus_fd = set()
    for j, f in enumerate(fd):
        i = paires.get(j)
        e = ev[i] if i is not None else None
        mid = e['id'] if e else 'fd-' + f['ko'].strftime('%Y%m%d') + '-' + R.norm(f['dom']).replace(' ', '') + '-' + R.norm(f['ext']).replace(' ', '')
        vus_fd.add(mid)
        if e and e['etat'] != 'pre':
            continue  # commencé : on garde l'enregistrement figé de l'archive
        if not e and f['ko'] <= maintenant:
            continue
        c = f['cotes']
        if not (c['h'] and c['d'] and c['a']):
            continue
        if not (c['o'] and c['u']) and e and e['cotes']:  # football-data sans over/under : compléter avec DraftKings
            base_c, src = e['cotes'], 'DK'
        else:
            base_c, src = c, 'FD'
        base = dict(id=mid, ko=f['ko'].strftime('%Y-%m-%dT%H:%MZ'), ligue=f['ligue'], dom=e['dom'] if e else f['dom'],
                    ext=e['ext'] if e else f['ext'], top=f['top'] or (e is not None and e['slug'] in TOP_ESPN))
        rec = fiche(base, src, base_c, f['max'])
        maj(sortie, rec, maintenant)
    for e in ev:
        if e['id'] in vus_fd or e['etat'] != 'pre' or not e['cotes']:
            continue
        base = dict(id=e['id'], ko=e['ko'].strftime('%Y-%m-%dT%H:%MZ'), ligue=e['ligue'], dom=e['dom'], ext=e['ext'],
                    top=e['slug'] in TOP_ESPN)
        maj(sortie, fiche(base, 'DK', e['cotes'], None), maintenant)

    # Résultats (10 derniers jours + aujourd'hui)
    resultats = {e['id']: e['score'] for e in ev_res + ev if e.get('score')}
    for jour, arch in sortie.items():
        sauver_archive(a.archive, jour, arch, mdp)
    for k in range(1, 11):  # matchs des jours passés : pour le bilan
        jd = (j0 - dt.timedelta(days=k)).isoformat()
        arch = charger_archive(a.archive, jd, mdp)
        if arch:
            sortie.setdefault('passes', {}).update({mid: {x: r[x] for x in ('id', 'ko', 'dom', 'ext', 'ligue')} for mid, r in arch.items()})

    payload = dict(genere=maintenant.strftime('%Y-%m-%dT%H:%MZ'), version=1,
                   jours={d: sorted(v.values(), key=lambda r: (r['ko'], r['ligue'])) for d, v in sortie.items() if d != 'passes'},
                   passes=sortie.get('passes', {}), resultats=resultats,
                   marches=[[c, l, t] for c, l, t in MARCHES])
    os.makedirs(os.path.join(a.site, 'data'), exist_ok=True)
    open(os.path.join(a.site, 'data', 'donnees.enc'), 'w').write(chiffrer(json.dumps(payload, ensure_ascii=False), mdp))
    n = {d: len(v) for d, v in payload['jours'].items()}
    print(f'Publié : {n} matchs, {len(resultats)} résultats')


def maj(sortie, rec, maintenant):
    """Met à jour l'enregistrement d'un match (garde la première cote vue = ouverture)."""
    jour = rec['ko'][:10]
    if jour not in sortie:
        return
    ancien = sortie[jour].get(rec['id'])
    rec['maj'] = maintenant.strftime('%Y-%m-%dT%H:%MZ')
    if ancien:
        rec['prem'] = ancien.get('prem', ancien.get('maj'))
        rec['p0'] = ancien.get('p0', {k: v['p'] for k, v in ancien.get('marches', {}).items()})
    else:
        rec['prem'] = rec['maj']
        rec['p0'] = {k: v['p'] for k, v in rec['marches'].items()}
    sortie[jour][rec['id']] = rec


if __name__ == '__main__':
    main()
