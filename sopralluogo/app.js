'use strict';
/* Sopralluogo FV per Meta Ray-Ban Display.
   Input: frecce + Enter (Neural Band) con navigazione spaziale nativa del browser. */

// ---------- Configurazione ----------
const CFG = {
  latDefault: 43.70, lonDefault: 11.45,     // Rignano sull'Arno, se il GPS non risponde
  moduloW: 450, moduloM2: 2.0,              // modulo tipo per conteggio e superficie
  kwpMin: 1, kwpMax: 20, kwpStep: 0.5,
  maxSalvati: 20,
};

// Regola DR Solutions: accumulo massimo per taglia (moduli da 5 kWh). ZCS sempre con BDU.
function accumuloConsigliato(kwp) {
  if (kwp <= 3) return { kwh: 5, nota: 'max 5 kWh' };
  if (kwp <= 4) return { kwh: 10, nota: 'max 10 kWh' };
  if (kwp <= 6) return { kwh: 15, nota: 'fino a 15 kWh' };
  return { kwh: 15, nota: 'oltre 6 kW: valutare' };
}

// ---------- Stato ----------
const S = {
  az: 180, tilt: 25, kwp: 4,
  lat: CFG.latDefault, lon: CFG.lonDefault, gps: 'attesa',
  heading: null, headingAt: 0, sensori: 'spenti',
};
try { Object.assign(S, JSON.parse(localStorage.getItem('fv.ultimo') || '{}'), { heading: null, sensori: 'spenti', gps: 'attesa' }); } catch {}
const salvaUltimo = () => { try { localStorage.setItem('fv.ultimo', JSON.stringify({ az: S.az, tilt: S.tilt, kwp: S.kwp })); } catch {} };

// ---------- Modello di produzione ----------
// Integra l'irraggiamento sul piano dei moduli su un anno tipo (sole + nuvolosità media
// mensile toscana), lo confronta con l'orientamento ottimale e lo scala sulla resa ottimale
// tipica alla latitudine. È una stima da sopralluogo, non sostituisce PVGIS.
const RAD = Math.PI / 180;
const SERENO = [.40, .45, .50, .55, .60, .70, .78, .74, .62, .50, .38, .36]; // frazione di sole per mese
const cacheOpt = new Map();

function irraggiamentoAnnuo(lat, tilt, az) {
  const phi = lat * RAD, t = tilt * RAD, a = az * RAD;
  const n = [Math.sin(t) * Math.sin(a), Math.sin(t) * Math.cos(a), Math.cos(t)];
  let tot = 0;
  for (let d = 3; d <= 365; d += 5) {
    const dec = 23.45 * RAD * Math.sin(2 * Math.PI * (284 + d) / 365);
    const kc = SERENO[Math.min(11, Math.floor((d - 1) / 30.42))];
    for (let h = 4; h <= 20; h += 0.25) {
      const w = 15 * (h - 12) * RAD;
      const sinAlt = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(w);
      if (sinAlt <= 0.02) continue;
      const alt = Math.asin(sinAlt);
      const azSud = Math.atan2(Math.sin(w), Math.cos(w) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi));
      const A = Math.PI + azSud; // azimut da nord, orario
      const s = [Math.cos(alt) * Math.sin(A), Math.cos(alt) * Math.cos(A), sinAlt];
      const am = 1 / (sinAlt + 0.50572 * Math.pow(alt / RAD + 6.07995, -1.6364));
      const dniSereno = 1353 * Math.pow(0.7, Math.pow(am, 0.678));
      const dni = dniSereno * kc;
      const dhi = dniSereno * sinAlt * (0.10 + 0.32 * (1 - kc));
      const ghi = dni * sinAlt + dhi;
      const cosI = Math.max(0, s[0] * n[0] + s[1] * n[1] + s[2] * n[2]);
      tot += dni * cosI + dhi * (1 + Math.cos(t)) / 2 + ghi * 0.2 * (1 - Math.cos(t)) / 2;
    }
  }
  return tot;
}

function ottimo(lat) {
  const k = lat.toFixed(1);
  if (!cacheOpt.has(k)) {
    let best = 0;
    for (let tl = 20; tl <= 42; tl += 2) best = Math.max(best, irraggiamentoAnnuo(lat, tl, 180));
    cacheOpt.set(k, best);
  }
  return cacheOpt.get(k);
}

// Resa ottimale indicativa in Italia (kWh/kWp anno, perdite comprese).
const resaOttimale = lat => Math.max(1100, Math.min(1650, 1600 - (lat - 37) * 39));

function stima() {
  const f = irraggiamentoAnnuo(S.lat, S.tilt, S.az) / ottimo(S.lat);
  const resa = resaOttimale(S.lat) * f;
  return { fattore: f, resa, annua: resa * S.kwp };
}

// ---------- Sensori ----------
const PUNTI = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
const puntoCardinale = az => PUNTI[Math.round(((az % 360) + 360) % 360 / 45) % 8];
const norm = x => ((Math.round(x) % 360) + 360) % 360;

