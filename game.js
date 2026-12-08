'use strict';
/* SILICIUM — idle de ferme de calcul. Tout tourne en local ; la progression
   hors ligne est rejouée à la réouverture à partir de l'heure de la dernière sauvegarde. */

const SAVE_KEY = 'silicium-save-v2';
const BASE_OFFLINE_H = 4;          // heures simulées hors ligne au départ
const GEM_BONUS = 0.02;            // +2 % de revenus par cristal possédé

/* ---------- formatage ---------- */
function fmt(n) {
  if (!isFinite(n)) return '∞';
  if (n < 0) return '-' + fmt(-n);
  if (n < 10) return n.toFixed(2);
  if (n < 100) return n.toFixed(1);
  if (n < 1000) return Math.floor(n).toString();
  const u = ['K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp', 'Oc', 'No', 'Dc'];
  let i = -1;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return (n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : n.toFixed(0)) + u[i];
}
const fmtInt = n => n < 1000 ? String(Math.floor(n)) : fmt(n);
function fmtTime(s) {
  s = Math.max(0, Math.ceil(s));
  if (!isFinite(s)) return '∞';
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm' + (s % 60 ? String(s % 60).padStart(2, '0') : '');
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h' + String(m % 60).padStart(2, '0');
  return Math.floor(h / 24) + 'j' + (h % 24) + 'h';
}

/* ---------- contrats ---------- */
const CLIENTS = [
  ['Studio Lagune', 'Nantes'], ['Pixelforge', 'Lyon'], ['Hélios Labs', 'Toulouse'], ['Cortex & Fils', 'Lille'],
  ['Brume Analytics', 'Brest'], ['Nova Ciné', 'Paris'], ['Kraken Data', 'Marseille'], ['Orbite Santé', 'Grenoble'],
  ['Atlas Traduction', 'Bruxelles'], ['Quasar Jeux', 'Montréal'], ['Lynx Sécurité', 'Genève'], ['Polaris Bio', 'Bâle'],
  ['Écho Musique', 'Berlin'], ['Titan Logistique', 'Rotterdam'], ['Zénith Finance', 'Luxembourg'], ['Aurore Spatial', 'Kourou'],
  ['Omega Recherche', 'Oslo'], ['Gaïa Climat', 'Reykjavik'], ['Mirage VFX', 'Londres'], ['Singularité', 'Orbite basse'],
];
function contractInfo(i) {
  const c = CLIENTS[i % CLIENTS.length];
  const tier = Math.floor(i / CLIENTS.length);
  return {
    name: c[0] + (tier ? ' ' + ['', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][Math.min(tier, 7)] : ''),
    city: c[1],
    req: Math.round(250 * Math.pow(2.3, i)),
    pay: 0.1 * Math.pow(1.2, i),
    gems: 1 + Math.floor(i / 2),
  };
}

/* ---------- recherche ---------- */
const RES = [
  { id: 'pay', cat: 'GÉNÉRAL', name: 'Facturation', stat: 'PAIE', per: 0.08, kind: 'pct' },
  { id: 'rspeed', cat: 'GÉNÉRAL', name: 'Vitesse labo', stat: 'TEMPS', per: -0.05, kind: 'pct' },
  { id: 'offline', cat: 'GÉNÉRAL', name: 'Autonomie', stat: 'HORS LIGNE', per: 1, kind: 'h' },
  { id: 'tap', cat: 'GÉNÉRAL', name: 'Doigts agiles', stat: 'TAP', per: 0.5, kind: 'pct' },
  { id: 'fw', cat: 'GPU', name: 'Firmware', stat: 'DÉBIT', per: 0.08, kind: 'pct' },
  { id: 'boostc', cat: 'GPU', name: 'Réglage boost', stat: 'PRIX BOOST', per: -0.06, kind: 'pct' },
  { id: 'cool', cat: 'REFROID.', name: 'Boucle caloporteur', stat: 'REFROID.', per: 0.10, kind: 'pct' },
  { id: 'psueff', cat: 'REFROID.', name: 'Rendement alim', stat: 'WATTS', per: -0.05, kind: 'pct' },
  { id: 'fib', cat: 'RÉSEAU', name: 'Rafale fibre', stat: 'FIBRE', per: 0.08, kind: 'pct' },
  { id: 'vramc', cat: 'RÉSEAU', name: 'Compression VRAM', stat: 'FILE', per: 0.15, kind: 'pct' },
];
const RES_MAX = 10;
const RES_CATS = ['GÉNÉRAL', 'GPU', 'REFROID.', 'RÉSEAU'];
const resCost = lvl => Math.round(150 * Math.pow(3, lvl));
const SLOT_RULES = [{}, { gems: 15 }, { contract: 5 }, { contract: 10 }, { contract: 15 }];

/* ---------- effet boule de neige ----------
   Chaque niveau acheté, quelle que soit l'amélioration, multiplie tout le débit :
   plus la ferme est grosse, plus chaque achat rapporte. */
const SYNERGY = 1.015;
const synergyBase = () => SYNERGY + 0.001 * P('snow');
const totalLevels = () => S.gpus + S.boost + (S.nodes - 1) + (S.fans - 1) + S.fanSpeed + S.coolant + S.psu + S.fiber + S.vram;
const synergy = () => Math.pow(synergyBase(), totalLevels());

/* ---------- FONDERIE (prestige) ----------
   Recycler la ferme : tout repart de zéro, l'argent gagné pendant la manche devient des puces,
   qu'on dépense en améliorations permanentes. */
const P = id => (S.perm && S.perm[id]) || 0;
const PERM = [
  { id: 'yield', name: 'Rendement', desc: '+25 % de crédits par niveau', base: 1, g: 1.5, max: 50, val: l => '×' + (1 + 0.25 * l).toFixed(2) },
  { id: 'capital', name: 'Capital de départ', desc: 'Crédits au début de chaque manche', base: 1, g: 1.8, max: 20, val: l => l ? fmt(startCredits(l)) : '0' },
  { id: 'kit', name: 'Kit de départ', desc: '+1 GPU au début de chaque manche', base: 2, g: 2, max: 7, val: l => l + ' GPU' },
  { id: 'snow', name: 'Boule de neige+', desc: '+0,1 % par amélioration achetée', base: 3, g: 2.2, max: 10, val: l => '+' + (1.5 + 0.1 * l).toFixed(1) + ' %' },
  { id: 'juicy', name: 'Contrats juteux', desc: '+10 % de paie des clients', base: 2, g: 1.6, max: 30, val: l => '+' + (10 * l) + ' %' },
  { id: 'auto', name: 'Veille longue', desc: '+2 h de ferme hors ligne', base: 2, g: 1.9, max: 10, val: l => (BASE_OFFLINE_H + 2 * l) + ' h' },
  { id: 'lab', name: 'Labo rapide', desc: '-10 % de temps de recherche', base: 3, g: 2, max: 5, val: l => '-' + (10 * l) + ' %' },
  { id: 'tap', name: 'Doigts d’or', desc: 'Tap ×2 par niveau', base: 1, g: 1.7, max: 10, val: l => '×' + Math.pow(2, l) },
  { id: 'slot', name: 'Slot labo offert', desc: 'Slot 2 du labo ouvert d’office', base: 4, g: 1, max: 1, val: l => l ? 'OUI' : 'NON' },
];
const START_CREDITS = 10;
const startCredits = l => l ? 50 * Math.pow(4, l - 1) : 0;
const permCost = (pm, l) => Math.ceil(pm.base * Math.pow(pm.g, l));
const chipsFor = earned => Math.floor(Math.sqrt(Math.max(0, earned) / 1e5));
const nextChipAt = n => Math.pow(n + 1, 2) * 1e5;
const gemMult = () => 1 + GEM_BONUS * S.gems;

