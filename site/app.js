'use strict';
/* Paris de valeur : appli personnelle. Les données sont chiffrées (AES-GCM) et déchiffrées ici. */

const CLE = { mdp: 'pv_mdp', cotes: 'pv_cotes', ticket: 'pv_ticket', paris: 'pv_paris', reglages: 'pv_reglages' };
const lire = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const ecrire = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = (x, d = 2) => (x == null || isNaN(x)) ? '–' : x.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = (x, d = 0) => (x == null || isNaN(x)) ? '–' : (x * 100).toLocaleString('fr-FR', { maximumFractionDigits: d, minimumFractionDigits: d }) + ' %';
const sgn = x => (x >= 0 ? '+' : '−') + Math.abs(x * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' %';
const fcfa = x => Math.round(x).toLocaleString('fr-FR') + ' F';

let D = null;                 // données déchiffrées
let MDP = null;
let jourChoisi = null, filtre = 'tous', recherche = '';
const ouverts = new Set(), toutVoir = new Set();
let cotes = lire(CLE.cotes, {});       // "matchId|code" -> cote 1xBet saisie
let ticket = lire(CLE.ticket, []);     // [{mid, code}]
let paris = lire(CLE.paris, []);       // paris joués
let reglages = Object.assign({ unite: 1000, coteMax: 3 }, lire(CLE.reglages, {}));

/* ---------------------------------------------------------------- déchiffrement */
const b64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function dechiffrer(texte, mdp) {
  const e = JSON.parse(texte);
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(mdp), 'PBKDF2', false, ['deriveKey']);
  const cle = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt: b64(e.sel), iterations: e.iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const gz = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(e.iv) }, cle, b64(e.d));
  const flux = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(flux).text());
}

async function charger(mdp) {
  const r = await fetch('data/donnees.enc?t=' + Date.now(), { cache: 'no-store' }).catch(() => null)
    || await caches.match('data/donnees.enc');
  if (!r || !r.ok) throw new Error('Données introuvables (connexion ?)');
  return dechiffrer(await r.text(), mdp);
}

/* ---------------------------------------------------------------- outils matchs */
const LIBELLES = {};
const tousLesMatchs = () => D ? Object.values(D.jours).flat() : [];
function trouverMatch(mid) {
  for (const l of Object.values(D?.jours || {})) { const m = l.find(x => x.id === mid); if (m) return m; }
  return null;
}
const heure = ko => ko.slice(11, 16);
const commence = m => new Date(m.ko) <= new Date();
const coteSaisie = (mid, code) => cotes[mid + '|' + code];
function valeur(m, code) {
  const c = coteSaisie(m.id, code), f = m.marches[code];
  if (!c || !f) return null;
  const suspecte = c > 1.6 / f.p;
  return { cote: c, ev: c * f.p - 1, ok: c >= f.m && !suspecte, suspecte };
}
function issue(code, h, a) {
  const t = h + a;
  return ({ '1': h > a, 'X': h === a, '2': h < a, '1X': h >= a, 'X2': h <= a, '12': h !== a, 'O15': t >= 2, 'U15': t < 2,
    'O25': t >= 3, 'U25': t < 3, 'O35': t >= 4, 'U35': t < 4, 'BTTS': h > 0 && a > 0, 'NBTTS': !(h > 0 && a > 0) })[code];
}
function parseCote(v) { const x = parseFloat(String(v).replace(',', '.')); return x > 1 && x < 100 ? Math.round(x * 100) / 100 : null; }

/* ---------------------------------------------------------------- onglet Matchs */
function libJour(d) {
  const auj = new Date().toISOString().slice(0, 10);
  const dem = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  const j = new Date(d + 'T12:00:00Z').toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
  return d === auj ? `Aujourd'hui (${j})` : d === dem ? `Demain (${j})` : j;
}

