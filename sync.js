/* Mon Jardin — synchronisation entre appareils (Firebase), même principe que Le Saint Lait.
   - Le propriétaire (Gaétan) se connecte avec Google ; les autres appareils se relient par un code à 6 caractères,
     accepté depuis un appareil déjà relié. Aucune fenêtre Google sur le téléphone de Mathilde.
   - Chaque appareil relié garde une clé secrète : s'il perd sa connexion, il se représente tout seul avec elle.
   - Chaque enregistrement (plante, zone, soin, photo, test de sol, réglage partagé) est un document : la version la plus récente gagne. */
import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInAnonymously, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot, query, where, writeBatch, setDoc, getDoc, getDocs, deleteDoc, serverTimestamp, arrayUnion, arrayRemove } from 'https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js';

const st = { user: null, etat: 'off', err: null, quand: 0, demandes: [] };
let H = null, db = null, auth = null, unsub = [], busy = false, again = false, tRetry = null, essais = 0, repEnCours = false, volontaire = false, complet = false, force = false;
const item = id => doc(db, 'jd', 'data', 'items', id);
const auPlus = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))]);
const T = () => H.etat(); /* état persistant de la synchro, propre à cet appareil */

function cleDe() { const s = T(); if (!s.cle) { const a = new Uint8Array(16); crypto.getRandomValues(a); s.cle = Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); H.sauver(); } return s.cle; }
function nouveauCode() { const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; let c = ''; for (let i = 0; i < 6; i++) c += abc[Math.floor(Math.random() * abc.length)]; return c; }

let vuEnvoye = 0;
function presence() {
  const u = auth && auth.currentUser; if (!u || Date.now() - vuEnvoye < 10 * 60000) return; vuEnvoye = Date.now();
  const type = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) ? 'Téléphone' : 'Ordinateur';
  setDoc(doc(db, 'appareils', u.uid), { type, profil: H.profil(), email: u.email || '', v: H.version(), vu: serverTimestamp() }, { merge: true }).catch(() => {});
}
function inscrit() {
  presence();
  const s = T(), u = auth.currentUser; if (!u) return; const k = cleDe();
  if (!s.lie) { s.lie = true; H.sauver(); }
  if (s.cleDoc !== u.uid && !inscrit.cle) { inscrit.cle = true; setDoc(doc(db, 'cles', u.uid), { k }).then(() => { T().cleDoc = u.uid; H.sauver(); }).catch(() => {}).then(() => { inscrit.cle = false; }); }
  if (s.cleOk === u.uid || inscrit.en === u.uid) return;
  inscrit.en = u.uid;
  setDoc(doc(db, 'acces', 'liste'), { cles: arrayUnion(k), uids: arrayUnion(u.uid) }, { merge: true }).then(() => { T().cleOk = u.uid; H.sauver(); }).catch(() => {}).then(() => { inscrit.en = null; });
}
async function repare() {
  const s = T(); if (volontaire || !s.cle || !s.lie || repEnCours || !auth || auth.currentUser) return;
  repEnCours = true; st.etat = 'reparation'; H.statut();
  try { await signInAnonymously(auth); } catch (e) { repEnCours = false; setTimeout(repare, 30000); }
}
async function redemande(u) {
  const s = T(), k = cleDe();
  try { await auPlus(setDoc(doc(db, 'cles', u.uid), { k }), 4000); } catch (e) {}
  if (!s.code || s.codeUid !== u.uid) { s.code = nouveauCode(); s.codeUid = u.uid; s.auto = true; H.sauver(); }
  try { await auPlus(setDoc(doc(db, 'demandes', s.code), { uid: u.uid, de: H.profil(), quand: Date.now(), cle: k, auto: true }), 4000); } catch (e) {}
  repEnCours = false;
}
async function traiteDemandes(dem) {
  const frais = dem.filter(d => d.uid && Date.now() - (d.quand || 0) < 24 * 3600000);
  st.demandes = frais.filter(d => !d.cle || !d.auto).filter(d => Date.now() - (d.quand || 0) < 30 * 60000).map(d => ({ code: d.code, de: d.de || '', quand: d.quand }));
  const connus = frais.filter(d => d.cle && d.auto);
  if (connus.length) { try { const l = (await getDoc(doc(db, 'acces', 'liste'))).data() || {}, cles = l.cles || []; for (const d of connus) if (cles.includes(d.cle)) { await setDoc(doc(db, 'acces', 'liste'), { uids: arrayUnion(d.uid) }, { merge: true }); await deleteDoc(doc(db, 'demandes', d.code)); } } catch (e) {} }
  H.statut();
}
function stop() { unsub.forEach(f => { try { f(); } catch (e) {} }); unsub = []; }
function fail(e) {
  const refuse = e && e.code === 'permission-denied';
  st.etat = refuse ? 'refuse' : 'erreur'; st.err = e && (e.code || e.message) || 'erreur';
  if (refuse) { const s = T(); s.init = false; s.itemsVus = false; H.sauver(); }
  stop(); plusTard(); H.statut();
}
function plusTard() { if (tRetry) return; const d = Math.min(300000, 15000 * Math.pow(2, essais++)); tRetry = setTimeout(() => { tRetry = null; relance(); }, d); }
function relance() { if (tRetry) { clearTimeout(tRetry); tRetry = null; } if (auth && auth.currentUser) { stop(); listen(); } }

