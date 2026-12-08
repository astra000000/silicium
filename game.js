'use strict';
/* SILICIUM — idle de ferme de calcul. Tout tourne en local ; la progression
   hors ligne est rejouée à la réouverture à partir de l'heure de la dernière sauvegarde. */

const SAVE_KEY = 'silicium-save-v1';
const BASE_OFFLINE_H = 4;          // heures simulées hors ligne au départ
const FREE_X2_PER_DAY = 4;
const X2_DURATION = 15 * 60e3;

/* ---------- formatage ---------- */
function fmt(n) {
  if (!isFinite(n)) return '∞';
  if (n < 0) return '-' + fmt(-n);
  if (n < 10) return n.toFixed(2);
  if (n < 100) return n.toFixed(1);
  if (n < 1000) return Math.floor(n).toString();
  const u = ['K', 'M', 'B', 'T', 'Qa', 'Qi', 'Sx', 'Sp'];
  let i = -1;
  while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }
  return (n < 10 ? n.toFixed(2) : n < 100 ? n.toFixed(1) : n.toFixed(0)) + u[i];
}
function fmtTime(s) {
  s = Math.max(0, Math.ceil(s));
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  if (m < 60) return m + 'm' + (s % 60 ? String(s % 60).padStart(2, '0') : '');
  const h = Math.floor(m / 60);
  if (h < 24) return h + 'h' + String(m % 60).padStart(2, '0');
  return Math.floor(h / 24) + 'j' + (h % 24) + 'h';
}
const dayKey = (t = Date.now()) => new Date(t).toDateString();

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
    name: c[0] + (tier ? ' ' + ['', 'II', 'III', 'IV', 'V', 'VI'][Math.min(tier, 5)] : ''),
    city: c[1],
    req: Math.round(400 * Math.pow(1.75, i)),
    pay: 0.25 * Math.pow(1.55, i),
    gems: 2 + i,
  };
}

/* ---------- recherche ---------- */
const RES = [
  { id: 'pay', cat: 'GÉNÉRAL', name: 'Facturation', stat: 'PAIE', per: 0.05, kind: 'pct' },
  { id: 'rspeed', cat: 'GÉNÉRAL', name: 'Vitesse labo', stat: 'TEMPS', per: -0.05, kind: 'pct' },
  { id: 'offline', cat: 'GÉNÉRAL', name: 'Autonomie', stat: 'HORS LIGNE', per: 1, kind: 'h' },
  { id: 'fw', cat: 'GPU', name: 'Firmware', stat: 'DÉBIT', per: 0.05, kind: 'pct' },
  { id: 'boostc', cat: 'GPU', name: 'Réglage boost', stat: 'PRIX BOOST', per: -0.06, kind: 'pct' },
  { id: 'cool', cat: 'REFROID.', name: 'Boucle caloporteur', stat: 'REFROID.', per: 0.08, kind: 'pct' },
  { id: 'psueff', cat: 'REFROID.', name: 'Rendement alim', stat: 'WATTS', per: -0.04, kind: 'pct' },
  { id: 'fib', cat: 'RÉSEAU', name: 'Rafale fibre', stat: 'FIBRE', per: 0.06, kind: 'pct' },
  { id: 'vramc', cat: 'RÉSEAU', name: 'Compression VRAM', stat: 'FILE', per: 0.10, kind: 'pct' },
];
const RES_MAX = 10;
const RES_CATS = ['GÉNÉRAL', 'GPU', 'REFROID.', 'RÉSEAU'];
const resCost = lvl => Math.round(100 * Math.pow(2.4, lvl));
const SLOT_RULES = [
  { label: 'Libre' }, { gems: 50 }, { contract: 5 }, { contract: 10 }, { contract: 15 },
];

