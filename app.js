/* Pod — iPod-style browser for a YouTube Music library.
   Browsing happens here; playback is handed to the YouTube Music app. */
'use strict';

/* =========================================================
   Storage (IndexedDB key/value)
   ========================================================= */
const DB_NAME = 'pod', STORE = 'kv';
let _db;
function idb() {
  if (!_db) _db = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return _db;
}
async function kvGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const q = db.transaction(STORE).objectStore(STORE).get(k);
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
}
async function kvSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(v, k);
    tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
  });
}

/* =========================================================
   State
   ========================================================= */
const DEFAULT_SETTINGS = {
  theme: 'silver',        // silver | black | pink | sky | mint | aurora
  openMode: 'auto',       // auto | app | web
  continueMode: 'radio',  // radio | album  (what plays after a song picked from Songs/Artists)
  apiKey: '',
  ghToken: '',
  googleClientId: '',
  showVariants: false,
  sorts: {}
};
const S = {
  synced: null,                                  // library.json from the export script
  catalog: null,                                 // catalog.json built on GitHub from artists.txt
  manual: { songs: [], albums: [], playlists: [] }, // added in the app
  overrides: {},                                 // id -> {title, artists, album, year}
  hidden: [],                                    // ids hidden by the user
  settings: { ...DEFAULT_SETTINGS },
  plays: [],                                     // recently played
  pending: [],                                   // artist add/remove requests waiting for the catalog
  myPlaylists: []                                // playlists built in Pod
};
let M = null; // derived model

async function loadState() {
  const [synced, manual, overrides, hidden, settings, plays, catalog, pending] = await Promise.all(
    ['synced', 'manual', 'overrides', 'hidden', 'settings', 'plays', 'catalog', 'pending'].map(kvGet));
  if (pending) S.pending = pending;
  const mp = await kvGet('myPlaylists'); if (mp) S.myPlaylists = mp;
  if (synced) S.synced = synced;
  if (catalog) S.catalog = catalog;
  if (manual) S.manual = { songs: [], albums: [], playlists: [], ...manual };
  if (overrides) S.overrides = overrides;
  if (hidden) S.hidden = hidden;
  if (settings) S.settings = { ...DEFAULT_SETTINGS, ...settings, sorts: { ...(settings.sorts || {}) } };
  if (plays) S.plays = plays;
}
const save = {
  synced: () => kvSet('synced', S.synced),
  catalog: () => kvSet('catalog', S.catalog),
  manual: () => kvSet('manual', S.manual),
  overrides: () => kvSet('overrides', S.overrides),
  hidden: () => kvSet('hidden', S.hidden),
  settings: () => kvSet('settings', S.settings),
  plays: () => kvSet('plays', S.plays),
  pending: () => kvSet('pending', S.pending)
};

/* =========================================================
   Helpers
   ========================================================= */
const $ = (sel, root = document) => root.querySelector(sel);
const collator = new Intl.Collator(['he', 'en'], { sensitivity: 'base', numeric: true });
const norm = s => (s || '').toString().trim().toLowerCase();
const sortName = s => (s || '').toString().trim().replace(/^(the|a|an)\s+/i, '');
const byName = f => (a, b) => collator.compare(sortName(f(a)), sortName(f(b)));
const joinArtists = a => (a && a.length ? a.join(', ') : 'Unknown Artist');
const fmtDur = s => { if (!s && s !== 0) return ''; s = Math.round(s); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
function letterOf(s) {
  const c = sortName(s).charAt(0).toUpperCase();
  if (/[A-Z]/.test(c)) return c;
  if (/[א-ת]/.test(c)) return c;
  return '#';
}
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid.nodeType ? kid : document.createTextNode(kid));
  return e;
}
function decodeHtml(s) { const t = document.createElement('textarea'); t.innerHTML = s || ''; return t.value; }
let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

/* =========================================================
   Model
   ========================================================= */