/* ---------- état ---------- */
function newState() {
  const now = Date.now();
  return {
    credits: START_CREDITS, gems: 0,
    gpus: 0, boost: 0, nodes: 1,
    fans: 1, fanSpeed: 0, coolant: 0, psu: 0, fiber: 0, vram: 0,
    contract: 0, served: 0, totalServed: 0, totalEarned: 0, dropped: 0, taps: 0,
    temp: 26, queue: 0, t: 0,
    research: {}, slots: [null, null, null, null, null], slot2: false,
    seen: {}, lastTick: now, created: now,
    runEarned: 0, runStart: now,
    chips: 0, chipsTotal: 0, prestiges: 0, perm: {}, hist: [], histLast: 0,
    notif: false, notified: {},
  };
}
/* Nouvelle manche : garde la fonderie, les stats et la courbe ; applique les bonus permanents. */
function newRun(old) {
  const n = newState();
  for (const k of ['chips', 'chipsTotal', 'prestiges', 'perm', 'hist', 'histLast', 'totalServed', 'totalEarned', 'dropped', 'taps', 'created', 'notif', 'seen'])
    n[k] = old[k];
  S = n;
  S.gpus = P('kit');
  S.credits = START_CREDITS + startCredits(P('capital'));
  S.slot2 = P('slot') > 0;
  return n;
}
let S = load();

function load() {
  try {
    const raw = localStorage.getItem(SAVE_KEY);
    if (raw) return Object.assign(newState(), JSON.parse(raw));
  } catch (e) { console.warn(e); }
  return newState();
}
function save() {
  try { localStorage.setItem(SAVE_KEY, JSON.stringify(S)); } catch (e) { /* stockage plein */ }
}

/* ---------- modèle ---------- */
const R = id => S.research[id] || 0;

function derive() {
  const clock = 1 + 0.15 * S.boost;
  const mult = synergy() * (1 + 0.08 * R('fw'));
  const perGpu = 0.6 * clock * mult;
  const rawCap = S.gpus * perGpu;
  const watts = (15 * S.nodes + S.gpus * 20 * Math.pow(clock, 1.5)) * (1 - 0.05 * R('psueff'));
  const psuCap = 60 * Math.pow(1.35, S.psu);
  const powerF = Math.min(1, psuCap / watts);
  const cooling = coolingWith({});
  const heat = watts * powerF;
  const tempTarget = 22 + 60 * heat / cooling;
  const thermalF = S.temp <= 85 ? 1 : Math.max(0.2, 1 - (S.temp - 85) / 25);
  const cap = rawCap * powerF * thermalF;
  const arrival = 1.2 * Math.pow(1.3, S.fiber) * (1 + 0.08 * R('fib'));
  const qMax = Math.round(40 * Math.pow(1.4, S.vram) * (1 + 0.15 * R('vramc')));
  const pay = contractInfo(S.contract).pay * (1 + 0.08 * R('pay')) * gemMult() * (1 + 0.25 * P('yield')) * (1 + 0.1 * P('juicy'));
  return { clock, mult, perGpu, rawCap, watts, psuCap, powerF, cooling, heat, tempTarget, thermalF, cap, arrival, qMax, pay };
}
function coolingWith(o) {
  const fs = o.fanSpeed ?? S.fanSpeed, co = o.coolant ?? S.coolant, fa = o.fans ?? S.fans;
  return fa * 80 * (1 + 0.3 * fs) * (1 + 0.35 * co) * (1 + 0.1 * R('cool'));
}

function addServed(n, pay) {
  const gain = n * pay;
  S.credits += gain; S.totalEarned += gain; S.runEarned = (S.runEarned || 0) + gain;
  S.served += n; S.totalServed += n;
  let ci = contractInfo(S.contract);
  while (S.served >= ci.req) {
    S.served -= ci.req; S.gems += ci.gems;
    events.push({ type: 'contract', name: ci.name, gems: ci.gems });
    S.contract++; ci = contractInfo(S.contract);
  }
  return gain;
}

function step(dt, now) {
  const d = derive();
  S.temp += (d.tempTarget - S.temp) * Math.min(1, dt / 6);
  const wave = 1 + 0.35 * Math.sin(S.t * 0.7) + 0.15 * Math.sin(S.t * 2.3 + 1);
  S.queue += d.arrival * wave * dt;
  const served = Math.min(S.queue, d.cap * dt);
  S.queue -= served;
  if (S.queue > d.qMax) { S.dropped += S.queue - d.qMax; S.queue = d.qMax; }
  S.t += dt;
  addServed(served, d.pay);
  if (now - (S.histLast || 0) >= 300e3) {
    S.histLast = now;
    S.hist.push([now, Math.min(d.cap, d.arrival) * d.pay * 60]);
    if (S.hist.length > 288) S.hist.splice(0, S.hist.length - 288);
  }
  if (S.queue >= d.qMax * 0.97) S.fullSince = S.fullSince || now; else S.fullSince = 0;
  finishResearch(now);
  return served;
}

/* tap : traite à la main une partie de la file */
function tapPower(d) { return Math.max(1, d.cap * 0.4) * (1 + 0.5 * R('tap')) * Math.pow(2, P('tap')); }
function manualServe() {
  const d = derive();
  if (S.gpus < 1) return 0;
  const n = Math.min(S.queue, tapPower(d));
  if (n <= 0) return 0;
  S.queue -= n; S.taps++;
  return addServed(n, d.pay);
}

function finishResearch(now) {
  S.slots.forEach((sl, i) => {
    if (sl && now >= sl.end) {
      S.research[sl.id] = (S.research[sl.id] || 0) + 1;
      events.push({ type: 'research', id: sl.id, lvl: S.research[sl.id] });
      S.slots[i] = null;
    }
  });
}

let events = [];
/* Rejoue le temps écoulé depuis le dernier tick (appli fermée, écran éteint…). */
function catchUp(now) {
  const elapsed = (now - S.lastTick) / 1000;
  if (elapsed <= 0) { S.lastTick = now; return null; }
  const capS = (offlineH()) * 3600;
  const simulated = Math.min(elapsed, capS);
  const start = now - simulated * 1000;
  const c0 = S.credits, r0 = S.totalServed, g0 = S.gems, k0 = S.contract;
  const dt = simulated > 600 ? 2 : Math.min(1, simulated);
  let t = 0;
  while (t < simulated) {
    const h = Math.min(dt, simulated - t);
    t += h;
    step(h, start + t * 1000);
  }
  finishResearch(now);
  S.lastTick = now;
  return { elapsed, simulated, credits: S.credits - c0, req: S.totalServed - r0, gems: S.gems - g0, contracts: S.contract - k0 };
}

/* ---------- améliorations ---------- */
const ICONS = {
  gpu: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="8" cy="12" r="3"/><circle cx="16" cy="12" r="3"/>',
  boost: '<path d="M4 6l6 6-6 6M12 6l6 6-6 6"/>',
  node: '<rect x="4" y="3" width="16" height="5" rx="1"/><rect x="4" y="10" width="16" height="5" rx="1"/><rect x="4" y="17" width="16" height="4" rx="1"/>',
  fan: '<circle cx="12" cy="12" r="9"/><path d="M12 12c0-5 3-6 4-5M12 12c5 0 6 3 5 4M12 12c0 5-3 6-4 5M12 12c-5 0-6-3-5-4"/>',
  fanSpeed: '<path d="M3 8h11a3 3 0 1 0-3-3M3 13h15a3 3 0 1 1-3 3M3 18h7"/>',
  coolant: '<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z"/>',
  psu: '<path d="M13 2L5 13h6l-1 9 8-11h-6z"/>',
  fiber: '<path d="M2 12c3-5 5-5 8 0s5 5 8 0 3-3 4-2"/><path d="M2 17c3-3 5-3 8 0s5 3 8 0"/>',
  vram: '<rect x="3" y="7" width="18" height="10" rx="1"/><path d="M7 7v10M11 7v10M15 7v10M5 17v3M19 17v3"/>',
};
const icon = id => `<svg class="ic" viewBox="0 0 24 24">${ICONS[id] || ''}</svg>`;

