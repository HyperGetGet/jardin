/* Mon Jardin — synchronisation entre appareils (Firebase), v2.
   Accès
   - Le propriétaire (Gaétan) se connecte avec Google. Lui seul accepte, retire ou réinitialise les appareils.
   - Un autre appareil demande un code à 6 caractères ; Gaétan l'accepte depuis son téléphone ou son PC.
   - Chaque appareil relié garde une clé secrète ; la base n'en connaît que l'empreinte (SHA-256).
     Si l'appareil perd sa connexion anonyme, il se re-relie seul en prouvant qu'il connaît sa clé.
   Données
   - Un document par élément, avec une révision : l'envoi se fait en transaction et n'écrit que si la
     révision du serveur est celle dont la modification est partie. Sinon : conflit visible, rien d'écrasé.
   - La file d'envoi vit dans IndexedDB (dans la même transaction que la modification locale).
   - Le curseur de réception n'avance qu'après l'enregistrement durable du lot reçu. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInAnonymously, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, query, where, writeBatch, setDoc, getDoc, getDocs, deleteDoc, updateDoc, deleteField, runTransaction, serverTimestamp, terminate, clearIndexedDbPersistence } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js';

const st = { user: null, etat: 'off', err: null, quand: 0, recu: 0, demandes: [], proprio: false, reinit: false };
let H = null, db = null, auth = null, unsub = [], busy = false, again = false, tRetry = null, essais = 0, volontaire = false, complet = false, force = false, tAttente = null, enLiaison = false;
const item = id => doc(db, 'jd', 'data', 'items', id);
const LISTE = () => doc(db, 'acces', 'liste');
const T = () => H.etat();
const TYPE = () => /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'Téléphone' : 'Ordinateur';
const MAX_OCTETS = 900000; /* marge sous la limite de 1 Mio d'un document Firestore */
const JOUR = 20 * 3600000;