// Live albums, compilations, and the like
const VARIANT_RE = /\b(live|unplugged|in concert|greatest hits|best of|the very best|hits|collection|anthology|essentials?|compilation|bbc sessions|tour)\b|הופעה|בהופעה|לייב|האוסף|המיטב|הלהיטים|\(live\)/i;
// "(Deluxe Edition)", "[2011 Remaster]", " - Remastered 2009" ...
const EDITION_RE = /\s*[\(\[][^\)\]]*(deluxe|remaster|edition|expanded|anniversary|bonus|version|mono|stereo|reissue|mix|דה לוקס|מהדורה|מהדורת)[^\)\]]*[\)\]]|\s+-\s+[^-]*(remaster|edition|deluxe|version|mono|stereo|mix)[^-]*$/ig;
const LIVE_TITLE_RE = /\b(live|demo|acoustic|instrumental|karaoke|remix|edit|session)\b|\(live/i;
const baseTitle = t => norm((t || '').replace(EDITION_RE, ''));
// Song identity: drop "(Live at …)", "(2011 Remaster)", "(feat. …)", " - Live", etc.
const SONG_TAG_RE = /\s*[\(\[][^\)\]]*\b(live|remaster(ed)?|mix|version|edit|mono|stereo|demo|acoustic|feat|ft|with|from|session|take|bbc|recorded|instrumental)\b[^\)\]]*[\)\]]/ig;
const baseSong = t => norm((t || '').replace(EDITION_RE, '').replace(SONG_TAG_RE, '').replace(/\s+-\s+.*$/, '')).replace(/[’'`]/g, '').replace(/\s+/g, ' ');
function buildModel() {
  const EMPTY = { songs: [], albums: [], artists: [], playlists: [] };
  const a = S.synced || EMPTY, c = S.catalog || EMPTY;
  const lib = {
    songs: [...(c.songs || []), ...(a.songs || [])],
    albums: [...(c.albums || []), ...(a.albums || [])],
    artists: [...(c.artists || []), ...(a.artists || [])],
    playlists: [...(a.playlists || [])]
  };
  const hidden = new Set(S.hidden);
  const songs = new Map(), albums = new Map();

  const addSong = (s, manual) => {
    if (!s || !s.id || hidden.has(s.id)) return;
    const prev = songs.get(s.id);
    const o = { artists: [], ...(prev || {}), ...s, ...(S.overrides[s.id] || {}) };
    o.manual = manual || !!(prev && prev.manual);
    if (prev) { // merge flags when the same track appears twice
      for (const f of ['inLibrary', 'liked', 'fromAlbum', 'fromPlaylist']) o[f] = !!(prev[f] || s[f]);
      if (prev.rank != null && s.rank != null) o.rank = Math.min(prev.rank, s.rank);
    }
    songs.set(s.id, o);
  };
  (lib.songs || []).forEach(s => addSong(s, false));
  (S.manual.songs || []).forEach(s => addSong(s, true));

  const addAlbum = (a, manual) => {
    if (!a || !a.id || hidden.has(a.id)) return;
    albums.set(a.id, { artists: [], tracks: [], ...a, ...(S.overrides[a.id] || {}), manual });
  };
  (lib.albums || []).forEach(a => addAlbum(a, false));
  (S.manual.albums || []).forEach(a => addAlbum(a, true));

  // Songs that point at an album we don't have, or only carry an album name, get a pseudo album.
  const albumByName = new Map();
  for (const a of albums.values()) albumByName.set(norm(a.title) + '|' + norm((a.artists || [])[0]), a);
  for (const s of songs.values()) {
    if (s.albumId && albums.has(s.albumId)) continue;
    if (!s.album) { s.albumId = null; continue; }
    const key = norm(s.album) + '|' + norm((s.artists || [])[0]);
    let a = albumByName.get(key);
    if (!a) {
      a = { id: s.albumId || ('n:' + key), title: s.album, artists: [(s.artists || [])[0] || 'Unknown Artist'],
            year: s.year, thumb: s.thumb, tracks: [], pseudo: !s.albumId, rank: s.rank, manual: s.manual };
      albums.set(a.id, a); albumByName.set(key, a);
    }
    s.albumId = a.id;
  }

  // Album track lists
  for (const a of albums.values()) {
    let ids = (a.tracks || []).filter(id => songs.has(id));
    const listed = new Set(ids);
    const extra = [...songs.values()].filter(s => s.albumId === a.id && !listed.has(s.id))
      .sort((x, y) => (x.track || 999) - (y.track || 999) || collator.compare(x.title, y.title)).map(s => s.id);
    a.trackIds = ids.concat(extra);
    for (const id of a.trackIds) {
      const s = songs.get(id);
      if (!s.albumId) s.albumId = a.id;
      if (!s.album) s.album = a.title;
      if (!s.year && a.year) s.year = a.year;
      if (!s.thumb && a.thumb) s.thumb = a.thumb;
    }
    if (!a.year) a.year = a.trackIds.map(id => songs.get(id).year).find(Boolean);
    if (!a.thumb) a.thumb = a.trackIds.map(id => songs.get(id).thumb).find(Boolean);
  }
  for (const [id, a] of albums) if (!a.trackIds.length && a.pseudo) albums.delete(id);

  // "In my library" songs: synced library/liked songs, tracks of saved albums, things I added
  for (const s of songs.values()) {
    const al = s.albumId && albums.get(s.albumId);
    s.lib = !!(s.inLibrary || s.liked || s.manual || (s.fromAlbum && al && al.saved !== false));
  }

  // ---- Variants: live albums, compilations, and extra editions of the same album ----
  // Judged by content, not just titles: a live album is mostly live tracks; a compilation or reissue
  // is mostly songs that already appeared on an earlier album by the same artist.
  const artistOf = a => norm((a.artists || [])[0]);
  const keyOf = (s, a) => baseSong(s.title) + '|' + (a && a.listedArtist ? artistOf(a) : norm((s.artists || [])[0]));
  const byArtist = new Map();
  for (const a of albums.values()) {
    const ts = a.trackIds.map(id => songs.get(id));
    a.keys = ts.map(t => keyOf(t, a));
    const liveTracks = ts.filter(t => LIVE_TITLE_RE.test(t.title || '')).length;
    a.liveComp = VARIANT_RE.test(a.title || '') || /live/i.test(a.type || '') || (ts.length >= 3 && liveTracks / ts.length >= 0.5 && ts.length - liveTracks < 8); // a big deluxe set with a full studio album inside is not a live album
    a.edition = baseTitle(a.title) !== norm(a.title);
    a.variant = a.liveComp;
    if (!byArtist.has(artistOf(a))) byArtist.set(artistOf(a), []);
    byArtist.get(artistOf(a)).push(a);
  }
  for (const list of byArtist.values()) {
    list.sort((x, y) => (x.year || 9999) - (y.year || 9999) || (x.edition - y.edition) || (x.trackIds.length - y.trackIds.length));
    const seen = new Set();
    for (const a of list) {
      if (!a.variant && a.keys.length >= 3) {
        const overlap = a.keys.filter(k => seen.has(k)).length / a.keys.length;
        if (overlap >= 0.5) a.variant = true;
      }
      if (!a.variant) a.keys.forEach(k => seen.add(k));
    }
  }

  // A track that sits on several albums (original + compilations) belongs to the best one: a non-variant, earliest album
  const owners = new Map();
  for (const a of albums.values()) a.trackIds.forEach((id, i) => {
    if (!owners.has(id)) owners.set(id, []);
    owners.get(id).push([a, i]);
  });
  for (const [id, list] of owners) if (list.length > 1) {
    list.sort(([x], [y]) => (x.variant - y.variant) || (x.year || 9999) - (y.year || 9999));
    const [best, i] = list[0];
    const t = songs.get(id);
    if (t.albumId !== best.id) { t.albumId = best.id; t.album = best.title; t.track = i + 1; if (best.year) t.year = best.year; }
  }

  // Artists (grouped by primary artist name)
  const artists = new Map();
  const artistInfo = new Map((lib.artists || []).map(a => [norm(a.name), a]));
  const getArtist = name => {
    const k = norm(name) || 'unknown artist';
    let a = artists.get(k);
    if (!a) {
      const info = artistInfo.get(k) || {};
      a = { key: k, name: name || 'Unknown Artist', id: info.id, thumb: info.thumb, subscribed: !!info.subscribed,
            listed: !!info.shuffleId || !!info.topSongsId, shuffleId: info.shuffleId, topSongsId: info.topSongsId,
            top: (info.top || []).filter(id => songs.has(id)), albums: [], songs: [], songsAll: [] };
      artists.set(k, a);
    }
    return a;
  };
  const songArtist = s => { const al = s.albumId && albums.get(s.albumId); return al && al.listedArtist ? (al.artists || [])[0] : (s.artists || [])[0]; };
  for (const a of albums.values()) {
    if (!a.trackIds.some(id => songs.get(id).lib) && a.saved === false) continue;
    getArtist((a.artists || [])[0]).albums.push(a);
  }
  for (const info of artistInfo.values()) if (info.subscribed) getArtist(info.name);

  // Hide variants unless asked; but never hide an artist's whole catalogue (e.g. a comedian with only live albums)
  const showV = !!S.settings.showVariants;
  for (const ar of artists.values()) {
    const allVariant = ar.albums.length > 0 && ar.albums.every(a => a.variant);
    for (const a of ar.albums) a.hiddenV = !showV && a.variant && !allVariant && !a.manual;
  }

  // Songs: hide tracks of hidden albums (unless you liked/added them) and keep one version of each song
  for (const s of songs.values()) {
    const al = s.albumId && albums.get(s.albumId);
    s.personal = !!(s.inLibrary || s.liked || s.manual);
    s.hiddenV = !!(al && al.hiddenV) && !s.personal;
    s.dup = false;
  }
  const groups = new Map();
  for (const s of songs.values()) if (s.lib && !s.hiddenV) {
    const k = keyOf(s, s.albumId && albums.get(s.albumId));
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s);
  }
  const score = s => {
    const al = s.albumId && albums.get(s.albumId);
    return (s.personal ? 100 : 0) + (al && !al.variant ? 20 : 0) + (LIVE_TITLE_RE.test(s.title || '') ? 0 : 10) + (al && /album/i.test(al.type || 'album') ? 5 : 0);
  };
  for (const g of groups.values()) if (g.length > 1) {
    g.sort((x, y) => score(y) - score(x) || (x.year || 9999) - (y.year || 9999));
    g.slice(1).forEach(s => { s.dup = true; });
  }
  for (const s of songs.values()) s.visible = s.lib && !s.hiddenV && !s.dup;
  for (const s of songs.values()) if (s.lib) {
    const ar = getArtist(songArtist(s));
    ar.songsAll.push(s);
    if (s.visible) ar.songs.push(s);
  }
  for (const a of artists.values()) {
    a.albumsVisible = a.albums.filter(x => !x.hiddenV);
    a.albumsHidden = a.albums.filter(x => x.hiddenV);
    if (!a.thumb) a.thumb = (a.albumsVisible[0] || a.albums[0] || {}).thumb || (a.songs[0] || {}).thumb;
  }

  // Playlists
  const playlists = [...(lib.playlists || []), ...(S.manual.playlists || []).map(p => ({ ...p, manual: true }))]
    .filter(p => !hidden.has(p.id))
    .map(p => ({ ...p, ...(S.overrides[p.id] || {}), trackIds: (p.tracks || []).filter(id => songs.has(id)) }));
  for (const p of S.myPlaylists) {
    const trackIds = p.tracks.filter(id => songs.has(id));
    playlists.unshift({ id: p.id, title: p.title, mine: true, addedAt: p.addedAt, trackIds,
      thumb: (trackIds.map(id => songs.get(id).thumb).find(Boolean)) });
  }

  // Albums: saved albums + albums that hold at least one library song
  const albumAll = [...albums.values()].filter(a => a.saved !== false || a.manual || a.trackIds.some(id => songs.get(id).lib));
  const albumList = albumAll.filter(a => !a.hiddenV);

  // Years
  const years = new Map();
  for (const a of albumList) if (a.year) {
    const y = String(a.year);
    if (!years.has(y)) years.set(y, { year: y, albums: [], songs: [] });
    years.get(y).albums.push(a);
  }
  for (const s of songs.values()) if (s.visible && s.year && !(s.albumId && albums.get(s.albumId) && albums.get(s.albumId).year)) {
    const y = String(s.year);
    if (!years.has(y)) years.set(y, { year: y, albums: [], songs: [] });
    years.get(y).songs.push(s);
  }

  const libSongs = [...songs.values()].filter(s => s.lib);
  const visSongs = libSongs.filter(s => s.visible);
  M = { songs, albums, albumAll, albumList, artists, playlists, years, libSongs, visSongs };
}

// Lower = more recent. Things added in the app float to the top.
const recentKey = x => (x.addedAt ? -x.addedAt : (x.rank != null ? x.rank : 1e9));

/* =========================================================
   Playback hand-off to YouTube Music
   ========================================================= */
const YTM_PKG = 'com.google.android.apps.youtube.music';
const isAndroid = /Android/i.test(navigator.userAgent);

function ytmUrl({ v, list, browse, index }) {
  if (browse) return 'https://music.youtube.com/browse/' + encodeURIComponent(browse);
  const q = new URLSearchParams();
  if (v) q.set('v', v);
  if (list) q.set('list', list);
  if (list && index) q.set('index', index); // position fallback in case the song id isn't found in the list
  return 'https://music.youtube.com/watch?' + q.toString();
}
function intentUrl(https) {
  return 'intent://' + https.replace(/^https:\/\//, '') +
    '#Intent;scheme=https;package=' + YTM_PKG +
    ';S.browser_fallback_url=' + encodeURIComponent(https) + ';end';
}
function openInYTM(target, record) {
  const https = ytmUrl(target);
  const mode = S.settings.openMode;
  const useIntent = mode === 'app' || (mode === 'auto' && isAndroid);
  if (record) recordPlay(record);
  if (useIntent) location.href = intentUrl(https);
  else window.open(https, '_blank', 'noopener');
}
function recordPlay(r) {
  S.plays = [{ ...r, at: Date.now() }, ...S.plays.filter(p => !(p.type === r.type && p.id === r.id))].slice(0, 30);
  save.plays();
}

function playSong(s, ctx) {
  // ctx: {type:'album'|'playlist', id} -> keep playing that list after the song
  let list;
  let index;
  if (ctx && ctx.type === 'album') { const al = M.albums.get(ctx.id) || {}; list = al.playlistId; const i = (al.tracks || []).indexOf(s.id); if (i >= 0) index = i + 1; }
  else if (ctx && ctx.type === 'playlist') list = ctx.id;
  else if (S.settings.continueMode === 'album' && s.albumId) list = (M.albums.get(s.albumId) || {}).playlistId;
  openInYTM({ v: s.id, list, index }, { type: 'song', id: s.id });
}
function playAlbum(a) {
  if (a.playlistId) return openInYTM({ list: a.playlistId }, { type: 'album', id: a.id });
  if (a.id && /^MPRE/.test(a.id)) return openInYTM({ browse: a.id }, { type: 'album', id: a.id });
  const first = a.trackIds && M.songs.get(a.trackIds[0]);
  if (first) { toast('No album playlist known — playing the first track'); return playSong(first); }
  toast('Nothing to play');
}
function playPlaylist(p) { openInYTM({ list: p.id }, { type: 'playlist', id: p.id }); }

const YT_PKG = 'com.google.android.youtube';
function shuffleRandomArtist() {
  const ars = [...M.artists.values()].filter(a => a.shuffleId);
  if (!ars.length) return toast('No artists with a YT Music shuffle yet');
  const a = ars[Math.floor(Math.random() * ars.length)];
  toast('Shuffling ' + a.name, 2500);
  openInYTM({ list: a.shuffleId }, null);
}
function shuffleMix(n = 50) {
  // YouTube can turn a list of video ids into a temporary playlist. Only the YouTube app/site supports it, not YT Music.
  const pool = M.visSongs.length ? M.visSongs : M.libSongs;
  if (!pool.length) return toast('Your library is empty');
  const pick = [...pool].sort(() => Math.random() - 0.5).slice(0, n).map(x => x.id);
  const https = 'https://www.youtube.com/watch_videos?video_ids=' + pick.join(',');
  const mode = S.settings.openMode;
  if (mode === 'app' || (mode === 'auto' && isAndroid))
    location.href = 'intent://' + https.replace(/^https:\/\//, '') + '#Intent;scheme=https;package=' + YT_PKG + ';S.browser_fallback_url=' + encodeURIComponent(https) + ';end';
  else window.open(https, '_blank', 'noopener');
}
function shuffleSongs() {
  const liked = M.libSongs.filter(s => s.liked);
  sheet('Shuffle', [
    { label: '⤮  Random artist — YT Music', run: shuffleRandomArtist },
    { label: '⤮  50 random songs — YouTube app', run: () => shuffleMix(50) },
    liked.length && { label: '⤮  My likes — YT Music', run: () => {
      const x = liked[Math.floor(Math.random() * liked.length)];
      openInYTM({ v: x.id, list: 'LM' }, { type: 'song', id: x.id });
    } }
  ]);
}

/* =========================================================
   Navigation (screen stack + Android back button)
   ========================================================= */
const stack = [];
function push(screen, { animate = true } = {}) {
  const node = el('section', { class: 'screen' + (animate && stack.length ? ' off-right' : '') });
  screen.node = node;
  screen.build(node);
  const prev = stack[stack.length - 1];
  stack.push(screen);
  $('#stage').append(node);
  if (prev) {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      node.classList.remove('off-right');
      prev.node.classList.add('off-left');
      setTimeout(() => { if (stack.includes(prev) && stack[stack.length - 1] !== prev) prev.node.classList.add('gone'); }, 260);
    }));
    history.pushState({ depth: stack.length }, '');
  }
  updateBar();
}
function pop() {
  if (stack.length < 2) return;
  const cur = stack.pop();
  const prev = stack[stack.length - 1];
  prev.node.classList.remove('gone');
  requestAnimationFrame(() => {
    prev.node.classList.remove('off-left');
    cur.node.classList.add('off-right');
    setTimeout(() => cur.node.remove(), 260);
  });
  if (prev.onShow) prev.onShow();
  updateBar();
}
function goHome() {
  while (stack.length > 1) { const s = stack.pop(); s.node.remove(); }
  const home = stack[0];
  home.node.classList.remove('gone', 'off-left');
  if (home.onShow) home.onShow();
  updateBar();
}
function refreshAll() {
  // Rebuild every screen in the stack after data changed.
  for (const s of stack) { s.node.innerHTML = ''; s.build(s.node); }
  updateBar();
}
function refreshBelow() {
  // Rebuild screens under the current one (used after adding music from the Add screen).
  for (const s of stack.slice(0, -1)) { s.node.innerHTML = ''; s.build(s.node); }
}
function updateBar() {
  const cur = stack[stack.length - 1];
  $('#title').textContent = cur ? cur.title : 'Pod';
  $('#back').hidden = stack.length < 2;
}
window.addEventListener('popstate', () => { if (stack.length > 1) pop(); });
$('#back').addEventListener('click', () => history.back());

/* =========================================================
   Building blocks
   ========================================================= */