const UPG = [
  { id: 'gpu', tab: 'calc', name: 'GPU', unit: 'CARTES', desc: 'Une carte de plus dans le rack.',
    lvl: () => S.gpus, max: () => S.nodes * 8, cost: () => S.gpus ? 15 * Math.pow(1.45, S.gpus - 1) : START_CREDITS,
    cur: () => S.gpus, next: () => S.gpus + 1, f: v => v, buy: () => S.gpus++,
    lockMsg: () => 'RACK PLEIN' },
  { id: 'boost', tab: 'calc', name: 'Boost', unit: 'GHz', desc: '+15 % d’horloge. Chauffe fort.',
    lvl: () => S.boost, max: () => 200, cost: () => 25 * Math.pow(1.85, S.boost) * (1 - 0.06 * R('boostc')),
    cur: () => 1 + 0.15 * S.boost, next: () => 1 + 0.15 * (S.boost + 1), f: v => v.toFixed(2), buy: () => S.boost++ },
  { id: 'node', tab: 'calc', name: 'Nœud', unit: 'RACKS', desc: 'Un rack de 8 emplacements GPU de plus.',
    lvl: () => S.nodes, max: () => 6, cost: () => [0, 3000, 3e5, 1e8, 3e10, 1e13][S.nodes] || Infinity,
    cur: () => S.nodes, next: () => S.nodes + 1, f: v => v, buy: () => S.nodes++ },
  { id: 'fan', tab: 'cool', name: 'Ventilateur', unit: 'VENTILOS', desc: 'Un ventilo de plus dans la baie.',
    lvl: () => S.fans, max: () => 3, cost: () => [0, 120, 4000][S.fans] || Infinity,
    cur: () => coolingWith({}), next: () => coolingWith({ fans: S.fans + 1 }), f: v => fmt(v) + ' W', buy: () => S.fans++ },
  { id: 'fanSpeed', tab: 'cool', name: 'Régime', unit: 'W ÉVACUÉS', desc: '+30 % de souffle sur tous les ventilos.',
    lvl: () => S.fanSpeed, max: () => 200, cost: () => 40 * Math.pow(1.65, S.fanSpeed),
    cur: () => coolingWith({}), next: () => coolingWith({ fanSpeed: S.fanSpeed + 1 }), f: v => fmt(v), buy: () => S.fanSpeed++ },
  { id: 'coolant', tab: 'cool', name: 'Caloporteur', unit: 'W ÉVACUÉS', desc: 'Circuit liquide : +35 % de refroidissement.',
    lvl: () => S.coolant, max: () => 100, cost: () => 800 * Math.pow(2.3, S.coolant),
    cur: () => coolingWith({}), next: () => coolingWith({ coolant: S.coolant + 1 }), f: v => fmt(v), buy: () => S.coolant++ },
  { id: 'psu', tab: 'power', name: 'Alimentation', unit: 'W MAX', desc: 'Sous-alimentés, les GPU brident.',
    lvl: () => S.psu, max: () => 300, cost: () => 30 * Math.pow(1.5, S.psu),
    cur: () => 60 * Math.pow(1.35, S.psu), next: () => 60 * Math.pow(1.35, S.psu + 1), f: v => fmt(v), buy: () => S.psu++ },
  { id: 'fiber', tab: 'net', name: 'Fibre', unit: 'REQ/S', desc: 'Plus de requêtes entrantes.',
    lvl: () => S.fiber, max: () => 300, cost: () => 20 * Math.pow(1.45, S.fiber),
    cur: () => 1.2 * Math.pow(1.3, S.fiber), next: () => 1.2 * Math.pow(1.3, S.fiber + 1), f: v => fmt(v), buy: () => S.fiber++ },
  { id: 'vram', tab: 'net', name: 'VRAM', unit: 'REQ EN FILE', desc: 'File plus grande : encaisse les pics.',
    lvl: () => S.vram, max: () => 200, cost: () => 40 * Math.pow(1.7, S.vram),
    cur: () => 40 * Math.pow(1.4, S.vram), next: () => 40 * Math.pow(1.4, S.vram + 1), f: v => fmt(v), buy: () => S.vram++ },
];
const UPG_BY_ID = Object.fromEntries(UPG.map(u => [u.id, u]));

function buyUpgrade(id, ev) {
  const u = UPG_BY_ID[id];
  if (!u || u.lvl() >= u.max()) return;
  const c = u.cost();
  if (S.credits < c) return;
  S.credits -= c; u.buy();
  scene.shake = Math.max(scene.shake, 0.25);
  floatText(ev, '-' + fmt(c));
  save(); render();
}

/* ---------- goulot ---------- */
function bottleneck(d) {
  if (S.gpus < 1) return { tag: 'GPU', tab: 'calc', txt: 'Ferme vide : achète ton premier GPU.' };
  if (d.powerF < 0.999) return { tag: 'ALIM', tab: 'power', txt: 'Alim saturée : les GPU sont bridés.' };
  if (d.thermalF < 0.999) return { tag: 'SURCHAUFFE', tab: 'cool', txt: 'Au-dessus de 85° : les GPU ralentissent.' };
  if (S.temp > 75) return { tag: 'CHAUD', tab: 'cool', txt: 'Refroidis avant de pousser le boost.' };
  if (d.arrival * 1.05 > d.cap) return { tag: 'GPU', tab: 'calc', txt: 'La file déborde : plus de GPU, ou tape la ferme.' };
  if (d.arrival < d.cap * 0.75) return { tag: 'RÉSEAU', tab: 'net', txt: 'Des GPU attendent du travail : monte la fibre.' };
  return { tag: 'ÉQUILIBRE', tab: null, txt: 'Ferme équilibrée. Vise le prochain palier.', ok: true };
}

/* ---------- recherche : actions ---------- */
function slotState(i) {
  const r = SLOT_RULES[i];
  if (i === 0) return 'open';
  if (r.gems) return S.slot2 || P('slot') ? 'open' : 'buy';
  return S.contract >= r.contract ? 'open' : 'lock';
}
function resDuration(lvl) { return 90 * Math.pow(2, lvl) * (1 - 0.05 * R('rspeed')) * (1 - 0.1 * P('lab')); }
function offlineH() { return BASE_OFFLINE_H + R('offline') + 2 * P('auto'); }
function inProgress(id) { return S.slots.some(s => s && s.id === id); }
function startResearch(id, ev) {
  const r = RES.find(x => x.id === id);
  const lvl = R(id);
  if (lvl >= RES_MAX || inProgress(id)) return;
  const slot = S.slots.findIndex((s, i) => !s && slotState(i) === 'open');
  if (slot < 0) { toast('Aucun slot libre'); return; }
  const c = resCost(lvl);
  if (S.credits < c) return;
  S.credits -= c;
  S.slots[slot] = { id, end: Date.now() + resDuration(lvl) * 1000 };
  floatText(ev, '-' + fmt(c));
  toast('Labo : ' + r.name + ' niv. ' + (lvl + 1) + ' lancé');
  save(); render();
}

/* ---------- notifications ----------
   Une PWA sans serveur ne peut notifier que tant que le système la laisse tourner en arrière-plan. */
