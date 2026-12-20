const PILOTES_JARDIN = ['photinia','kiwi','hortensia'];
const NOMS_SAISONS={printemps:'Printemps',ete:'Été',automne:'Automne',hiver:'Hiver'};
function saisonJardin(date=new Date()){
  return ['hiver','hiver','printemps','printemps','printemps','ete','ete','ete','automne','automne','automne','hiver'][date.getMonth()];
}
function vueVegetale(profil,saison,src,nom,anime=false,emoji='🌱'){
  const effet = saison==='automne' && profil==='photinia' ? 'lueur':saison;
  const particules = anime?'<span class="climat '+effet+'" aria-hidden="true">'+'<i></i>'.repeat(saison==='hiver'?7:4)+'</span>':'';
  return '<span class="specimen '+saison+'"><img class="botanique" decoding="async" '+(anime?'':'loading="lazy" ')+'src="'+esc(src)+'" alt="'+esc(nom+' · '+NOMS_SAISONS[saison])+'" data-emoji="'+esc(emoji)+'" onerror="this.parentNode.replaceWith(document.createTextNode(this.dataset.emoji))">'+particules+'</span>';
}
function illHtml(p,grand=false){
  const f=fiche(p);
  if(p.illustration)return '<img alt="" src="'+esc(p.illustration)+'" data-emoji="'+esc(f.emoji)+'" onerror="this.replaceWith(document.createTextNode(this.dataset.emoji))">';
  if(!PILOTES_JARDIN.includes(p.profil))return f.emoji;
  const s=saisonJardin();
  return vueVegetale(p.profil,s,'img/plantes/'+p.profil+'_'+s+'.webp',p.nom,grand,f.emoji);
}
const STADES={
  photinia:['Mai · jeunes feuilles rouges et fleurs','Juillet · feuillage vert','Octobre · pointes cuivrées','Janvier · feuillage persistant'],
  kiwi:['Fin mai · floraison possible','Août · jeunes fruits','Octobre · approche de la récolte','Janvier · liane au repos'],
  hortensia:['Mai · formation des boutons','Juillet · floraison','Septembre · fleurs fanées','Janvier · fleurs sèches']
};
function legendeBot(p,s){
  return STADES[p.profil][Object.keys(NOMS_SAISONS).indexOf(s)]+(p.profil==='hortensia'?' · macrophylla supposé':'');
}
function choixSaisons(p){
  const sel=saisonJardin();
  return '<div class="stades"><div class="bande-saisons" role="group" aria-label="Voir une autre saison">'+Object.entries(NOMS_SAISONS).map(([k,n])=>'<button type="button" aria-pressed="'+(k===sel)+'" data-p="'+esc(p.id)+'" data-s="'+k+'" data-act="saisonVisuel">'+n+'</button>').join('')+'</div><p class="small muted" aria-live="polite">'+legendeBot(p,sel)+'</p></div>';
}
function choisirSaison(d){
  const p=plante(d.p), s=d.s;
  if(!p||p.id!==S.param||!PILOTES_JARDIN.includes(p.profil)||!Object.hasOwn(NOMS_SAISONS,s))return;
  const zone=document.querySelector('.hero .ill');
  if(!zone)return;
  zone.innerHTML=vueVegetale(p.profil,s,'img/plantes/'+p.profil+'_'+s+'.webp',p.nom,true,fiche(p).emoji);
  document.querySelectorAll('.bande-saisons button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.s===s)));
  document.querySelector('.stades p').textContent=legendeBot(p,s);
}
