'use strict';
const $ = s => document.querySelector(s);
const TAGS = ['Warm-up', 'Montée', 'Peak time', 'Fin de nuit', 'Voix', 'Break long', 'Basse puissante', 'Très mélodique', 'À réécouter'];
const esc = t => String(t).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const main = new Audio(), sample = new Audio();
let db, tracks = [], decisions = {}, index = 0, tab = 'home', loaded = null;
let extras = {set: [], catalog: []}, query = '', family = '', song = false, news = null, found = null;
const SONG = 'https://suno.com/embed/81ddeb78-1fc9-48c0-bd1d-5e17beffeea1';
// Les mêmes couleurs de clés que sur le Mac.
function keyColor(camelot) {
  const n = parseInt(camelot, 10); if (!n) return '#D1D1D1';
  const hue = ((n - 1) * 30 + 170) % 360, s = camelot.endsWith('B') ? .47 : .62, v = camelot.endsWith('B') ? .97 : .96;
  const l = v * (1 - s / 2);
  return `hsl(${hue} ${Math.round((v - l) / Math.min(l, 1 - l) * 100)}% ${Math.round(l * 100)}%)`;
}
const badge = key => `<span class="key" style="background:${keyColor(key)}">${esc(key || '—')}</span>`;

// ---- Stockage sur le téléphone ----
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open('mydj', 2);
  r.onupgradeneeded = () => ['tracks', 'audio', 'decisions', 'meta']
    .forEach(n => r.result.objectStoreNames.contains(n) || r.result.createObjectStore(n));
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
  if (header.extras) await tx(['meta'], 'readwrite', t => t.objectStore('meta').put(header.extras, 'extras'));
  await navigator.storage?.persist?.();
  await reload();
  return header.items.length;
}