function cleDe() { const s = T(); if (!s.cle) { const a = new Uint8Array(16); crypto.getRandomValues(a); s.cle = Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); H.sauver(); } return s.cle; }
async function empreinte(k) { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(k)); return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join(''); }
function nouveauCode() { const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', a = new Uint8Array(6); crypto.getRandomValues(a); return Array.from(a, x => abc[x % abc.length]).join(''); }
const octets = s => new TextEncoder().encode(s).length;
const horsLigne = e => e && ['unavailable', 'failed-precondition', 'deadline-exceeded', 'cancelled'].includes(e.code) || !navigator.onLine;

let vuEnvoye = 0;
function presence() {
  const u = auth && auth.currentUser; if (!u || Date.now() - vuEnvoye < 10 * 60000) return; vuEnvoye = Date.now();
  setDoc(doc(db, 'appareils', u.uid), { type: TYPE(), profil: H.profil(), v: H.version(), vu: serverTimestamp(), proprio: !u.isAnonymous }).catch(() => {});
}

function stop() { unsub.forEach(f => { try { f(); } catch (e) {} }); unsub = []; }
function plusTard() { if (tRetry) return; const d = Math.min(300000, 15000 * Math.pow(2, essais++)); tRetry = setTimeout(() => { tRetry = null; relance(); }, d); }
function relance() { if (tRetry) { clearTimeout(tRetry); tRetry = null; } if (auth && auth.currentUser) { stop(); listen(); } }
function fail(e) {
  const refuse = e && e.code === 'permission-denied', u = auth && auth.currentUser, s = T();
  if (refuse && u && u.isAnonymous && s.lie) { st.etat = 'retire'; s.lie = false; s.init = false; H.sauver(); stop(); H.statut(); return; }
  st.etat = refuse ? 'refuse' : 'erreur'; st.err = e && (e.code || e.message) || 'erreur';
  if (refuse) { s.init = false; H.sauver(); }
  stop(); plusTard(); H.statut();
}

/* --- Réception --- */
function listen() {
  const s = T();
  complet = force || Date.now() - (s.full || 0) > JOUR; /* relecture complète au moins une fois par jour */
  const depuis = new Date(complet ? 0 : Math.max(0, (s.last || 0) - 2000));
  st.etat = 'connexion'; H.statut();
  let enCours = Promise.resolve(), actif = true;
  unsub.push(() => { actif = false; });
  unsub.push(onSnapshot(query(collection(db, 'jd', 'data', 'items'), where('s', '>', depuis)), { includeMetadataChanges: true }, snap => {
    /* Les lots sont appliqués un par un, dans l'ordre d'arrivée. */
    const docs = []; let mx = 0;
    snap.docChanges().forEach(c => { if (c.type === 'removed' || c.doc.metadata.hasPendingWrites) return; const v = c.doc.data(), t = v.s && v.s.toMillis ? v.s.toMillis() : 0; docs.push({ id: c.doc.id, k: v.k, d: v.d, rev: Number.isInteger(v.rev) ? v.rev : 0, x: !!v.x }); mx = Math.max(mx, t); });
    const serveur = !snap.metadata.fromCache;
    enCours = enCours.then(async () => {
      if (!actif) return;
      const s = T();
      let r;
      try { r = await H.appliquer(docs); }
      catch (e) { if (!actif) return; st.etat = 'erreur'; st.err = 'Enregistrement local impossible : ' + (e && e.message || e); H.statut(); stop(); plusTard(); return; }
      if (!actif) return;
      if (r.rejets && r.rejets.length) { s.rejets = Array.from(new Set([...(s.rejets || []), ...r.rejets])).slice(-50); }
      if (mx > (s.last || 0)) s.last = mx;
      if (serveur) {
        s.init = true; st.etat = 'ok'; st.recu = Date.now(); st.err = null; essais = 0;
        if (complet) { s.full = Date.now(); complet = false; force = false; if (!r.rejets || !r.rejets.length) s.rejets = []; }
        presence();
      }
      if (!H.sauver()) { st.etat = 'erreur'; st.err = 'Stockage de l’appareil plein ou bloqué'; }
      if (r.n) H.distant(r.n);
      H.statut(); if (serveur) push();
    });
  }, fail));
  if (st.proprio) unsub.push(onSnapshot(collection(db, 'demandes'), snap => {
    const dem = []; snap.forEach(d => { const v = d.data(); dem.push({ code: d.id, de: v.de, uid: v.uid, type: v.type, quand: v.quand && v.quand.toMillis ? v.quand.toMillis() : 0 }); });
    const vieilles = dem.filter(d => d.quand && Date.now() - d.quand > 30 * 60000);
    vieilles.forEach(d => deleteDoc(doc(db, 'demandes', d.code)).catch(() => {}));
    st.demandes = dem.filter(d => !vieilles.includes(d)); H.statut();
  }, () => {}));
}

/* --- Envoi --- */
const sansMeta = d => { try { const o = JSON.parse(d); delete o.updatedAt; delete o.updatedBy; delete o._rev; return JSON.stringify(o, (_k,v) =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v); } catch (e) { return d; } };
async function push() {
  const s = T(); if (!s || !st.user || !s.init || !db || !auth.currentUser || st.etat === 'retire') return;
  if (busy) { again = true; return; } busy = true;
  const travail = async () => {
    const file = await H.file(); if (!file.length) return;
    const uid = auth.currentUser.uid, lots = [], bloques = [];
    let lot = [], taille = 0;
    for (const e of file) {
      const rec = await H.lire(e.store, e.rid);
      if (!rec) { bloques.push({ e, etat: 'vide' }); continue; }
      const envoi = Object.assign({}, rec); delete envoi._rev;
      const d = JSON.stringify(envoi), n = octets(d);
      if (n > MAX_OCTETS) { bloques.push({ e, etat: 'tropGros', octets: n }); continue; }
      if (lot.length >= 20 || taille + n > 8e6) { lots.push(lot); lot = []; taille = 0; }
      lot.push({ e, d, x: !!rec.deleted }); taille += n;
    }
    if (lot.length) lots.push(lot);
    if (bloques.length) await H.accuse(bloques);
    for (const l of lots) {
      const res = await runTransaction(db, async tx => {
        const snaps = await Promise.all(l.map(x => tx.get(item(x.e.store + '__' + x.e.rid))));
        const out = [];
        l.forEach((x, i) => {
          const srv = snaps[i].exists() ? snaps[i].data() : null, srvRev = srv && Number.isInteger(srv.rev) ? srv.rev : 0;
          if (srv && x.e.siAbsent) { out.push({ e: x.e, etat: 'distant', srv: { d: srv.d, rev: srvRev, x: !!srv.x } }); return; }
          if ((srv ? srvRev : 0) === (x.e.base || 0)) {
            tx.set(item(x.e.store + '__' + x.e.rid), { k: x.e.store, d: x.d, x: x.x, rev: srvRev + 1, s: serverTimestamp(), by: H.profil(), uid });
            out.push({ e: x.e, etat: 'ok', rev: srvRev + 1 });
          } else if (srv && sansMeta(srv.d) === sansMeta(x.d)) out.push({ e: x.e, etat: 'ok', rev: srvRev });
          else out.push({ e: x.e, etat: 'conflit', srv: srv ? { d: srv.d, rev: srvRev, x: !!srv.x } : { d: null, rev: 0, x: true } });
        });
        return out;
      });
      await H.accuse(res);
      st.quand = Date.now(); H.statut();
    }
  };
  try { if (navigator.locks && navigator.locks.request) await navigator.locks.request('mon-jardin-envoi', travail); else await travail(); }
  catch (e) { if (horsLigne(e)) { st.err = 'En attente du réseau'; H.statut(); } else if (e && e.code === 'permission-denied') fail(e); else { console.warn(e); st.err = e && (e.code || e.message); H.statut(); plusTard(); } }
  finally { busy = false; if (again) { again = false; push(); } }
}

/* --- Liaison --- */
async function verifierMembre(u) {
  try {
    const l = await getDoc(LISTE()); const m = l.exists() && l.data().membres ? l.data().membres[u.uid] : null;
    if (!m) return false;
    const s = T(); s.lie = true; s.monUid = u.uid; s.profilLie = m.profil; H.sauver(); return true;
  } catch (e) { return false; }
}
function attendreAcceptation(u) {
  clearTimeout(tAttente);
  const s = T(); if (!s.code || s.codeUid !== u.uid) return;
  st.etat = 'attente'; H.statut();
  const tour = async () => {
    const s = T(); if (!s.code || !auth.currentUser || auth.currentUser.uid !== u.uid) return;
    if (await verifierMembre(u)) { const code = s.code; delete s.code; delete s.codeUid; delete s.codeQuand; H.sauver(); deleteDoc(doc(db, 'demandes', code)).catch(() => {}); H.relie && H.relie(); listen(); return; }
    if (Date.now() - (s.codeQuand || 0) > 30 * 60000) { delete s.code; delete s.codeUid; delete s.codeQuand; H.sauver(); st.etat = 'off'; st.err = 'Code expiré : demande un nouveau code.'; H.statut(); return; }
    tAttente = setTimeout(tour, 8000);
  };
  tour();
}
async function relier(u) {
  const s = T(); if (enLiaison) return false; enLiaison = true;
  try {
    const k = cleDe(), b = writeBatch(db);
    b.set(doc(db, 'preuves', u.uid), { k, ancien: s.monUid });
    b.update(LISTE(), { ['membres.' + u.uid]: { h: await empreinte(k), profil: s.profilLie }, ['membres.' + s.monUid]: deleteField() });
    await b.commit();
    deleteDoc(doc(db, 'preuves', u.uid)).catch(() => {});
    s.monUid = u.uid; H.sauver(); return true;
  } catch (e) {
    if (e && e.code === 'permission-denied') { s.lie = false; s.init = false; H.sauver(); st.etat = 'retire'; H.statut(); }
    else { st.etat = 'erreur'; st.err = e && (e.code || e.message); H.statut(); plusTard(); }
    return false;
  } finally { enLiaison = false; }
}
/* Propriétaire : première ouverture de la v2 → la liste d'accès v1 (clés en clair) est remplacée par une liste vide. */
async function initProprio() {
  try {
    const l = await getDoc(LISTE()), v = l.exists() ? l.data() : null;
    if (!v || !v.membres || v.uids || v.cles) { await setDoc(LISTE(), { membres: {}, v: 2 }); st.reinit = true; H.statut(); }
    return true;
  } catch (e) { fail(e); return false; }
}

const api = {
  statut: () => Object.assign({}, st),
  push,
  complet() { force = true; relance(); },
  async connexionGoogle() { try { await signInWithPopup(auth, new GoogleAuthProvider()); volontaire = false;delete T().deconnecte;H.sauver(); } catch (e) { st.err = e.code || e.message; H.statut(); throw e; } },
  /* « Déconnecter » est mémorisé : après un redémarrage, l'appareil ne se reconnecte pas tout seul. */
  async deconnexion() { volontaire = true; T().deconnecte = true;
    if(!H.sauver()){volontaire=false;delete T().deconnecte;throw new Error('Déconnexion non mémorisée, vérifie le stockage de cet appareil.');}
     clearTimeout(tAttente); stop(); await signOut(auth); },
  /* « Vider cet appareil » : déconnexion puis effacement du cache local du SDK Firestore de ce projet.
     Échoue clairement si un autre onglet de Mon Jardin le garde ouvert. */
  async oublierAppareil() {
    volontaire = true; T().deconnecte = true;
    if(!H.sauver()){volontaire=false;delete T().deconnecte;throw new Error('Déconnexion non mémorisée, vérifie le stockage de cet appareil.');}
     clearTimeout(tAttente); stop();
    if (auth.currentUser) await signOut(auth);
    await terminate(db);
    try { await clearIndexedDbPersistence(db); }
    catch (e) { throw new Error('Cache de synchronisation encore utilisé : ferme les autres onglets de Mon Jardin puis recommence.'); }
  },
  async demanderCode() {
    if (!auth.currentUser) await signInAnonymously(auth);
    volontaire = false; delete T().deconnecte; H.sauver();
    const u = auth.currentUser, s = T();
    if (!s.code || s.codeUid !== u.uid || Date.now() - (s.codeQuand || 0) > 25 * 60000) {
      const code = nouveauCode();
      await setDoc(doc(db, 'demandes', code), { uid: u.uid, de: H.profil(), quand: serverTimestamp(), h: await empreinte(cleDe()), type: TYPE() });
      s.code = code; s.codeUid = u.uid; s.codeQuand = Date.now(); H.sauver();
    }
    attendreAcceptation(u);
    return s.code;
  },
  reessayer() { essais = 0; relance(); },
  async accepter(code) {
    if (!st.proprio) throw new Error('Seul le compte de Gaétan peut accepter un appareil');
    const ref = doc(db, 'demandes', String(code).trim().toUpperCase()), snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('Code introuvable ou déjà traité');
    const d = snap.data(), quand = d.quand && d.quand.toMillis ? d.quand.toMillis() : 0;
    if (!quand || Date.now() - quand > 30 * 60000) { await deleteDoc(ref).catch(() => {}); throw new Error('Demande expirée'); }
    await updateDoc(LISTE(), { ['membres.' + d.uid]: { h: d.h, profil: d.de } });
    await deleteDoc(ref);
  },
  async refuser(code) { await deleteDoc(doc(db, 'demandes', String(code))); },
  async appareils() {
    const l = (await getDoc(LISTE())).data() || {}, m = l.membres || {}, moi = auth.currentUser && auth.currentUser.uid, out = [], ap = {};
    (await getDocs(collection(db, 'appareils'))).forEach(d => { ap[d.id] = d.data(); });
    const vu = x => !x || !x.vu ? 0 : x.vu.toMillis ? x.vu.toMillis() : 0;
    for (const id in m) out.push(Object.assign({ uid: id, moi: id === moi, relie: true }, ap[id] || {}, { profil: m[id].profil, vu: vu(ap[id]) }));
    for (const id in ap) if (!m[id] && ap[id].proprio) out.push(Object.assign({ uid: id, moi: id === moi, compte: true }, ap[id], { vu: vu(ap[id]) }));
    return out.sort((a, b) => (b.moi - a.moi) || (b.vu - a.vu));
  },
  async retirer(uid) {
    if (!st.proprio) throw new Error('Seul le compte de Gaétan peut retirer un appareil');
    await updateDoc(LISTE(), { ['membres.' + uid]: deleteField() });
    await deleteDoc(doc(db, 'appareils', uid)).catch(() => {});
    const l = (await getDoc(LISTE())).data() || {};
    if (l.membres && l.membres[uid]) throw new Error('Retrait non confirmé par la base');
  }
};

export function start(hooks) {
  H = hooks;
  let cache = 0;
  const reveil = dort => {
    if (!auth || !auth.currentUser) return;
    const s = T();
    if (Date.now() - (s.full || 0) > JOUR) { force = true; essais = 0; relance(); return; }
    if (st.etat === 'erreur' || st.etat === 'refuse' || dort > 30000) { essais = 0; relance(); } else push();
  };
  window.addEventListener('online', () => reveil(60000));
  document.addEventListener('visibilitychange', () => { if (document.hidden) cache = Date.now(); else { reveil(cache ? Date.now() - cache : 0); cache = 0; } });
  setInterval(() => reveil(0), 3600000);
  const app = initializeApp(window.FB_CONFIG); auth = getAuth(app);
  try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); } catch (e) { db = initializeFirestore(app, {}); }
  onAuthStateChanged(auth, async u => {
    stop(); clearTimeout(tAttente);
    st.user = u ? { email: u.email || '', nom: u.displayName || '', anonyme: !!u.isAnonymous } : null; st.proprio = !!(u && !u.isAnonymous);
    st.etat = u ? 'connexion' : 'off'; st.err = null; st.demandes = []; H.statut();
    const s = T();
    if (!u) { if (!volontaire && !s.deconnecte && s.lie && s.cle && s.monUid) { try { await signInAnonymously(auth); } catch (e) { plusTard(); } } return; }
    if (st.proprio) { if (await initProprio()) listen(); return; }
    if (s.lie && s.monUid && s.monUid !== u.uid) { if (!(await relier(u))) return; }
    if (s.code && s.codeUid === u.uid && !s.lie) { attendreAcceptation(u); return; }
    if (!s.lie) { if (await verifierMembre(u)) { listen(); return; } st.etat = 'off'; H.statut(); return; }
    if (!s.profilLie) await verifierMembre(u);
    listen();
  });
  window.JardinSync = api; return api;
}