function rendreJours() {
  const jours = Object.keys(D.jours).sort();
  if (!jourChoisi || !jours.includes(jourChoisi)) {
    const auj = new Date().toISOString().slice(0, 10);
    jourChoisi = jours.find(j => j >= auj && D.jours[j].some(m => !commence(m))) || jours[0];
  }
  $('#choix-jour').innerHTML = jours.map(j => `<button data-j="${j}" class="${j === jourChoisi ? 'actif' : ''}">${libJour(j)} · ${D.jours[j].length}</button>`).join('');
}

function rendreValeursTrouvees() {
  const lignes = [];
  for (const m of tousLesMatchs()) {
    if (commence(m)) continue;
    for (const code of Object.keys(m.marches)) {
      const v = valeur(m, code);
      if (v && v.ok) lignes.push({ m, code, v });
    }
  }
  lignes.sort((a, b) => b.v.ev - a.v.ev);
  $('#valeurs-trouvees').innerHTML = lignes.length ? `<div class="carte"><b>✅ Paris de valeur trouvés : ${lignes.length}</b>${lignes.map(({ m, code, v }) =>
    `<div class="ligne-valeur"><span>${heure(m.ko)} ${esc(m.dom)} – ${esc(m.ext)}<br><small>${esc(LIBELLES[code])} @ ${nf(v.cote)} · valeur ${sgn(v.ev)}</small></span>
     <button class="btn-plus ${dansTicket(m.id, code) ? 'dans' : ''}" data-ajout="${esc(m.id)}|${code}">${dansTicket(m.id, code) ? '✓' : '+'}</button></div>`).join('')}</div>` : '';
}

let enRendu = false;
function rendreMatchs() {
  enRendu = true;
  try { rendreMatchs2(); } finally { enRendu = false; }
}
function rendreMatchs2() {
  rendreJours();
  rendreValeursTrouvees();
  let liste = (D.jours[jourChoisi] || []).slice();
  if (filtre === 'top') liste = liste.filter(m => m.top);
  if (filtre === 'saisis') liste = liste.filter(m => Object.keys(m.marches).some(c => coteSaisie(m.id, c)));
  if (recherche) {
    const q = recherche.toLowerCase();
    liste = liste.filter(m => `${m.dom} ${m.ext} ${m.ligue}`.toLowerCase().includes(q));
  }
  liste.sort((a, b) => (commence(a) - commence(b)) || a.ko.localeCompare(b.ko) || (b.top - a.top));
  $('#liste-matchs').innerHTML = liste.length ? liste.map(carteMatch).join('') :
    '<p class="vide">Aucun match pour ce filtre. Les cotes du lendemain arrivent au fil de la journée.</p>';
}

function carteMatch(m) {
  const nbOk = Object.keys(m.marches).filter(c => valeur(m, c)?.ok).length;
  const src = m.src === 'FD' ? 'Moyenne' : 'DK';
  const ouvert = ouverts.has(m.id);
  let corps = '';
  if (ouvert) {
    const codes = D.marches.map(x => x[0]).filter(c => m.marches[c]);
    const visibles = toutVoir.has(m.id) ? codes : codes.filter(c => (1 / m.marches[c].p) <= 4.5 || coteSaisie(m.id, c));
    corps = `<table class="marches"><tr><th>Marché</th><th>Proba</th><th>Juste</th><th>Mini</th><th>1xBet</th><th>Valeur</th></tr>
      ${visibles.map(c => ligneMarche(m, c)).join('')}</table>
      ${visibles.length < codes.length ? `<button class="voir-plus" data-tout="${esc(m.id)}">Voir les ${codes.length - visibles.length} autres marchés</button>` : ''}
      <div class="info-match">Source : ${m.src === 'FD' ? 'moyenne d’une dizaine de bookmakers' : 'DraftKings'}${m.lh != null ? ` · buts attendus ${nf(m.lh, 1)} – ${nf(m.la, 1)}` : ''} · mis à jour ${heure(m.maj)} GMT${commence(m) ? ' · <b>match commencé</b>' : ''}</div>`;
  }
  return `<div class="match ${commence(m) ? 'commence' : ''}" id="m-${esc(m.id)}">
    <div class="tete" data-ouvrir="${esc(m.id)}">
      <div class="heure">${heure(m.ko)}</div>
      <div><div class="equipes">${esc(m.dom)} – ${esc(m.ext)}</div><div class="ligue">${esc(m.ligue)}</div></div>
      <div>${nbOk ? `<span class="badge ok">✅ ${nbOk}</span>` : m.top ? '<span class="badge top">★</span>' : `<span class="badge">${src}</span>`}</div>
    </div>${corps}</div>`;
}