function notify(title, body, tag) {
  if (!S.notif || !document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
  const opts = { body, tag: tag || title, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' };
  if (navigator.serviceWorker && navigator.serviceWorker.ready)
    navigator.serviceWorker.ready.then(r => r.showNotification(title, opts)).catch(() => {});
  else try { new Notification(title, opts); } catch (e) {}
}
function checkAlerts(now) {
  if (S.fullSince && now - S.fullSince > 10 * 60e3 && !S.notified.full) {
    S.notified.full = 1;
    notify('La file déborde', 'Des requêtes sont perdues depuis 10 min : ajoute des GPU.', 'full');
  }
  if (!S.fullSince) S.notified.full = 0;
}
async function toggleNotif() {
  if (!('Notification' in window)) { toast('Notifications non dispo ici (sur iPhone : installe le jeu sur l’écran d’accueil)'); return; }
  if (S.notif) { S.notif = false; toast('Notifications coupées'); return; }
  const p = await Notification.requestPermission();
  S.notif = p === 'granted';
  toast(S.notif ? 'Notifications activées' : 'Notifications refusées');
  save(); showMenu();
}

/* ---------- UI ---------- */
const $ = id => document.getElementById(id);
let curView = 'server', upTab = 'calc', resTab = 'GÉNÉRAL';
function setHTML(el, html) { if (el._h !== html) { el.innerHTML = html; el._h = html; } }
const chip = '<i class="ico-chip"></i>', gem = '<i class="ico-gem"></i>';

function toast(msg, cls = '') {
  const t = document.createElement('div');
  t.className = 'toast ' + cls; t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => t.remove(), 2600);
}
function floatText(ev, txt, cls = '') {
  if (!ev) return;
  const f = document.createElement('div');
  f.className = 'float ' + cls; f.textContent = txt;
  f.style.left = (ev.clientX - 20) + 'px'; f.style.top = (ev.clientY - 20) + 'px';
  document.body.appendChild(f); setTimeout(() => f.remove(), 1000);
}
function flushEvents() {
  for (const e of events.slice(-6)) {
    if (e.type === 'contract') { toast(`Contrat livré : ${e.name} · +${e.gems} ◆`, 'gem'); scene.shake = 0.6; }
    if (e.type === 'research') {
      const msg = `Labo : ${RES.find(r => r.id === e.id).name} niv. ${e.lvl}`;
      toast(msg); notify('Recherche terminée', msg + ' — un slot est libre.');
    }
  }
  events = [];
}

let shownCredits = 0;
function renderHeader(d) {
  $('hdrContract').textContent = 'CONTRAT ' + (S.contract + 1);
  $('hdrRate').textContent = fmt(Math.min(d.cap, d.arrival) * d.pay * 60);
  shownCredits += (S.credits - shownCredits) * 0.35;
  if (Math.abs(S.credits - shownCredits) < 0.01) shownCredits = S.credits;
  $('hdrCredits').textContent = fmt(shownCredits);
  $('hdrGems').textContent = Math.floor(S.gems);
  $('hdrMult').textContent = '×' + fmt(synergy() * gemMult());
}

function renderFarmInfo(d) {
  $('stCap').textContent = fmt(d.cap);
  $('stBusy').textContent = Math.round(Math.min(1, d.arrival / Math.max(d.cap, 1e-9)) * 100) + '%';
  $('stClock').textContent = d.clock.toFixed(2);
  $('stFiber').textContent = fmt(d.arrival);
  const qp = d.qMax ? S.queue / d.qMax : 0;
  $('qFill').style.width = (qp * 100) + '%';
  $('qFill').classList.toggle('full', qp > 0.95);
  $('qVal').textContent = fmt(Math.floor(S.queue)) + '/' + fmt(d.qMax);

  const ci = contractInfo(S.contract);
  $('ctName').textContent = (S.contract + 1) + '. ' + ci.name.toUpperCase();
  $('ctProg').textContent = fmt(S.served) + ' / ' + fmt(ci.req) + ' req';
  $('ctFill').style.width = Math.min(100, S.served / ci.req * 100) + '%';

  const b = bottleneck(d);
  $('hintTag').textContent = b.tag;
  $('hintTag').className = 'tag' + (b.ok ? ' ok' : '');
  $('hintTxt').textContent = b.txt;
  $('tapHint').classList.toggle('hidden', S.taps > 30 || S.queue < 1 || S.gpus < 1);
  return b;
}

function synergyLine() {
  return `<div class="ms"><span>+${((synergyBase() - 1) * 100).toFixed(1)} % DÉBIT GLOBAL</span></div>`;
}

function upgradeCard(u, neck) {
  const lvl = u.lvl(), max = u.max(), maxed = lvl >= max, c = u.cost();
  const can = !maxed && S.credits >= c;
  const shown = ['gpu', 'node', 'fan'].includes(u.id) ? lvl : lvl + 1;
  const fresh = !maxed && can && !S.seen[u.id];
  let btn;
  if (maxed) btn = `<div class="buy max">${u.lockMsg ? u.lockMsg() : 'MAX'}</div>`;
  else btn = `<button class="buy${can ? ' can' : ''}" data-buy="${u.id}">${chip}${fmt(c)}</button>`;
  const chg = maxed ? `<i>${u.f(u.cur())}</i>` : `${u.f(u.cur())}<small>→</small><i>${u.f(u.next())}</i>`;
  return `<div class="card rowc${neck ? ' neck' : ''}${can ? ' afford' : ''}">${fresh ? '<span class="flag new">NOUVEAU</span>' : neck ? '<span class="flag">GOULOT</span>' : ''}
    ${icon(u.id)}<div class="ci"><div class="ct1"><h3>${u.name.toUpperCase()}</h3><span class="lv">NIV. ${shown}${max < 30 ? '/' + max : ''}</span></div>
    <div class="chg">${chg}<span class="unit">${u.unit}</span></div><div class="desc">${u.desc}</div></div>${btn}</div>`;
}

function renderUpgrades(b) {
  $('upTabs').querySelectorAll('button').forEach(t => {
    t.classList.toggle('on', t.dataset.up === upTab);
    const any = UPG.some(u => u.tab === t.dataset.up && u.lvl() < u.max() && S.credits >= u.cost());
    t.classList.toggle('dotted', any);
  });
  const list = UPG.filter(u => u.tab === upTab);
  const neckId = { calc: 'gpu', cool: S.fans < 3 ? 'fan' : 'fanSpeed', power: 'psu', net: 'fiber' }[b.tab];
  setHTML($('upCards'), list.map(u => upgradeCard(u, b.tab === upTab && u.id === neckId)).join('') +
    `<div class="synline">Chaque niveau acheté : +${((synergyBase() - 1) * 100).toFixed(1)} % de débit global</div>`);
}

function renderContracts() {
  const d = derive();
  const rate = Math.max(1e-9, Math.min(d.cap, d.arrival));
  const from = Math.max(0, S.contract - 1), to = from + 6;
  let h = '';
  for (let i = from; i <= to; i++) {
    const c = contractInfo(i);
    const st = i < S.contract ? 'done' : i === S.contract ? 'cur' : i <= S.contract + 1 ? '' : 'lock';
    h += `<div class="ct ${st}"><div class="row"><span class="nm">${i + 1}. ${c.name.toUpperCase()} <span class="city">${c.city.toUpperCase()}</span></span><span class="rw">+${c.gems} ◆</span></div>
      <div class="meta">${fmt(c.req)} requêtes · ${fmt(c.pay)} crédit/req${i < S.contract ? ' · LIVRÉ' : ''}</div>
      ${i === S.contract ? `<div class="pbar"><div class="fill" style="width:${Math.min(100, S.served / c.req * 100)}%"></div></div>
      <div class="meta">${fmt(S.served)} / ${fmt(c.req)} · reste ~${fmtTime((c.req - S.served) / rate)} au rythme actuel</div>` : ''}</div>`;
  }
  setHTML($('ctList'), h);
}

function renderResearch() {
  const now = Date.now();
  let sh = '';
  S.slots.forEach((sl, i) => {
    const st = slotState(i), r = SLOT_RULES[i];
    if (sl) {
      const def = RES.find(x => x.id === sl.id);
      const total = resDuration(R(sl.id)) * 1000;
      const p = Math.min(1, 1 - (sl.end - now) / total);
      sh += `<div class="slot run"><span class="sn">SLOT ${i + 1}</span><div class="sb"><b>${def.name.toUpperCase()}</b> → niv. ${R(sl.id) + 1}
        <div class="pbar"><div class="fill" style="width:${(p * 100).toFixed(1)}%"></div></div>
        <div class="mini"><span>EN COURS</span><span>${fmtTime((sl.end - now) / 1000)}</span></div></div></div>`;
    } else if (st === 'open') {
      sh += `<div class="slot empty"><span class="sn">SLOT ${i + 1}</span><div class="sb"><b style="color:var(--cy)">LIBRE</b> · choisis une recherche en bas</div></div>`;
    } else if (st === 'buy') {
      sh += `<div class="slot"><span class="sn">SLOT ${i + 1}</span><div class="sb">DÉBLOQUER<div class="mini"><span>coûte ${r.gems} ◆ (−${Math.round(r.gems * GEM_BONUS * 100)} % de bonus cristaux)</span></div></div><button class="buy gem${S.gems >= r.gems ? ' can' : ''}" data-slot="${i}">${gem}${r.gems}</button></div>`;
    } else {
      sh += `<div class="slot lock"><span class="sn">SLOT ${i + 1}</span><div class="sb">BLOQUÉ</div><span>CONTRAT ${r.contract + 1}</span></div>`;
    }
  });
  setHTML($('slots'), sh);

  setHTML($('resTabs'), RES_CATS.map(c => `<button data-rtab="${c}" class="${c === resTab ? 'on' : ''}">${c}</button>`).join(''));
  const freeSlot = S.slots.some((s, i) => !s && slotState(i) === 'open');
  setHTML($('resCards'), RES.filter(r => r.cat === resTab).map(r => {
    const lvl = R(r.id), maxed = lvl >= RES_MAX, run = inProgress(r.id), c = resCost(lvl);
    const val = l => r.kind === 'h' ? (l ? '+' : '') + (r.per * l) + 'h' : (l ? (r.per > 0 ? '+' : '') : '') + Math.round(r.per * l * 100) + '%';
    const can = !maxed && !run && freeSlot && S.credits >= c;
    const btn = maxed ? '<div class="buy max">MAX</div>' : run ? '<div class="buy">EN COURS…</div>'
      : `<button class="buy${can ? ' can' : ''}" data-res="${r.id}">${chip}${fmt(c)}</button>`;
    return `<div class="card rowc${can ? ' afford' : ''}"><div class="ci"><div class="ct1"><h3>${r.name.toUpperCase()}</h3><span class="lv">NIV. ${lvl}/${RES_MAX} · ⏱ ${fmtTime(resDuration(lvl))}</span></div>
      <div class="chg">${val(lvl)}${maxed ? '' : '<small>→</small><i>' + val(lvl + 1) + '</i>'}<span class="unit">${r.stat}</span></div></div>${btn}</div>`;
  }).join(''));
}

function renderForge() {
  const gain = chipsFor(S.runEarned || 0);
  const nxt = nextChipAt(gain);
  const p = Math.min(1, (S.runEarned || 0) / nxt);
  let h = `<div class="forgehead">
    <div class="chips"><span>PUCES</span><b>${fmtInt(S.chips || 0)}</b></div>
    <div class="fsub">Manche ${(S.prestiges || 0) + 1} · gagné ${fmt(S.runEarned || 0)} · ${fmtTime((Date.now() - (S.runStart || Date.now())) / 1000)}</div>
    <div class="recycle"><div><b>Recycler maintenant : +${fmtInt(gain)} puces</b>
      <div class="pbar"><div class="fill" style="width:${(p * 100).toFixed(1)}%"></div></div>
      <div class="mini">Prochaine puce à ${fmt(nxt)} crédits gagnés</div></div>
      <button class="buy gem${gain > 0 ? ' can' : ''}" data-act="prestige">RECYCLER</button></div>
    <p class="note">Remet ferme, contrats, labo et cristaux à zéro. Tu gardes les puces et ces améliorations.</p></div>
    <div class="cards rows">`;
  for (const pm of PERM) {
    const l = P(pm.id), maxed = l >= pm.max, c = permCost(pm, l), can = !maxed && S.chips >= c;
    h += `<div class="card rowc${can ? ' afford' : ''}"><div class="ci"><div class="ct1"><h3>${pm.name.toUpperCase()}</h3><span class="lv">${l}${pm.max < 99 ? '/' + pm.max : ''}</span></div>
      <div class="chg">${pm.val(l)}${maxed ? '' : '<small>→</small><i>' + pm.val(l + 1) + '</i>'}<span class="unit">${pm.desc}</span></div></div>
      ${maxed ? '<div class="buy max">MAX</div>' : `<button class="buy chipbtn${can ? ' can' : ''}" data-perm="${pm.id}">◇ ${fmtInt(c)}</button>`}</div>`;
  }
  setHTML($('forge'), h + '</div>');
}
function doPrestige() {
  const gain = chipsFor(S.runEarned || 0);
  if (gain <= 0) { toast('Pas encore assez gagné pour une puce'); return; }
  if (!confirm(`Recycler la ferme pour ${gain} puces ? Tout repart de zéro sauf la fonderie.`)) return;
  const old = S;
  old.chips = (old.chips || 0) + gain; old.chipsTotal = (old.chipsTotal || 0) + gain; old.prestiges = (old.prestiges || 0) + 1;
  newRun(old); shownCredits = S.credits; save();
  toast(`+${gain} puces · manche ${S.prestiges + 1}`, 'gem'); scene.shake = 1;
}
function buyPerm(id) {
  const pm = PERM.find(x => x.id === id), l = P(id);
  if (l >= pm.max) return;
  const c = permCost(pm, l);
  if (S.chips < c) return;
  S.chips -= c; S.perm[id] = l + 1;
  if (id === 'slot') S.slot2 = true;
  save();
}

function renderDots() {
  $('dotForge').classList.toggle('hidden', !(chipsFor(S.runEarned || 0) >= Math.max(1, (S.chipsTotal || 0) * 0.5) || PERM.some(pm => P(pm.id) < pm.max && S.chips >= permCost(pm, P(pm.id)))));
  $('dotRes').classList.toggle('hidden', !S.slots.some((s, i) => !s && slotState(i) === 'open'));
}

function render() {
  const d = derive();
  renderHeader(d);
  renderDots();
  if (curView === 'server') { const b = renderFarmInfo(d); renderUpgrades(b); }
  else if (curView === 'contracts') renderContracts();
  else if (curView === 'research') renderResearch();
  else if (curView === 'forge') renderForge();
}

/* ================= SCÈNE ANIMÉE (canvas) ================= */
const scene = { fanA: 0, packets: [], sparks: [], spawn: 0, flash: new Float32Array(48), led: new Float32Array(48 * 3), shake: 0, w: 0, h: 0, lay: null };
const C = { bg: '#0a1020', cy: '#36f1cd', cy2: '#1aa98f', mg: '#ff4fa3', or: '#ff9a3c', rd: '#ff4d5e', line: '#22304f', dim: '#6c7a9c', vi: '#9d7bff' };

function sceneResize() {
  const cv = $('scene'), dpr = Math.min(3, window.devicePixelRatio || 1);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (w === scene.w && h === scene.h) return;
  scene.w = w; scene.h = h;
  cv.width = w * dpr; cv.height = h * dpr;
  cv.getContext('2d').setTransform(dpr, 0, 0, dpr, 0, 0);
}
function rr(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
function heatColor(t, a = 1) {
  // 30° cyan → 70° orange → 90° rouge
  const k = Math.max(0, Math.min(1, (t - 35) / 55));
  const c1 = [54, 241, 205], c2 = [255, 154, 60], c3 = [255, 77, 94];
  const m = k < 0.6 ? [c1, c2, k / 0.6] : [c2, c3, (k - 0.6) / 0.4];
  const c = m[0].map((v, i) => Math.round(v + (m[1][i] - v) * m[2]));
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

function layout() {
  const W = scene.w, H = scene.h, P = 8;
  const colL = 54, colR = 40, fiberY = H - 16;
  const ax = P + colL + 8, aw = W - ax - colR - P - 8;
  const shown = Math.min(6, S.nodes + (S.nodes < 6 ? 1 : 0));
  const gap = 6, rw = Math.min(78, (aw - gap * (shown - 1)) / shown);
  const total = rw * shown + gap * (shown - 1);
  const x0 = ax + (aw - total) / 2, top = P + 4, rh = fiberY - 14 - top;
  const racks = [];
  for (let n = 0; n < shown; n++) racks.push({ x: x0 + n * (rw + gap), y: top, w: rw, h: rh, ghost: n >= S.nodes });
  const slotH = (rh - 26) / 8;
  const gpuPos = i => {
    const r = racks[Math.floor(i / 8)], s = i % 8;
    return { x: r.x + 4, y: r.y + 22 + s * slotH, w: r.w - 8, h: slotH - 3 };
  };
  return { W, H, P, colL, colR, fiberY, racks, gpuPos };
}

function drawScene(dt) {
  const cv = $('scene');
  if (!cv || curView !== 'server') return;
  sceneResize();
  const g = cv.getContext('2d'), d = derive(), L = layout(), { W, H } = L;
  scene.lay = L;
  const load = Math.min(1, d.arrival / Math.max(d.cap, 1e-9)) * (S.queue > 0.5 ? 1 : 0.8);

  g.save();
  if (scene.shake > 0) { g.translate((Math.random() - .5) * 6 * scene.shake, (Math.random() - .5) * 6 * scene.shake); scene.shake = Math.max(0, scene.shake - dt * 2.5); }
  // fond
  g.fillStyle = C.bg; g.fillRect(-10, -10, W + 20, H + 20);
  g.strokeStyle = 'rgba(255,255,255,0.035)'; g.lineWidth = 1;
  for (let x = 0; x < W; x += 16) { g.beginPath(); g.moveTo(x + .5, 0); g.lineTo(x + .5, H); g.stroke(); }
  for (let y = 0; y < H; y += 16) { g.beginPath(); g.moveTo(0, y + .5); g.lineTo(W, y + .5); g.stroke(); }
  const glow = g.createRadialGradient(W / 2, H * 0.45, 10, W / 2, H * 0.45, W * 0.6);
  glow.addColorStop(0, heatColor(S.temp, 0.13)); glow.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = glow; g.fillRect(0, 0, W, H);

  // ---- racks
  L.racks.forEach((r, n) => {
    if (r.ghost) {
      g.setLineDash([4, 4]); g.strokeStyle = C.line; rr(g, r.x, r.y, r.w, r.h, 8); g.stroke(); g.setLineDash([]);
      g.fillStyle = C.dim; g.font = '700 10px ui-monospace,monospace'; g.textAlign = 'center';
      g.fillText('VERROUILLÉ', r.x + r.w / 2, r.y + r.h / 2 - 6);
      g.fillStyle = C.cy; g.fillText(fmt(UPG_BY_ID.node.cost()), r.x + r.w / 2, r.y + r.h / 2 + 10);
      return;
    }
    const grd = g.createLinearGradient(r.x, r.y, r.x + r.w, r.y);
    grd.addColorStop(0, '#0d1730'); grd.addColorStop(1, '#0a1222');
    g.fillStyle = grd; rr(g, r.x, r.y, r.w, r.h, 8); g.fill();
    g.strokeStyle = C.cy2; g.lineWidth = 1.2; g.stroke();
    g.fillStyle = C.dim; g.font = '700 9px ui-monospace,monospace'; g.textAlign = 'left';
    g.fillText('N' + (n + 1), r.x + 5, r.y + 11);
    // jauge VRAM (file)
    const qp = Math.min(1, S.queue / d.qMax);
    g.fillStyle = '#050812'; rr(g, r.x + 22, r.y + 5, r.w - 27, 7, 3); g.fill();
    g.fillStyle = qp > 0.95 ? C.rd : C.vi; rr(g, r.x + 22, r.y + 5, Math.max(2, (r.w - 27) * qp), 7, 3); g.fill();
  });

  // ---- GPU
  const hot = S.temp > 85 || d.powerF < 1;
  for (let i = 0; i < S.nodes * 8; i++) {
    const p = L.gpuPos(i), on = i < S.gpus;
    g.fillStyle = on ? '#0c1830' : '#060a14'; rr(g, p.x, p.y, p.w, p.h, 3); g.fill();
    if (!on) { g.strokeStyle = '#18223a'; g.lineWidth = 1; g.stroke(); continue; }
    const fl = scene.flash[i]; scene.flash[i] = Math.max(0, fl - dt * 3);
    g.strokeStyle = heatColor(S.temp, 0.7 + 0.3 * fl); g.lineWidth = 1; g.stroke();
    // lamelles de radiateur
    g.strokeStyle = heatColor(S.temp, 0.18 + 0.25 * load);
    for (let x = p.x + 4; x < p.x + p.w * 0.62; x += 3) { g.beginPath(); g.moveTo(x, p.y + 3); g.lineTo(x, p.y + p.h - 3); g.stroke(); }
    // barre d'activité
    const act = load * (0.75 + 0.25 * Math.sin(performance.now() / 180 + i * 1.7));
    g.fillStyle = heatColor(S.temp, 0.25 + 0.6 * fl); rr(g, p.x + 2, p.y + p.h - 3, (p.w - 4) * act, 2, 1); g.fill();
    // LEDs
    for (let k = 0; k < 3; k++) {
      const li = i * 3 + k;
      if (Math.random() < load * dt * 9) scene.led[li] = 1;
      scene.led[li] = Math.max(0, scene.led[li] - dt * 5);
      g.fillStyle = hot ? `rgba(255,77,94,${0.3 + 0.7 * scene.led[li]})` : `rgba(54,241,205,${0.2 + 0.8 * scene.led[li]})`;
      g.beginPath(); g.arc(p.x + p.w - 6 - k * 5, p.y + p.h / 2, 1.6, 0, 7); g.fill();
    }
    if (fl > 0) { g.fillStyle = `rgba(255,255,255,${fl * 0.18})`; rr(g, p.x, p.y, p.w, p.h, 3); g.fill(); }
  }

  // ---- colonne air (ventilos + thermomètre)
  const cx = L.P + L.colL / 2;
  g.fillStyle = '#080d1a'; rr(g, L.P, L.P, L.colL, L.fiberY - 14 - L.P, 8); g.fill(); g.strokeStyle = C.line; g.lineWidth = 1; g.stroke();
  const spin = (2 + 1.2 * S.fanSpeed) * (0.5 + Math.min(1, S.temp / 80));
  scene.fanA += dt * spin;
  const colH = L.fiberY - 14 - L.P, fs = Math.max(26, Math.min(46, (colH - 50) / 3.3)), fk = Math.min(1, fs / 46);
  for (let f = 0; f < 3; f++) {
    const fy = L.P + 8 + fs * 0.5 + f * fs, on = f < S.fans;
    g.strokeStyle = on ? C.cy2 : C.line; g.lineWidth = 2; g.setLineDash(on ? [] : [3, 3]);
    g.beginPath(); g.arc(cx, fy, 19 * fk, 0, 7); g.stroke(); g.setLineDash([]);
    g.save(); g.translate(cx, fy); g.scale(fk, fk); g.rotate(on ? scene.fanA + f : 0.4);
    for (let b = 0; b < 4; b++) {
      g.rotate(Math.PI / 2);
      g.fillStyle = on ? C.cy : '#1b2540';
      g.beginPath(); g.ellipse(0, -9, 4.5, 9, 0.5, 0, 7); g.fill();
    }
    g.fillStyle = on ? '#e9fffa' : '#1b2540'; g.beginPath(); g.arc(0, 0, 3, 0, 7); g.fill();
    g.restore();
    if (on && spin > 6) { g.strokeStyle = 'rgba(54,241,205,0.15)'; g.lineWidth = 6; g.beginPath(); g.arc(cx, fy, 13 * fk, scene.fanA * 3, scene.fanA * 3 + 2); g.stroke(); }
  }
  const ty = L.P + 8 + fs * 3 + 4, th = L.fiberY - 14 - ty - 22;
  if (th > 12) {
    g.fillStyle = '#050812'; rr(g, cx - 5, ty, 10, th, 5); g.fill();
    const tp = Math.min(1, Math.max(0.05, (S.temp - 20) / 80));
    const tg = g.createLinearGradient(0, ty + th, 0, ty);
    tg.addColorStop(0, C.cy); tg.addColorStop(0.6, C.or); tg.addColorStop(1, C.rd);
    g.fillStyle = tg; rr(g, cx - 5, ty + th * (1 - tp), 10, th * tp, 5); g.fill();
    g.strokeStyle = 'rgba(255,77,94,0.7)'; g.beginPath(); g.moveTo(cx - 9, ty + th * (1 - 65 / 80)); g.lineTo(cx + 9, ty + th * (1 - 65 / 80)); g.stroke(); // repère 85°
  }
  g.fillStyle = heatColor(S.temp); g.font = '800 12px ui-monospace,monospace'; g.textAlign = 'center';
  g.fillText(Math.round(S.temp) + '°', cx, L.fiberY - 24);

  // ---- colonne alim
  const px = W - L.P - L.colR;
  g.fillStyle = '#080d1a'; rr(g, px, L.P, L.colR, L.fiberY - 14 - L.P, 8); g.fill(); g.strokeStyle = C.line; g.stroke();
  g.fillStyle = C.dim; g.font = '700 8px ui-monospace,monospace'; g.fillText('ALIM', px + L.colR / 2, L.P + 13);
  const segs = 14, sh = (L.fiberY - 14 - L.P - 48) / segs, ratio = Math.min(1.2, d.watts / d.psuCap);
  for (let s = 0; s < segs; s++) {
    const lit = s / segs < Math.min(1, ratio);
    const sy = L.fiberY - 14 - 28 - (s + 1) * sh;
    g.fillStyle = !lit ? '#101a30' : d.powerF < 1 ? (Math.sin(performance.now() / 90) > 0 ? C.rd : '#7a2030') : s / segs > 0.8 ? C.or : C.cy;
    rr(g, px + 8, sy + 1, L.colR - 16, sh - 2, 2); g.fill();
  }
  g.fillStyle = d.powerF < 1 ? C.rd : C.txt || '#dfe7ff'; g.font = '700 10px ui-monospace,monospace';
  g.fillText(fmt(Math.min(d.watts, d.psuCap)), px + L.colR / 2, L.fiberY - 30);
  g.fillStyle = C.dim; g.font = '8px ui-monospace,monospace'; g.fillText('W', px + L.colR / 2, L.fiberY - 20);

  // ---- fibre + paquets
  const fy = L.fiberY;
  const fg = g.createLinearGradient(0, 0, W, 0);
  const ph = (performance.now() / 1000) % 1;
  fg.addColorStop(0, 'rgba(90,140,255,0.2)'); fg.addColorStop(Math.max(0, ph - .1), 'rgba(90,140,255,0.3)');
  fg.addColorStop(ph, 'rgba(140,190,255,0.95)'); fg.addColorStop(Math.min(1, ph + .1), 'rgba(90,140,255,0.3)'); fg.addColorStop(1, 'rgba(90,140,255,0.2)');
  g.strokeStyle = fg; g.lineWidth = 3; g.beginPath(); g.moveTo(0, fy); g.lineTo(W, fy); g.stroke();
  g.fillStyle = '#8fb6ff'; g.font = '700 9px ui-monospace,monospace'; g.textAlign = 'left';
  g.fillText('FIBRE ' + fmt(d.arrival) + ' req/s', 8, fy + 12);
  g.textAlign = 'right'; g.fillStyle = C.dim;
  g.fillText('boule de neige ×' + fmt(d.mult), W - 8, fy + 12);

  const qFull = S.queue >= d.qMax * 0.97;
  scene.spawn += Math.min(14, d.arrival) * dt * (S.gpus > 0 ? 1 : 0);
  while (scene.spawn >= 1) {
    scene.spawn--;
    const tgt = Math.floor(Math.random() * S.gpus);
    const drop = qFull && Math.random() < 0.5;
    scene.packets.push({ t: 0, tgt, drop, sp: 0.9 + Math.random() * 0.4 });
  }
  scene.packets = scene.packets.filter(pk => {
    pk.t += dt * pk.sp;
    const gp = L.gpuPos(Math.min(pk.tgt, S.gpus - 1));
    const tx = gp.x + gp.w / 2, ty2 = gp.y + gp.h / 2;
    let x, y, a = 1;
    if (pk.drop) {
      x = pk.t * W * 0.7; y = fy + pk.t * pk.t * 60; a = 1 - pk.t;
      if (pk.t >= 1) return false;
    } else {
      const t1 = Math.min(1, pk.t / 0.55), t2 = Math.max(0, (pk.t - 0.55) / 0.45);
      x = t1 * tx; y = fy - t2 * (fy - ty2);
      if (pk.t >= 1) { scene.flash[pk.tgt] = 1; return false; }
    }
    g.fillStyle = pk.drop ? `rgba(255,77,94,${a})` : 'rgba(140,200,255,0.95)';
    g.shadowColor = pk.drop ? C.rd : '#7fb0ff'; g.shadowBlur = 8;
    g.beginPath(); g.arc(x, y, 2.4, 0, 7); g.fill();
    g.shadowBlur = 0;
    return true;
  });

  // ---- étincelles (tap)
  scene.sparks = scene.sparks.filter(s => {
    s.life -= dt; s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 260 * dt;
    if (s.life <= 0) return false;
    g.fillStyle = `rgba(54,241,205,${s.life / s.max})`;
    g.fillRect(s.x - 1.5, s.y - 1.5, 3, 3);
    return true;
  });

  // ---- surchauffe
  if (S.temp > 85) {
    g.fillStyle = `rgba(255,60,80,${0.08 + 0.06 * Math.sin(performance.now() / 150)})`;
    g.fillRect(0, 0, W, H);
  }
  g.restore();
}

function tapScene(ev) {
  const cv = $('scene'), rect = cv.getBoundingClientRect();
  const x = ev.clientX - rect.left, y = ev.clientY - rect.top;
  const gain = manualServe();
  for (let i = 0; i < 10; i++) {
    const a = Math.random() * Math.PI * 2, v = 60 + Math.random() * 120;
    scene.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, life: 0.6, max: 0.6 });
  }
  if (gain > 0) {
    floatText(ev, '+' + fmt(gain));
    for (let i = 0; i < Math.min(S.gpus, 4); i++) scene.flash[Math.floor(Math.random() * S.gpus)] = 1;
  } else floatText(ev, 'file vide', 'dim');
  flushEvents();
  render();
}

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  if (!document.hidden) drawScene(dt);
  requestAnimationFrame(frame);
}