function listen() {
  const s = T();
  if (s.full === undefined) s.full = 0;
  complet = force || Date.now() - s.full > 20 * 3600000; /* une relecture complète par jour : le filet de sécurité */
  const depuis = new Date(complet ? 0 : Math.max(0, (s.last || 0) - 2000));
  st.etat = 'connexion'; H.statut();
  unsub.push(onSnapshot(query(collection(db, 'jd', 'data', 'items'), where('s', '>', depuis)), { includeMetadataChanges: true }, async snap => {
    const s = T(), docs = []; let mx = s.last || 0;
    snap.docChanges().forEach(c => { if (c.type === 'removed' || c.doc.metadata.hasPendingWrites) return; const v = c.doc.data(), t = v.s && v.s.toMillis ? v.s.toMillis() : 0; docs.push({ id: c.doc.id, k: v.k, d: v.d }); mx = Math.max(mx, t); });
    let n = 0; try { n = await H.appliquer(docs); } catch (e) { console.warn(e); }
    s.last = mx;
    if (!snap.metadata.fromCache) {
      s.itemsVus = true; st.etat = 'ok'; st.quand = Date.now(); st.err = null; essais = 0;
      if (s.code) { const auto = s.auto, code = s.code; delete s.code; delete s.auto; delete s.codeUid; deleteDoc(doc(db, 'demandes', code)).catch(() => {}); if (!auto) H.relie && H.relie(); }
      inscrit();
      if (complet) { s.full = Date.now(); complet = false; force = false; }
      if (!s.init) { s.init = true; }
    }
    H.sauver(); if (n) H.distant(n); H.statut(); push();
  }, fail));
  unsub.push(onSnapshot(collection(db, 'demandes'), snap => { const dem = []; snap.forEach(d => dem.push(Object.assign({ code: d.id }, d.data()))); traiteDemandes(dem); }, () => {}));
}

/* Envoi de ce qui attend sur cet appareil. Rien ne part avant d'avoir vu une fois le contenu de la base. */
async function push() {
  const s = T(); if (!s || !st.user || !s.init || !db) return;
  if (busy) { again = true; return; } busy = true;
  try {
    const cles = H.enAttente(); if (!cles.length) return;
    let b = writeBatch(db), taille = 0, nb = 0, lot = [];
    const envoie = async () => { if (!nb) return; const l = lot; await b.commit().then(() => { H.accuse(l); st.quand = Date.now(); if (st.etat !== 'refuse') st.etat = 'ok'; H.statut(); }); b = writeBatch(db); taille = 0; nb = 0; lot = []; };
    for (const k of cles) {
      const [store, id] = k.split('/'); const rec = await H.lire(store, id); if (!rec) { H.accuse([k]); continue; }
      const d = JSON.stringify(rec);
      if (taille + d.length > 4.5e6 || nb >= 400) await envoie();
      b.set(item(store + '__' + id), { k: store, d, x: !!rec.deleted, u: Date.now(), s: serverTimestamp(), by: H.profil() });
      taille += d.length; nb++; lot.push(k);
    }
    await envoie();
  } catch (e) { fail(e); }
  finally { busy = false; if (again) { again = false; push(); } }
}