const BLANK = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
function img(src, cls = 'art') {
  return el('img', { class: cls, src: src || undefined, loading: 'lazy', alt: '', referrerpolicy: 'no-referrer',
    onerror: e => { if (!e.target.src.startsWith('data:')) e.target.src = BLANK; } });
}
function row({ title, sub, art, round, chev, val, num, big, dim, onTap, onLong, right }) {
  const r = el('div', { class: 'row' + (big ? ' big' : '') + (dim ? ' dim' : ''), role: 'button', tabindex: 0 },
    num != null ? el('span', { class: 'num' }, num) : null,
    art !== undefined ? img(art, 'art' + (round ? ' round' : '')) : null,
    el('div', { class: 'txt' }, el('div', { class: 't', dir: 'auto' }, title), sub ? el('div', { class: 'sub', dir: 'auto' }, sub) : null),
    val != null ? el('span', { class: 'val' }, val) : null,
    right || null,
    chev ? el('span', { class: 'chev' }, '›') : null);
  let timer, fired = false, sx = 0, sy = 0;
  if (onLong) {
    r.addEventListener('pointerdown', e => {
      fired = false; sx = e.clientX; sy = e.clientY;
      timer = setTimeout(() => { fired = true; r.classList.remove('hl'); navigator.vibrate && navigator.vibrate(15); onLong(); }, 480);
    });
    const cancel = () => clearTimeout(timer);
    r.addEventListener('pointermove', e => { if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) cancel(); });
    r.addEventListener('pointerup', cancel); r.addEventListener('pointercancel', cancel); r.addEventListener('pointerleave', cancel);
    r.addEventListener('contextmenu', e => { e.preventDefault(); });
  }
  r.addEventListener('click', e => {
    if (fired) { fired = false; return; }
    if (e.target.closest('.addbtn')) return;
    if (onTap) { r.classList.add('hl'); setTimeout(() => r.classList.remove('hl'), 300); onTap(); }
  });
  return r;
}
function scrollArea(node) {
  const s = el('div', { class: 'scroll' });
  const append = s.append.bind(s);
  s.append = (...kids) => append(...kids.filter(k => k != null && k !== false));
  node.append(s); return s;
}

function sheet(title, items) {
  const sh = $('#sheet');
  const close = () => { sh.hidden = true; sh.innerHTML = ''; };
  const panel = el('div', { class: 'panel' }, title ? el('h3', { dir: 'auto' }, title) : null,
    ...items.filter(Boolean).map(it => row({ title: it.label, onTap: () => { close(); it.run(); } })),
    row({ title: 'Cancel', onTap: close }));
  sh.innerHTML = ''; sh.append(panel); sh.hidden = false;
  sh.onclick = e => { if (e.target === sh) close(); };
}
function formSheet(title, fields, onSave) {
  const sh = $('#sheet');
  const close = () => { sh.hidden = true; sh.innerHTML = ''; };
  const inputs = {};
  const panel = el('div', { class: 'panel' }, el('h3', { dir: 'auto' }, title),
    ...fields.map(f => [el('label', {}, f.label), inputs[f.key] = el('input', { type: f.type || 'text', value: f.value ?? '', dir: 'auto', inputmode: f.inputmode })]),
    el('div', { class: 'btns' },
      el('button', { class: 'pbtn', onclick: () => { const v = {}; for (const f of fields) v[f.key] = inputs[f.key].value.trim(); close(); onSave(v); } }, 'Save'),
      el('button', { class: 'pbtn alt', onclick: close }, 'Cancel')));
  sh.innerHTML = ''; sh.append(panel); sh.hidden = false;
  sh.onclick = e => { if (e.target === sh) close(); };
}

/* ---------- sortable / filterable list with A–Z scrubber ---------- */
function listView(node, opt) {
  // opt: {key, items():[], sorts:[{id,label,cmp,letter?}], search(item):string, chips:[{id,label,test}], row(item, i), empty}
  const st = S.settings.sorts[opt.key] || {};
  let sortId = st.sort && opt.sorts.find(s => s.id === st.sort) ? st.sort : opt.sorts[0].id;
  let chipId = opt.chips ? (st.chip && opt.chips.find(c => c.id === st.chip) ? st.chip : opt.chips[0].id) : null;
  let q = '';
  const persist = () => { S.settings.sorts[opt.key] = { sort: sortId, chip: chipId }; save.settings(); };

  const input = el('input', { type: 'search', placeholder: 'Filter', dir: 'auto', oninput: e => { q = norm(e.target.value); render(); } });
  const select = el('select', { 'aria-label': 'Sort', onchange: e => { sortId = e.target.value; persist(); render(); } },
    ...opt.sorts.map(s => el('option', { value: s.id, selected: s.id === sortId }, s.label)));
  const count = el('span', { class: 'count' });
  const chips = opt.chips ? el('div', { class: 'chips' }, ...opt.chips.map(c =>
    el('button', { class: 'chip' + (c.id === chipId ? ' on' : ''), 'data-id': c.id, onclick: e => {
      chipId = c.id; persist();
      chips.querySelectorAll('.chip').forEach(b => b.classList.toggle('on', b.dataset.id === chipId)); render();
    } }, c.label))) : null;
  const tool = el('div', { class: 'tool' }, input, select, count, chips);
  if (opt.header) node.append(opt.header());
  node.append(tool);
  const scroll = scrollArea(node);
  const list = el('div'); const sentinel = el('div', { style: 'height:1px' });
  scroll.append(list, sentinel);
  let scrubber = null;

  let items = [], shown = 0, idxByLetter = new Map();
  const CHUNK = 120;
  function more(upTo) {
    const end = Math.min(items.length, Math.max(shown + CHUNK, upTo || 0));
    const frag = document.createDocumentFragment();
    for (let i = shown; i < end; i++) { const r = opt.row(items[i], i); r.dataset.i = i; frag.append(r); }
    list.append(frag); shown = end;
  }
  const io = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting) && shown < items.length) more(); }, { root: scroll, rootMargin: '600px' });
  io.observe(sentinel);

  function render() {
    const sort = opt.sorts.find(s => s.id === sortId);
    const chip = opt.chips && opt.chips.find(c => c.id === chipId);
    items = opt.items().filter(it => (!chip || chip.test(it)) && (!q || norm(opt.search(it)).includes(q)));
    items.sort(sort.cmp);
    count.textContent = items.length.toLocaleString();
    list.innerHTML = ''; shown = 0; scroll.scrollTop = 0;
    if (!items.length) list.append(el('div', { class: 'empty' }, q ? 'No matches.' : (opt.empty || 'Nothing here yet.')));
    else more();
    // scrubber
    if (scrubber) { scrubber.remove(); scrubber = null; }
    list.classList.remove('has-scrub');
    idxByLetter = new Map();
    if (sort.letter && items.length > 25) {
      items.forEach((it, i) => { const L = letterOf(sort.letter(it)); if (!idxByLetter.has(L)) idxByLetter.set(L, i); });
      if (idxByLetter.size > 2) {
        list.classList.add('has-scrub');
        scrubber = el('div', { class: 'scrubber' }, ...[...idxByLetter.keys()].map(L => el('span', { 'data-l': L }, L)));
        node.append(scrubber);
        let bubble = null, hideT;
        const jump = e => {
          const t = e.touches ? e.touches[0] : e;
          const tgt = document.elementFromPoint(t.clientX, t.clientY);
          const L = tgt && tgt.dataset && tgt.dataset.l; if (!L) return;
          const i = idxByLetter.get(L);
          if (shown <= i) more(i + 40);
          const r = list.querySelector(`[data-i="${i}"]`); if (r) scroll.scrollTop = r.offsetTop - list.offsetTop;
          if (!bubble) { bubble = el('div', { class: 'bubble' }); node.append(bubble); }
          bubble.textContent = L; clearTimeout(hideT);
          hideT = setTimeout(() => { bubble && bubble.remove(); bubble = null; }, 600);
          e.preventDefault();
        };
        scrubber.addEventListener('touchstart', jump, { passive: false });
        scrubber.addEventListener('touchmove', jump, { passive: false });
        scrubber.addEventListener('mousedown', jump);
      }
    }
  }
  render();
  return { render };
}

/* =========================================================
   Item actions (long-press)
   ========================================================= */
function songActions(s, ctx, extra = []) {
  const al = s.albumId && M.albums.get(s.albumId);
  sheet(s.title, [
    ...extra,
    { label: '▶  Play', run: () => playSong(s, ctx) },
    al && !(ctx && ctx.type === 'album') && { label: 'Go to album', run: () => push(albumScreen(al)) },
    { label: 'Go to artist', run: () => { const a = M.artists.get(norm((s.artists || [])[0]) || 'unknown artist'); if (a) push(artistScreen(a)); } },
    { label: '＋  Add to playlist…', run: () => pickPlaylist([s.id]) },
    { label: 'Edit info', run: () => editItem(s, 'song') },
    s.manual ? { label: 'Remove from library', run: () => removeManual('songs', s.id) }
             : { label: 'Hide from library', run: () => hideItem(s.id) }
  ]);
}
function albumActions(a, extra = []) {
  sheet(a.title, [
    ...extra,
    { label: '▶  Play album', run: () => playAlbum(a) },
    { label: '＋  Add album to playlist…', run: () => pickPlaylist(a.trackIds) },
    { label: 'Go to artist', run: () => { const ar = M.artists.get(norm((a.artists || [])[0]) || 'unknown artist'); if (ar) push(artistScreen(ar)); } },
    !a.pseudo && { label: 'Edit info', run: () => editItem(a, 'album') },
    a.manual && !a.pseudo ? { label: 'Remove from library', run: () => removeManual('albums', a.id) }
                          : !a.pseudo && { label: 'Hide from library', run: () => hideItem(a.id) }
  ]);
}
function playlistActions(p) {
  sheet(p.title, [
    { label: '▶  Play playlist', run: () => playPlaylist(p) },
    p.manual ? { label: 'Remove', run: () => removeManual('playlists', p.id) } : { label: 'Hide', run: () => hideItem(p.id) }
  ]);
}
function editItem(it, kind) {
  const fields = [
    { key: 'title', label: kind === 'song' ? 'Title' : 'Album title', value: it.title },
    { key: 'artists', label: 'Artist (comma separated)', value: (it.artists || []).join(', ') }
  ];
  if (kind === 'song') fields.push({ key: 'album', label: 'Album', value: it.album || '' });
  fields.push({ key: 'year', label: 'Year', value: it.year || '', inputmode: 'numeric' });
  formSheet('Edit ' + kind, fields, v => {
    const o = { ...(S.overrides[it.id] || {}) };
    o.title = v.title || it.title;
    o.artists = v.artists ? v.artists.split(',').map(x => x.trim()).filter(Boolean) : it.artists;
    o.year = v.year ? parseInt(v.year, 10) || null : null;
    if (kind === 'song' && norm(v.album) !== norm(it.album)) { o.album = v.album; o.albumId = null; }
    S.overrides[it.id] = o; save.overrides();
    buildModel(); refreshAll(); toast('Saved');
  });
}
function hideItem(id) {
  S.hidden.push(id); save.hidden(); buildModel(); refreshAll();
  toast('Hidden. Unhide everything from Settings.');
}
function removeManual(kind, id) {
  S.manual[kind] = S.manual[kind].filter(x => x.id !== id);
  if (kind === 'albums') S.manual.songs = S.manual.songs.filter(s => !(s.albumId === id && s.fromAlbum && !s.inLibrary));
  save.manual(); buildModel(); refreshAll(); toast('Removed');
}

/* =========================================================
   Rows for each item type
   ========================================================= */
const songRow = ctx => (s, i) => row({
  title: s.title, art: s.thumb,
  sub: joinArtists(s.artists) + (s.album ? ' — ' + s.album : ''),
  val: fmtDur(s.duration), onTap: () => playSong(s, ctx), onLong: () => songActions(s, ctx)
});
const albumRow = a => row({
  title: a.title, art: a.thumb, chev: true,
  sub: joinArtists(a.artists) + (a.year ? ' · ' + a.year : ''),
  onTap: () => push(albumScreen(a)), onLong: () => albumActions(a)
});
const artistRow = a => row({
  title: a.name, art: a.thumb, round: true, chev: true,
  onLong: a.listed ? () => sheet(a.name, [
    { label: 'Open', run: () => push(artistScreen(a)) },
    { label: '✕  Remove from my artists', run: () => S.settings.ghToken ? requestArtist('remove', a.name) : tokenHelp(() => requestArtist('remove', a.name)) }
  ]) : null,
  sub: [a.albumsVisible.length && plural(a.albumsVisible.length, 'album'), a.songs.length && plural(a.songs.length, 'song')].filter(Boolean).join(', ') || (a.subscribed ? 'Subscribed' : ''),
  onTap: () => push(artistScreen(a))
});
const playlistRow = p => p.mine ? row({
  title: p.title, art: p.thumb, chev: true,
  sub: plural(p.trackIds.length, 'song') + ' · ' + (!myPl(p.id).ytId ? 'not synced' : plDirty(myPl(p.id)) ? 'changes not synced' : 'on YT Music'),
  onTap: () => push(myPlaylistScreen(p.id)), onLong: () => myPlaylistActions(myPl(p.id))
}) : row({
  title: p.title, art: p.thumb, chev: true,
  sub: plural(p.trackIds.length || p.count || 0, 'song') + (p.manual ? ' · added by you' : ''),
  onTap: () => push(playlistScreen(p)), onLong: () => playlistActions(p)
});

