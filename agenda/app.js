'use strict';
/* Agenda minimale per Meta Ray-Ban Display.
   Legge agenda.json (cifrato AES-GCM) dallo stesso sito; la chiave sta nell'indirizzo
   (#k=... oppure ?k=...) e non viene mai salvata sul server. */

const AGGIORNA_MS = 5 * 60 * 1000;
const $app = document.getElementById('app');
let dati = null, errore = '', dettaglio = null, focusId = null;

function chiaveDaUrl() {
  const h = new URLSearchParams(location.hash.slice(1)).get('k');
  const q = new URLSearchParams(location.search).get('k');
  return h || q || '';
}
const b64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));

async function decifra(pacco, k) {
  const key = await crypto.subtle.importKey('raw', b64(k), 'AES-GCM', false, ['decrypt']);
  const chiaro = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64(pacco.iv) }, key, b64(pacco.ct));
  return JSON.parse(new TextDecoder().decode(chiaro));
}

async function carica() {
  const k = chiaveDaUrl();
  if (!k) { errore = 'Chiave mancante nell\'indirizzo.'; return render(); }
  let pacco = null;
  try {
    const r = await fetch('agenda.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    pacco = await r.json();
    try { localStorage.setItem('agenda.cache', JSON.stringify(pacco)); } catch {}
  } catch {
    try { pacco = JSON.parse(localStorage.getItem('agenda.cache') || 'null'); } catch {}
  }
  if (!pacco) { errore = 'Agenda non raggiungibile.'; return render(); }
  try { dati = await decifra(pacco, k); errore = ''; }
  catch { errore = 'Chiave non valida.'; }
  render();
}

// ---------- formattazione ----------
const oraStr = d => d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
const giornoKey = d => d.toLocaleDateString('sv-SE'); // AAAA-MM-GG locale
function etichettaGiorno(d) {
  const oggi = new Date(); const dom = new Date(); dom.setDate(oggi.getDate() + 1);
  if (giornoKey(d) === giornoKey(oggi)) return 'Oggi';
  if (giornoKey(d) === giornoKey(dom)) return 'Domani';
  return d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'short' });
}
function traQuanto(d) {
  const min = Math.round((d - Date.now()) / 60000);
  if (min <= 0) return 'adesso';
  if (min < 60) return `tra ${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  return h < 24 ? `tra ${h} h${m ? ' ' + m : ''}` : '';
}
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function eventi() {
  const ora = Date.now();
  return (dati?.eventi || [])
    .map((e, i) => ({ ...e, id: i, S: new Date(e.s), E: new Date(e.e) }))
    .filter(e => e.E > ora - 60 * 60 * 1000 || (e.allDay && giornoKey(e.S) === giornoKey(new Date())))
    .sort((a, b) => (a.allDay === b.allDay ? a.S - b.S : (giornoKey(a.S) === giornoKey(b.S) ? (a.allDay ? -1 : 1) : a.S - b.S)));
}

// ---------- schermate ----------
function vistaLista() {
  const lista = eventi();
  const prossimo = lista.find(e => !e.allDay && e.S > Date.now());
  const agg = dati?.gen ? 'agg. ' + oraStr(new Date(dati.gen)) : '';
  let html = `<header><h1>Agenda</h1><span class="${prossimo && traQuanto(prossimo.S) ? 'next' : 'dim'}">${prossimo && traQuanto(prossimo.S) ? esc(traQuanto(prossimo.S)) : agg}</span></header><div class="list">`;
  if (errore) html += `<span class="msg">${esc(errore)}</span>`;
  if (!lista.length && !errore) html += `<span class="dim">${dati ? 'Nessun appuntamento nei prossimi giorni.' : 'Caricamento…'}</span>`;
  let ultimo = '';
  for (const e of lista) {
    const g = giornoKey(e.S);
    if (g !== ultimo) { html += `<div class="giorno">${esc(etichettaGiorno(e.S))}</div>`; ultimo = g; }
    const passato = !e.allDay && e.E < Date.now();
    const col = /^#[0-9a-f]{6}$/i.test(e.col || '') ? e.col : (e.c === 'personale' ? '#c58bff' : '#2e6fd6');
    html += `<button class="ev ${passato ? 'passato' : ''}" style="border-left-color:${col}" data-id="${e.id}">
      <span class="ora">${e.allDay ? 'tutto il g.' : oraStr(e.S)}</span><span class="tit">${esc(e.t)}</span>
      ${e.l ? `<span class="luogo">${esc(e.l)}</span>` : ''}</button>`;
  }
  return html + '</div>';
}

function vistaDettaglio(e) {
  const quando = e.allDay ? etichettaGiorno(e.S) + ' · tutto il giorno'
    : `${etichettaGiorno(e.S)} · ${oraStr(e.S)}–${oraStr(e.E)} ${traQuanto(e.S) ? '· ' + traQuanto(e.S) : ''}`;
  return `<header><h1>${esc(e.c || 'Agenda')}</h1></header>
    <div class="det">
      <div class="tit">${esc(e.t)}</div>
      <div class="ora">${esc(quando)}</div>
      ${e.l ? `<div>${esc(e.l)}</div>` : ''}
      ${e.n ? `<div class="note">${esc(e.n)}</div>` : ''}
      <button class="back" data-back>Indietro</button>
    </div>`;
}

function render() {
  if (dettaglio != null) {
    const e = eventi().find(x => x.id === dettaglio);
    if (e) { $app.innerHTML = vistaDettaglio(e); $app.querySelector('[data-back]').focus(); return; }
    dettaglio = null;
  }
  $app.innerHTML = vistaLista();
  const target = (focusId != null && $app.querySelector(`[data-id="${focusId}"]`))
    || $app.querySelector('.ev:not(.passato)') || $app.querySelector('.ev');
  target?.focus();
}

$app.addEventListener('click', ev => {
  const b = ev.target.closest('button');
  if (!b) return;
  if (b.dataset.back != null) { history.back(); return; }
  if (b.dataset.id != null) {
    focusId = dettaglio = +b.dataset.id;
    history.pushState({ det: dettaglio }, '');
    render();
  }
});
$app.addEventListener('focusin', ev => { const id = ev.target.dataset?.id; if (id != null) focusId = +id; });
window.addEventListener('popstate', ev => { dettaglio = ev.state?.det ?? null; render(); });

history.replaceState({ det: null }, '');
render();
carica();
setInterval(carica, AGGIORNA_MS);
setInterval(() => { if (dettaglio == null) render(); }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) carica(); });