/* ---------- modales ---------- */
function modal(html) { $('modalBox').innerHTML = html; $('modal').classList.remove('hidden'); }
function closeModal() { $('modal').classList.add('hidden'); }

function showOffline(r) {
  modal(`<h3>PENDANT TON ABSENCE</h3>
    <p>Absent ${fmtTime(r.elapsed)}${r.simulated < r.elapsed ? ` — ferme simulée ${fmtTime(r.simulated)} (plafond, monte <b>Autonomie</b> au labo)` : ''}.</p>
    <div class="kv"><span>Crédits gagnés</span><b>+${fmt(r.credits)}</b></div>
    <div class="kv"><span>Requêtes servies</span><b>${fmt(r.req)}</b></div>
    ${r.contracts ? `<div class="kv"><span>Contrats livrés</span><b>${r.contracts} (+${r.gems} ◆)</b></div>` : ''}
    <div class="btns"><button class="pri" data-close>REPRENDRE</button></div>`);
}
function showMenu() {
  modal(`<h3>FERME</h3>
    <div class="chart"><div class="ctitle"><span>REVENUS / MIN · 24 H</span><span id="chartNow"></span></div><canvas id="chart"></canvas></div>
    <div class="btns" style="margin-top:6px"><button data-act="notif" class="${S.notif ? 'pri' : ''}">${S.notif ? '🔔 NOTIFICATIONS ACTIVES' : '🔕 ACTIVER LES NOTIFICATIONS'}</button></div>
    <p class="note">Labo terminé, file qui déborde depuis 10 min. Sur iPhone, il faut le jeu installé sur l’écran d’accueil.</p>
    <div class="kv"><span>Requêtes servies</span><b>${fmt(S.totalServed)}</b></div>
    <div class="kv"><span>Crédits gagnés</span><b>${fmt(S.totalEarned)}</b></div>
    <div class="kv"><span>Requêtes perdues (file pleine)</span><b>${fmt(S.dropped)}</b></div>
    <div class="kv"><span>Améliorations achetées</span><b>${totalLevels()}</b></div>
    <div class="kv"><span>Multiplicateur boule de neige</span><b>×${fmt(derive().mult)}</b></div>
    <div class="kv"><span>Bonus cristaux</span><b>×${fmt(gemMult())}</b></div>
    <div class="kv"><span>Manches recyclées</span><b>${S.prestiges || 0} (${fmtInt(S.chipsTotal || 0)} puces)</b></div>
    <div class="kv"><span>Hors ligne max</span><b>${offlineH()} h</b></div>
    <p style="margin-top:10px"><b>Comment ça marche</b></p>
    <ul>
      <li>La <b>fibre</b> amène des requêtes, les <b>GPU</b> les traitent, chaque requête servie paie.</li>
      <li>Au début, <b>tape la ferme</b> pour vider la file à la main.</li>
      <li><b>Boule de neige</b> : chaque amélioration achetée, quelle qu’elle soit, donne +${((synergyBase() - 1) * 100).toFixed(1)} % de débit à toute la ferme. Plus tu achètes, plus tu gagnes.</li>
      <li>Le boost chauffe et consomme : au-dessus de 85° ou alim saturée, les GPU brident.</li>
      <li>Chaque <b>cristal</b> gardé donne +2 % de revenus. Les dépenser fait baisser ce bonus.</li>
      <li>Appli fermée, la ferme continue (plafond ${offlineH()} h) et le labo aussi.</li>
    </ul>
    <div class="btns"><button data-act="export">EXPORTER</button><button data-act="import">IMPORTER</button></div>
    <div class="btns"><button class="danger" data-act="reset">TOUT EFFACER</button><button class="pri" data-close>FERMER</button></div>`);
}
function drawChart() {
  const cv = $('chart'); if (!cv) return;
  const dpr = Math.min(3, window.devicePixelRatio || 1), W = cv.clientWidth, H = cv.clientHeight;
  cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const now = Date.now(), t0 = now - 24 * 3600e3;
  const pts = (S.hist || []).filter(p => p[0] >= t0 && p[1] > 0);
  g.fillStyle = '#050812'; g.fillRect(0, 0, W, H);
  g.strokeStyle = 'rgba(255,255,255,0.06)'; g.lineWidth = 1;
  for (let h = 0; h <= 24; h += 6) { const x = (h / 24) * W; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  g.fillStyle = '#6c7a9c'; g.font = '9px ui-monospace,monospace';
  ['-24h', '-18h', '-12h', '-6h', 'now'].forEach((l, i) => { g.textAlign = i === 4 ? 'right' : 'left'; g.fillText(l, i === 4 ? W - 3 : (i / 4) * W + 3, H - 4); });
  if (pts.length < 2) { g.textAlign = 'center'; g.fillText('La courbe se remplit toutes les 5 min', W / 2, H / 2); return; }
  // échelle logarithmique : la boule de neige devient une droite
  const lo = Math.log10(Math.min(...pts.map(p => p[1]))), hi = Math.log10(Math.max(...pts.map(p => p[1])));
  const span = Math.max(0.5, hi - lo), top = 12, bot = H - 16;
  const X = t => ((t - t0) / (24 * 3600e3)) * W, Y = v => bot - ((Math.log10(v) - lo) / span) * (bot - top);
  for (let d = Math.ceil(lo); d <= hi; d++) {
    const y = Y(Math.pow(10, d));
    g.strokeStyle = 'rgba(255,255,255,0.05)'; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
    g.textAlign = 'left'; g.fillStyle = '#6c7a9c'; g.fillText(fmt(Math.pow(10, d)), 3, y - 2);
  }
  const grad = g.createLinearGradient(0, top, 0, bot);
  grad.addColorStop(0, 'rgba(54,241,205,0.35)'); grad.addColorStop(1, 'rgba(54,241,205,0)');
  g.beginPath(); g.moveTo(X(pts[0][0]), bot);
  pts.forEach(p => g.lineTo(X(p[0]), Y(p[1])));
  g.lineTo(X(pts[pts.length - 1][0]), bot); g.closePath(); g.fillStyle = grad; g.fill();
  g.beginPath(); pts.forEach((p, i) => i ? g.lineTo(X(p[0]), Y(p[1])) : g.moveTo(X(p[0]), Y(p[1])));
  g.strokeStyle = '#36f1cd'; g.lineWidth = 2; g.stroke();
  const last = pts[pts.length - 1];
  g.fillStyle = '#ff4fa3'; g.beginPath(); g.arc(X(last[0]), Y(last[1]), 3.5, 0, 7); g.fill();
  $('chartNow').textContent = fmt(last[1]) + '/min';
}
function showExport() {
  modal(`<h3>SAUVEGARDE</h3><p>Copie ce texte pour transférer ta partie.</p>
    <textarea readonly id="exp">${btoa(unescape(encodeURIComponent(JSON.stringify(S))))}</textarea>
    <div class="btns"><button class="pri" data-close>OK</button></div>`);
  setTimeout(() => $('exp').select(), 50);
}
function showImport() {
  modal(`<h3>IMPORTER</h3><p>Colle une sauvegarde exportée. Ta partie actuelle sera remplacée.</p>
    <textarea id="imp"></textarea><div class="btns"><button data-close>ANNULER</button><button class="pri" data-act="doimport">IMPORTER</button></div>`);
}

/* ---------- entrées ---------- */
document.addEventListener('click', ev => {
  const t = ev.target.closest('button,[data-close]');
  if (!t) { if (ev.target === $('modal')) closeModal(); return; }
  const ds = t.dataset;
  if (ds.view) {
    curView = ds.view;
    document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + curView));
    document.querySelectorAll('#nav button').forEach(b => b.classList.toggle('on', b.dataset.view === curView));
    document.querySelector('main').scrollTop = 0;
  } else if (ds.up) { upTab = ds.up; }
  else if (ds.buy) buyUpgrade(ds.buy, ev);
  else if (ds.res) startResearch(ds.res, ev);
  else if (ds.rtab) resTab = ds.rtab;
  else if (ds.slot) {
    const r = SLOT_RULES[+ds.slot];
    if (S.gems >= r.gems) { S.gems -= r.gems; S.slot2 = true; save(); toast('Slot 2 débloqué'); }
  }
  else if ('close' in ds) closeModal();
  else if (ds.perm) buyPerm(ds.perm);
  else if (ds.act === 'prestige') doPrestige();
  else if (ds.act === 'notif') toggleNotif();
  else if (ds.act === 'export') showExport();
  else if (ds.act === 'import') showImport();
  else if (ds.act === 'doimport') {
    try {
      const o = JSON.parse(decodeURIComponent(escape(atob($('imp').value.trim()))));
      S = Object.assign(newState(), o); S.lastTick = Date.now(); save(); closeModal(); toast('Partie importée');
    } catch (e) { toast('Sauvegarde invalide'); }
  } else if (ds.act === 'reset') {
    if (confirm('Effacer toute la partie, fonderie comprise ?')) { S = newState(); shownCredits = 0; save(); closeModal(); }
  }
  if (t.id === 'btnMenu') { showMenu(); requestAnimationFrame(drawChart); }
  render();
});
$('scene').addEventListener('pointerdown', tapScene);