function onOrient(e) {
  let h = null;
  if (Number.isFinite(e.webkitCompassHeading)) h = e.webkitCompassHeading;
  else if (e.absolute === true && Number.isFinite(e.alpha)) h = (360 - e.alpha) % 360;
  if (h == null) return;
  S.heading = h; S.headingAt = performance.now();
  if (schermo === 'falda') aggiornaBussola();
}

async function attivaSensori() {
  try {
    const DO = window.DeviceOrientationEvent;
    if (DO && typeof DO.requestPermission === 'function') {
      const r = await DO.requestPermission();
      if (r !== 'granted') { S.sensori = 'negati'; return render(); }
    }
    if ('ondeviceorientationabsolute' in window) window.addEventListener('deviceorientationabsolute', onOrient);
    window.addEventListener('deviceorientation', onOrient);
    S.sensori = 'attivi';
  } catch { S.sensori = 'negati'; }
  render();
}

function leggiGps() {
  if (!navigator.geolocation) { S.gps = 'assente'; return; }
  navigator.geolocation.getCurrentPosition(
    p => { S.lat = p.coords.latitude; S.lon = p.coords.longitude; S.gps = 'ok'; if (schermo !== 'salvati') render(); },
    () => { S.gps = 'no'; if (schermo !== 'salvati') render(); },
    { timeout: 15000 });
}

const bussolaViva = () => S.heading != null && performance.now() - S.headingAt < 2000;

// ---------- Schermate ----------
let schermo = 'home';
const $app = document.getElementById('app');
const fmt = (n, d = 0) => n.toLocaleString('it-IT', { maximumFractionDigits: d, minimumFractionDigits: d });

function bussolaSvg(az) {
  // Freccia = verso cui guarda la falda, N in alto.
  return `<svg class="compass" viewBox="-50 -50 100 100" aria-hidden="true">
    <circle r="44" fill="none" stroke="#3d5266" stroke-width="3"/>
    <text y="-30" text-anchor="middle" fill="#9ab" font-size="13" font-weight="700">N</text>
    <text y="40" text-anchor="middle" fill="#ffd54a" font-size="13" font-weight="700">S</text>
    <g transform="rotate(${az})"><path d="M0,-38 L8,-8 L0,-14 L-8,-8 Z" fill="#ffd54a"/><line y1="-14" y2="30" stroke="#ffd54a" stroke-width="3"/></g>
  </svg>`;
}

const V = {
  home() {
    const st = stima();
    return `
      <header><h1>Sopralluogo FV</h1>
        <div class="sub">Falda ${puntoCardinale(S.az)} ${S.az}° · ${S.tilt}° · ${fmt(S.kwp, 1)} kWp · ${fmt(st.resa)} kWh/kWp</div></header>
      <div class="body menu">
        <button class="primary" data-go="falda">Misura la falda</button>
        <button data-go="impianto">Impianto e accumulo</button>
        <button data-go="salvati">Sopralluoghi salvati</button>
      </div>
      <footer class="dim">GPS: ${S.gps === 'ok' ? `${fmt(S.lat, 2)}, ${fmt(S.lon, 2)}` : S.gps === 'attesa' ? 'in attesa…' : 'Rignano (predefinito)'}</footer>`;
  },

  falda() {
    const sensore = S.sensori === 'attivi'
      ? `<button class="primary" data-act="fissa">Fissa: guardo il tetto</button>`
      : S.sensori === 'negati'
        ? `<span class="warn">Bussola non disponibile: regola a mano</span>`
        : `<button class="primary" data-act="sensori">Attiva bussola</button>`;
    return `
      <header><h1>Falda</h1><div class="sub">Mettiti di fronte al tetto e fissa: la falda guarda verso di te.</div></header>
      <div class="body">
        <div class="row">
          <span id="bussola">${bussolaSvg(S.az)}</span>
          <div><div class="big" id="azv">${puntoCardinale(S.az)} ${S.az}°</div>
               <div class="dim" id="live">${S.sensori === 'attivi' ? 'in attesa della bussola…' : ''}</div></div>
        </div>
        <div class="row">${sensore}</div>
        <div class="row"><span class="lbl">Azimut</span>
          <button class="step" data-act="az-">−</button><button class="step" data-act="az+">+</button>
          <span class="lbl">Inclin.</span>
          <button class="step" data-act="tl-">−</button><span class="mid">${S.tilt}°</span><button class="step" data-act="tl+">+</button>
        </div>
      </div>
      <footer class="actions"><button data-go="impianto">Avanti</button></footer>`;
  },

  impianto() {
    const st = stima(), acc = accumuloConsigliato(S.kwp);
    const moduli = Math.ceil(S.kwp * 1000 / CFG.moduloW);
    const pct = Math.round(st.fattore * 100);
    return `
      <header><h1>Impianto</h1><div class="sub">Falda ${puntoCardinale(S.az)} ${S.az}° · ${S.tilt}° · resa ${pct}% dell'ottimo</div></header>
      <div class="body">
        <div class="row">
          <button class="step" data-act="kw-">−</button>
          <span class="big">${fmt(S.kwp, 1)} kWp</span>
          <button class="step" data-act="kw+">+</button>
        </div>
        <dl class="kv">
          <dt>Produzione</dt><dd class="ok">${fmt(Math.round(st.annua / 10) * 10)} kWh/anno</dd>
          <dt>Resa</dt><dd>${fmt(st.resa)} kWh/kWp</dd>
          <dt>Accumulo</dt><dd>${acc.kwh} kWh <span class="dim">${acc.nota}</span></dd>
          <dt>Moduli</dt><dd>${moduli} × ${CFG.moduloW} W · ~${fmt(moduli * CFG.moduloM2)} m²</dd>
        </dl>
        <div class="dim">ZCS: ogni batteria con BDU. Stima indicativa, conferma con PVGIS.</div>
      </div>
      <footer class="actions"><button class="primary" data-act="salva">Salva sopralluogo</button></footer>`;
  },

  salvati() {
    const lista = caricaSalvati();
    const righe = lista.slice(0, 6).map(r => {
      const d = new Date(r.t);
      return `<button>${d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' })} ${d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })} · ${puntoCardinale(r.az)} ${r.tilt}° · ${fmt(r.kwp, 1)} kWp · ${fmt(r.annua)} kWh · ${r.acc} kWh acc.</button>`;
    }).join('');
    return `
      <header><h1>Sopralluoghi</h1><div class="sub">${lista.length ? `Ultimi ${Math.min(6, lista.length)} di ${lista.length}` : 'Nessuno salvato'}</div></header>
      <div class="body list">${righe || '<span class="dim">Salva dalla schermata Impianto.</span>'}</div>
      <footer class="actions">${lista.length ? '<button data-act="svuota">Svuota elenco</button>' : ''}</footer>`;
  },
};