/* ---------- état ---------- */
function newState() {
  const now = Date.now();
  return {
    credits: 15, gems: 10,
    gpus: 2, boost: 0, nodes: 1,
    fans: 1, fanSpeed: 0, coolant: 0, psu: 0, fiber: 0, vram: 0,
    contract: 0, served: 0, totalServed: 0, totalEarned: 0, dropped: 0,
    temp: 26, queue: 0, t: 0,
    research: {}, slots: [null, null, null, null, null], slot2: false,
    x2Until: 0, x2Charges: FREE_X2_PER_DAY, x2Day: dayKey(now), dailyDay: '',
    seen: {}, lastTick: now, created: now,
  };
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

function derive(now) {
  const clock = 1 + 0.15 * S.boost;
  const perGpu = 0.6 * clock * (1 + 0.05 * R('fw'));
  const rawCap = S.gpus * perGpu;
  const watts = (15 * S.nodes + S.gpus * 20 * Math.pow(clock, 1.5)) * (1 - 0.04 * R('psueff'));
  const psuCap = 80 * Math.pow(1.35, S.psu);
  const powerF = Math.min(1, psuCap / watts);
  const cooling = S.fans * 80 * (1 + 0.25 * S.fanSpeed) * (1 + 0.3 * S.coolant) * (1 + 0.08 * R('cool'));
  const heat = watts * powerF;
  const tempTarget = 22 + 60 * heat / cooling;
  const thermalF = S.temp <= 85 ? 1 : Math.max(0.25, 1 - (S.temp - 85) / 25);
  const cap = rawCap * powerF * thermalF;
  const arrival = 1.5 * Math.pow(1.22, S.fiber) * (1 + 0.06 * R('fib'));
  const qMax = Math.round(60 * Math.pow(1.35, S.vram) * (1 + 0.1 * R('vramc')));
  const x2 = now < S.x2Until;
  const pay = contractInfo(S.contract).pay * (1 + 0.05 * R('pay')) * (x2 ? 2 : 1);
  return { clock, perGpu, rawCap, watts, psuCap, powerF, cooling, heat, tempTarget, thermalF, cap, arrival, qMax, pay, x2 };
}

function step(dt, now) {
  const d = derive(now);
  S.temp += (d.tempTarget - S.temp) * Math.min(1, dt / 6);
  const wave = 1 + 0.35 * Math.sin(S.t * 0.7) + 0.15 * Math.sin(S.t * 2.3 + 1);
  S.queue += d.arrival * wave * dt;
  const served = Math.min(S.queue, d.cap * dt);
  S.queue -= served;
  if (S.queue > d.qMax) { S.dropped += S.queue - d.qMax; S.queue = d.qMax; }
  S.t += dt;
  const gain = served * d.pay;
  S.credits += gain; S.totalEarned += gain;
  S.served += served; S.totalServed += served;
  let ci = contractInfo(S.contract);
  while (S.served >= ci.req) {
    S.served -= ci.req; S.gems += ci.gems;
    events.push({ type: 'contract', name: ci.name, gems: ci.gems });
    S.contract++; ci = contractInfo(S.contract);
  }
  finishResearch(now);
  return served;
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
  let elapsed = (now - S.lastTick) / 1000;
  if (elapsed <= 0) { S.lastTick = now; return null; }
  const capS = (BASE_OFFLINE_H + R('offline')) * 3600;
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
const UPG = [
  { id: 'gpu', tab: 'calc', name: 'GPU', unit: 'CARTES', desc: 'Une carte de plus dans le rack. +débit, +chaleur.',
    lvl: () => S.gpus, max: () => S.nodes * 8, cost: () => 12 * Math.pow(1.32, S.gpus - 2),
    cur: () => S.gpus, next: () => S.gpus + 1, f: v => v, buy: () => S.gpus++,
    lockMsg: () => 'Rack plein : ajoute un nœud' },
  { id: 'boost', tab: 'calc', name: 'Boost', unit: 'GHz', desc: '+15 % d’horloge. Chauffe et consomme plus vite.',
    lvl: () => S.boost, max: () => 15, cost: () => 10 * Math.pow(1.6, S.boost) * (1 - 0.06 * R('boostc')),
    cur: () => 1 + 0.15 * S.boost, next: () => 1 + 0.15 * (S.boost + 1), f: v => v.toFixed(2), buy: () => S.boost++ },
  { id: 'node', tab: 'calc', name: '+ Nœud', unit: 'NŒUDS', desc: 'Un rack de 8 emplacements GPU en plus.',
    lvl: () => S.nodes, max: () => 6, cost: () => [0, 900, 15e3, 250e3, 4e6, 6e7][S.nodes] || Infinity,
    cur: () => S.nodes, next: () => S.nodes + 1, f: v => v, buy: () => S.nodes++ },
  { id: 'fan', tab: 'cool', name: 'Ventilateur', unit: 'VENTILOS', desc: 'Un ventilo de plus : +80 W évacués de base.',
    lvl: () => S.fans, max: () => 3, cost: () => [0, 60, 700][S.fans] || Infinity,
    cur: () => S.fans, next: () => S.fans + 1, f: v => v, buy: () => S.fans++ },
  { id: 'fanSpeed', tab: 'cool', name: 'Régime ventilo', unit: 'W ÉVACUÉS', desc: '+25 % de souffle sur tous les ventilos.',
    lvl: () => S.fanSpeed, max: () => 20, cost: () => 25 * Math.pow(1.55, S.fanSpeed),
    cur: () => coolingWith({}), next: () => coolingWith({ fanSpeed: S.fanSpeed + 1 }), f: v => fmt(v), buy: () => S.fanSpeed++ },
  { id: 'coolant', tab: 'cool', name: 'Caloporteur', unit: 'W ÉVACUÉS', desc: 'Circuit liquide : +30 % de refroidissement.',
    lvl: () => S.coolant, max: () => 15, cost: () => 400 * Math.pow(2.1, S.coolant),
    cur: () => coolingWith({}), next: () => coolingWith({ coolant: S.coolant + 1 }), f: v => fmt(v), buy: () => S.coolant++ },
  { id: 'psu', tab: 'power', name: 'Alimentation', unit: 'W MAX', desc: 'Plus de watts dispo. Sous-alimentés, les GPU brident.',
    lvl: () => S.psu, max: () => 40, cost: () => 20 * Math.pow(1.45, S.psu),
    cur: () => 80 * Math.pow(1.35, S.psu), next: () => 80 * Math.pow(1.35, S.psu + 1), f: v => fmt(v), buy: () => S.psu++ },
  { id: 'fiber', tab: 'net', name: 'Fibre', unit: 'REQ/S', desc: 'Plus de requêtes entrantes. Inutile si les GPU saturent.',
    lvl: () => S.fiber, max: () => 60, cost: () => 15 * Math.pow(1.42, S.fiber),
    cur: () => 1.5 * Math.pow(1.22, S.fiber), next: () => 1.5 * Math.pow(1.22, S.fiber + 1), f: v => fmt(v), buy: () => S.fiber++ },
  { id: 'vram', tab: 'net', name: 'VRAM', unit: 'REQ EN FILE', desc: 'File d’attente plus grande : absorbe les pics.',
    lvl: () => S.vram, max: () => 30, cost: () => 30 * Math.pow(1.6, S.vram),
    cur: () => 60 * Math.pow(1.35, S.vram), next: () => 60 * Math.pow(1.35, S.vram + 1), f: v => fmt(v), buy: () => S.vram++ },
];
function coolingWith(o) {
  const fs = o.fanSpeed ?? S.fanSpeed, co = o.coolant ?? S.coolant;
  return S.fans * 80 * (1 + 0.25 * fs) * (1 + 0.3 * co) * (1 + 0.08 * R('cool'));
}
const UPG_BY_ID = Object.fromEntries(UPG.map(u => [u.id, u]));

function buyUpgrade(id, ev) {
  const u = UPG_BY_ID[id];
  if (!u || u.lvl() >= u.max()) return;
  const c = u.cost();
  if (S.credits < c) return;
  S.credits -= c; u.buy();
  floatText(ev, '-' + fmt(c));
  save(); render(true);
}

/* ---------- goulot ---------- */
function bottleneck(d) {
  if (d.powerF < 0.999) return { tag: 'ALIM', tab: 'power', txt: 'Alim saturée : les GPU sont bridés. Monte l’alimentation.' };
  if (d.thermalF < 0.999) return { tag: 'CHAUFFE', tab: 'cool', txt: 'Surchauffe ! Ventilos ou caloporteur.' };
  if (S.temp > 75) return { tag: 'CHAUD', tab: 'cool', txt: 'Ça chauffe, pense au refroidissement avant de booster.', warn: true };
  if (d.arrival * 1.05 > d.cap) return { tag: 'GPU', tab: 'calc', txt: 'Les requêtes s’accumulent. Ajoute des GPU ou du boost.' };
  if (d.arrival < d.cap * 0.75) return { tag: 'RÉSEAU', tab: 'net', txt: 'Des GPU attendent du travail. Monte la fibre.' };
  return { tag: 'ÉQUILIBRE', tab: null, txt: 'Ferme équilibrée. Investis où c’est le moins cher.', ok: true };
}

/* ---------- recherche : actions ---------- */
function slotState(i) {
  const r = SLOT_RULES[i];
  if (i === 0) return 'open';
  if (r.gems) return S.slot2 ? 'open' : 'buy';
  return S.contract >= r.contract ? 'open' : 'lock';
}
function resDuration(lvl) { return 120 * Math.pow(1.8, lvl) * (1 - 0.05 * R('rspeed')); }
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
  save(); render(true);
}

/* ---------- comptoir ---------- */
function refreshDaily(now) {
  const k = dayKey(now);
  if (S.x2Day !== k) { S.x2Day = k; S.x2Charges = FREE_X2_PER_DAY; }
}
function incomePerSec() {
  const d = derive(Date.now());
  return Math.min(d.cap, d.arrival) * contractInfo(S.contract).pay * (1 + 0.05 * R('pay'));
}
const SHOP = [
  { id: 'x2', big: '×2', name: 'Turbo facturation', desc: () => `Crédits ×2 pendant 15 min (cumulable). ${S.x2Charges}/${FREE_X2_PER_DAY} aujourd’hui.`,
    price: () => S.x2Charges > 0 ? 'GRATUIT' : 'DEMAIN', can: () => S.x2Charges > 0, hl: true,
    act: () => { S.x2Charges--; S.x2Until = Math.max(Date.now(), S.x2Until) + X2_DURATION; toast('Turbo ×2 activé'); } },
  { id: 'daily', big: '◆5', name: 'Prime du jour', desc: () => 'Un petit bonus de cristaux, une fois par jour.',
    price: () => S.dailyDay === dayKey() ? 'PRIS' : 'GRATUIT', can: () => S.dailyDay !== dayKey(),
    act: () => { S.dailyDay = dayKey(); S.gems += 5; toast('+5 cristaux', 'gem'); } },
  { id: 'c1', big: '1h', name: 'Avance de trésorerie', desc: () => `+${fmt(incomePerSec() * 3600)} crédits (1 h de revenus).`,
    gem: 30, act: () => { S.credits += incomePerSec() * 3600; } },
  { id: 'c2', big: '2h', name: 'Gros chèque', desc: () => `+${fmt(incomePerSec() * 7200)} crédits (2 h de revenus).`,
    gem: 55, act: () => { S.credits += incomePerSec() * 7200; } },
  { id: 'skip', big: '⏩', name: 'Saut temporel', desc: () => 'Simule 1 h de ferme d’un coup (revenus, contrats et labo).',
    gem: 40, act: () => {
      S.slots.forEach(s => { if (s) s.end -= 3600e3; });
      S.lastTick -= 3600e3; const r = catchUp(Date.now()); flushEvents();
      toast('+' + fmt(r.credits) + ' crédits');
    } },
];
function buyShop(id) {
  const o = SHOP.find(x => x.id === id);
  if (o.gem) { if (S.gems < o.gem) return; S.gems -= o.gem; }
  else if (!o.can()) return;
  o.act(); save(); render(true);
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
function floatText(ev, txt) {
  if (!ev) return;
  const f = document.createElement('div');
  f.className = 'float'; f.textContent = txt;
  f.style.left = (ev.clientX - 20) + 'px'; f.style.top = (ev.clientY - 20) + 'px';
  document.body.appendChild(f); setTimeout(() => f.remove(), 1000);
}
function flushEvents() {
  for (const e of events.slice(-6)) {
    if (e.type === 'contract') toast(`Contrat livré : ${e.name} · +${e.gems} ◆`, 'gem');
    if (e.type === 'research') toast(`Labo : ${RES.find(r => r.id === e.id).name} niv. ${e.lvl}`);
  }
  events = [];
}

function renderHeader(d) {
  $('hdrContract').textContent = 'CONTRAT ' + (S.contract + 1);
  $('hdrRate').textContent = fmt(Math.min(d.cap, d.arrival) * d.pay * 60);
  $('hdrCredits').textContent = fmt(S.credits);
  $('hdrGems').textContent = Math.floor(S.gems);
  const x2 = $('hdrX2');
  x2.classList.toggle('hidden', !d.x2);
  if (d.x2) $('hdrX2t').textContent = fmtTime((S.x2Until - Date.now()) / 1000);
}

function renderFarm(d) {
  const fans = [];
  const spin = Math.max(0.15, 1.2 / (1 + 0.25 * S.fanSpeed));
  for (let i = 0; i < 3; i++) fans.push(i < S.fans
    ? `<div class="fan"><div class="bl" style="animation-duration:${spin.toFixed(2)}s"></div></div>`
    : '<div class="fan off"><div class="bl"></div></div>');
  setHTML($('fans'), fans.join(''));
  const tp = Math.min(1, (S.temp - 20) / 80);
  $('tempFill').style.height = (tp * 100) + '%';
  $('tempFill').style.background = S.temp > 85 ? 'var(--rd)' : S.temp > 70 ? 'var(--or)' : 'var(--cy)';
  $('tempVal').textContent = Math.round(S.temp) + '°';
  const pp = Math.min(1, d.watts / d.psuCap);
  $('psuFill').style.height = (pp * 100) + '%';
  $('psuFill').style.background = d.powerF < 1 ? 'var(--rd)' : pp > 0.85 ? 'var(--or)' : 'var(--cy)';
  $('psuVal').textContent = fmt(Math.min(d.watts, d.psuCap)) + ' W';

  const hot = S.temp > 85 || d.powerF < 1;
  const racks = [];
  const qp = d.qMax ? S.queue / d.qMax : 0;
  for (let n = 0; n < S.nodes; n++) {
    let cells = '';
    for (let g = 0; g < 8; g++) {
      const on = n * 8 + g < S.gpus;
      cells += `<div class="gpu${on ? (hot ? ' on hot' : ' on') : ''}"></div>`;
    }
    racks.push(`<div class="rack"><div class="rl">N${n + 1}</div><div class="vram"><div style="width:${Math.round(qp * 100)}%"></div></div><div class="slotgrid">${cells}</div></div>`);
  }
  if (S.nodes < 6) {
    const c = UPG_BY_ID.node.cost();
    racks.push(`<button class="rack empty${S.credits >= c ? ' can' : ''}" data-buy="node">+ NŒUD<b>${fmt(c)}</b></button>`);
  }
  setHTML($('racks'), racks.join(''));

  $('stCap').textContent = fmt(d.cap);
  $('stBusy').textContent = Math.round(Math.min(1, d.arrival / Math.max(d.cap, 1e-9)) * 100) + '%';
  $('stClock').textContent = d.clock.toFixed(2);
  $('stFiber').textContent = fmt(d.arrival);
  $('qFill').style.width = (qp * 100) + '%';
  $('qVal').textContent = Math.floor(S.queue) + '/' + d.qMax;

  const ci = contractInfo(S.contract);
  $('ctName').textContent = ci.name.toUpperCase();
  $('ctProg').textContent = fmt(S.served) + ' / ' + fmt(ci.req) + ' req';
  $('ctFill').style.width = Math.min(100, S.served / ci.req * 100) + '%';

  const b = bottleneck(d);
  $('hintTag').textContent = b.tag;
  $('hintTag').className = 'tag' + (b.ok ? ' ok' : '');
  $('hintTxt').textContent = b.txt;
  return b;
}

function upgradeCard(u, neck) {
  const lvl = u.lvl(), max = u.max(), maxed = lvl >= max, c = u.cost();
  const can = !maxed && S.credits >= c;
  const fresh = !maxed && can && !S.seen[u.id];
  let btn;
  if (maxed) btn = `<div class="buy max">${u.lockMsg ? u.lockMsg() : 'MAX'}</div>`;
  else btn = `<button class="buy${can ? ' can' : ''}" data-buy="${u.id}">${chip}${fmt(c)}</button>`;
  const chg = maxed ? `<i>${u.f(u.cur())}</i>` : `${u.f(u.cur())} → <i>${u.f(u.next())}</i>`;
  return `<div class="card${neck ? ' neck' : ''}">${fresh ? '<span class="flag" style="background:var(--mg)">NOUVEAU</span>' : neck ? '<span class="flag">GOULOT</span>' : ''}
    <h3>${u.name.toUpperCase()}</h3><div class="lv"><span>NIV. ${lvl}</span><span>${max < 99 ? '/ ' + max : ''}</span></div>
    <div class="chg">${chg}</div><div class="unit">${u.unit}</div><div class="desc">${u.desc}</div>${btn}</div>`;
}

function renderUpgrades(b) {
  const tabs = $('upTabs').querySelectorAll('button');
  tabs.forEach(t => {
    t.classList.toggle('on', t.dataset.up === upTab);
    const any = UPG.some(u => u.tab === t.dataset.up && u.lvl() < u.max() && S.credits >= u.cost());
    let dot = t.querySelector('.dot');
    if (any && !dot) { dot = document.createElement('i'); dot.className = 'dot'; t.appendChild(dot); }
    if (!any && dot) dot.remove();
  });
  const list = UPG.filter(u => u.tab === upTab && !(u.id === 'node'));
  if (upTab === 'calc') list.push(UPG_BY_ID.node);
  const neckId = { calc: 'gpu', cool: S.fans < 3 ? 'fan' : 'fanSpeed', power: 'psu', net: 'fiber' }[b.tab];
  setHTML($('upCards'), list.map(u => upgradeCard(u, b.tab === upTab && u.id === neckId)).join(''));
}

function renderContracts() {
  const from = Math.max(0, S.contract - 2), to = S.contract + 6;
  let h = '';
  for (let i = from; i <= to; i++) {
    const c = contractInfo(i);
    const st = i < S.contract ? 'done' : i === S.contract ? 'cur' : i <= S.contract + 1 ? '' : 'lock';
    h += `<div class="ct ${st}"><div class="row"><span class="nm">${i + 1}. ${c.name.toUpperCase()}</span><span class="rw">+${c.gems} ◆</span></div>
      <div class="city">${c.city.toUpperCase()}</div>
      <div class="meta">${fmt(c.req)} requêtes · ${fmt(c.pay)} crédit/req${i < S.contract ? ' · LIVRÉ' : ''}</div>
      ${i === S.contract ? `<div class="pbar"><div class="fill" style="width:${Math.min(100, S.served / c.req * 100)}%"></div></div>
      <div class="meta">${fmt(S.served)} / ${fmt(c.req)} · reste ~${fmtTime((c.req - S.served) / Math.max(1e-9, Math.min(derive(Date.now()).cap, derive(Date.now()).arrival)))}</div>` : ''}</div>`;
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
      sh += `<div class="slot"><span class="sn">SLOT ${i + 1}</span><div class="sb">DÉBLOQUER</div><button class="buy gem${S.gems >= r.gems ? ' can' : ''}" data-slot="${i}">${gem}${r.gems}</button></div>`;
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
    return `<div class="card"><h3>${r.name.toUpperCase()}</h3><div class="lv"><span>NIV. ${lvl} / ${RES_MAX}</span><span>⏱ ${fmtTime(resDuration(lvl))}</span></div>
      <div class="unit">${r.stat}</div><div class="chg">${val(lvl)}${maxed ? '' : ' → <i>' + val(lvl + 1) + '</i>'}</div>${btn}</div>`;
  }).join(''));
}