/* le badge NOUVEAU s'efface quelques secondes après avoir été vu */
function markSeen() {
  UPG.filter(u => u.tab === upTab && u.lvl() < u.max() && S.credits >= u.cost()).forEach(u => S.seen[u.id] = 1);
}

/* ---------- boucle ---------- */
let lastSave = 0, lastSeenMark = 0;
function tick() {
  const now = Date.now();
  const gap = now - S.lastTick;
  const r = catchUp(now);
  if (gap > 60e3) {                       // retour après écran éteint / appli en arrière-plan
    events = events.filter(e => e.type === 'research').slice(-3);
    if (r && r.credits > 0) showOffline(r);
  }
  flushEvents();
  checkAlerts(now);
  if (now - lastSeenMark > 4000 && curView === 'server') { lastSeenMark = now; setTimeout(markSeen, 3500); }
  if (now - lastSave > 5000) { lastSave = now; save(); }
  render();
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) save(); else tick();
});
window.addEventListener('pagehide', save);

/* démarrage */
(function start() {
  localStorage.removeItem('silicium-save-v1');   // ancienne version, équilibrage différent
  const gap = Date.now() - S.lastTick;
  const r = catchUp(Date.now());
  events = events.filter(e => e.type === 'research').slice(-3);
  if (r && gap > 60e3 && r.credits > 0) showOffline(r);
  shownCredits = S.credits;
  render();
  flushEvents();
  setInterval(tick, 250);
  requestAnimationFrame(frame);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