function ligneMarche(m, code) {
  const f = m.marches[code], v = valeur(m, code), c = coteSaisie(m.id, code);
  const mouv = m.p0 && m.p0[code] != null ? f.p - m.p0[code] : 0;
  const fl = Math.abs(mouv) >= 0.015 ? (mouv > 0 ? ' ↑' : ' ↓') : '';
  return `<tr class="${v ? (v.ok ? 'valeur' : 'pas-valeur') : ''}">
    <td>${esc(LIBELLES[code])}</td>
    <td class="num">${pct(f.p)}${fl}</td>
    <td class="num">${nf(1 / f.p)}</td>
    <td class="num mini">${nf(f.m)}${f.ail ? `<span class="ail">max ailleurs ${nf(f.ail)}</span>` : ''}</td>
    <td><input class="cote" inputmode="decimal" placeholder="cote" value="${c ? nf(c) : ''}" data-cote="${esc(m.id)}|${code}" ${commence(m) ? 'disabled' : ''}></td>
    <td class="act">${v ? `<span class="verdict ${v.ok ? 'ok' : 'ko'}">${v.suspecte ? '⚠ vérifie la cote' : (v.ok ? '✅ ' : '❌ ') + sgn(v.ev)}</span>` : ''}
      ${v && !commence(m) && !v.suspecte ? `<button class="btn-plus ${dansTicket(m.id, code) ? 'dans' : ''}" data-ajout="${esc(m.id)}|${code}">${dansTicket(m.id, code) ? '✓' : '+'}</button>` : ''}</td>
  </tr>`;
}

/* ---------------------------------------------------------------- ticket */
const dansTicket = (mid, code) => ticket.some(j => j.mid === mid && j.code === code);
function basculerTicket(mid, code) {
  if (dansTicket(mid, code)) ticket = ticket.filter(j => !(j.mid === mid && j.code === code));
  else {
    ticket = ticket.filter(j => j.mid !== mid);  // une seule jambe par match
    ticket.push({ mid, code });
  }
  ecrire(CLE.ticket, ticket);
  majCompteur();
}
function majCompteur() { $('#nb-ticket').textContent = ticket.length || ''; }

function jambesDetail(liste) {
  return liste.map(j => { const m = trouverMatch(j.mid); return m && m.marches[j.code] ? { ...j, m, f: m.marches[j.code], v: valeur(m, j.code) } : null; }).filter(Boolean);
}
function resume(jambes) {
  const p = jambes.reduce((a, j) => a * j.f.p, 1);
  const mini = jambes.reduce((a, j) => a * j.f.m, 1);
  const complet = jambes.every(j => j.v);
  const cote = complet ? jambes.reduce((a, j) => a * j.v.cote, 1) : null;
  return { p, mini, cote, ev: cote ? cote * p - 1 : null, ok: complet && jambes.every(j => j.v.ok) && cote >= mini };
}

function blocJambes(jambes, retirer) {
  return jambes.map(j => `<div class="jambe"><div>${esc(j.m.dom)} – ${esc(j.m.ext)}<small>${heure(j.m.ko)} · ${esc(LIBELLES[j.code])} · proba ${pct(j.f.p)} · mini ${nf(j.f.m)}</small></div>
    <div style="text-align:right"><b>${j.v ? nf(j.v.cote) : '–'}</b>${j.v ? `<small class="${j.v.ok ? 'pos' : 'neg'}">${j.v.ok ? '✅' : '❌'} ${sgn(j.v.ev)}</small>` : '<small>cote à saisir</small>'}
    ${retirer ? `<button class="btn-lien" data-retirer="${esc(j.mid)}|${j.code}">retirer</button>` : ''}</div></div>`).join('');
}