function renderShop() {
  setHTML($('shop'), SHOP.map(o => {
    const can = o.gem ? S.gems >= o.gem : o.can();
    const btn = o.gem ? `<button class="buy gem${can ? ' can' : ''}" data-shop="${o.id}">${gem}${o.gem}</button>`
      : `<button class="buy${can ? ' can' : ''}" data-shop="${o.id}">${o.price()}</button>`;
    return `<div class="offer${o.hl ? ' hl' : ''}"><div class="big">${o.big}</div><div class="ot"><b>${o.name.toUpperCase()}</b><span>${o.desc()}</span></div>${btn}</div>`;
  }).join(''));
}

function renderDots() {
  $('dotRes').classList.toggle('hidden', !S.slots.some((s, i) => !s && slotState(i) === 'open'));
  $('dotShop').classList.toggle('hidden', !(S.x2Charges > 0 || S.dailyDay !== dayKey()));
  $('dotCt').classList.add('hidden');
}

function render() {
  const d = derive(Date.now());
  renderHeader(d);
  renderDots();
  if (curView === 'server') { const b = renderFarm(d); renderUpgrades(b); }
  else if (curView === 'contracts') renderContracts();
  else if (curView === 'research') renderResearch();
  else if (curView === 'shop') renderShop();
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
    <div class="kv"><span>Requêtes servies</span><b>${fmt(S.totalServed)}</b></div>
    <div class="kv"><span>Crédits gagnés</span><b>${fmt(S.totalEarned)}</b></div>
    <div class="kv"><span>Requêtes perdues (file pleine)</span><b>${fmt(S.dropped)}</b></div>
    <div class="kv"><span>Hors ligne max</span><b>${BASE_OFFLINE_H + R('offline')} h</b></div>
    <p style="margin-top:10px"><b>Comment ça marche</b></p>
    <ul>
      <li>La <b>fibre</b> amène des requêtes, les <b>GPU</b> les traitent, chaque requête servie paie.</li>
      <li>Le <b>boost</b> accélère mais chauffe et consomme : surveille l’air et l’alim.</li>
      <li>Au-dessus de 85°, ou si l’alim sature, les GPU brident.</li>
      <li>La <b>VRAM</b> agrandit la file pour encaisser les pics.</li>
      <li>Appli fermée, la ferme continue (plafond ${BASE_OFFLINE_H + R('offline')} h) et le labo aussi.</li>
    </ul>
    <div class="btns"><button data-act="export">EXPORTER</button><button data-act="import">IMPORTER</button></div>
    <div class="btns"><button class="danger" data-act="reset">TOUT EFFACER</button><button class="pri" data-close>FERMER</button></div>`);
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
  } else if (ds.up) { upTab = ds.up; markSeen(); }
  else if (ds.buy) buyUpgrade(ds.buy, ev);
  else if (ds.res) startResearch(ds.res, ev);
  else if (ds.rtab) resTab = ds.rtab;
  else if (ds.slot) { if (S.gems >= 50) { S.gems -= 50; S.slot2 = true; save(); toast('Slot 2 débloqué'); } }
  else if (ds.shop) buyShop(ds.shop);
  else if ('close' in ds) closeModal();
  else if (ds.act === 'export') showExport();
  else if (ds.act === 'import') showImport();
  else if (ds.act === 'doimport') {
    try {
      const o = JSON.parse(decodeURIComponent(escape(atob($('imp').value.trim()))));
      S = Object.assign(newState(), o); S.lastTick = Date.now(); save(); closeModal(); toast('Partie importée');
    } catch (e) { toast('Sauvegarde invalide'); }
  } else if (ds.act === 'reset') {
    if (confirm('Effacer toute la partie ?')) { S = newState(); save(); closeModal(); }
  }
  if (t.id === 'btnMenu') showMenu();
  render(true);
});
/* le badge NOUVEAU disparaît une fois l'onglet consulté */
function markSeen() {
  UPG.filter(u => u.tab === upTab && u.lvl() < u.max() && S.credits >= u.cost()).forEach(u => S.seen[u.id] = 1);
}

/* ---------- boucle ---------- */
let lastSave = 0, lastSeenMark = 0;
function tick() {
  const now = Date.now();
  refreshDaily(now);
  const gap = now - S.lastTick;
  if (gap > 60e3) {                       // retour après écran éteint / appli en arrière-plan
    const r = catchUp(now);
    events = events.filter(e => e.type === 'research').slice(-3);   // le résumé remplace les toasts de contrats
    if (r && r.credits > 0) showOffline(r);
  } else {
    catchUp(now);
  }
  flushEvents();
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
  refreshDaily(Date.now());
  const gap = Date.now() - S.lastTick;
  const r = catchUp(Date.now());
  events = events.filter(e => e.type === 'research').slice(-3);
  if (r && gap > 60e3 && r.credits > 0) showOffline(r);
  render();
  flushEvents();
  setInterval(tick, 250);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