async function reload() {
  const all = await tx(['tracks'], 'readonly', t => t.objectStore('tracks').getAll());
  tracks = all.sort((a, b) => a.added - b.added);
  const list = await tx(['decisions'], 'readonly', t => t.objectStore('decisions').getAll());
  decisions = Object.fromEntries(list.map(d => [d.id, d]));
  extras = (await tx(['meta'], 'readonly', t => t.objectStore('meta').get('extras'))) ?? {set: [], catalog: []};
  if (extras.photo) $('#backdrop').style.backgroundImage = `url(data:image/jpeg;base64,${extras.photo})`;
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
function allow() {
  if (localStorage.online) return true;
  if (!confirm('Envoyer des noms d’artistes à iTunes pour chercher leurs titres ?')) return false;
  localStorage.online = '1'; return true;
}
const songs = list => list.length ? list.map(r => `<div class="line"><div><strong>${esc(r.trackName)}</strong>
    <small>${esc(r.artistName)}${r.releaseDate ? ' · ' + new Date(r.releaseDate).toLocaleDateString('fr-FR', {month: 'short', year: 'numeric'}) : ''}</small></div>
    <button data-sample="${esc(r.previewUrl)}">▶ 30 s</button></div>`).join('') : '<p class="dim">Rien trouvé.</p>';

async function lookFor(artist) {
  if (!artist || !allow()) return;
  found = '<p class="dim">Recherche…</p>'; tab = 'discover'; render();
  try { found = `<h3>${esc(artist)}</h3>` + songs((await search(artist)).filter(r => r.previewUrl && r.trackName).slice(0, 15)); }
  catch (e) { found = `<p class="dim">${esc(e.message)}</p>`; }
  render();
}

/** Sorties de moins d’un an chez les artistes les plus présents dans la collection. */
async function latest() {
  if (!allow()) return;
  const counts = {};
  for (const [, artist] of extras.catalog) {
    const name = artist.split(/,|&| feat| x /i)[0].trim();
    if (name.length > 1 && !/^(various|va|unknown|inconnu)/i.test(name)) counts[name] = (counts[name] ?? 0) + 1;
  }
  for (const t of tracks) if (t.artist) counts[t.artist] = (counts[t.artist] ?? 0) + 50;
  const names = Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 8);
  if (!names.length) return say('Importez d’abord un pack.');
  news = '<p class="dim">Recherche des sorties…</p>'; render();
  const since = Date.now() - 365 * 864e5, seen = new Map();
  let failed = 0;
  for (const name of names) {
    try {
      for (const r of await search(name)) {
        if (r.previewUrl && r.artistName.toLowerCase().includes(name.toLowerCase()) && Date.parse(r.releaseDate) > since)
          seen.set(r.trackName + r.artistName, r);
      }
    } catch { failed++; }
  }
  const list = [...seen.values()].sort((a, b) => Date.parse(b.releaseDate) - Date.parse(a.releaseDate)).slice(0, 30);
  news = failed === names.length ? '<p class="dim">Recherche impossible sans Internet.</p>' : songs(list);
  render();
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
const empty = title => `<div class="card"><h3>${title}</h3><p class="dim">Aucun titre sur ce téléphone. Sur le Mac, « iPhone » puis
    « Préparer… », envoyez le pack par AirDrop et choisissez-le ici.</p><button id="pick" class="main" style="width:100%;margin-top:10px">Choisir un pack…</button></div>`;
const choice = (tab, icon, title, detail) => `<button data-tab="${tab}"><i>${icon}</i><span><strong>${title}</strong><small>${detail}</small></span></button>`;

function setList() {
  const added = tracks.filter(t => decisions[t.id]?.inSet).map(t => [t.title, t.artist, t.key, t.bpm ? String(Math.round(t.bpm)) : '']);
  const known = new Set(extras.set.map(r => r[0] + r[1]));
  return [...extras.set, ...added.filter(r => !known.has(r[0] + r[1]))];
}
function libraryRows() {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = extras.catalog.filter(r => (!family || r[4] === family) && words.every(w => (r[0] + ' ' + r[1]).toLowerCase().includes(w)));
  return `<p class="dim">${rows.length.toLocaleString('fr-FR')} titres${rows.length > 100 ? ', les 100 premiers affichés' : ''}</p>`
    + rows.slice(0, 100).map(r => {
      const n = tracks.findIndex(t => t.title === r[0] && t.artist === r[1]);
      return `<button class="line" ${n >= 0 ? `data-open="${n}"` : `data-artist="${esc(r[1])}"`}>${badge(r[2])}
        <div><strong>${n >= 0 ? '▶ ' : ''}${esc(r[0])}</strong><small>${esc(r[1])}</small></div><em>${esc(r[3])}</em></button>`;
    }).join('');
}

const views = {
  home: () => `<div class="hero"><img src="logo.png" alt="Mehdi Slim"><span>DJ Library</span></div>
    <div class="wordmark">MY DJ APP</div>
    <p class="welcome">${undecided().length ? `${undecided().length} titre(s) à trier.` : 'Que voulez-vous faire ?'}</p>
    ${song ? `<iframe src="${SONG}" allow="autoplay; encrypted-media" title="Mystic Vibes"></iframe>`
      : '<button class="pill" id="song">▶ Mystic Vibes</button>'}
    <div class="menu">
      ${choice('sort', '〰', 'Trier la musique', 'Écouter, noter, garder ou écarter')}
      ${choice('library', '♫', 'Ma musique', extras.catalog.length ? `${extras.catalog.length.toLocaleString('fr-FR')} titres, clés et BPM` : 'Votre catalogue')}
      ${choice('set', '↝', 'Préparer un set', 'Mon set, clés et transitions')}
      ${choice('discover', '◎', 'Découvrir', 'Nouvelles sorties et artistes')}
      ${choice('stage', '⤢', 'Mode scène', 'Trier en plein écran')}
      ${choice('send', '↗', 'Renvoyer au Mac', `${pending().length} décision(s) à envoyer`)}
      <button id="pick"><i>＋</i><span><strong>Importer un pack</strong><small>Reçu du Mac par AirDrop</small></span></button>
    </div>
    <p class="credit">© 2027 Mehdi Slim. Application créée par Mehdi Slim.</p>`,
  sort: () => {
    const t = current(); if (!t) return empty('Trier la musique');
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
      <div class="row"><button data-artist="${esc(t.artist)}">Autres titres de l’artiste</button><button id="stage">Mode scène</button></div>`;
  },
  library: () => {
    if (!extras.catalog.length) return empty('Ma musique');
    const families = [...new Set(extras.catalog.map(r => r[4]))].sort();
    return `<h3>Ma musique</h3><input type="search" id="query" placeholder="Titre ou artiste" value="${esc(query)}">
      <div class="scroll">${['', ...families].map(f => `<button data-family="${esc(f)}" class="${f === family ? 'on' : ''}">${esc(f || 'Tout')}</button>`).join('')}</div>
      <p class="dim">▶ : audio sur le téléphone. Les autres ouvrent la découverte de l’artiste.</p><div id="rows">${libraryRows()}</div>`;
  },
  set: () => {
    const list = setList();
    if (!list.length) return `<div class="card"><h3>Mon set</h3><p class="dim">Aucun titre. Ajoutez-en depuis « Trier », ou préparez un pack sur le Mac.</p></div>`;
    return `<h3>Mon set · ${list.length} titres</h3>` + list.map((r, n) => {
      const before = list[n - 1], delta = before && before[3] && r[3] ? Number(r[3]) - Number(before[3]) : null;
      return `<div class="line">${badge(r[2])}<div><strong>${n + 1}. ${esc(r[0])}</strong><small>${esc(r[1])}</small></div>
        <em>${esc(r[3])}${delta ? `<br>${delta > 0 ? '+' : ''}${delta}` : ''}</em></div>`;
    }).join('');
  },
  discover: () => `<h3>Découvrir</h3><p class="dim">Avec Internet. Extraits de 30 secondes d’iTunes.</p>
    <input type="search" id="artist" placeholder="Un artiste, puis Entrée" enterkeyhint="search">
    <button id="latest" class="main" style="width:100%;margin-bottom:12px">Nouvelles sorties de mes artistes</button>
    ${found ?? ''}${news ?? ''}`,
  stage: () => {
    const t = current(); if (!t) return empty('Mode scène');
    const d = decision(t.id);
    return `<div class="top"><img src="logo.png" alt="Mehdi Slim" id="logo" style="width:66px;background:#0B0D14;border-radius:10px;padding:5px">
        <b>${index + 1} sur ${tracks.length}</b><button data-tab="home">Quitter</button></div>
      <h2>${esc(t.title)}</h2><p>${esc(t.artist)}</p>
      <div class="big"><span>${esc(t.key || '—')}</span><b>${t.bpm ? Math.round(t.bpm) : '—'}</b></div>
      <div class="wavebox"><canvas id="wave"></canvas></div><p id="time" style="margin:6px 0 10px"></p>
      <div class="row" style="margin-bottom:12px"><button data-go="-1">⏮</button>
        <button id="play">${main.paused || loaded !== t.id ? '▶' : '❚❚'}</button><button data-go="1">⏭</button></div>
      <div class="row decide"><button id="cut">Écarter${d.verdict === 'discard' ? ' ✓' : ''}</button><button id="keep">Garder${d.verdict === 'keep' ? ' ✓' : ''}</button></div>`;
  },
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
  const onStage = tab === 'stage' && !!current();
  document.body.className = onStage ? 'stage' : tab === 'home' ? 'home' : '';
  document.body.style.setProperty('--tint', onStage ? keyColor(current().key) : '#D1D1D1');
  if (tab !== 'home') song = false;
  $('#view').innerHTML = views[tab]();
  $('#count').textContent = pending().length ? `${pending().length} à renvoyer` : '';
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  draw();
}

document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = current() ? decision(current().id) : null;
  if (b.id === 'home') { tab = 'home'; render(); }
  else if (b.dataset.tab) { tab = b.dataset.tab; render(); scrollTo(0, 0); if ((tab === 'sort' || tab === 'stage') && current()) load(current(), false); }
  else if (b.id === 'stage') { tab = 'stage'; render(); }
  else if (b.id === 'song') { main.pause(); sample.pause(); song = true; render(); }
  else if (b.id === 'latest') latest();
  else if (b.dataset.family !== undefined) { family = b.dataset.family; render(); }
  else if (b.dataset.artist !== undefined) lookFor(b.dataset.artist);
  else if (b.id === 'pick') $('#file').click();
  else if (b.id === 'play') toggle();
  else if (b.dataset.go) go(index + Number(b.dataset.go));
  else if (b.id === 'keep') decide({verdict: 'keep'}).then(nextUndecided);
  else if (b.id === 'cut') decide({verdict: 'discard'}).then(nextUndecided);
  else if (b.dataset.star) decide({rating: d.rating === Number(b.dataset.star) ? 0 : Number(b.dataset.star)});
  else if (b.dataset.tag) decide({tags: d.tags.includes(b.dataset.tag) ? d.tags.filter(t => t !== b.dataset.tag) : [...d.tags, b.dataset.tag]});
  else if (b.hasAttribute('data-set')) decide({inSet: !d.inSet});
  else if (b.dataset.open) { tab = 'sort'; go(Number(b.dataset.open), true); }
  else if (b.dataset.sample) { main.pause(); sample.src = b.dataset.sample; sample.play(); }
  else if (b.id === 'send') send();
  else if (b.id === 'clear') clearSent();
});
// Le logo du mode scène ramène aussi à l’accueil.
document.addEventListener('click', e => { if (e.target.id === 'logo') { tab = 'home'; render(); } });
document.addEventListener('input', e => { if (e.target.id === 'query') { query = e.target.value; $('#rows').innerHTML = libraryRows(); } });
document.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'artist') lookFor(e.target.value.trim()); });
document.addEventListener('change', async e => {
  if (e.target.id === 'remark') decide({note: e.target.value.trim()});
  if (e.target.id === 'file' && e.target.files[0]) {
    try { say('Import en cours…'); const n = await importPack(e.target.files[0]); tab = 'home'; index = 0; render(); say(`${n} titres importés.`); }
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