function rendreTicket() {
  const jambes = jambesDetail(ticket);
  if (!jambes.length) {
    $('#ticket').innerHTML = '<p class="vide">Ticket vide. Dans « Matchs », saisis les cotes 1xBet puis appuie sur + pour ajouter une jambe.</p>';
  } else {
    const r = resume(jambes);
    const avert = jambes.length > 4 ? '<p class="erreur">Plus de 4 jambes : la marge du bookmaker se multiplie. Déconseillé.</p>' : '';
    $('#ticket').innerHTML = `<div class="carte">${blocJambes(jambes, true)}
      <div class="totaux"><span>Cote totale 1xBet</span><b>${nf(r.cote)}</b><span>Cote mini du ticket</span><b>${nf(r.mini)}</b>
      <span>Chance de passer</span><b>${pct(r.p)}</b><span>Valeur attendue</span><b class="${r.ev >= 0 ? 'pos' : 'neg'}">${r.ev == null ? '–' : sgn(r.ev)}</b></div>
      <div class="gros-verdict ${r.ok ? 'ok' : 'ko'}">${r.cote == null ? 'Saisis la cote 1xBet de chaque jambe' : r.ok ? '✅ Ticket de valeur : tu peux le jouer' : '❌ Pas de valeur : ne joue pas ce ticket'}</div>
      ${avert}
      <label class="champ">Mise (FCFA)<input id="mise" type="number" inputmode="numeric" value="${reglages.unite}"></label>
      <button class="btn-principal" id="btn-joue" ${r.cote == null ? 'disabled' : ''}>J’ai joué ce ticket</button>
      <button class="btn-secondaire" id="btn-vider">Vider le ticket</button></div>`;
  }
  rendreSuggestions();
}

function rendreSuggestions() {
  // meilleure jambe de valeur par match
  const parMatch = {};
  for (const m of tousLesMatchs()) {
    if (commence(m)) continue;
    for (const code of Object.keys(m.marches)) {
      const v = valeur(m, code);
      if (v && v.ok && v.cote <= reglages.coteMax && (!parMatch[m.id] || v.ev > parMatch[m.id].v.ev)) parMatch[m.id] = { mid: m.id, code, m, f: m.marches[code], v };
    }
  }
  const legs = Object.values(parMatch).sort((a, b) => b.v.ev - a.v.ev);
  if (!legs.length) {
    $('#suggestions').innerHTML = '<p class="vide">Aucun pari de valeur (cote ≤ ' + nf(reglages.coteMax) + ') pour l’instant. Saisis les cotes 1xBet des matchs qui t’intéressent : l’appli te dira lesquels ont de la valeur. Pas de valeur = pas de pari aujourd’hui.</p>';
    return;
  }
  const props = [];
  props.push(['Meilleur simple', legs.slice(0, 1)]);
  for (const n of [2, 3, 4]) if (legs.length >= n) props.push([`Combiné ${n} jambes`, legs.slice(0, n)]);
  const cible = []; let c = 1;
  for (const l of legs) { if (cible.length >= 4 || c >= 1.9) break; cible.push(l); c *= l.v.cote; }
  if (c >= 1.9 && cible.length >= 2) props.push(['Cible cote 2', cible]);
  $('#suggestions').innerHTML = props.map(([titre, jambes], i) => {
    const r = resume(jambes);
    return `<div class="carte"><b>${titre}</b> · cote ${nf(r.cote)} · chance ${pct(r.p)} · valeur <span class="pos">${sgn(r.ev)}</span>
      ${blocJambes(jambes, false)}<button class="btn-secondaire" data-utiliser="${i}">Mettre dans le ticket</button></div>`;
  }).join('');
  rendreSuggestions.props = props;
}