/* =========================================================
   Screens
   ========================================================= */
function homeScreen() {
  let timer;
  const scr = {
    title: 'Pod',
    build(node) {
      const s = scrollArea(node);
      const flow = el('div', { class: 'flow' });
      const covers = M.albumList.filter(a => a.thumb && !a.variant);
      if (covers.length) {
        const pick = () => covers[Math.floor(Math.random() * covers.length)];
        const a1 = img(null, ''), a2 = img(null, ''); const cap = el('div', { class: 'cap' });
        flow.append(a1, a2, cap);
        let front = a1, cur;
        const next = () => {
          cur = pick(); const back = front === a1 ? a2 : a1;
          back.onload = () => { back.classList.add('on'); front.classList.remove('on'); front = back; };
          back.src = cur.thumb;
          cap.innerHTML = ''; cap.append(el('b', { dir: 'auto' }, cur.title), el('span', { dir: 'auto' }, joinArtists(cur.artists)));
        };
        next(); clearInterval(timer); timer = setInterval(next, 6000);
        flow.addEventListener('click', () => cur && push(albumScreen(cur)));
      } else flow.append(el('div', { class: 'logo' }, 'Pod'));
      s.append(flow);
      s.append(
        row({ title: 'Music', big: true, chev: true, onTap: () => push(musicScreen()) }),
        row({ title: 'Search', big: true, chev: true, onTap: () => push(searchScreen()) }),
        row({ title: 'Shuffle Songs', big: true, onTap: shuffleSongs }),
        row({ title: 'Recently Played', big: true, chev: true, onTap: () => push(playsScreen()) }),
        row({ title: 'Add Music', big: true, chev: true, onTap: () => push(addScreen()) }),
        row({ title: 'Settings', big: true, chev: true, onTap: () => push(settingsScreen()) })
      );
      if (!M.libSongs.length && !M.albumList.length && !M.playlists.length)
        s.append(el('div', { class: 'note' }, 'Your library is empty. Go to ', el('b', {}, 'Settings → Import library.json'),
          ' to load the file from the export script, or use ', el('b', {}, 'Add Music'), ' to search and add things by hand.'));
    }
  };
  return scr;
}

function musicScreen() {
  return {
    title: 'Music',
    build(node) {
      const s = scrollArea(node);
      s.append(
        row({ title: 'Playlists', big: true, chev: true, val: M.playlists.length || null, onTap: () => push(playlistsScreen()) }),
        row({ title: 'Artists', big: true, chev: true, val: M.artists.size || null, onTap: () => push(artistsScreen()) }),
        row({ title: 'Albums', big: true, chev: true, val: M.albumList.length || null, onTap: () => push(albumsScreen()) }),
        row({ title: 'Songs', big: true, chev: true, val: M.visSongs.length || null, onTap: () => push(songsScreen()) }),
        row({ title: 'Years', big: true, chev: true, val: M.years.size || null, onTap: () => push(yearsScreen()) }),
        row({ title: 'Recently Added', big: true, chev: true, onTap: () => push(recentScreen()) })
      );
    }
  };
}

const SONG_SORTS = [
  { id: 'title', label: 'Title A–Z', cmp: byName(s => s.title), letter: s => s.title },
  { id: 'artist', label: 'Artist', cmp: (a, b) => byName(s => (s.artists || [])[0])(a, b) || collator.compare(a.album || '', b.album || '') || (a.track || 0) - (b.track || 0), letter: s => (s.artists || [])[0] },
  { id: 'album', label: 'Album', cmp: (a, b) => byName(s => s.album)(a, b) || (a.track || 0) - (b.track || 0), letter: s => s.album },
  { id: 'recent', label: 'Recently added', cmp: (a, b) => recentKey(a) - recentKey(b) },
  { id: 'newest', label: 'Year (newest)', cmp: (a, b) => (b.year || 0) - (a.year || 0) || byName(s => s.title)(a, b) },
  { id: 'oldest', label: 'Year (oldest)', cmp: (a, b) => (a.year || 9999) - (b.year || 9999) || byName(s => s.title)(a, b) },
  { id: 'long', label: 'Longest', cmp: (a, b) => (b.duration || 0) - (a.duration || 0) },
  { id: 'za', label: 'Title Z–A', cmp: (a, b) => byName(s => s.title)(b, a) }
];
const songSearch = s => [s.title, joinArtists(s.artists), s.album, s.year].join(' ');

function songsScreen() {
  return {
    title: 'Songs',
    build(node) {
      listView(node, {
        key: 'songs', items: () => [...M.songs.values()],
        sorts: SONG_SORTS, search: songSearch, row: songRow(null),
        chips: [
          { id: 'lib', label: 'Library', test: s => s.visible },
          { id: 'liked', label: 'Liked', test: s => s.liked },
          { id: 'mine', label: 'Added by me', test: s => s.manual },
          { id: 'versions', label: 'All versions', test: s => s.lib }
        ],
        empty: 'No songs yet. Import your library in Settings.'
      });
    }
  };
}
function recentScreen() {
  return {
    title: 'Recently Added',
    build(node) {
      listView(node, {
        key: 'recent', items: () => M.visSongs,
        sorts: [{ id: 'recent', label: 'Newest first', cmp: (a, b) => recentKey(a) - recentKey(b) },
                { id: 'old', label: 'Oldest first', cmp: (a, b) => recentKey(b) - recentKey(a) }],
        search: songSearch, row: songRow(null)
      });
    }
  };
}

function albumsScreen(filterFn, title = 'Albums', key = 'albums') {
  return {
    title,
    build(node) {
      listView(node, {
        key, items: () => filterFn ? M.albumAll.filter(filterFn) : M.albumAll,
        sorts: [
          { id: 'title', label: 'Title A–Z', cmp: byName(a => a.title), letter: a => a.title },
          { id: 'artist', label: 'Artist', cmp: (a, b) => byName(x => (x.artists || [])[0])(a, b) || (a.year || 0) - (b.year || 0), letter: a => (a.artists || [])[0] },
          { id: 'newest', label: 'Year (newest)', cmp: (a, b) => (b.year || 0) - (a.year || 0) || byName(x => x.title)(a, b) },
          { id: 'oldest', label: 'Year (oldest)', cmp: (a, b) => (a.year || 9999) - (b.year || 9999) || byName(x => x.title)(a, b) },
          { id: 'recent', label: 'Recently added', cmp: (a, b) => recentKey(a) - recentKey(b) },
          { id: 'size', label: 'Most tracks', cmp: (a, b) => b.trackIds.length - a.trackIds.length }
        ],
        chips: [
          { id: 'all', label: 'Albums', test: a => !a.hiddenV },
          { id: 'single', label: 'Singles & EPs', test: a => !a.hiddenV && /single|ep/i.test(a.type || '') },
          { id: 'variants', label: 'Live & compilations', test: a => a.variant },
          { id: 'mine', label: 'Added by me', test: a => a.manual }
        ],
        search: a => [a.title, joinArtists(a.artists), a.year].join(' '),
        row: albumRow, empty: 'No albums yet.'
      });
    }
  };
}

function artistsScreen() {
  return {
    title: 'Artists',
    build(node) {
      listView(node, {
        key: 'artists', items: () => [...M.artists.values()],
        sorts: [
          { id: 'name', label: 'Name A–Z', cmp: byName(a => a.name), letter: a => a.name },
          { id: 'songs', label: 'Most songs', cmp: (a, b) => b.songs.length - a.songs.length },
          { id: 'albums', label: 'Most albums', cmp: (a, b) => b.albumsVisible.length - a.albumsVisible.length }
        ],
        chips: [
          { id: 'all', label: 'All', test: () => true },
          { id: 'sub', label: 'Subscribed', test: a => a.subscribed },
          { id: 'albums', label: 'With albums', test: a => a.albums.length > 0 }
        ],
        search: a => a.name, empty: 'No artists yet.',
        header: () => el('div', {},
          row({ title: '＋  Add artist', onTap: addArtistDialog }),
          ...S.pending.map(p => row({ title: (p.kind === 'add' ? '⏳ Adding ' : '⏳ Removing ') + p.name, sub: 'Usually 3–5 minutes',
            onLong: () => sheet(p.name, [{ label: 'Stop waiting for this', run: () => { S.pending = S.pending.filter(x => x !== p); save.pending(); refreshAll(); } }]) }))),
        row: a => {
          const r = artistRow(a);
          return r;
        }
      });
    }
  };
}

function artistScreen(a) {
  return {
    title: a.name,
    build(node) {
      const s = scrollArea(node);
      s.append(el('div', { class: 'hero' }, img(a.thumb, 'round'),
        el('div', {}, el('div', { class: 't', dir: 'auto' }, a.name),
          el('div', { class: 'sub' }, [plural(a.albumsVisible.length, 'album'), plural(a.songs.length, 'song')].join(' · ')),
          el('div', { class: 'btns' },
            a.topSongsId ? el('button', { class: 'pbtn', onclick: () => openInYTM({ list: a.topSongsId }, null) }, '▶ Top Songs') : null,
            a.shuffleId ? el('button', { class: 'pbtn' + (a.topSongsId ? ' alt' : ''), onclick: () => openInYTM({ list: a.shuffleId }, null) }, '⤮ Shuffle') : null,
            !a.shuffleId && a.songs.length ? el('button', { class: 'pbtn', onclick: () => { const x = a.songs[Math.floor(Math.random() * a.songs.length)]; toast('Random song by ' + a.name); playSong(x); } }, 'Random song') : null,
            a.id ? el('button', { class: 'pbtn alt', onclick: () => openInYTM({ browse: a.id }) }, 'YT Music') : null))));
      if (a.top && a.top.length) {
        s.append(el('div', { class: 'section' }, 'Popular'));
        const ctx = a.topSongsId ? { type: 'playlist', id: a.topSongsId } : null;
        a.top.forEach((id, i) => { const t = M.songs.get(id); if (t) s.append(row({ num: i + 1, title: t.title, art: t.thumb, sub: t.album || null, val: fmtDur(t.duration), onTap: () => playSong(t, ctx), onLong: () => songActions(t, ctx) })); });
      }
      if (a.songs.length) s.append(row({ title: 'All Songs', chev: true, val: a.songs.length, onTap: () => push(songListScreen(a.name, () => a.songs, 'artistSongs')) }));
      const albums = [...a.albumsVisible].sort((x, y) => (y.year || 0) - (x.year || 0));
      if (albums.length) { s.append(el('div', { class: 'section' }, 'Albums')); albums.forEach(al => s.append(albumRow(al))); }
      if (a.albumsHidden.length) s.append(row({ title: 'Live, compilations & other editions', chev: true, val: a.albumsHidden.length,
        onTap: () => push(simpleAlbums(a.name + ' — more', a.albumsHidden)) }));
    }
  };
}
function simpleAlbums(title, list) {
  return { title, build(node) { const s = scrollArea(node); [...list].sort((x, y) => (y.year || 0) - (x.year || 0)).forEach(al => s.append(albumRow(al))); } };
}

