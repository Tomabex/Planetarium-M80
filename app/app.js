'use strict';
/* Navigateur vidéo — planétarium. Application 100 % locale : les dossiers sont lus
   directement sur l'ordinateur (File System Access API, Chrome / Edge). */

const $ = (id) => document.getElementById(id);
const IMG_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const VID_EXT = ['.mp4', '.m4v', '.mov', '.webm', '.mkv', '.avi'];
const canal = new BroadcastChannel('planetarium');

const etat = {
  dirs: { videos: null, images: null },
  tuiles: [],
  generation: 0,
  urlsVignettes: [],
  urlVideo: null,
};

/* ================= Stockage (IndexedDB) ================= */
let _db;
function db() {
  _db ||= new Promise((res, rej) => {
    const r = indexedDB.open('planetarium-navigateur', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('meta'); };
    r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); _db = null; }; res(r.result); };
    r.onerror = () => rej(r.error);
  });
  return _db;
}
async function idbGet(store, key) {
  const d = await db();
  return new Promise((res, rej) => { const q = d.transaction(store).objectStore(store).get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
async function idbSet(store, key, val) {
  const d = await db();
  return new Promise((res, rej) => { const t = d.transaction(store, 'readwrite'); t.objectStore(store).put(val, key); t.oncomplete = res; t.onerror = () => rej(t.error); });
}

/* ================= Utilitaires ================= */
const ext = (n) => { const i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i).toLowerCase(); };
const sansExt = (n) => { const i = n.lastIndexOf('.'); return i < 0 ? n : n.slice(0, i); };
const sansResolution = (s) => s.replace(/_\d+x\d+$/i, '').trim();   // "aurores espace_2160x2160" -> "aurores espace"
const cle = (s) => sansResolution(s).toLowerCase();
const normaliser = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function formaterDuree(s) {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

let minErr;
function montrerErreur(t) { const e = $('erreur'); e.textContent = t; e.style.display = 'block'; clearTimeout(minErr); minErr = setTimeout(cacherErreur, 9000); }
function cacherErreur() { $('erreur').style.display = 'none'; }

/* ================= Analyse des vidéos MP4 (durée + piste audio) ================= */
async function lireOctets(file, debut, n) { return new Uint8Array(await file.slice(debut, debut + n).arrayBuffer()); }

function* boites(buf, debut = 0, fin = buf.length) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = debut;
  while (p + 8 <= fin) {
    let len = dv.getUint32(p), ent = 8;
    const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
    if (len === 1) { len = Number(dv.getBigUint64(p + 8)); ent = 16; } else if (len === 0) len = fin - p;
    if (len < ent || p + len > fin) return;
    yield { type, debut: p + ent, fin: p + len };
    p += len;
  }
}

function analyserMoov(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let duree = 0, audio = false;
  for (const b of boites(buf)) {
    if (b.type === 'mvhd') {
      let ts, d;
      if (buf[b.debut] === 1) { ts = dv.getUint32(b.debut + 20); d = Number(dv.getBigUint64(b.debut + 24)); }
      else { ts = dv.getUint32(b.debut + 12); d = dv.getUint32(b.debut + 16); }
      duree = ts ? d / ts : 0;
    } else if (b.type === 'trak') {
      for (const m of boites(buf, b.debut, b.fin)) if (m.type === 'mdia')
        for (const x of boites(buf, m.debut, m.fin)) if (x.type === 'hdlr') {
          const t = String.fromCharCode(...buf.slice(x.debut + 8, x.debut + 12));
          if (t === 'soun') audio = true;
        }
    }
  }
  return { d: duree, a: audio };
}

async function analyserMp4(file) {
  let pos = 0;
  while (pos + 8 <= file.size) {
    const h = await lireOctets(file, pos, 16);
    const dv = new DataView(h.buffer);
    let len = dv.getUint32(0), ent = 8;
    const type = String.fromCharCode(h[4], h[5], h[6], h[7]);
    if (len === 1) { len = Number(dv.getBigUint64(8)); ent = 16; } else if (len === 0) len = file.size - pos;
    if (len < ent) return null;
    if (type === 'moov') {
      if (len > 128 * 1024 * 1024) return null;
      return analyserMoov(await lireOctets(file, pos + ent, len - ent));
    }
    pos += len;
  }
  return null;
}

// Autres formats : durée seule, via le lecteur du navigateur (présence d'audio inconnue).
function analyserParLecteur(file) {
  return new Promise((res) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(file);
    const fin = (r) => { URL.revokeObjectURL(url); v.removeAttribute('src'); res(r); };
    v.preload = 'metadata';
    v.onloadedmetadata = () => fin({ d: isFinite(v.duration) ? v.duration : 0, a: null });
    v.onerror = () => fin(null);
    v.src = url;
  });
}

async function analyser(handle) {
  const file = await handle.getFile();
  const k = `${handle.name}|${file.size}|${file.lastModified}`;
  const connu = await idbGet('meta', k);
  if (connu) return connu;
  let r = null;
  try { r = ['.mp4', '.m4v', '.mov'].includes(ext(handle.name)) ? await analyserMp4(file) : null; } catch { r = null; }
  r ||= await analyserParLecteur(file);
  if (r) await idbSet('meta', k, r);
  return r;
}

/* ================= Dossiers ================= */
async function lister(dossier, extensions) {
  return (await dossier.fichiers()).filter((f) => extensions.includes(ext(f.name)));
}

async function construireListe() {
  const images = etat.dirs.images ? await lister(etat.dirs.images, IMG_EXT) : [];
  const videos = etat.dirs.videos ? await lister(etat.dirs.videos, VID_EXT) : [];
  const m = new Map();
  const entree = (k, nom) => { if (!m.has(k)) m.set(k, { name: nom, image: null, video: null }); return m.get(k); };
  for (const h of images) { const s = sansResolution(sansExt(h.name)); entree(cle(s), s).image = h; }
  for (const h of videos) { const s = sansResolution(sansExt(h.name)); const e = entree(cle(s), s); e.video ||= h; }
  const items = [...m.values()];
  items.sort((a, b) => a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' }));
  return { items, nbVideos: videos.length, nbImages: images.length };
}

async function actualiser() {
  const gen = ++etat.generation;
  etat.urlsVignettes.forEach((u) => URL.revokeObjectURL(u)); etat.urlsVignettes = [];
  $('accueil').classList.remove('on');
  let liste;
  try { liste = await construireListe(); }
  catch (e) { montrerErreur('Impossible de lire les dossiers : ' + e.message); return; }
  if (gen !== etat.generation) return;

  const grille = $('grille');
  grille.replaceChildren();
  etat.tuiles = liste.items.map(creerTuile);
  etat.tuiles.forEach((t) => grille.appendChild(t.el));
  filtrer();
  marquerActif();

  const sansV = liste.items.filter((i) => !i.video).length;
  const sansI = liste.items.filter((i) => !i.image).length;
  const b = $('bilan');
  b.className = '';
  b.textContent = `${liste.nbVideos} vidéo(s), ${liste.nbImages} vignette(s)` +
    (sansV ? ` — ${sansV} vignette(s) sans vidéo` : '') + (sansI ? ` — ${sansI} vidéo(s) sans vignette` : '');
  if (!liste.items.length) b.className = 'ko';
  $('vide').classList.toggle('on', !liste.items.length && !!(etat.dirs.videos || etat.dirs.images));

  lancerAnalyses(gen);
}

async function lancerAnalyses(gen) {
  const file = etat.tuiles.filter((t) => t.it.video);
  let i = 0;
  const travailleur = async () => {
    while (i < file.length && gen === etat.generation) {
      const t = file[i++];
      try { const r = await analyser(t.it.video); if (r && gen === etat.generation) appliquerInfos(t, r); } catch { /* fichier illisible */ }
    }
  };
  await Promise.all([travailleur(), travailleur(), travailleur(), travailleur()]);
}

const ICONE_SON = '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 8v8a4.5 4.5 0 0 0 2.5-4zM14 3.2v2.1a7 7 0 0 1 0 13.4v2.1a9 9 0 0 0 0-17.6z"/></svg>';

function appliquerInfos(t, r) {
  t.sec = r.d || 0;
  if (r.d > 0) t.duree.textContent = formaterDuree(r.d);
  if (r.a) { t.son.innerHTML = ICONE_SON; t.son.title = 'Cette vidéo a une bande son'; }
}

/* ================= Grille ================= */
function creerTuile(it) {
  const el = document.createElement('button');
  el.className = 'tuile' + (it.image ? '' : ' sans-image') + (it.video ? '' : ' sans-video');
  el.title = it.video ? it.name : it.name + ' — vidéo introuvable';
  if (it.image) {
    const img = document.createElement('img');
    img.loading = 'lazy'; img.decoding = 'async'; img.alt = '';
    it.image.getFile().then((f) => { const u = URL.createObjectURL(f); etat.urlsVignettes.push(u); img.src = u; }).catch(() => {});
    el.appendChild(img);
  }
  const son = document.createElement('span'); son.className = 'pastille son';
  const duree = document.createElement('span'); duree.className = 'pastille duree';
  const titre = document.createElement('div'); titre.className = 'titre'; titre.textContent = it.name;
  el.append(son, duree, titre);
  el.addEventListener('click', () => { if (it.video) lancer(it); });
  return { el, it, son, duree, sec: 0, cle: normaliser(it.name) };
}

function filtrer() {
  const q = normaliser($('recherche').value.trim());
  for (const t of etat.tuiles) t.el.style.display = !q || t.cle.includes(q) ? '' : 'none';
}
$('recherche').addEventListener('input', filtrer);

/* ================= Chronomètre (un clic : remise à zéro et départ) ================= */
(() => {
  const aff = document.querySelector('#chrono .c-temps');
  let depart = 0, id = null;
  const p = (n) => String(n).padStart(2, '0');
  const maj = () => {
    const s = Math.floor((performance.now() - depart) / 1000);
    aff.textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor(s % 3600 / 60))}:${p(s % 60)}`;
  };
  $('chrono').addEventListener('click', () => { depart = performance.now(); maj(); clearInterval(id); id = setInterval(maj, 200); });
})();

/* ================= Fenêtre de projection ================= */
let fenetre = null, ecranPret = false, pleinEcranOk = false, commandeEnAttente = null;
let courant = null, enPause = false, duree = 0, glisse = false;
let detailsEcrans = null;

function majEtatEcran() {
  if (moteur() === 'vlc') { const e = $('etatEcran'); e.className = ''; e.textContent = 'Lecteur : VLC'; return; }
  const ouverte = fenetre && !fenetre.closed;
  if (!ouverte) {
    ecranPret = false; pleinEcranOk = false;
    if (courant && !commandeEnAttente) { courant = null; majBarre(0); marquerActif(); }   // fenêtre fermée à la main
  }
  const e = $('etatEcran');
  e.className = ouverte && ecranPret && !pleinEcranOk ? 'attention' : (ouverte ? 'ok' : '');
  e.textContent = !ouverte ? 'Projection : prête'
    : !ecranPret ? 'Projection : ouverture…'
    : pleinEcranOk ? 'Projection en plein écran' : 'Cliquez dans la fenêtre de projection';
}
setInterval(majEtatEcran, 1000);

// Écrans (API Window Management de Chrome / Edge) : nécessaire pour viser l'écran principal.
async function detecterEcrans() {
  if (!('getScreenDetails' in window)) return null;
  try { detailsEcrans = await window.getScreenDetails(); } catch { detailsEcrans = null; }
  return detailsEcrans;
}
const cleEcran = (s) => `${s.left},${s.top}`;
const nomEcran = (s, i) => `${s.label || 'Écran ' + (i + 1)} — ${s.width}×${s.height}${s.isPrimary ? ' (principal)' : ''}`;

function ecranProjection() {
  if (!detailsEcrans) return null;
  const pref = localStorage.getItem('ecranProjection');
  return (pref && detailsEcrans.screens.find((s) => cleEcran(s) === pref))
    || detailsEcrans.screens.find((s) => s.isPrimary) || detailsEcrans.screens[0];
}

async function ouvrirFenetre() {
  if (fenetre && !fenetre.closed) { fenetre.focus(); return; }
  if (!detailsEcrans) await detecterEcrans();
  const s = ecranProjection();
  const pos = s ? `left=${s.left},top=${s.top},width=${s.width},height=${s.height}` : 'left=40,top=40,width=1280,height=720';
  ecranPret = false; pleinEcranOk = false;
  // « fullscreen » : le navigateur ouvre directement la fenêtre en plein écran sur l'écran visé (si l'accès aux écrans est autorisé)
  fenetre = window.open('player.html', 'planetarium-projection', 'popup,fullscreen=yes,' + pos);
  if (!fenetre) montrerErreur('Le navigateur a bloqué la fenêtre de projection : autorisez les pop-ups pour ce site.');
  else if (!s) montrerErreur('Écran principal non détecté : autorisez l\'accès aux écrans (Réglages → Détecter les écrans).');
  majEtatEcran();
}
function fermerFenetre() {
  if (fenetre && !fenetre.closed) { envoyer({ type: 'close' }); const f = fenetre; setTimeout(() => { try { f.close(); } catch {} }, 300); }
  fenetre = null; ecranPret = false; pleinEcranOk = false; majEtatEcran();
}

async function remplirEcrans() {
  const sel = $('selEcran');
  const d = detailsEcrans || await detecterEcrans();
  if (!d) { $('noteEcran').textContent = 'Détection des écrans indisponible ou refusée : la fenêtre s\'ouvrira à une position par défaut.'; return; }
  $('noteEcran').textContent = '';
  sel.replaceChildren();
  d.screens.forEach((s, i) => { const o = document.createElement('option'); o.value = cleEcran(s); o.textContent = nomEcran(s, i); sel.appendChild(o); });
  sel.value = cleEcran(ecranProjection());
}
$('btnEcrans').addEventListener('click', remplirEcrans);
$('selEcran').addEventListener('change', () => localStorage.setItem('ecranProjection', $('selEcran').value));

const envoyer = (o) => canal.postMessage({ from: 'control', ...o });

async function lancer(it) {
  cacherErreur();
  if (moteur() === 'vlc') { lancerVlc(it); return; }
  // La fenêtre doit s'ouvrir pendant le geste de l'utilisateur : on la lance avant toute attente.
  const ouverture = (!fenetre || fenetre.closed) ? ouvrirFenetre() : null;
  let file;
  try { file = await it.video.getFile(); }
  catch { montrerErreur('Impossible d\'ouvrir « ' + it.video.name + ' » (dossier non autorisé ou fichier déplacé).'); await ouverture; fermerFenetre(); return; }
  const ancienne = etat.urlVideo;
  etat.urlVideo = URL.createObjectURL(file);
  if (ancienne) setTimeout(() => URL.revokeObjectURL(ancienne), 2000);

  const cmd = { type: 'play', src: etat.urlVideo, name: it.name };
  courant = it.name; enPause = false; duree = 0;
  majBarre(0); marquerActif();
  if (ouverture) await ouverture;
  if (fenetre && !fenetre.closed && ecranPret) { envoyer(cmd); return; }
  commandeEnAttente = cmd;
  if (fenetre && !fenetre.closed) canal.postMessage({ from: 'control', type: 'ping' });
}

canal.onmessage = ({ data: m }) => {
  if (m.from !== 'display') return;
  if (m.type === 'hello') {
    ecranPret = true; pleinEcranOk = !!m.fs; majEtatEcran();
    if (commandeEnAttente) { envoyer(commandeEnAttente); commandeEnAttente = null; }
  } else if (m.type === 'state') {
    ecranPret = true; pleinEcranOk = !!m.fs;
    if (m.name && m.playing) { courant = m.name; enPause = m.paused; duree = m.duration; if (!glisse) majBarre(m.t); }
    else if (!commandeEnAttente && courant && !m.playing) { courant = null; majBarre(0); setTimeout(fermerFenetre, 400); }
    marquerActif();
  } else if (m.type === 'needclick') {
    montrerErreur('Cliquez une fois dans la fenêtre de projection (plein écran + lecture). Ensuite, tout démarrera seul.');
  } else if (m.type === 'error') {
    montrerErreur(m.message); courant = null; majBarre(0); marquerActif(); setTimeout(fermerFenetre, 600);
  } else if (m.type === 'closed') {
    ecranPret = false; pleinEcranOk = false; majEtatEcran();
  }
};

function marquerActif() {
  for (const t of etat.tuiles) t.el.classList.toggle('actif', t.it.name === courant);
  const on = !!courant;
  const vlc = moteur() === 'vlc';
  $('btnPause').disabled = !on || vlc; $('btnStop').disabled = !on; $('seek').disabled = !on || vlc;
  $('btnPause').textContent = enPause ? '▶' : '⏸';
  $('lecture').textContent = courant || 'Aucune lecture';
  $('lecture').classList.toggle('rien', !on);
}
function majBarre(t) {
  $('seek').value = duree ? Math.round((t / duree) * 1000) : 0;
  $('temps').textContent = `${formaterDuree(courant ? t : 0)} / ${formaterDuree(courant ? duree : 0)}`;
}
function basculerPause() { if (courant) envoyer({ type: enPause ? 'resume' : 'pause' }); }
function arreter() {
  if (!courant && !commandeEnAttente) return;
  if (moteur() === 'vlc') { arreterVlc(); return; }
  commandeEnAttente = null; envoyer({ type: 'stop' }); courant = null; majBarre(0); marquerActif();
  setTimeout(fermerFenetre, 400);
}
$('btnPause').addEventListener('click', basculerPause);
$('btnStop').addEventListener('click', arreter);
$('seek').addEventListener('input', () => { glisse = true; $('temps').textContent = `${formaterDuree($('seek').value / 1000 * duree)} / ${formaterDuree(duree)}`; });
$('seek').addEventListener('change', () => { envoyer({ type: 'seek', t: $('seek').value / 1000 * duree }); glisse = false; });

document.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT' && e.target.type === 'search') { if (e.key === 'Escape') e.target.blur(); return; }
  if ($('reglages').open) return;
  if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); basculerPause(); }
  else if (e.key === 'Escape') arreter();
});

/* ================= Réglages : choix des dossiers ================= */
const PERM = { mode: 'read' };
const AVEC_API = 'showDirectoryPicker' in window;   // sinon : repli <input webkitdirectory> (à rechoisir à chaque ouverture)

function dossierDepuisHandle(h) {
  return { name: h.name, handle: h, async fichiers() {
    const out = [];
    for await (const [nom, e] of h.entries()) if (e.kind === 'file') out.push({ name: nom, getFile: () => e.getFile() });
    return out;
  } };
}
function dossierDepuisFichiers(nom, fichiers) {
  return { name: nom, async fichiers() { return fichiers.map((f) => ({ name: f.name, getFile: async () => f })); } };
}
function choisirFichiersDossier() {
  return new Promise((res) => {
    const i = document.createElement('input');
    i.type = 'file'; i.webkitdirectory = true; i.multiple = true;
    i.addEventListener('change', () => res([...i.files]));
    i.addEventListener('cancel', () => res(null));
    i.click();
  });
}
async function choisirHandle(identifiant) {
  try { return await window.showDirectoryPicker({ id: identifiant, mode: 'read' }); }
  catch (e) { if (e.name !== 'AbortError') montrerErreur(e.message); return null; }
}
async function sousDossier(parent, noms) {
  for await (const [nom, e] of parent.entries()) if (e.kind === 'directory' && noms.includes(normaliser(nom))) return e;
  return null;
}

function afficherNoms() {
  for (const [k, id] of [['videos', 'nomVideos'], ['images', 'nomImages']]) {
    const el = $(id), d = etat.dirs[k];
    el.textContent = d ? d.name : 'Non défini';
    el.classList.toggle('def', !!d);
  }
}
async function enregistrerDossiers() {
  await idbSet('kv', 'videos', etat.dirs.videos?.handle || null);
  await idbSet('kv', 'images', etat.dirs.images?.handle || null);
  afficherNoms();
}
async function appliquerChoix() {
  await enregistrerDossiers();
  $('bandeau').classList.remove('on');
  await actualiser();
}

const NOMS_VIDEOS = ['videos', 'video'], NOMS_IMAGES = ['images', 'image', 'vignettes'];

async function choisirDefini(kind) {
  let d;
  if (AVEC_API) { const h = await choisirHandle('navigateur-' + kind); if (!h) return; d = dossierDepuisHandle(h); }
  else {
    const fs = await choisirFichiersDossier();
    if (!fs || !fs.length) return;
    d = dossierDepuisFichiers(fs[0].webkitRelativePath.split('/')[0], fs.filter((f) => f.webkitRelativePath.split('/').length === 2));
  }
  etat.dirs[kind] = d;
  await appliquerChoix();
}

async function choisirRacine() {
  let v = null, i = null, nomRacine = '';
  if (AVEC_API) {
    const racine = await choisirHandle('navigateur-racine');
    if (!racine) return;
    nomRacine = racine.name;
    const hv = await sousDossier(racine, NOMS_VIDEOS), hi = await sousDossier(racine, NOMS_IMAGES);
    v = hv && dossierDepuisHandle(hv); i = hi && dossierDepuisHandle(hi);
  } else {
    const fs = await choisirFichiersDossier();
    if (!fs || !fs.length) return;
    nomRacine = fs[0].webkitRelativePath.split('/')[0];
    const groupes = new Map();
    for (const f of fs) {
      const p = f.webkitRelativePath.split('/');
      if (p.length !== 3) continue;
      if (!groupes.has(p[1])) groupes.set(p[1], []);
      groupes.get(p[1]).push(f);
    }
    const trouver = (noms) => { for (const [n, l] of groupes) if (noms.includes(normaliser(n))) return dossierDepuisFichiers(n, l); return null; };
    v = trouver(NOMS_VIDEOS); i = trouver(NOMS_IMAGES);
  }
  if (!v && !i) {
    $('bilan').className = 'ko';
    $('bilan').textContent = 'Aucun sous-dossier « vidéos » ni « images » trouvé dans « ' + nomRacine + ' ». Choisissez les dossiers un par un.';
    return;
  }
  if (v) etat.dirs.videos = v;
  if (i) etat.dirs.images = i;
  await appliquerChoix();
}

async function reautoriser() {
  let ok = true;
  for (const d of Object.values(etat.dirs)) if (d?.handle && (await d.handle.requestPermission(PERM)) !== 'granted') ok = false;
  if (ok) { $('bandeau').classList.remove('on'); await actualiser(); }
  else montrerErreur('Autorisation refusée.');
}

/* ----- Lecteur : navigateur ou VLC (via l'assistant Windows, lien m80vlc://) ----- */
const moteur = () => (localStorage.getItem('moteur') === 'vlc' ? 'vlc' : 'navigateur');
const suiviVlc = { id: null, debut: 0 };

function lancerProtocole(cmd, params = {}) {
  const q = Object.entries(params).filter(([, v]) => v).map(([k, v]) => k + '=' + encodeURIComponent(v)).join('&');
  const a = document.createElement('a');
  a.href = 'm80vlc://' + cmd + (q ? '?' + q : '');
  a.click();
}

function lancerVlc(it) {
  const dossier = (localStorage.getItem('cheminVideos') || '').trim().replace(/[\\/]+$/, '');
  if (!dossier) { montrerErreur('Mode VLC : indiquez le chemin complet du dossier des vidéos dans Réglages.'); return; }
  lancerProtocole('play', { file: dossier + '\\' + it.video.name, vlc: (localStorage.getItem('cheminVlc') || '').trim() });
  const tuile = etat.tuiles.find((t) => t.it === it);
  courant = it.name; enPause = false; duree = (tuile && tuile.sec) || 0;
  suiviVlc.debut = performance.now();
  clearInterval(suiviVlc.id);
  suiviVlc.id = setInterval(() => {   // VLC ne renvoie rien : on suit le temps écoulé d'après la durée connue
    const t = (performance.now() - suiviVlc.debut) / 1000;
    if (duree && t >= duree + 1) { clearInterval(suiviVlc.id); courant = null; majBarre(0); marquerActif(); return; }
    majBarre(duree ? Math.min(t, duree) : t);
  }, 250);
  majBarre(0); marquerActif();
}

function arreterVlc() {
  clearInterval(suiviVlc.id);
  lancerProtocole('stop');
  courant = null; majBarre(0); marquerActif();
}

function majReglagesLecteur() {
  const vlc = moteur() === 'vlc';
  document.querySelector('input[name=moteur][value=' + (vlc ? 'vlc' : 'navigateur') + ']').checked = true;
  $('blocVlc').style.display = vlc ? 'grid' : 'none';
  $('blocEcran').style.display = vlc ? 'none' : 'grid';
  $('cheminVideos').value = localStorage.getItem('cheminVideos') || '';
  $('cheminVlc').value = localStorage.getItem('cheminVlc') || '';
  majEtatEcran(); marquerActif();
}
document.querySelectorAll('input[name=moteur]').forEach((r) => r.addEventListener('change', () => {
  localStorage.setItem('moteur', r.value); majReglagesLecteur();
}));
$('cheminVideos').addEventListener('input', () => localStorage.setItem('cheminVideos', $('cheminVideos').value));
$('cheminVlc').addEventListener('input', () => localStorage.setItem('cheminVlc', $('cheminVlc').value));
$('btnTestVlc').addEventListener('click', () => lancerProtocole('test', { vlc: (localStorage.getItem('cheminVlc') || '').trim() }));

function ouvrirReglages() {
  majReglagesLecteur();
  afficherNoms();
  $('noteRepli').style.display = AVEC_API ? 'none' : 'block';
  $('reglages').showModal();
  if (detailsEcrans) remplirEcrans();
}
$('btnReglages').addEventListener('click', ouvrirReglages);
$('btnAccueil').addEventListener('click', ouvrirReglages);
$('btnRacine').addEventListener('click', choisirRacine);
$('btnVideos').addEventListener('click', () => choisirDefini('videos'));
$('btnImages').addEventListener('click', () => choisirDefini('images'));
$('btnActualiser').addEventListener('click', actualiser);
$('btnAutoriser').addEventListener('click', reautoriser);

// Permet aux tests de fournir des dossiers sans passer par le sélecteur.
async function definirDossiers(videos, images) {
  etat.dirs.videos = dossierDepuisHandle(videos); etat.dirs.images = dossierDepuisHandle(images);
  await appliquerChoix();
}

/* ================= Démarrage ================= */
const taille = $('taille');
taille.value = localStorage.getItem('taille') || 200;
const appliquerTaille = () => { document.documentElement.style.setProperty('--taille', taille.value + 'px'); localStorage.setItem('taille', taille.value); };
taille.addEventListener('input', appliquerTaille); appliquerTaille();

window.addEventListener('beforeunload', () => { if (fenetre && !fenetre.closed) fenetre.close(); });

async function demarrer() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!AVEC_API) { $('accueil').classList.add('on'); return; }   // pas de mémorisation possible : on attend un choix
  for (const k of ['videos', 'images']) { const h = await idbGet('kv', k); etat.dirs[k] = h ? dossierDepuisHandle(h) : null; }
  afficherNoms();
  const defs = Object.values(etat.dirs).filter(Boolean);
  if (!defs.length) { $('accueil').classList.add('on'); return; }
  const droits = await Promise.all(defs.map((d) => d.handle.queryPermission(PERM)));
  if (droits.every((x) => x === 'granted')) await actualiser();
  else $('bandeau').classList.add('on');
}
demarrer();