function jouerTicket() {
  const jambes = jambesDetail(ticket);
  const r = resume(jambes);
  if (r.cote == null) return;
  const mise = Math.max(0, parseFloat($('#mise').value) || reglages.unite);
  paris.unshift({
    id: Date.now().toString(36), date: new Date().toISOString(), mise, cote: Math.round(r.cote * 100) / 100, p: r.p, valeur: r.ev, mini: r.mini,
    jambes: jambes.map(j => ({ mid: j.mid, code: j.code, lib: LIBELLES[j.code], dom: j.m.dom, ext: j.m.ext, ko: j.m.ko, cote: j.v.cote, p: j.f.p, mini: j.f.m })),
    manuel: null,
  });
  ecrire(CLE.paris, paris);
  ticket = []; ecrire(CLE.ticket, ticket); majCompteur();
  afficher('paris');
}

/* ---------------------------------------------------------------- bilan */
function etatJambe(j) {
  const s = D?.resultats?.[j.mid];
  if (!s) return null;
  return issue(j.code, s[0], s[1]);
}
function etatPari(b) {
  if (b.manuel) return b.manuel;
  const e = b.jambes.map(etatJambe);
  if (e.some(x => x === false)) return 'perdu';
  if (e.every(x => x === true)) return 'gagné';
  return 'en cours';
}

function rendreParis() {
  const regles = paris.map(b => ({ b, e: etatPari(b) }));
  const finis = regles.filter(x => x.e === 'gagné' || x.e === 'perdu');
  const mise = finis.reduce((a, x) => a + x.b.mise, 0);
  const retour = finis.reduce((a, x) => a + (x.e === 'gagné' ? x.b.mise * x.b.cote : 0), 0);
  const gagnes = finis.filter(x => x.e === 'gagné').length;
  const valMoy = paris.length ? paris.reduce((a, b) => a + (b.valeur || 0), 0) / paris.length : null;
  $('#bilan').innerHTML = `<div class="stats">
    <div class="stat"><b>${paris.length}</b><span>paris (${regles.length - finis.length} en cours)</span></div>
    <div class="stat"><b>${finis.length ? pct(gagnes / finis.length) : '–'}</b><span>réussite</span></div>
    <div class="stat"><b class="${retour - mise >= 0 ? 'pos' : 'neg'}">${finis.length ? fcfa(retour - mise) : '–'}</b><span>gain net</span></div>
    <div class="stat"><b>${finis.length ? fcfa(mise) : '–'}</b><span>misé</span></div>
    <div class="stat"><b class="${retour - mise >= 0 ? 'pos' : 'neg'}">${mise ? sgn((retour - mise) / mise) : '–'}</b><span>ROI réel</span></div>
    <div class="stat"><b>${valMoy == null ? '–' : sgn(valMoy)}</b><span>valeur moyenne prise</span></div></div>
    <p class="discret">Le ROI réel ne veut rien dire avant ~100 paris. La « valeur moyenne prise » est l’indicateur le plus fiable à court terme : elle doit rester positive.</p>
    ${calibration()}`;
  $('#liste-paris').innerHTML = regles.length ? regles.map(({ b, e }) => `<div class="carte">
    <div style="display:flex;justify-content:space-between"><b>${b.jambes.length > 1 ? 'Combiné ' + b.jambes.length : 'Simple'} @ ${nf(b.cote)}</b>
      <span class="statut ${e === 'gagné' ? 'pos' : e === 'perdu' ? 'neg' : ''}">${e === 'gagné' ? '✅ gagné' : e === 'perdu' ? '❌ perdu' : e === 'annulé' ? 'annulé' : '⏳ en cours'}</span></div>
    <small class="discret">${new Date(b.date).toLocaleDateString('fr-FR')} · mise ${fcfa(b.mise)} · valeur ${sgn(b.valeur || 0)}</small>
    ${b.jambes.map(j => { const s = D?.resultats?.[j.mid]; const r = etatJambe(j);
      return `<div class="jambe"><div>${esc(j.dom)} – ${esc(j.ext)}<small>${esc(j.lib)} @ ${nf(j.cote)}${s ? ` · score ${s[0]}-${s[1]}` : ''}</small></div><div>${r === true ? '✅' : r === false ? '❌' : '⏳'}</div></div>`; }).join('')}
    <div><button class="btn-lien" data-manuel="${b.id}|gagné">Marquer gagné</button> <button class="btn-lien" data-manuel="${b.id}|perdu">Marquer perdu</button>
    <button class="btn-lien" data-manuel="${b.id}|annulé">Annulé</button> <button class="btn-lien" data-manuel="${b.id}|">Auto</button> <button class="btn-lien" data-suppr="${b.id}">Supprimer</button></div>
  </div>`).join('') : '<p class="vide">Aucun pari enregistré. Après avoir joué un ticket, appuie sur « J’ai joué ce ticket ».</p>';
}