/* ---------- global search ---------- */
function searchScreen() {
  return {
    title: 'Search',
    build(node) {
      const input = el('input', { type: 'search', placeholder: 'Artists, albums, songs', dir: 'auto', enterkeyhint: 'search' });
      node.append(el('div', { class: 'tool' }, input));
      const s = scrollArea(node);
      const rank = (text, q) => { const t = norm(text); return t === q ? 0 : t.startsWith(q) ? 1 : t.split(/\s+/).some(w => w.startsWith(q)) ? 2 : t.includes(q) ? 3 : -1; };
      const find = (items, f, q, max) => items.map(x => [x, rank(f(x), q)]).filter(([, r]) => r >= 0)
        .sort((a, b) => a[1] - b[1] || collator.compare(f(a[0]), f(b[0]))).slice(0, max).map(([x]) => x);
      let t;
      const run = () => {
        const q = norm(input.value); s.innerHTML = '';
        if (!q) return s.append(el('div', { class: 'note' }, 'Type to search everything in your library.'));
        const ars = find([...M.artists.values()], a => a.name, q, 5);
        const als = find(M.albumList, a => a.title, q, 8);
        const sgs = find(M.visSongs, x => x.title, q, 40);
        if (!ars.length && !als.length && !sgs.length) return s.append(el('div', { class: 'empty' }, 'No matches.'));
        if (ars.length) { s.append(el('div', { class: 'section' }, 'Artists')); ars.forEach(a => s.append(artistRow(a))); }
        if (als.length) { s.append(el('div', { class: 'section' }, 'Albums')); als.forEach(a => s.append(albumRow(a))); }
        if (sgs.length) { s.append(el('div', { class: 'section' }, 'Songs')); sgs.forEach(x => s.append(songRow(null)(x))); }
      };
      input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 150); });
      run(); setTimeout(() => input.focus(), 300);
    }
  };
}

function songListScreen(title, getItems, key) {
  return {
    title,
    build(node) {
      listView(node, { key, items: getItems, sorts: SONG_SORTS, search: songSearch, row: songRow(null) });
    }
  };
}

function albumScreen(a) {
  return {
    title: a.title,
    build(node) {
      const s = scrollArea(node);
      const total = a.trackIds.reduce((t, id) => t + (M.songs.get(id).duration || 0), 0);
      s.append(el('div', { class: 'hero' }, img(a.thumb),
        el('div', {}, el('div', { class: 't', dir: 'auto' }, a.title),
          el('div', { class: 'sub', dir: 'auto' }, joinArtists(a.artists)),
          el('div', { class: 'sub' }, [a.year, plural(a.trackIds.length, 'track'), total ? Math.round(total / 60) + ' min' : ''].filter(Boolean).join(' · ')),
          el('div', { class: 'btns' }, el('button', { class: 'pbtn', onclick: () => playAlbum(a) }, '▶ Play'),
            el('button', { class: 'pbtn alt', onclick: () => albumActions(a) }, '•••')))));
      const ctx = a.playlistId ? { type: 'album', id: a.id } : null;
      a.trackIds.forEach((id, i) => {
        const t = M.songs.get(id);
        const multi = (t.artists || []).join(', ') !== (a.artists || []).join(', ');
        s.append(row({ num: t.track || i + 1, title: t.title, sub: multi ? joinArtists(t.artists) : null, val: fmtDur(t.duration),
          dim: !t.lib, onTap: () => playSong(t, ctx), onLong: () => songActions(t, ctx) }));
      });
      if (!a.trackIds.length) s.append(el('div', { class: 'empty' }, 'No track list stored. Tap Play to open it in YT Music.'));
    }
  };
}

function playlistsScreen() {
  return {
    title: 'Playlists',
    build(node) {
      listView(node, {
        key: 'playlists', items: () => M.playlists,
        header: () => row({ title: '＋  New playlist', onTap: () => newPlaylist() }),
        chips: [{ id: 'all', label: 'All', test: () => true }, { id: 'mine', label: 'Made in Pod', test: p => p.mine }],
        sorts: [{ id: 'name', label: 'Name A–Z', cmp: byName(p => p.title), letter: p => p.title },
                { id: 'size', label: 'Biggest', cmp: (a, b) => (b.trackIds.length || b.count || 0) - (a.trackIds.length || a.count || 0) },
                { id: 'lib', label: 'Library order', cmp: (a, b) => recentKey(a) - recentKey(b) }],
        search: p => p.title, row: playlistRow, empty: 'No playlists yet.'
      });
    }
  };
}
function playlistScreen(p) {
  return {
    title: p.title,
    build(node) {
      listView(node, {
        key: 'playlist', items: () => p.trackIds.map(id => M.songs.get(id)),
        header: () => el('div', { class: 'hero' }, img(p.thumb),
          el('div', {}, el('div', { class: 't', dir: 'auto' }, p.title),
            el('div', { class: 'sub' }, plural(p.trackIds.length || p.count || 0, 'song')),
            el('div', { class: 'btns' }, el('button', { class: 'pbtn', onclick: () => playPlaylist(p) }, '▶ Play')))),
        sorts: [{ id: 'order', label: 'Playlist order', cmp: (a, b) => p.trackIds.indexOf(a.id) - p.trackIds.indexOf(b.id) }, ...SONG_SORTS],
        search: songSearch, row: songRow({ type: 'playlist', id: p.id }),
        empty: p.trackIds.length ? 'No matches.' : 'Track list not stored. Tap Play to open it in YT Music.'
      });
    }
  };
}

function yearsScreen() {
  return {
    title: 'Years',
    build(node) {
      const ys = [...M.years.values()];
      const decade = y => Math.floor(y / 10) * 10 + 's';
      listView(node, {
        key: 'years', items: () => ys,
        sorts: [{ id: 'new', label: 'Newest first', cmp: (a, b) => b.year - a.year },
                { id: 'old', label: 'Oldest first', cmp: (a, b) => a.year - b.year },
                { id: 'most', label: 'Most albums', cmp: (a, b) => b.albums.length - a.albums.length }],
        search: y => y.year + ' ' + decade(y.year),
        row: y => row({ title: y.year, chev: true,
          val: [y.albums.length && plural(y.albums.length, 'album'), y.songs.length && plural(y.songs.length, 'song')].filter(Boolean).join(', '),
          onTap: () => push(yearScreen(y)) }),
        empty: 'No years known. Albums from the export script carry their year.'
      });
    }
  };
}
function yearScreen(y) {
  return {
    title: y.year,
    build(node) {
      const s = scrollArea(node);
      [...y.albums].sort(byName(a => (a.artists || [])[0])).forEach(a => s.append(albumRow(a)));
      if (y.songs.length) {
        s.append(el('div', { class: 'section' }, 'Songs'));
        y.songs.forEach(x => s.append(songRow(null)(x)));
      }
    }
  };
}

function playsScreen() {
  return {
    title: 'Recently Played',
    build(node) {
      const s = scrollArea(node);
      const forget = p => ({ label: '✕  Remove from Recently Played', run: () => {
        S.plays = S.plays.filter(x => !(x.type === p.type && x.id === p.id)); save.plays(); refreshAll(); } });
      const rows = S.plays.map(p => {
        if (p.type === 'song') { const x = M.songs.get(p.id); return x && row({ title: x.title, art: x.thumb, sub: joinArtists(x.artists) + (x.album ? ' — ' + x.album : ''),
          onTap: () => playSong(x), onLong: () => songActions(x, null, [forget(p)]) }); }
        if (p.type === 'album') { const a = M.albums.get(p.id); return a && row({ title: a.title, art: a.thumb, sub: 'Album · ' + joinArtists(a.artists), onTap: () => playAlbum(a), onLong: () => albumActions(a, [forget(p)]) }); }
        if (p.type === 'playlist') { const pl = M.playlists.find(x => x.id === p.id); return pl && row({ title: pl.title, art: pl.thumb, sub: 'Playlist', onTap: () => pl.mine ? playMyPlaylist(myPl(pl.id)) : playPlaylist(pl), onLong: () => sheet(pl.title, [forget(p)]) }); }
      }).filter(Boolean);
      if (rows.length) {
        s.append(...rows);
        s.append(row({ title: 'Clear Recently Played', onTap: () => sheet('Clear the whole list?', [{ label: 'Clear', run: () => { S.plays = []; save.plays(); refreshAll(); } }]) }));
      } else s.append(el('div', { class: 'empty' }, 'Nothing played from here yet.'));
    }
  };
}

/* =========================================================
   Add Music (YouTube Data API v3)
   ========================================================= */