const api = {
  statut: () => Object.assign({ attente: H ? H.enAttente().length : 0 }, st),
  push,
  complet() { force = true; relance(); },
  async connexionGoogle() { volontaire = false; try { await signInWithPopup(auth, new GoogleAuthProvider()); } catch (e) { st.err = e.code || e.message; H.statut(); throw e; } },
  async deconnexion() { volontaire = true; stop(); await signOut(auth); },
  async demanderCode() {
    volontaire = false;
    if (!auth.currentUser) await signInAnonymously(auth);
    const s = T();
    if (!s.code || (s.codeUid && s.codeUid !== auth.currentUser.uid) || s.auto) {
      const code = nouveauCode(), k = cleDe();
      await setDoc(doc(db, 'demandes', code), { uid: auth.currentUser.uid, de: H.profil(), quand: Date.now(), cle: k });
      setDoc(doc(db, 'cles', auth.currentUser.uid), { k }).catch(() => {});
      s.code = code; s.codeUid = auth.currentUser.uid; delete s.auto; H.sauver();
    }
    return s.code;
  },
  reessayer() { essais = 0; const s = T(), u = auth && auth.currentUser; if (u && s.auto && st.etat === 'refuse') redemande(u).then(relance); else relance(); },
  async accepter(code) {
    const c = String(code).trim().toUpperCase().replace(/[^A-Z0-9]/g, ''), ref = doc(db, 'demandes', c), snap = await getDoc(ref);
    if (!snap.exists()) throw new Error('inconnu');
    const d = snap.data(), ajout = { uids: arrayUnion(d.uid) }; if (d.cle) ajout.cles = arrayUnion(d.cle);
    await setDoc(doc(db, 'acces', 'liste'), ajout, { merge: true }); await deleteDoc(ref);
  },
  async refuser(code) { await deleteDoc(doc(db, 'demandes', String(code))); },
  async appareils() {
    const l = (await getDoc(doc(db, 'acces', 'liste'))).data() || {}, uids = l.uids || [], moi = auth.currentUser && auth.currentUser.uid, out = [], ap = {};
    (await getDocs(collection(db, 'appareils'))).forEach(d => { ap[d.id] = d.data(); });
    const vu = x => !x || !x.vu ? 0 : x.vu.toMillis ? x.vu.toMillis() : 0;
    for (const id of uids) out.push(Object.assign({ uid: id, moi: id === moi }, ap[id] || {}, { vu: vu(ap[id]) }));
    for (const id in ap) if (!uids.includes(id) && id === moi) out.push(Object.assign({ uid: id, moi: true, proprio: true }, ap[id], { vu: vu(ap[id]) }));
    return out.sort((a, b) => (b.moi - a.moi) || (b.vu - a.vu));
  },
  async retirer(uid) {
    if (auth.currentUser && uid === auth.currentUser.uid) throw new Error('moi');
    let k = null; try { const c = await getDoc(doc(db, 'cles', uid)); k = c.exists() ? c.data().k : null; } catch (e) {}
    const maj = { uids: arrayRemove(uid) }; if (k) maj.cles = arrayRemove(k);
    await setDoc(doc(db, 'acces', 'liste'), maj, { merge: true });
    try { await deleteDoc(doc(db, 'appareils', uid)); } catch (e) {}
  }
};

export function start(hooks) {
  H = hooks;
  let cache = 0;
  const reveil = dort => { if (!auth || !auth.currentUser) return; if (st.etat === 'erreur' || st.etat === 'refuse' || dort > 30000) { essais = 0; relance(); } else push(); };
  window.addEventListener('online', () => reveil(60000));
  document.addEventListener('visibilitychange', () => { if (document.hidden) cache = Date.now(); else { reveil(cache ? Date.now() - cache : 0); cache = 0; } });
  const app = initializeApp(window.FB_CONFIG); auth = getAuth(app);
  try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); } catch (e) { db = initializeFirestore(app, {}); }
  onAuthStateChanged(auth, async u => {
    stop(); st.user = u ? { email: u.email || '', nom: u.displayName || '', anonyme: !!u.isAnonymous } : null; st.etat = u ? 'connexion' : 'off'; st.err = null; st.demandes = []; H.statut();
    if (!u) return repare();
    const s = T();
    if (u.isAnonymous && s.lie && s.cle && s.cleOk !== u.uid) await redemande(u);
    listen();
  });
  window.JardinSync = api; return api;
}