function calibration() {
  const legs = [];
  for (const b of paris) for (const j of b.jambes) { const r = etatJambe(j); if (r != null) legs.push([j.p, r]); }
  if (legs.length < 20) return `<p class="discret">Calibration : disponible après 20 jambes terminées (${legs.length} pour l’instant).</p>`;
  const tr = [[0, .5], [.5, .65], [.65, .8], [.8, .9], [.9, 1.01]];
  return `<table class="calib"><tr><th>Proba annoncée</th><th>Jambes</th><th>Prévu</th><th>Réel</th></tr>${tr.map(([a, z]) => {
    const s = legs.filter(l => l[0] >= a && l[0] < z); if (!s.length) return '';
    return `<tr><td>${pct(a)}–${pct(Math.min(z, 1))}</td><td>${s.length}</td><td>${pct(s.reduce((x, l) => x + l[0], 0) / s.length)}</td><td>${pct(s.filter(l => l[1]).length / s.length)}</td></tr>`;
  }).join('')}</table>`;
}

/* ---------------------------------------------------------------- navigation et événements */
function afficher(o) {
  $$('.onglet').forEach(s => s.hidden = s.id !== 'onglet-' + o);
  $$('nav button').forEach(b => b.classList.toggle('actif', b.dataset.o === o));
  if (o === 'matchs') rendreMatchs();
  if (o === 'ticket') rendreTicket();
  if (o === 'paris') rendreParis();
  if (o === 'reglages') { $('#unite').value = reglages.unite; $('#cote-max').value = reglages.coteMax; }
  window.scrollTo(0, 0);
}

function majEntete() {
  const g = new Date(D.genere);
  const min = Math.round((Date.now() - g) / 60000);
  $('#maj').textContent = `Données du ${g.toLocaleDateString('fr-FR')} à ${D.genere.slice(11, 16)} GMT` + (min > 180 ? ' · anciennes, actualise' : '');
}

