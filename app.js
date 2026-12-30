'use strict';
const $ = s => document.querySelector(s);
const TAGS = ['Warm-up', 'Montée', 'Peak time', 'Fin de nuit', 'Voix', 'Break long', 'Basse puissante', 'Très mélodique', 'À réécouter'];
const esc = t => String(t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const main = new Audio(), sample = new Audio();
let db, tracks = [], decisions = {}, index = 0, tab = 'home', loaded = null;

// ---- Stockage sur le téléphone ----
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open('mydj', 1);
  r.onupgradeneeded = () => ['tracks', 'audio', 'decisions'].forEach(n => r.result.createObjectStore(n));
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const tx = (names, mode, work) => new Promise((ok, no) => {
  const t = db.transaction(names, mode); const out = work(t);
  t.oncomplete = () => ok(out?.result); t.onerror = t.onabort = () => no(t.error);
});

// ---- Import d’un pack ----
async function importPack(file) {
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (new TextDecoder().decode(head.slice(0, 8)) !== 'DJPACK1\n') throw new Error('Ce fichier n’est pas un pack à trier.');
  const length = new DataView(head.buffer).getUint32(8, true);
  const header = JSON.parse(await file.slice(12, 12 + length).text());
  const start = 12 + length;
  if (header.items.some(i => start + i.offset + i.length > file.size)) throw new Error('Pack incomplet : renvoyez-le depuis le Mac.');
  // Les copies audio sont lues avant d’ouvrir la transaction, qui ne sait pas attendre.
  const audio = [];
  for (const i of header.items) {
    const bytes = await file.slice(start + i.offset, start + i.offset + i.length).arrayBuffer();
    audio.push(new Blob([bytes], {type: 'audio/mp4'}));
  }
  await tx(['tracks', 'audio'], 'readwrite', t => header.items.forEach((i, n) => {
    t.objectStore('tracks').put({...i, added: Date.now() + n}, i.id);
    t.objectStore('audio').put(audio[n], i.id);
  }));
  await navigator.storage?.persist?.();
  await reload();
  return header.items.length;
}

async function reload() {
  const all = await tx(['tracks'], 'readonly', t => t.objectStore('tracks').getAll());
  tracks = all.sort((a, b) => a.added - b.added);
  const list = await tx(['decisions'], 'readonly', t => t.objectStore('decisions').getAll());
  decisions = Object.fromEntries(list.map(d => [d.id, d]));
  render();
}

// ---- Décisions ----
const current = () => tracks[index];
const decision = id => decisions[id] ?? {id, verdict: 'later', rating: 0, tags: [], note: '', inSet: false};
async function decide(change) {
  const track = current(); if (!track) return;
  const next = {...decision(track.id), ...change, sent: false};
  decisions[track.id] = next;
  await tx(['decisions'], 'readwrite', t => t.objectStore('decisions').put(next, track.id));
  render();
}
const touched = () => Object.values(decisions).filter(d => d.verdict !== 'later' || d.rating || d.tags.length || d.note || d.inSet);
const pending = () => touched().filter(d => !d.sent);
const undecided = () => tracks.filter(t => decision(t.id).verdict === 'later');

// ---- Lecture : un seul son à la fois ----
async function load(track, autoplay) {
  if (loaded !== track.id) {
    const blob = await tx(['audio'], 'readonly', t => t.objectStore('audio').get(track.id));
    if (!blob) return say('Audio introuvable : importez le pack à nouveau.');
    URL.revokeObjectURL(main.src);
    main.src = URL.createObjectURL(blob);
    loaded = track.id;
  }
  if (autoplay) { sample.pause(); main.play().catch(() => say('Touchez Lecture pour démarrer.')); }
}
const toggle = () => { const t = current(); if (!t) return; if (main.paused || loaded !== t.id) load(t, true); else main.pause(); };
function go(n, autoplay = !main.paused) {
  if (!tracks.length) return;
  index = (n + tracks.length) % tracks.length;
  main.pause(); render(); load(current(), autoplay);
}
function nextUndecided() {
  for (let k = 1; k <= tracks.length; k++) {
    const n = (index + k) % tracks.length;
    if (decision(tracks[n].id).verdict === 'later') return go(n, true);
  }
  main.pause(); tab = 'send'; render();
}

function draw() {
  const canvas = $('#wave'), track = current(); if (!canvas || !track) return;
  const w = canvas.width = canvas.clientWidth * devicePixelRatio, h = canvas.height = canvas.clientHeight * devicePixelRatio;
  const c = canvas.getContext('2d'), done = loaded === track.id && main.duration ? main.currentTime / main.duration : 0;
  const bars = track.wave.length ? track.wave : Array.from({length: 80}, () => [40, 154, 163, 181]);
  const step = w / bars.length;
  bars.forEach(([height, r, g, b], n) => {
    const size = Math.max(3, height / 255 * h);
    c.fillStyle = `rgba(${r},${g},${b},${n / bars.length <= done ? 1 : .38})`;
    c.fillRect(n * step, (h - size) / 2, Math.max(1, step * .7), size);
  });
  const time = $('#time');
  if (time) time.textContent = `${clock(loaded === track.id ? main.currentTime : 0)} / ${clock(track.duration || main.duration || 0)}`;
}

// ---- Découverte : en ligne, avec accord ----
function search(artist) {
  return new Promise((ok, no) => {
    const name = 'itunes' + Date.now(), script = document.createElement('script');
    const end = () => { delete window[name]; script.remove(); clearTimeout(timer); };
    const timer = setTimeout(() => { end(); no(new Error('Pas de réponse. Vérifiez la connexion Internet.')); }, 10000);
    window[name] = data => { end(); ok(data.results ?? []); };
    script.onerror = () => { end(); no(new Error('Recherche impossible sans Internet.')); };
    script.src = `https://itunes.apple.com/search?entity=song&limit=15&attribute=artistTerm&term=${encodeURIComponent(artist)}&callback=${name}`;
    document.head.append(script);
  });
}
async function discover() {
  const track = current(), box = $('#found'); if (!track.artist) return say('Artiste inconnu pour ce titre.');
  if (!localStorage.online) {
    if (!confirm('Envoyer le nom de l’artiste à iTunes pour chercher ses autres titres ?')) return;
    localStorage.online = '1';
  }
  box.textContent = 'Recherche…';
  try {
    const found = (await search(track.artist)).filter(r => r.previewUrl && r.trackName).slice(0, 8);
    box.innerHTML = found.length ? found.map(r => `<div class="item card"><div><strong>${esc(r.trackName)}</strong>
      <small>${esc(r.artistName)}</small></div><button data-sample="${esc(r.previewUrl)}">30 s</button></div>`).join('')
      : '<p class="dim">Aucun titre trouvé pour cet artiste.</p>';
  } catch (e) { box.textContent = e.message; }
}

// ---- Renvoi au Mac ----
async function send() {
  const list = touched(); if (!list.length) return say('Aucune décision à renvoyer.');
  const data = {format: 'djdecisions', version: 1, decisions: list.map(({sent, ...d}) => d)};
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const file = new File([JSON.stringify(data)], `Tri iPhone ${stamp}.json`, {type: 'application/json'});
  if (navigator.canShare?.({files: [file]})) {
    try { await navigator.share({files: [file]}); } catch { return; }
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  }
  for (const d of list) d.sent = true;
  await tx(['decisions'], 'readwrite', t => list.forEach(d => t.objectStore('decisions').put(d, d.id)));
  render();
}

async function clearSent() {
  const gone = tracks.filter(t => decisions[t.id]?.sent);
  if (!gone.length || !confirm(`Retirer de l’iPhone ${gone.length} titre(s) déjà renvoyé(s) au Mac ?`)) return;
  await tx(['tracks', 'audio', 'decisions'], 'readwrite', t => gone.forEach(g =>
    ['tracks', 'audio', 'decisions'].forEach(n => t.objectStore(n).delete(g.id))));
  main.pause(); loaded = null; index = 0; await reload();
}

// ---- Écrans ----
let timer;
function say(text) {
  const note = $('#note'); note.textContent = text; note.classList.remove('hidden');
  clearTimeout(timer); timer = setTimeout(() => note.classList.add('hidden'), 3200);
}
const views = {
  home: () => `<div class="card"><h2>${tracks.length ? `${undecided().length} à trier` : 'Aucun titre pour l’instant'}</h2>
      <p class="dim">${tracks.length ? `${tracks.length} titres sur ce téléphone, lisibles sans réseau.`
        : 'Sur le Mac, créez un « pack à trier », envoyez-le par AirDrop, puis choisissez-le ici.'}</p></div>
    ${tracks.length ? '<button class="main" data-tab="sort" style="width:100%;margin-bottom:10px">Commencer le tri</button>' : ''}
    <button id="pick" style="width:100%">Choisir un pack…</button>`,
  sort: () => {
    const t = current(); if (!t) return views.home();
    const d = decision(t.id);
    return `<div class="card"><h2>${esc(t.title || 'Titre inconnu')}</h2><p class="dim">${esc(t.artist || 'Artiste inconnu')}${t.genre ? ' · ' + esc(t.genre) : ''}</p>
        <div class="facts"><b>${esc(t.key || '—')}</b><b>${t.bpm ? Math.round(t.bpm) : '—'}</b><span class="dim">BPM</span>
          <span class="dim">${d.verdict === 'keep' ? 'Gardé' : d.verdict === 'discard' ? 'Écarté' : 'À décider'}</span></div>
        <canvas id="wave" aria-label="Forme d’onde, toucher pour avancer"></canvas><p class="dim" id="time"></p></div>
      <div class="row" style="margin-bottom:12px"><button data-go="-1" aria-label="Titre précédent">⏮</button>
        <button id="play" class="main" aria-label="Lecture ou pause">${main.paused || loaded !== t.id ? '▶' : '❚❚'}</button>
        <button data-go="1" aria-label="Titre suivant">⏭</button></div>
      <div class="row decide" style="margin-bottom:12px"><button id="cut">Écarter</button><button id="keep">Garder</button></div>
      <div class="card"><div class="row stars">${[1,2,3,4,5].map(n =>
          `<button data-star="${n}" class="${n <= d.rating ? 'on' : ''}" aria-label="${n} étoile(s)">★</button>`).join('')}</div>
        <div class="chips">${TAGS.map(g => `<button data-tag="${esc(g)}" class="${d.tags.includes(g) ? 'on' : ''}">${esc(g)}</button>`).join('')}
          <button data-set class="${d.inSet ? 'on' : ''}">${d.inSet ? 'Dans Mon set' : 'Ajouter à Mon set'}</button></div>
        <textarea id="remark" rows="2" placeholder="Remarque">${esc(d.note)}</textarea></div>
      <button id="discover" style="width:100%;margin-bottom:10px">Autres titres de cet artiste (Internet)</button><div id="found"></div>`;
  },
  list: () => tracks.length ? tracks.map((t, n) => {
      const d = decision(t.id);
      return `<button class="item" data-open="${n}"><div><strong>${esc(t.title)}</strong><small>${esc(t.artist)}</small></div>
        <span>${d.verdict === 'keep' ? '✓' : d.verdict === 'discard' ? '✕' : ''}${d.rating ? ' ' + d.rating + '★' : ''}</span></button>`;
    }).join('') : views.home(),
  send: () => {
    const list = touched(), count = v => list.filter(d => d.verdict === v).length;
    return `<div class="card"><h2>${pending().length} décision(s) à renvoyer</h2>
        <p class="dim">${count('keep')} gardés · ${count('discard')} écartés · ${list.filter(d => d.inSet).length} pour Mon set</p>
        <p class="dim">Rien n’est supprimé ici ni sur le Mac : c’est le Mac qui vous demandera.</p></div>
      <button id="send" class="main" style="width:100%;margin-bottom:10px">Renvoyer au Mac (AirDrop)</button>
      <button id="clear" style="width:100%" ${tracks.some(t => decisions[t.id]?.sent) ? '' : 'disabled'}>Libérer la place des titres renvoyés</button>`;
  }
};
function render() {
  $('#view').innerHTML = views[tab]();
  $('#count').textContent = pending().length ? `${pending().length} à renvoyer` : '';
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  draw();
}

document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = current() ? decision(current().id) : null;
  if (b.id === 'home') { tab = 'home'; render(); }
  else if (b.dataset.tab) { tab = b.dataset.tab; render(); if (tab === 'sort' && current()) load(current(), false); }
  else if (b.id === 'pick') $('#file').click();
  else if (b.id === 'play') toggle();
  else if (b.dataset.go) go(index + Number(b.dataset.go));
  else if (b.id === 'keep') decide({verdict: 'keep'}).then(nextUndecided);
  else if (b.id === 'cut') decide({verdict: 'discard'}).then(nextUndecided);
  else if (b.dataset.star) decide({rating: d.rating === Number(b.dataset.star) ? 0 : Number(b.dataset.star)});
  else if (b.dataset.tag) decide({tags: d.tags.includes(b.dataset.tag) ? d.tags.filter(t => t !== b.dataset.tag) : [...d.tags, b.dataset.tag]});
  else if (b.hasAttribute('data-set')) decide({inSet: !d.inSet});
  else if (b.dataset.open) { tab = 'sort'; go(Number(b.dataset.open), true); }
  else if (b.id === 'discover') discover();
  else if (b.dataset.sample) { main.pause(); sample.src = b.dataset.sample; sample.play(); }
  else if (b.id === 'send') send();
  else if (b.id === 'clear') clearSent();
});
document.addEventListener('change', async e => {
  if (e.target.id === 'remark') decide({note: e.target.value.trim()});
  if (e.target.id === 'file' && e.target.files[0]) {
    try { say('Import en cours…'); const n = await importPack(e.target.files[0]); say(`${n} titres importés.`); }
    catch (err) { say(err.name === 'QuotaExceededError' ? 'Pas assez de place sur l’iPhone.' : err.message); }
    e.target.value = '';
  }
});
document.addEventListener('pointerdown', e => {
  if (e.target.id !== 'wave' || loaded !== current()?.id || !main.duration) return;
  const box = e.target.getBoundingClientRect();
  main.currentTime = (e.clientX - box.left) / box.width * main.duration; draw();
});
['timeupdate', 'loadedmetadata'].forEach(n => main.addEventListener(n, draw));
['play', 'pause'].forEach(n => main.addEventListener(n, () => { const b = $('#play'); if (b) b.textContent = main.paused ? '▶' : '❚❚'; }));

open().then(d => { db = d; return reload(); }).catch(() => say('Le stockage de l’iPhone n’est pas accessible.'));
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
