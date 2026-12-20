/* Changer VERSION pour chaque jeu de fichiers et déployer le dossier complet. */
const VERSION='jardin-0.3.2-rc3', EXTERNE='jardin-externe-12.4.0';
const RACINE=new URL('./',self.location);
const FILES=['index.html','plantes.js','config.js','sync.js','saisons.js','saisons.css','manifest.webmanifest','icon.svg','icon-192.png','icon-512.png','icon-maskable-512.png','img/hiver.webp','img/agrume.webp','fonts/serif.woff','fonts/corps.woff','fonts/gras.woff'];
const IMAGES=['photinia','kiwi','hortensia'].flatMap(a=>['printemps','ete','automne','hiver'].map(b=>'img/plantes/'+a+'_'+b+'.webp'));
const FBS=['app','auth','firestore'].map(k=>'https://www.gstatic.com/firebasejs/12.4.0/firebase-'+k+'.js');
self.addEventListener('install',e=>e.waitUntil((async()=>{
  const c=await caches.open(VERSION);
  const charge=f=>new Request(new URL(f,RACINE),{cache:'reload'});
  await c.addAll(FILES.map(charge));
  await Promise.allSettled(IMAGES.map(f=>c.add(charge(f))));
  await self.skipWaiting();
})()));
self.addEventListener('activate',e=>e.waitUntil((async()=>{
  await Promise.all((await caches.keys()).filter(k=>(/^jardin-\d+\.\d+\.\d+(?:-(?:rc|essai|repli)\d+)?$/.test(k)||k==='jardin-externe')&&k!==VERSION).map(k=>caches.delete(k)));
  await self.clients.claim();
})()));
async function moduleFirebase(req){
  const c=await caches.open(EXTERNE);
  const old=await c.match(req);
  if(old)return old;
  try{
    const r=await fetch(req);
    if(r.ok)await c.put(req,r.clone()).catch(()=>{});
    return r;
  }catch{return new Response('',{status:504})}
}
self.addEventListener('fetch',e=>{
  const req=e.request;
  if(req.method!=='GET')return;
  const u=new URL(req.url);
  if(FBS.includes(u.href)){e.respondWith(moduleFirebase(req));return}
  if(u.origin!==RACINE.origin||!u.pathname.startsWith(RACINE.pathname))return;
  const f=u.pathname.slice(RACINE.pathname.length)||'index.html';
  if(!FILES.includes(f)&&!IMAGES.includes(f))return;
  e.respondWith((async()=>{
    const c=await caches.open(VERSION);
    const r=await c.match(new URL(f,RACINE).href);
    if(r)return r;
    try{return await fetch(req)}catch{return new Response('',{status:504})}
  })());
});