function brancher() {
  $$('nav button').forEach(b => b.onclick = () => afficher(b.dataset.o));
  $('#choix-jour').onclick = e => { const j = e.target.closest('[data-j]'); if (j) { jourChoisi = j.dataset.j; rendreMatchs(); } };
  $('#filtres').onclick = e => { const b = e.target.closest('[data-f]'); if (!b) return; filtre = b.dataset.f; $$('#filtres button').forEach(x => x.classList.toggle('actif', x === b)); rendreMatchs(); };
  $('#recherche').oninput = e => { recherche = e.target.value.trim(); rendreMatchs(); };
  document.addEventListener('click', e => {
    const t = e.target;
    const ouv = t.closest('[data-ouvrir]');
    if (ouv) { const id = ouv.dataset.ouvrir; ouverts.has(id) ? ouverts.delete(id) : ouverts.add(id); rendreMatchs(); return; }
    const tout = t.closest('[data-tout]');
    if (tout) { toutVoir.add(tout.dataset.tout); rendreMatchs(); return; }
    const aj = t.closest('[data-ajout]');
    if (aj) { const [mid, code] = aj.dataset.ajout.split('|'); basculerTicket(mid, code); rendreMatchs(); return; }
    const re = t.closest('[data-retirer]');
    if (re) { const [mid, code] = re.dataset.retirer.split('|'); basculerTicket(mid, code); rendreTicket(); return; }
    const ut = t.closest('[data-utiliser]');
    if (ut) { const p = rendreSuggestions.props[+ut.dataset.utiliser]; ticket = p[1].map(j => ({ mid: j.mid, code: j.code })); ecrire(CLE.ticket, ticket); majCompteur(); rendreTicket(); window.scrollTo(0, 0); return; }
    if (t.id === 'btn-joue') { jouerTicket(); return; }
    if (t.id === 'btn-vider') { ticket = []; ecrire(CLE.ticket, ticket); majCompteur(); rendreTicket(); return; }
    const ma = t.closest('[data-manuel]');
    if (ma) { const [id, v] = ma.dataset.manuel.split('|'); const b = paris.find(x => x.id === id); if (b) { b.manuel = v || null; ecrire(CLE.paris, paris); rendreParis(); } return; }
    const su = t.closest('[data-suppr]');
    if (su && confirm('Supprimer ce pari ?')) { paris = paris.filter(x => x.id !== su.dataset.suppr); ecrire(CLE.paris, paris); rendreParis(); }
  });
  document.addEventListener('change', e => {
    const inp = e.target.closest('[data-cote]');
    if (!inp || enRendu) return;
    const c = parseCote(inp.value);
    if (c) cotes[inp.dataset.cote] = c; else delete cotes[inp.dataset.cote];
    ecrire(CLE.cotes, cotes);
    setTimeout(rendreMatchs, 0);
  });
  $('#cote-max').onchange = e => { reglages.coteMax = Math.max(1.05, parseCote(e.target.value) || 3); ecrire(CLE.reglages, reglages); };
  $('#unite').onchange = e => { reglages.unite = Math.max(0, parseFloat(e.target.value) || 0); ecrire(CLE.reglages, reglages); };
  $('#btn-effacer-cotes').onclick = () => { if (confirm('Effacer toutes les cotes saisies ?')) { cotes = {}; ecrire(CLE.cotes, cotes); } };
  $('#btn-deconnexion').onclick = () => { localStorage.removeItem(CLE.mdp); location.reload(); };
  $('#btn-actualiser').onclick = async () => {
    $('#btn-actualiser').disabled = true;
    try { D = await charger(MDP); majEntete(); afficher($('nav button.actif').dataset.o); }
    catch (err) { alert(err.message); }
    $('#btn-actualiser').disabled = false;
  };
  $('#btn-export').onclick = () => {
    const blob = new Blob([JSON.stringify({ paris, cotes, reglages }, null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `mes-paris-${new Date().toISOString().slice(0, 10)}.json`; a.click();
  };
  $('#import').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    try { const d = JSON.parse(await f.text()); if (Array.isArray(d.paris)) { paris = d.paris; ecrire(CLE.paris, paris); } if (d.cotes) { cotes = d.cotes; ecrire(CLE.cotes, cotes); } rendreParis(); alert('Import réussi'); }
    catch { alert('Fichier illisible'); }
  };
}

/* ---------------------------------------------------------------- démarrage */
async function ouvrir(mdp, souvenir) {
  D = await charger(mdp);
  MDP = mdp;
  if (souvenir) localStorage.setItem(CLE.mdp, mdp);
  D.marches.forEach(([c, l]) => LIBELLES[c] = l);
  $('#connexion').hidden = true; $('#app').hidden = false;
  majEntete(); majCompteur(); brancher(); afficher('matchs');
}

$('#form-mdp').onsubmit = async e => {
  e.preventDefault();
  const err = $('#erreur-mdp'); err.hidden = true;
  const bouton = e.target.querySelector('button'); bouton.disabled = true; bouton.textContent = 'Ouverture…';
  try { await ouvrir($('#mdp').value, $('#souvenir').checked); }
  catch (x) { err.textContent = x.name === 'OperationError' ? 'Mot de passe incorrect.' : x.message; err.hidden = false; }
  bouton.disabled = false; bouton.textContent = 'Ouvrir';
};

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const m = localStorage.getItem(CLE.mdp);
  if (m) { try { await ouvrir(m, true); } catch { localStorage.removeItem(CLE.mdp); } }
})();