function caricaSalvati() { try { return JSON.parse(localStorage.getItem('fv.sopralluoghi') || '[]'); } catch { return []; } }

function aggiornaBussola() {
  const live = document.getElementById('live');
  if (!live) return;
  if (bussolaViva()) {
    const azFalda = norm(S.heading + 180);
    live.textContent = `stai guardando ${puntoCardinale(S.heading)} → falda ${puntoCardinale(azFalda)} ${azFalda}°`;
  }
}

function render(focusSel) {
  $app.innerHTML = V[schermo]();
  const el = (focusSel && $app.querySelector(focusSel)) || $app.querySelector('button.primary, button');
  el?.focus();
}

function vai(s) {
  if (schermo === 'home') history.pushState({ s }, ''); else history.replaceState({ s }, '');
  schermo = s; render();
}
window.addEventListener('popstate', e => { schermo = e.state?.s || 'home'; render(); });

const AZIONI = {
  sensori: attivaSensori,
  fissa() {
    if (!bussolaViva()) { document.getElementById('live').textContent = 'nessun dato bussola: regola a mano'; return; }
    S.az = norm(S.heading + 180); salvaUltimo(); render('[data-act="fissa"]');
  },
  'az-'() { S.az = norm(S.az - 15); salvaUltimo(); render('[data-act="az-"]'); },
  'az+'() { S.az = norm(S.az + 15); salvaUltimo(); render('[data-act="az+"]'); },
  'tl-'() { S.tilt = Math.max(0, S.tilt - 5); salvaUltimo(); render('[data-act="tl-"]'); },
  'tl+'() { S.tilt = Math.min(60, S.tilt + 5); salvaUltimo(); render('[data-act="tl+"]'); },
  'kw-'() { S.kwp = Math.max(CFG.kwpMin, S.kwp - CFG.kwpStep); salvaUltimo(); render('[data-act="kw-"]'); },
  'kw+'() { S.kwp = Math.min(CFG.kwpMax, S.kwp + CFG.kwpStep); salvaUltimo(); render('[data-act="kw+"]'); },
  salva() {
    const st = stima();
    const lista = caricaSalvati();
    lista.unshift({ t: Date.now(), lat: +S.lat.toFixed(5), lon: +S.lon.toFixed(5), az: S.az, tilt: S.tilt, kwp: S.kwp, annua: Math.round(st.annua), acc: accumuloConsigliato(S.kwp).kwh });
    try { localStorage.setItem('fv.sopralluoghi', JSON.stringify(lista.slice(0, CFG.maxSalvati))); } catch {}
    vai('salvati');
  },
  svuota() { try { localStorage.removeItem('fv.sopralluoghi'); } catch {} render(); },
};

$app.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.go) vai(b.dataset.go);
  else if (b.dataset.act) AZIONI[b.dataset.act]?.();
});

setInterval(() => { if (schermo === 'falda' && S.sensori === 'attivi') aggiornaBussola(); }, 500);

history.replaceState({ s: 'home' }, '');
render();
leggiGps();