async function ytApi(path, params) {
  const key = S.settings.apiKey;
  if (!key) throw new Error('Add a YouTube API key in Settings first.');
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  for (const [k, v] of Object.entries({ ...params, key })) u.searchParams.set(k, v);
  const r = await fetch(u);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j.error && j.error.message) ? decodeHtml(j.error.message).replace(/<[^>]+>/g, '') : 'HTTP ' + r.status);
  return j;
}
const isoDur = d => { const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d || ''); return m ? ((+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0)) : null; };
const bestThumb = t => t && (t.maxres || t.high || t.medium || t.default || {}).url;
const cleanChannel = c => (c || '').replace(/\s*-\s*Topic$/i, '').trim();
// Auto-generated "Topic" uploads carry: "Song · Artist\n\nAlbum\n\n℗ ...\n\nReleased on: 2019-05-03"
function parseTopic(desc) {
  const out = {};
  if (!desc) return out;
  const lines = desc.split('\n').map(l => l.trim());
  const i = lines.findIndex(l => l.includes(' · '));
  if (i >= 0 && /provided to youtube/i.test(desc)) {
    const parts = lines[i].split(' · ');
    out.artists = parts.slice(1).filter(Boolean);
    const album = lines.slice(i + 1).find(l => l);
    if (album && !/^℗|^©|released on/i.test(album)) out.album = album;
  }
  const y = /Released on:\s*(\d{4})/i.exec(desc) || /℗\s*(\d{4})/.exec(desc);
  if (y) out.year = +y[1];
  return out;
}
function videoToSong(v, extra = {}) {
  const sn = v.snippet || {};
  const p = parseTopic(sn.description);
  return {
    id: v.id, title: decodeHtml(sn.title),
    artists: p.artists && p.artists.length ? p.artists : [cleanChannel(sn.channelTitle || sn.videoOwnerChannelTitle) || 'Unknown Artist'],
    album: p.album || null, year: p.year || null,
    duration: isoDur(v.contentDetails && v.contentDetails.duration),
    thumb: bestThumb(sn.thumbnails), ...extra
  };
}
async function fetchVideos(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = await ytApi('videos', { part: 'snippet,contentDetails', id: ids.slice(i, i + 50).join(','), maxResults: 50 });
    out.push(...(j.items || []));
  }
  return out;
}
async function searchSongs(q) {
  const j = await ytApi('search', { part: 'snippet', type: 'video', videoCategoryId: '10', maxResults: 25, q });
  const ids = (j.items || []).map(i => i.id.videoId).filter(Boolean);
  if (!ids.length) return [];
  const vids = await fetchVideos(ids);
  const byId = new Map(vids.map(v => [v.id, v]));
  return ids.map(id => byId.get(id)).filter(Boolean).map(v => videoToSong(v));
}
async function searchAlbums(q) {
  const j = await ytApi('search', { part: 'snippet', type: 'playlist', maxResults: 25, q });
  return (j.items || []).map(i => ({
    id: i.id.playlistId, title: decodeHtml(i.snippet.title).replace(/^Album\s*-\s*/i, ''),
    artist: cleanChannel(i.snippet.channelTitle), thumb: bestThumb(i.snippet.thumbnails),
    isAlbum: /^OLAK5uy_/.test(i.id.playlistId)
  }));
}
async function fetchPlaylistTracks(listId) {
  const ids = []; let pageToken = '';
  do {
    const j = await ytApi('playlistItems', { part: 'contentDetails', playlistId: listId, maxResults: 50, ...(pageToken ? { pageToken } : {}) });
    (j.items || []).forEach(i => i.contentDetails && i.contentDetails.videoId && ids.push(i.contentDetails.videoId));
    pageToken = j.nextPageToken || '';
  } while (pageToken && ids.length < 500);
  return ids;
}
async function addListById(listId, asAlbum, hint = {}) {
  const meta = await ytApi('playlists', { part: 'snippet', id: listId });
  const pl = (meta.items || [])[0];
  if (!pl) throw new Error('Playlist not found (private playlists can’t be read with an API key).');
  const ids = await fetchPlaylistTracks(listId);
  const vids = await fetchVideos(ids);
  const now = Date.now();
  const title = decodeHtml(pl.snippet.title).replace(/^Album\s*-\s*/i, '');
  if (asAlbum) {
    const tracks = vids.map((v, n) => videoToSong(v, { albumId: listId, album: title, track: n + 1, fromAlbum: true, addedAt: now }));
    const artist = (tracks[0] && tracks[0].artists[0]) || hint.artist || cleanChannel(pl.snippet.channelTitle) || 'Unknown Artist';
    tracks.forEach(t => { if (!t.album || t.album !== title) t.album = title; });
    const album = { id: listId, playlistId: listId, title, artists: [artist], year: tracks.map(t => t.year).find(Boolean) || null,
      thumb: (tracks[0] && tracks[0].thumb) || bestThumb(pl.snippet.thumbnails), tracks: ids, saved: true, addedAt: now };
    upsertManual('albums', album);
    tracks.forEach(t => upsertManual('songs', t));
    return album.title;
  } else {
    const tracks = vids.map(v => videoToSong(v, { fromPlaylist: true }));
    upsertManual('playlists', { id: listId, title, thumb: bestThumb(pl.snippet.thumbnails), tracks: ids, count: ids.length, addedAt: now });
    tracks.forEach(t => { if (!M.songs.has(t.id)) upsertManual('songs', t); });
    return title;
  }
}
function upsertManual(kind, item) {
  const arr = S.manual[kind];
  const i = arr.findIndex(x => x.id === item.id);
  if (i >= 0) arr[i] = { ...arr[i], ...item }; else arr.push(item);
}
function parseLink(s) {
  try {
    const u = new URL(s.trim());
    if (!/(^|\.)youtube\.com$|^youtu\.be$/.test(u.hostname)) return null;
    const list = u.searchParams.get('list');
    let v = u.searchParams.get('v');
    if (!v && u.hostname.endsWith('youtu.be')) v = u.pathname.slice(1);
    if (!v && /^\/shorts\//.test(u.pathname)) v = u.pathname.split('/')[2];
    if (/^\/browse\//.test(u.pathname)) return { browse: u.pathname.split('/')[2] };
    return (v || list) ? { v, list } : null;
  } catch { return null; }
}

function addScreen() {
  return {
    title: 'Add Music',
    build(node) {
      let mode = 'songs';
      const input = el('input', { type: 'search', placeholder: 'Search, or paste a YouTube Music link', dir: 'auto', enterkeyhint: 'search' });
      const go = el('button', { class: 'chip on', onclick: () => run() }, 'Search');
      const chips = el('div', { class: 'chips' }, ...['songs', 'albums'].map(m =>
        el('button', { class: 'chip' + (m === mode ? ' on' : ''), 'data-m': m, onclick: () => {
          mode = m; chips.querySelectorAll('.chip').forEach(b => b.classList.toggle('on', b.dataset.m === mode)); if (input.value.trim()) run();
        } }, m === 'songs' ? 'Songs' : 'Albums')));
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { input.blur(); run(); } });
      node.append(el('div', { class: 'tool' }, input, go, chips));
      const s = scrollArea(node);
      const intro = () => {
        s.innerHTML = '';
        s.append(el('div', { class: 'note' },
          S.settings.apiKey ? 'Search YouTube Music content and tap + to save it to your library. Tap a result to play it. Each search uses about 1% of the free daily API quota.'
            : 'To search, add a free YouTube Data API key in Settings (see the README for the 2-minute setup).',
          el('br'), el('br'),
          'You can also paste a link: a song (watch?v=…), or an album or playlist (playlist?list=…). In YT Music use Share → Copy link.'));
      };
      intro();

      async function run() {
        const q = input.value.trim(); if (!q) return intro();
        s.innerHTML = ''; s.append(el('div', { class: 'spin' }, 'Searching…'));
        try {
          const link = parseLink(q);
          if (link) return await handleLink(link);
          if (mode === 'songs') {
            const res = await searchSongs(q);
            s.innerHTML = '';
            if (!res.length) return s.append(el('div', { class: 'empty' }, 'No results.'));
            res.forEach(r => s.append(resultSong(r)));
          } else {
            const res = await searchAlbums(q);
            s.innerHTML = '';
            if (!res.length) return s.append(el('div', { class: 'empty' }, 'No results.'));
            res.sort((a, b) => b.isAlbum - a.isAlbum).forEach(r => s.append(resultList(r)));
          }
        } catch (e) { s.innerHTML = ''; s.append(el('div', { class: 'empty' }, '⚠ ' + e.message)); }
      }
      function addBtn(has, onAdd) {
        const b = el('button', { class: 'addbtn' + (has ? ' done' : ''), 'aria-label': 'Add' }, has ? '✓' : '+');
        b.addEventListener('click', async e => {
          e.stopPropagation(); if (b.classList.contains('done')) return;
          b.textContent = '…';
          try { await onAdd(); b.textContent = '✓'; b.classList.add('done'); }
          catch (err) { b.textContent = '+'; toast('⚠ ' + err.message, 4000); }
        });
        return b;
      }
      function resultSong(r) {
        const has = !!(M.songs.get(r.id) && M.songs.get(r.id).lib);
        return row({ title: r.title, art: r.thumb, sub: joinArtists(r.artists) + (r.album ? ' — ' + r.album : '') + (r.year ? ' · ' + r.year : ''),
          onTap: () => openInYTM({ v: r.id }),
          right: addBtn(has, async () => {
            upsertManual('songs', { ...r, inLibrary: true, addedAt: Date.now() });
            await save.manual(); buildModel(); refreshBelow(); toast('Added ' + r.title);
          }) });
      }
      function resultList(r) {
        const has = !!(M.albums.get(r.id) || M.playlists.find(p => p.id === r.id));
        return row({ title: r.title, art: r.thumb, sub: (r.isAlbum ? 'Album' : 'Playlist') + (r.artist ? ' · ' + r.artist : ''),
          onTap: () => openInYTM({ list: r.id }),
          right: addBtn(has, async () => {
            const name = await addListById(r.id, r.isAlbum, { artist: r.artist });
            await save.manual(); buildModel(); refreshBelow(); toast('Added ' + name);
          }) });
      }
      async function handleLink(link) {
        s.innerHTML = '';
        if (link.browse) return s.append(el('div', { class: 'empty' }, 'That’s an album page link. In YT Music open the album, tap Share → Copy link — that gives a playlist?list=OLAK… link that works here.'));
        if (link.list && !/^RD/.test(link.list)) {
          const isAlbum = /^OLAK5uy_/.test(link.list);
          s.append(el('div', { class: 'note' }, isAlbum ? 'Album link detected.' : 'Playlist link detected.'));
          s.append(row({ title: isAlbum ? 'Add as album' : 'Add as playlist', big: true, onTap: () => doList(link.list, isAlbum) }));
          if (!isAlbum) s.append(row({ title: 'Add as album instead', onTap: () => doList(link.list, true) }));
          if (link.v) s.append(row({ title: 'Add just this song', onTap: () => doSong(link.v) }));
          return;
        }
        if (link.v) return doSong(link.v);
        s.append(el('div', { class: 'empty' }, 'Couldn’t read that link.'));
      }
      async function doList(id, asAlbum) {
        s.innerHTML = ''; s.append(el('div', { class: 'spin' }, 'Adding…'));
        try { const name = await addListById(id, asAlbum); await save.manual(); buildModel(); refreshBelow(); s.innerHTML = ''; s.append(el('div', { class: 'empty' }, '✓ Added ' + name)); }
        catch (e) { s.innerHTML = ''; s.append(el('div', { class: 'empty' }, '⚠ ' + e.message)); }
      }
      async function doSong(id) {
        const v = (await fetchVideos([id]))[0];
        s.innerHTML = '';
        if (!v) return s.append(el('div', { class: 'empty' }, 'Video not found.'));
        s.append(resultSong(videoToSong(v)));
      }
    },
    onShow() {}
  };
}

/* =========================================================
   Settings
   ========================================================= */
