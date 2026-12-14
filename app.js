(() => {
"use strict";
const labels={free:"Certificado gratuito",declaration:"Declaração após avaliação",check:"Confira o certificado",maybe:"Certificado opcional ou pode ser pago",material:"Material gratuito"};
const PAGE_SIZE=60;
const $=id=>document.getElementById(id);
const grid=$("courseGrid"),search=$("courseSearch"),portal=$("portalFilter"),category=$("categoryFilter"),cert=$("certificateFilter"),sort=$("sortCourses"),count=$("visibleCount"),summary=$("resultsSummary"),filterCount=$("filterCount"),empty=$("emptyState"),loadMore=$("loadMore"),sourcesCount=$("sourcesCount");
const escapeHTML=value=>String(value??"").replace(/[&<>"']/g,char=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
// Busca sem acento: "programacao" encontra "Programação".
const normalizeText=value=>String(value??"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLocaleLowerCase("pt-BR");
// Só http/https viram link; esquemas como javascript: ou data: descartam o registro.
function safeUrl(value){
  try{
    const url=new URL(String(value||""));
    return url.protocol==="https:"||url.protocol==="http:"?url.href:null;
  }catch{return null;}
}
function options(select,values){values.sort((a,b)=>a.localeCompare(b,"pt-BR")).forEach(value=>{const option=document.createElement("option");option.value=value;option.textContent=value;select.append(option)})}
function normalizeCourse(c){
  if(!c||typeof c!=="object")return null;
  const url=safeUrl(c.url);
  if(!url)return null;
  const course={portal:String(c.portal||"Portal"),category:String(c.category||"Curso"),title:String(c.title||"Curso sem título"),url,cert:String(c.cert||"check"),description:String(c.description||"Consulte a página original para detalhes."),duration:String(c.duration||"")};
  course.searchText=normalizeText([course.title,course.portal,course.category,course.description].join(" "));
  return course;
}
function start(rawCourses){
  const courses=rawCourses.map(normalizeCourse).filter(Boolean);
  options(portal,[...new Set(courses.map(c=>c.portal))]);
  options(category,[...new Set(courses.map(c=>c.category))]);
  if(sourcesCount)sourcesCount.textContent=new Set(courses.map(c=>c.portal)).size;
  let visible=PAGE_SIZE;
  function card(c){
    const el=document.createElement("article");el.className="course-card";
    const icon=c.portal.replace(/[^A-Za-zÀ-ÿ]/g,"").slice(0,3).toUpperCase(),certLabel=labels[c.cert]||"Confira as condições",primary=c.cert==="material"?"Material gratuito":"Curso gratuito",action=c.cert==="material"?"Acessar material":"Acessar curso",duration=c.duration?'<span class="course-tag">'+escapeHTML(c.duration)+"</span>":"";
    el.innerHTML='<div class="card-topline"><span class="course-icon" aria-hidden="true">'+escapeHTML(icon)+'</span><span class="course-category">Portal: '+escapeHTML(c.portal)+'<br>'+escapeHTML(c.category)+'</span></div><h3>'+escapeHTML(c.title)+'</h3><p>'+escapeHTML(c.description)+'</p><div class="course-tags"><span class="course-tag course-tag-positive">'+primary+'</span>'+duration+'<span class="course-tag">'+escapeHTML(certLabel)+'</span></div><a class="course-link" href="'+escapeHTML(c.url)+'" target="_blank" rel="noopener noreferrer" aria-label="'+escapeHTML(action+": "+c.title+" (abre em nova guia)")+'">'+action+' <span aria-hidden="true">↗</span></a>';
    return el;
  }
  function render(){
    // Cada palavra digitada precisa aparecer (em qualquer ordem, sem acento).
    const tokens=normalizeText(search.value).split(/\s+/).filter(Boolean),p=portal.value,cat=category.value,ce=cert.value;
    const list=courses.filter(c=>tokens.every(token=>c.searchText.includes(token))&&(!p||c.portal===p)&&(!cat||c.category===cat)&&(!ce||c.cert===ce));
    if(sort.value==="az")list.sort((a,b)=>a.title.localeCompare(b.title,"pt-BR"));
    if(sort.value==="category")list.sort((a,b)=>a.category.localeCompare(b.category,"pt-BR")||a.title.localeCompare(b.title,"pt-BR"));
    const shown=list.slice(0,visible);
    grid.replaceChildren(...shown.map(card));
    empty.hidden=list.length>0;
    count.textContent=list.length;
    summary.textContent=list.length+" "+(list.length===1?"opção encontrada":"opções encontradas");
    filterCount.textContent=[tokens.length>0,p,cat,ce].filter(Boolean).length;
    loadMore.hidden=visible>=list.length;
    if(!loadMore.hidden)loadMore.textContent="Mostrar mais cursos ("+shown.length+" de "+list.length+")";
  }
  function applyFilters(){visible=PAGE_SIZE;render();}
  function clear(){search.value="";portal.value="";category.value="";cert.value="";sort.value="featured";applyFilters();search.focus();}
  let debounce;
  search.addEventListener("input",()=>{clearTimeout(debounce);debounce=setTimeout(applyFilters,150);});
  portal.addEventListener("change",applyFilters);
  category.addEventListener("change",applyFilters);
  cert.addEventListener("change",applyFilters);
  sort.addEventListener("change",applyFilters);
  loadMore.addEventListener("click",()=>{visible+=PAGE_SIZE;render();});
  $("clearFilters").addEventListener("click",clear);
  document.querySelector("[data-clear]").addEventListener("click",clear);
  render();
}
async function load(){
  try{
    // Cache HTTP normal (ETag/revalidação): o catálogo muda 1x por dia,
    // não precisa baixar 2,4 MB a cada visita.
    const response=await fetch("./courses.json");
    if(!response.ok)throw new Error("Falha ao carregar courses.json");
    const payload=await response.json();
    start(Array.isArray(payload)?payload:Array.isArray(payload?.courses)?payload.courses:[]);
  }catch(error){
    console.error(error);
    summary.textContent="Não foi possível carregar o catálogo";
    empty.hidden=false;
    empty.querySelector("h3").textContent="Catálogo temporariamente indisponível";
    empty.querySelector("p").textContent="Verifique sua conexão e tente novamente.";
    const retry=document.querySelector("[data-clear]");
    retry.textContent="Tentar novamente";
    retry.onclick=()=>{retry.onclick=null;retry.textContent="Limpar filtros";load();};
  }
}
load();
})();