function download(name, obj) {
  const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function pickFile() {
  return new Promise(res => {
    const f = $('#filepick'); f.value = '';
    f.onchange = async () => { const file = f.files[0]; if (!file) return res(null); res(await file.text()); };
    f.click();
  });
}
async function importFile() {
  const text = await pickFile(); if (!text) return;
  let j; try { j = JSON.parse(text); } catch { return toast('That file isn’t valid JSON'); }
  if (j.format === 'pod-library') {
    S.synced = j; await save.synced();
    buildModel(); refreshAll();
    toast(`Imported ${M.libSongs.length.toLocaleString()} songs, ${M.albumList.length} albums, ${M.playlists.length} playlists`, 4000);
  } else if (j.format === 'pod-backup') {
    S.manual = { songs: [], albums: [], playlists: [], ...j.manual };
    S.overrides = j.overrides || {}; S.hidden = j.hidden || [];
    if (j.myPlaylists) { S.myPlaylists = j.myPlaylists; await kvSet('myPlaylists', S.myPlaylists); }
    if (j.settings) S.settings = { ...S.settings, ...j.settings, apiKey: S.settings.apiKey || j.settings.apiKey || '' };
    await Promise.all([save.manual(), save.overrides(), save.hidden(), save.settings()]);
    applyTheme(); buildModel(); refreshAll(); toast('Backup restored');
  } else toast('Unknown file — expected library.json from the export script, or a Pod backup');
}

function settingsScreen() {
  const cycle = (key, opts, labels) => {
    const i = opts.indexOf(S.settings[key]);
    S.settings[key] = opts[(i + 1) % opts.length]; save.settings();
    if (key === 'theme') applyTheme();
    refreshAll();
    return labels[S.settings[key]];
  };
  const THEME = { silver: 'Silver', black: 'Black' };
  const OPEN = { auto: 'Auto', app: 'YT Music app', web: 'Browser' };
  const CONT = { radio: 'YT Music radio', album: 'Rest of its album' };
  return {
    title: 'Settings',
    build(node) {
      const s = scrollArea(node);
      const lib = S.synced;
      s.append(el('div', { class: 'section' }, 'Artists'),
        el('div', { class: 'note' }, S.catalog
          ? `${(S.catalog.artists || []).length} artists · ${(S.catalog.albums || []).length} albums, updated ${new Date(S.catalog.exportedAt).toLocaleString()}. Add artists from Music → Artists → ＋ Add artist. New releases are picked up every Monday.`
          : 'No artist catalog yet. Add artists from Music → Artists → ＋ Add artist.'),
        row({ title: 'Check for updates now', chev: true, onTap: () => syncCatalog(true) }),
        el('div', { class: 'section' }, 'Library'),
        row({ title: 'Import library.json / backup', chev: true, onTap: importFile }),
        el('div', { class: 'note' }, lib
          ? `Synced ${lib.exportedAt ? new Date(lib.exportedAt).toLocaleString() : ''}. ${M.libSongs.length.toLocaleString()} songs · ${M.albumList.length} albums · ${M.artists.size} artists · ${M.playlists.length} playlists. Re-importing replaces the synced part only; things you added, edited or hid here are kept.`
          : 'No synced library yet. Run export_library.py on your computer, send library.json to your phone, then import it here.'),
        row({ title: 'Back up my additions & edits', chev: true, onTap: () => download('pod-backup.json',
          { format: 'pod-backup', version: 1, at: new Date().toISOString(), manual: S.manual, myPlaylists: S.myPlaylists, overrides: S.overrides, hidden: S.hidden, settings: { ...S.settings, apiKey: '' } }) }),
        S.hidden.length ? row({ title: 'Unhide everything', val: S.hidden.length, onTap: () => { S.hidden = []; save.hidden(); buildModel(); refreshAll(); toast('All items visible again'); } }) : null,

        el('div', { class: 'section' }, 'Playback'),
        row({ title: 'Open in', val: OPEN[S.settings.openMode], onTap: () => cycle('openMode', ['auto', 'app', 'web'], OPEN) }),
        row({ title: 'After a song from Songs', val: CONT[S.settings.continueMode], onTap: () => cycle('continueMode', ['radio', 'album'], CONT) }),
        el('div', { class: 'note' }, 'Auto opens the YT Music app on Android and the website elsewhere. Songs picked inside an album or playlist always continue with that album or playlist.'),

        el('div', { class: 'section' }, 'YouTube Music sync'),
        row({ title: 'Google Client ID', val: S.settings.googleClientId ? '…' + S.settings.googleClientId.split('.')[0].slice(-6) : 'Not set', chev: true, onTap: googleSetupHelp }),
        gToken ? row({ title: 'Sign out of Google', onTap: () => { gToken = null; try { sessionStorage.removeItem('podGoogle'); } catch {} refreshAll(); toast('Signed out'); } }) : null,
        el('div', { class: 'note' }, 'Used to put playlists you build in Pod onto your YT Music account. Google asks you to sign in about once an hour while syncing.'),
        el('div', { class: 'section' }, 'Albums'),
        row({ title: 'Live albums & compilations', val: S.settings.showVariants ? 'Shown' : 'Hidden', onTap: () => {
          S.settings.showVariants = !S.settings.showVariants; save.settings(); buildModel(); refreshAll(); } }),
        el('div', { class: 'note' }, 'When hidden, live albums, greatest-hits collections and extra editions (deluxe, remastered) of albums you already have are tucked away, and each song shows once. Find them under Albums → Live & compilations, or at the bottom of each artist page.'),

        el('div', { class: 'section' }, 'Look'),
        row({ title: 'Theme', val: (THEMES.find(t => t.id === S.settings.theme) || THEMES[0]).label, chev: true, onTap: themePicker }),

        row({ title: 'GitHub key (for adding artists)', val: S.settings.ghToken ? '••••' + S.settings.ghToken.slice(-4) : 'Not set', chev: true,
          onTap: () => S.settings.ghToken ? askToken() : tokenHelp() }),
        el('div', { class: 'section' }, 'Add Music'),
        row({ title: 'YouTube API key', val: S.settings.apiKey ? '••••' + S.settings.apiKey.slice(-4) : 'Not set', chev: true,
          onTap: () => formSheet('YouTube Data API v3 key', [{ key: 'k', label: 'API key', value: S.settings.apiKey }], v => {
            S.settings.apiKey = v.k; save.settings(); refreshAll(); toast(v.k ? 'Key saved' : 'Key removed');
          }) }),

        el('div', { class: 'section' }, 'Danger zone'),
        row({ title: 'Remove synced library', onTap: () => sheet('Remove the imported library? Your own additions stay.', [{ label: 'Remove', run: async () => { S.synced = null; await save.synced(); buildModel(); refreshAll(); toast('Synced library removed'); } }]) }),
        row({ title: 'Remove everything I added', onTap: () => sheet('Delete all songs, albums and playlists you added in the app?', [{ label: 'Delete', run: async () => { S.manual = { songs: [], albums: [], playlists: [] }; await save.manual(); buildModel(); refreshAll(); toast('Deleted'); } }]) }),

        el('div', { class: 'section' }, 'About'),
        el('div', { class: 'note' }, 'Pod keeps your library on this phone and hands playback to YouTube Music. Long-press any song, album or playlist for more options. ',
          el('a', { href: 'https://github.com/RomeoDuek/music-pod#readme', target: '_blank', rel: 'noopener' }, 'Setup guide'))
      );
    }
  };
}

/* =========================================================
   Artist catalog (built by GitHub Actions from artists.txt)
   ========================================================= */
const CATALOG_URLS = [
  'https://raw.githubusercontent.com/RomeoDuek/music-pod/main/catalog.json',
  'catalog.json'
];
async function syncCatalog(manual) {
  for (const u of CATALOG_URLS) {
    try {
      const r = await fetch(u + '?t=' + Date.now(), { cache: 'no-store' });
      if (!r.ok) continue;
      const j = await r.json();
      if (j.format !== 'pod-library') continue;
      if (S.catalog && S.catalog.exportedAt === j.exportedAt) { if (manual) toast('Artists are up to date'); return; }
      const before = S.catalog ? (S.catalog.artists || []).length : 0;
      S.catalog = j; await save.catalog();
      buildModel(); refreshAll(); checkPending();
      const n = (j.artists || []).length;
      toast(manual || !before ? `Artist catalog loaded: ${n} artists, ${(j.albums || []).length} albums` : `Artist catalog updated (${n} artists)`, 3500);
      return;
    } catch (e) { /* offline or not built yet: try next */ }
  }
  if (manual) toast('Couldn’t reach the artist catalog (offline?)');
}

/* =========================================================
   Add / remove artists from the app
   The app opens a tiny GitHub issue ("add-artist: Name"); a GitHub Action edits artists.txt,
   rebuilds catalog.json, and the app picks it up. The key only allows creating issues.
   ========================================================= */
const REPO = 'RomeoDuek/music-pod';
const listedNames = () => new Set(((S.catalog && S.catalog.artists) || []).map(a => norm(a.name)));

function askToken(then) {
  formSheet('GitHub key for adding artists', [{ key: 'k', label: 'Paste the key (starts with github_pat_)', value: S.settings.ghToken }], v => {
    S.settings.ghToken = v.k.trim(); save.settings(); refreshAll();
    if (S.settings.ghToken && then) then();
  });
}
function addArtistDialog() {
  if (!S.settings.ghToken) return tokenHelp(addArtistDialog);
  formSheet('Add artist', [{ key: 'n', label: 'Artist name, as YT Music shows it' }], v => { if (v.n) requestArtist('add', v.n); });
}
function tokenHelp(then) {
  sheet('One-time setup: let Pod add artists', [
    { label: 'I have a key — paste it', run: () => askToken(then) },
    { label: 'How do I get a key? (opens GitHub)', run: () => {
      toast('Repository: music-pod only · Permissions: Issues → Read and write · then Generate', 7000);
      window.open('https://github.com/settings/personal-access-tokens/new?name=Pod+app&description=Lets+the+Pod+app+add+artists&target_name=RomeoDuek&expires_in=366&issues=write', '_blank', 'noopener');
    } }
  ]);
}
async function requestArtist(kind, name) {
  name = name.replace(/\s+/g, ' ').trim().slice(0, 100);
  if (!name) return;
  const have = listedNames().has(norm(name));
  if (kind === 'add' && have) return toast(name + ' is already in your artists');
  if (S.pending.some(p => norm(p.name) === norm(name) && p.kind === kind)) return toast('Already on its way');
  try {
    const headers = { Authorization: 'Bearer ' + S.settings.ghToken, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' };
    const r = await fetch(`https://api.github.com/repos/${REPO}/issues`, { method: 'POST', headers,
      body: JSON.stringify({ title: `${kind}-artist: ${name}`, body: 'Sent from the Pod app.' }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403) { toast('GitHub refused the key — check it in Settings', 5000); return; }
    if (!r.ok) throw new Error(j.message || 'HTTP ' + r.status);
    // close it right away so GitHub doesn't send you notifications; the Action still runs
    fetch(`https://api.github.com/repos/${REPO}/issues/${j.number}`, { method: 'PATCH', headers, body: JSON.stringify({ state: 'closed' }) }).catch(() => {});
    S.pending.push({ kind, name, at: Date.now(), catalogAt: S.catalog && S.catalog.exportedAt });
    await save.pending(); refreshAll();
    toast(kind === 'add' ? `Adding ${name} — takes about 3–5 minutes` : `Removing ${name}…`, 4000);
    watchPending();
  } catch (e) { toast('Couldn’t send: ' + e.message, 5000); }
}
let pendingTimer = null;
function checkPending() {
  if (!S.pending.length) return;
  const names = listedNames(), now = Date.now(), keep = [];
  for (const p of S.pending) {
    const has = names.has(norm(p.name));
    const rebuilt = S.catalog && S.catalog.exportedAt !== p.catalogAt && new Date(S.catalog.exportedAt).getTime() > p.at;
    if (p.kind === 'add' && has) toast(`✓ ${p.name} added`);
    else if (p.kind === 'remove' && !has) toast(`✓ ${p.name} removed`);
    else if (p.kind === 'add' && rebuilt && now - p.at > 6 * 60e3) toast(`${p.name} wasn’t found on YT Music — check the spelling`, 6000);
    else if (now - p.at > 30 * 60e3) toast(`${p.name}: no answer from GitHub — try again later`, 5000);
    else { keep.push(p); continue; }
  }
  if (keep.length !== S.pending.length) { S.pending = keep; save.pending(); refreshAll(); }
}
function watchPending() {
  checkPending();
  if (pendingTimer || !S.pending.length) return;
  pendingTimer = setInterval(async () => {
    if (!S.pending.length) { clearInterval(pendingTimer); pendingTimer = null; return; }
    await syncCatalog(false); checkPending();
  }, 30000);
}

/* =========================================================
   My playlists (built in Pod, synced to YouTube Music)
   A YouTube playlist on your account shows up in YT Music → Library → Playlists.
   ========================================================= */
const YT_SCOPE = 'https://www.googleapis.com/auth/youtube';
const myPl = id => S.myPlaylists.find(p => p.id === id);
const savePls = () => kvSet('myPlaylists', S.myPlaylists);
const plDirty = p => !p.ytId || p.ytTitle !== p.title ||
  p.tracks.some(v => !(p.ytItems || {})[v]) || Object.keys(p.ytItems || {}).some(v => !p.tracks.includes(v));

function newPlaylist(then) {
  formSheet('New playlist', [{ key: 't', label: 'Name' }], async v => {
    if (!v.t) return;
    const p = { id: 'my_' + Date.now(), title: v.t, tracks: [], addedAt: Date.now(), ytItems: {} };
    S.myPlaylists.push(p); await savePls(); buildModel(); refreshAll();
    if (then) then(p); else toast('Created ' + p.title);
  });
}
async function addToPlaylist(p, ids) {
  const before = p.tracks.length;
  for (const id of ids) if (!p.tracks.includes(id)) p.tracks.push(id);
  await savePls(); buildModel(); refreshAll();
  const n = p.tracks.length - before;
  toast(n ? `Added ${plural(n, 'song')} to ${p.title}` : 'Already in ' + p.title);
}
function pickPlaylist(ids) {
  sheet(ids.length > 1 ? `Add ${ids.length} songs to…` : 'Add to playlist…', [
    ...S.myPlaylists.map(p => ({ label: p.title + '  (' + p.tracks.length + ')', run: () => addToPlaylist(p, ids) })),
    { label: '＋  New playlist…', run: () => newPlaylist(p => addToPlaylist(p, ids)) }
  ]);
}
function myPlaylistActions(p) {
  sheet(p.title, [
    { label: '▶  Play', run: () => playMyPlaylist(p) },
    { label: '⟳  Sync to YT Music', run: () => syncPlaylist(p) },
    { label: 'Rename', run: () => formSheet('Rename playlist', [{ key: 't', label: 'Name', value: p.title }], async v => {
      if (v.t) { p.title = v.t; await savePls(); buildModel(); refreshAll(); } }) },
    { label: '✕  Delete', run: () => sheet('Delete “' + p.title + '”?', [
      { label: 'Delete here only', run: () => deleteMyPlaylist(p, false) },
      p.ytId && { label: 'Delete here and on YT Music', run: () => deleteMyPlaylist(p, true) }
    ]) }
  ]);
}
async function deleteMyPlaylist(p, alsoYT) {
  if (alsoYT && p.ytId) {
    try { await ytCall('DELETE', 'playlists', { id: p.ytId }); }
    catch (e) { if (e.needsLogin) return googleLogin({ action: 'delete', id: p.id }); toast('YT Music: ' + e.message, 5000); return; }
  }
  S.myPlaylists = S.myPlaylists.filter(x => x !== p); await savePls();
  goBackFrom('my:' + p.id); buildModel(); refreshAll(); toast('Deleted');
}
function goBackFrom(key) { if (stack.length > 1 && stack[stack.length - 1].key === key) history.back(); }
function playMyPlaylist(p) {
  if (p.ytId) return openInYTM({ list: p.ytId }, { type: 'playlist', id: p.id });
  if (!p.tracks.length) return toast('The playlist is empty');
  toast('Not on YT Music yet — sync it to play it there. Opening in YouTube for now.', 4500);
  const https = 'https://www.youtube.com/watch_videos?video_ids=' + p.tracks.slice(0, 50).join(',');
  if (S.settings.openMode === 'app' || (S.settings.openMode === 'auto' && isAndroid))
    location.href = 'intent://' + https.replace(/^https:\/\//, '') + '#Intent;scheme=https;package=' + YT_PKG + ';S.browser_fallback_url=' + encodeURIComponent(https) + ';end';
  else window.open(https, '_blank', 'noopener');
}

/* ---------- Google sign-in (redirect flow: works inside the installed app) ---------- */
let gToken = null;
try { const t = JSON.parse(sessionStorage.getItem('podGoogle') || 'null'); if (t && t.exp > Date.now() + 60e3) gToken = t; } catch {}
function googleLogin(resume) {
  if (!S.settings.googleClientId) return googleSetupHelp();
  try { localStorage.setItem('podResume', JSON.stringify(resume || null)); } catch {}
  const back = location.origin + location.pathname;
  const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  u.search = new URLSearchParams({ client_id: S.settings.googleClientId, redirect_uri: back, response_type: 'token',
    scope: YT_SCOPE, include_granted_scopes: 'true', prompt: 'select_account' }).toString();
  location.href = u.toString();
}
function handleGoogleReturn() {
  if (!location.hash.includes('access_token') && !location.hash.includes('error=')) return null;
  const h = new URLSearchParams(location.hash.slice(1));
  history.replaceState(history.state, '', location.pathname);
  if (h.get('error')) { toast('Google sign-in cancelled'); return null; }
  gToken = { token: h.get('access_token'), exp: Date.now() + (parseInt(h.get('expires_in') || '3600', 10) * 1000) };
  try { sessionStorage.setItem('podGoogle', JSON.stringify(gToken)); } catch {}
  let resume = null;
  try { resume = JSON.parse(localStorage.getItem('podResume') || 'null'); localStorage.removeItem('podResume'); } catch {}
  return resume;
}
class YTError extends Error {}
async function ytCall(method, path, params, body) {
  if (!gToken || gToken.exp < Date.now() + 30e3) { const e = new YTError('Sign in needed'); e.needsLogin = true; throw e; }
  const u = new URL('https://www.googleapis.com/youtube/v3/' + path);
  for (const [k, v] of Object.entries(params || {})) u.searchParams.set(k, v);
  const r = await fetch(u, { method, headers: { Authorization: 'Bearer ' + gToken.token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  if (r.status === 204) return {};
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const reason = ((j.error && j.error.errors) || [])[0] || {};
    const e = new YTError(decodeHtml((j.error && j.error.message) || 'HTTP ' + r.status).replace(/<[^>]+>/g, ''));
    e.status = r.status; e.reason = reason.reason;
    if (r.status === 401) { gToken = null; e.needsLogin = true; }
    if (reason.reason === 'quotaExceeded' || reason.reason === 'dailyLimitExceeded') e.quota = true;
    throw e;
  }
  return j;
}
let syncing = false;
async function syncPlaylist(p) {
  if (syncing) return toast('Already syncing…');
  if (!S.settings.googleClientId) return googleSetupHelp();
  if (!gToken) return googleLogin({ action: 'sync', id: p.id });
  syncing = true;
  p.ytItems = p.ytItems || {};
  try {
    if (p.ytId) { // still there?
      const chk = await ytCall('GET', 'playlists', { part: 'id', id: p.ytId });
      if (!(chk.items || []).length) { p.ytId = null; p.ytItems = {}; }
    }
    if (!p.ytId) {
      const r = await ytCall('POST', 'playlists', { part: 'snippet,status' },
        { snippet: { title: p.title, description: 'Made with Pod' }, status: { privacyStatus: 'private' } });
      p.ytId = r.id; p.ytTitle = p.title; await savePls();
    } else if (p.ytTitle !== p.title) {
      await ytCall('PUT', 'playlists', { part: 'snippet' }, { id: p.ytId, snippet: { title: p.title, description: 'Made with Pod' } });
      p.ytTitle = p.title; await savePls();
    }
    const gone = Object.keys(p.ytItems).filter(v => !p.tracks.includes(v));
    for (const v of gone) {
      if (p.ytItems[v] !== 'skip') { try { await ytCall('DELETE', 'playlistItems', { id: p.ytItems[v] }); } catch (e) { if (e.status !== 404) throw e; } }
      delete p.ytItems[v]; await savePls();
    }
    const todo = p.tracks.filter(v => !p.ytItems[v]);
    let done = 0;
    for (const v of todo) {
      toast(`Syncing ${p.title}: ${++done}/${todo.length}`, 60000);
      try {
        const r = await ytCall('POST', 'playlistItems', { part: 'snippet' }, { snippet: { playlistId: p.ytId, resourceId: { kind: 'youtube#video', videoId: v } } });
        p.ytItems[v] = r.id;
      } catch (e) {
        if (e.status === 404 || e.status === 400) { p.ytItems[v] = 'skip'; toast('Skipped one unavailable song'); }
        else throw e;
      }
      await savePls();
    }
    p.syncedAt = Date.now(); await savePls(); buildModel(); refreshAll();
    toast(`✓ ${p.title} is on YT Music (Library → Playlists)`, 4000);
  } catch (e) {
    await savePls(); buildModel(); refreshAll();
    if (e.needsLogin) { syncing = false; return googleLogin({ action: 'sync', id: p.id }); }
    if (e.quota) toast('YouTube’s daily limit is used up (about 190 songs a day). Sync again tomorrow — it continues where it stopped.', 7000);
    else toast('YT Music sync failed: ' + e.message, 6000);
  } finally { syncing = false; }
}
function googleSetupHelp() {
  sheet('One-time setup: connect YouTube Music', [
    { label: 'I have a Client ID — paste it', run: () => formSheet('Google OAuth Client ID', [{ key: 'c', label: 'Ends with .apps.googleusercontent.com', value: S.settings.googleClientId }], v => {
      S.settings.googleClientId = v.c.trim(); save.settings(); refreshAll(); if (v.c) toast('Saved — now tap Sync again');
    }) },
    { label: 'Show me how (setup guide)', run: () => window.open('https://github.com/RomeoDuek/music-pod#playlists--sync-to-youtube-music', '_blank', 'noopener') }
  ]);
}
async function resumeAfterLogin(resume) {
  if (!resume) return;
  const p = myPl(resume.id); if (!p) return;
  if (resume.action === 'sync') syncPlaylist(p);
  if (resume.action === 'delete') deleteMyPlaylist(p, true);
}

async function moveTrack(p, id, dir) {
  const j = p.tracks.indexOf(id), k = j + dir;
  if (j < 0 || k < 0 || k >= p.tracks.length) return;
  [p.tracks[j], p.tracks[k]] = [p.tracks[k], p.tracks[j]];
  await savePls(); refreshAll();
}
function myPlaylistScreen(id) {
  return {
    title: (myPl(id) || {}).title || 'Playlist', key: 'my:' + id,
    build(node) {
      const p = myPl(id); if (!p) return;
      this.title = p.title;
      const tracks = p.tracks.map(v => M.songs.get(v)).filter(Boolean);
      const dirty = plDirty(p);
      const status = !p.ytId ? 'Not on YT Music yet' : dirty ? 'Changes not synced' : '✓ Synced to YT Music';
      const s = scrollArea(node);
      const cover = (tracks.find(t => t.thumb) || {}).thumb;
      s.append(el('div', { class: 'hero' }, img(cover),
        el('div', {}, el('div', { class: 't', dir: 'auto' }, p.title),
          el('div', { class: 'sub' }, plural(tracks.length, 'song') + ' · ' + status),
          el('div', { class: 'btns' },
            el('button', { class: 'pbtn', onclick: () => playMyPlaylist(p) }, '▶ Play'),
            el('button', { class: 'pbtn' + (dirty ? '' : ' alt'), onclick: () => syncPlaylist(p) }, dirty ? '⟳ Sync' : '⟳'),
            el('button', { class: 'pbtn alt', onclick: () => myPlaylistActions(p) }, '•••')))));
      if (!tracks.length) s.append(el('div', { class: 'empty' }, 'Empty. Long-press any song or album → “Add to playlist”.'));
      const ctx = p.ytId ? { type: 'playlist', id: p.ytId } : null;
      tracks.forEach((t, i) => s.append(row({ num: i + 1, title: t.title, art: t.thumb, sub: joinArtists(t.artists), val: fmtDur(t.duration),
        onTap: () => playSong(t, ctx),
        onLong: () => sheet(t.title, [
          { label: '▶  Play', run: () => playSong(t, ctx) },
          i > 0 && { label: '↑  Move up', run: () => moveTrack(p, t.id, -1) },
          i < tracks.length - 1 && { label: '↓  Move down', run: () => moveTrack(p, t.id, 1) },
          { label: '✕  Remove from playlist', run: async () => { p.tracks = p.tracks.filter(v => v !== t.id); await savePls(); buildModel(); refreshAll(); } }
        ]) })));
      if (tracks.length && p.ytId) s.append(el('div', { class: 'note' }, 'Song order changes here aren’t sent to YT Music — new songs are added at the end.'));
    }
  };
}

/* =========================================================
   Boot
   ========================================================= */
const THEMES = [
  { id: 'silver', label: 'Silver', bar: '#d9d9d9', sw: 'linear-gradient(#fbfbfb,#c6c8cc)' },
  { id: 'black', label: 'Black', bar: '#17181a', sw: 'linear-gradient(#3a3c40,#17181a)' },
  { id: 'pink', label: 'Pink', bar: '#f7b9d2', sw: 'linear-gradient(#ffe4ef,#f7b9d2)' },
  { id: 'sky', label: 'Sky blue', bar: '#a9d8f5', sw: 'linear-gradient(#e6f5ff,#a9d8f5)' },
  { id: 'mint', label: 'Mint green', bar: '#a8e6bd', sw: 'linear-gradient(#e7fbee,#a8e6bd)' },
  { id: 'aurora', label: 'Aurora ✨', bar: '#0e0c1c', sw: 'conic-gradient(#8a5cff,#00e0ff,#3cffaa,#ff4fd8,#8a5cff)' }
];
function applyTheme() {
  const t = THEMES.find(x => x.id === S.settings.theme) || THEMES[0];
  document.documentElement.dataset.theme = t.id;
  $('meta[name=theme-color]').setAttribute('content', t.bar);
}
function themePicker() {
  const sh = $('#sheet');
  const close = () => { sh.hidden = true; sh.innerHTML = ''; };
  const panel = el('div', { class: 'panel' }, el('h3', {}, 'Theme'),
    ...THEMES.map(t => row({ title: t.label, val: t.id === S.settings.theme ? '✓' : null,
      right: el('span', { class: 'swatch', style: 'background:' + t.sw }),
      onTap: () => { S.settings.theme = t.id; save.settings(); applyTheme(); close(); refreshAll(); } })),
    row({ title: 'Cancel', onTap: close }));
  sh.innerHTML = ''; sh.append(panel); sh.hidden = false;
  sh.onclick = e => { if (e.target === sh) close(); };
}
(async function boot() {
  try { await loadState(); } catch (e) { console.error(e); toast('Storage unavailable — data won’t be saved'); }
  applyTheme();
  buildModel();
  const resume = handleGoogleReturn();
  history.replaceState({ depth: 1 }, '');
  push(homeScreen(), { animate: false });
  syncCatalog().then(watchPending);
  if (resume) setTimeout(() => resumeAfterLogin(resume), 400);
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
