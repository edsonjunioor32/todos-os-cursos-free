import fs from "node:fs/promises";
import { chromium } from "playwright";

const catalogPath = new URL("../courses.json", import.meta.url);
const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Fortaleza",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
}).format(new Date());

// Curso que some da coleta por mais de 60 dias é considerado encerrado e
// sai do catálogo. Portal degradado/preservado nunca expira nada, e a
// expiração por run é limitada a 25% do portal (mais antigos primeiro)
// para uma coleta parcial não apagar o catálogo de uma vez.
const COURSE_EXPIRY_DAYS = 60;
function daysSince(dateText) {
  const then = Date.parse(dateText || "");
  const now = Date.parse(today);
  if (!Number.isFinite(then) || !Number.isFinite(now)) return null;
  return Math.floor((now - then) / 86400000);
}

// Nenhuma requisição pode pendurar a coleta inteira: teto de 30s por fetch.
const FETCH_TIMEOUT_MS = 30000;
function fetchWithTimeout(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
}

const PAGINATION_PATTERN =
  /(?:[?&](?:page|pagina|p|offset|start)=\d+|\/(?:page|pagina)\/\d+)/i;


const euCapacitoCsvPath = new URL("../data/eu-capacito.csv", import.meta.url);

function parseCsvLine(line) {
  const fields = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '"') {
      if (quoted && line[index + 1] === '"') {
        value += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (character === "," && !quoted) {
      fields.push(value);
      value = "";
    } else {
      value += character;
    }
  }

  fields.push(value);
  return fields;
}

let euCapacitoStaticCourses = [];
try {
  euCapacitoStaticCourses = (await fs.readFile(euCapacitoCsvPath, "utf8"))
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .slice(1)
    .map((line) => {
      const [, title, category, , url] = parseCsvLine(line);
      return { title, category, url };
    })
    .filter((course) => course.title && course.url);
} catch (error) {
  console.warn(
    "Eu Capacito: CSV ilegível, seguindo sem a lista estática: " +
      (error instanceof Error ? error.message : String(error))
  );
}

// Catálogos com acesso HTTP estruturado usam a fonte oficial antes do fallback visual.
const CATALOGS = [
  {
    portal: "Santander Open Academy",
    source: "https://www.santanderopenacademy.com/pt_br/index.html",
    urls: [
      "https://app.santanderopenacademy.com/pt-BR/program/search",
      "https://www.santanderopenacademy.com/pt_br/index.html"
    ],
    hosts: ["www.santanderopenacademy.com", "app.santanderopenacademy.com"],
    match: /app\.santanderopenacademy\.com\/pt-BR\/(?:program|course)\/(?!search(?:[/?#]|$))[^/?#]+/i,
    exclude: /app\.santanderopenacademy\.com\/pt-BR\/program\/search(?:[/?#]|$)/i,
    excludeTitle: /bolsa|intercâmbio|intercambio/i,
    cardHostSelector: "soa-search",
    cardSelector: "soa-card",
    cardAttribute: "soa-item",
    cardTypeField: "resourceType",
    cardTypes: ["SOA_COURSE", "LMS_COURSE"],
    cardUrlField: "detailUrl",
    cardTitleField: "name",
    tabSelector: "#soa-courses-tab",
    consentSelector: "#onetrust-reject-all-handler",
    consentWaitMs: 1000,
    loadMoreSelector: "#load-more",
    loadMoreLimit: 20,
    loadMoreWaitMs: 2200,
    waitMs: 5000,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso localizado no catálogo de cursos da Santander Open Academy.",
    maxPages: 8
  },
  {
    portal: "FGV",
    source: "https://cursosgratuitos.fgv.br/",
    urls: ["https://cursosgratuitos.fgv.br/"],
    hosts: ["cursosgratuitos.fgv.br"],
    match: /cursosgratuitos\.fgv\.br\/curso\/[^/?#]+/i,
    waitMs: 6000,
    pageSizeSelector: "#fgv-page-size-select",
    pageSizeLabel: "40",
    clientPageSelector: "nav.fgv-pagination a",
    clientPages: 20,
    category: "Cursos gratuitos",
    cert: "declaration",
    description: "Curso gratuito da FGV; a instituição informa declaração após avaliação.",
    maxPages: 20
  },
  {
    portal: "Nação Fluente",
    source: "https://www.nacaofluente.com/blog/como-aprender-ingles-no-youtube/",
    urls: [],
    hosts: [],
    category: "Idiomas",
    cert: "material",
    description: "Material gratuito sobre aprendizagem de inglês."
  },
  {
    portal: "Senar EAD",
    source: "https://ead.senar.org.br/cursos",
    urls: ["https://ead.senar.org.br/cursos"],
    hosts: ["ead.senar.org.br"],
    match: /ead\.senar\.org\.br\/(?:cursos|curso-whatsapp)\/[^/?#]+/i,
    preferAnchorTitle: true,
    loadMoreSelector: 'button[data-action="load-more"]',
    loadMoreLimit: 48,
    loadMoreWaitMs: 1400,
    sourceCountPattern: /(\d+)\s+cursos encontrados/i,
    waitForSelector: 'a[href*="/cursos/"]',
    waitForSelectorTimeout: 20000,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso gratuito do Senar EAD.",
    maxPages: 12
  },
  {
    portal: "Escola Virtual",
    source: "https://www.ev.org.br/cursos",
    urls: ["https://www.ev.org.br/cursos"],
    hosts: ["www.ev.org.br"],
    match: /www\.ev\.org\.br\/cursos\/[^/?#]+\/?$/i,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso gratuito da Escola Virtual.",
    maxPages: 20
  },
  {
    portal: "UEMP",
    source: "https://cursosgratis.uemp.com.br/",
    urls: ["https://cursosgratis.uemp.com.br/"],
    hosts: ["cursosgratis.uemp.com.br"],
    match: /cursosgratis\.uemp\.com\.br\/curso\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso gratuito localizado no catálogo da UEMP.",
    maxPages: 12
  },
  {
    portal: "MEC Idiomas",
    source: "https://mecidiomas.mec.gov.br/",
    urls: [],
    hosts: [],
    category: "Idiomas",
    cert: "free",
    description: "Plataforma pública de idiomas."
  },
  {
    portal: "Aprenda Mais MEC",
    source: "https://aprendamais.mec.gov.br/course/index.php",
    urls: [
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=2",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=3",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=4",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=5",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=6",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=7",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=8",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=9",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=10",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=11",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=12",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=13",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=14",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=15",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=16",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=17",
      "https://aprendamais.mec.gov.br/course/index.php?categoryid=35"
    ],
    hosts: ["aprendamais.mec.gov.br"],
    match: /aprendamais\.mec\.gov\.br\/course\/info\.php\?[^#]*\bid=\d+/i,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso gratuito da plataforma Aprenda Mais MEC.",
    maxPages: 60
  },
  {
    portal: "HCX FMUSP",
    sitemap: true,
    source: "https://ensino.hcxfmusp.org.br/online/cursos/ead/gratuitos",
    urls: ["https://ensino.hcxfmusp.org.br/online/cursos/ead/gratuitos"],
    hosts: ["ensino.hcxfmusp.org.br"],
    match: /ensino\.hcxfmusp\.org\.br\/online\/(?!cursos\/)[^/?#]+\/p(?:[/?#]|$)/i,
    category: "Saúde",
    cert: "check",
    description: "Curso gratuito da plataforma HCX FMUSP.",
    maxPages: 12
  },
  {
    portal: "Prime Cursos",
    sitemap: true,
    source: "https://www.primecursos.com.br/",
    urls: ["https://www.primecursos.com.br/"],
    hosts: ["www.primecursos.com.br"],
    match: /www\.primecursos\.com\.br\/(?!$|categoria|blog|sobre|contato|login|cadastro|politica|termos|curso-gratis\/?$)[^/?#]+\/?$/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso gratuito localizado no catálogo da Prime Cursos.",
    maxPages: 20
  },
  {
    portal: "Senac EAD",
    source: "https://www.ead.senac.br/gratuito/",
    urls: ["https://www.ead.senac.br/gratuito/"],
    hosts: ["www.ead.senac.br"],
    match: /www\.ead\.senac\.br\/gratuito\/[^/?#]+\/?$/i,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso gratuito do Senac EAD.",
    // Catálogo atual é bem menor que o histórico preservado; sem isto
    // a coleta nunca passa do mínimo de 25% e nada atualiza/expira.
    mergeMinimumRatio: 0.1,
    maxPages: 24
  },
  {
    portal: "Coursera",
    source: "https://www.coursera.org/courses?query=free",
    urls: ["https://www.coursera.org/courses?query=free"],
    hosts: ["www.coursera.org"],
    match: /www\.coursera\.org\/learn\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso listado na busca gratuita da Coursera; condições de certificado podem variar.",
    maxPages: 12
  },
  {
    enabled: false,
    pendingReview: true,
    portal: "Udemy",
    source: "https://www.udemy.com/courses/free/?lang=pt&sort=most-reviewed",
    urls: ["https://www.udemy.com/courses/free/?lang=pt&sort=most-reviewed"],
    hosts: ["www.udemy.com"],
    match: /www\.udemy\.com\/course\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso gratuito listado na Udemy; condições de certificado podem variar.",
    maxPages: 12
  },
  {
    portal: "PUCRS Online",
    source: "https://online.pucrs.br/cursos/formacao-gratuita?page=1",
    urls: [
      "https://online.pucrs.br/cursos/formacao-gratuita?page=1",
      "https://online.pucrs.br/cursos/formacao-gratuita?page=2",
      "https://online.pucrs.br/cursos/formacao-gratuita?page=3",
      "https://online.pucrs.br/cursos/formacao-gratuita?page=4"
    ],
    hosts: ["online.pucrs.br"],
    match: /online\.pucrs\.br\/curso\/formacao-gratuita\/[^/?#]+/i,
    anchorSelector: 'a[href*="/curso/formacao-gratuita/"]',
    titleFromClosestSelector: "article, li, .card, .course-card",
    waitForSelector: 'a[href*="/curso/formacao-gratuita/"]',
    waitForSelectorTimeout: 20000,
    waitMs: 1800,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Formação gratuita da PUCRS Online; consulte as condições do certificado na página original.",
    minimumRecords: 1,
    failOnIncomplete: false,
    maxPages: 4
  },
  {
    portal: "+IFMG",
    source: "https://mais.ifmg.edu.br/maisifmg/course/index.php",
    urls: [
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=2",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=3",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=4",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=5",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=6",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=7",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=8",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=9",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=10",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=11",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=12",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=13",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=14",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=15",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=16",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=17",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=18",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=19",
      "https://mais.ifmg.edu.br/maisifmg/course/index.php?categoryid=20"
    ],
    hosts: ["mais.ifmg.edu.br"],
    match: /mais\.ifmg\.edu\.br\/maisifmg\/course\/view\.php\?[^#]*\bid=\d+/i,
    anchorSelector: 'a[href*="/maisifmg/course/view.php?id="]',
    titleFromClosestSelector: ".coursebox, .course-card, .course-listitem",
    paginationSelector: "nav.pagination a, .pagination a",
    waitForSelector: 'a[href*="/maisifmg/course/view.php?id="]',
    waitForSelectorTimeout: 20000,
    waitMs: 1600,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito da plataforma +IFMG; consulte as condições de inscrição e certificado.",
    minimumRecords: 1,
    failOnIncomplete: false,
    maxPages: 80
  },
  {
    portal: "NVIDIA Training",
    source: "https://www.nvidia.com/pt-br/training/find-training/?Free+Courses=Free",
    urls: ["https://www.nvidia.com/pt-br/training/find-training/?Free+Courses=Free"],
    hosts: ["www.nvidia.com"],
    match: /www\.nvidia\.com\/pt-br\/training\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito da NVIDIA Training.",
    minimumRecords: 1,
    failOnIncomplete: false,
    maxPages: 20
  },
  {
    portal: "SENAI-SP",
    source: "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1",
    urls: [
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=2",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=3",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=4",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=5",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=6",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=7",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=8",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=9",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=10",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=11",
      "https://www.sp.senai.br/cursos/cursos-livres/0?modalidade=3&gratuito=1&pag=12"
    ],
    hosts: ["www.sp.senai.br"],
    match: /www\.sp\.senai\.br\/cursos\/(?!cursos-livres\/0(?:[/?#]|$))[^?#]+/i,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito do SENAI-SP.",
    minimumRecords: 1,
    failOnIncomplete: false,
    maxPages: 20
  },
  {
    portal: "Sebrae Paraíba",
    sitemap: true,
    source: "https://pb.loja.sebrae.com.br/cursos/cursos-online?price=0--1",
    urls: ["https://pb.loja.sebrae.com.br/cursos/cursos-online?price=0--1"],
    hosts: ["pb.loja.sebrae.com.br"],
    match: /pb\.loja\.sebrae\.com\.br\/[^/?#]+-\d{8,}(?:[/?#]|$)/i,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso gratuito localizado no catálogo do Sebrae Paraíba.",
    maxPages: 20
  },
  {
    portal: "Databricks Academy",
    source: "https://customer-academy.databricks.com/learn/external-ecommerce;view=none;redirectURL=?ctldoc-catalog-0=p-0~l-_%22pt-br%22",
    urls: ["https://customer-academy.databricks.com/learn/external-ecommerce;view=none;redirectURL=?ctldoc-catalog-0=p-0~l-_%22pt-br%22"],
    hosts: ["customer-academy.databricks.com"],
    match: /customer-academy\.databricks\.com\/learn\/(?!external-ecommerce)[^?#]+/i,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito da Databricks Academy.",
    minimumRecords: 1,
    failOnIncomplete: false,
    maxPages: 20
  },
  {
    portal: "RD Station University",
    sitemap: true,
    source: "https://university.rdstation.com/cursos",
    urls: [],
    hosts: ["university.rdstation.com"],
    match: /university\.rdstation\.com\/course\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito da Universidade RD Station, descoberto pelo sitemap oficial.",
    minimumRecords: 20,
    failOnIncomplete: true
  },
  {
    portal: "ENAP",
    source: "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=1",
    urls: [
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=1",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=2",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=3",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=4",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=5",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=6",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=7",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=8",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=9",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=10",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=11",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=12",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=13",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=14",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=15",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=16",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=17",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=18",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=19",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=20",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=21",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=22",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=23",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=24",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=25",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=26",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=27",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=28",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=29",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=30",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=31",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=32",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=33",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=34",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=35",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=36",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=37",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=38",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=39",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=40",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=41",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=42",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=43",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=44",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=45",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=46",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=47",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=48",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=49",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=50",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=51",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=52",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=53",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=54",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=55",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=56",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=57",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=58",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=59",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=60",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=61",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=62",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=63",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=64",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=65",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=66",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=67",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=68",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=69",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=70",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=71",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=72",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=73",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=74",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=75",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=76",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=77",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=78",
      "https://www.enap.gov.br/busca/?q=&tipo=cursos&ordenacao=recentes&modalidade=a_distancia&modalidade=remoto&inscricoes=Aberta&page=79"
    ],
    hosts: ["www.enap.gov.br", "suap.enap.gov.br", "www.escolavirtual.gov.br"],
    match: /(?:suap\.enap\.gov\.br\/vitrine\/curso\/\d+|www\.escolavirtual\.gov\.br\/curso\/\d+)(?:[/?#]|$)/i,
    sourceCountPattern: /de\s+(\d+)\s+resultados encontrados/i,
    requireReportedCount: true,
    strictCoverage: true,
    coverageRatio: 0.98,
    category: "Administração Pública",
    cert: "check",
    description: "Curso com inscrição aberta localizado no catálogo da ENAP.",
    minimumRecords: 1,
    failOnIncomplete: false,
    maxPages: 79
  },
  {
    portal: "Eu Capacito",
    source: "https://www.eucapacito.com.br/todos-os-cursos/",
    urls: [],
    hosts: ["www.eucapacito.com.br"],
    staticCourses: euCapacitoStaticCourses,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito do Eu Capacito; catálogo estático coletado em 29/08/2026.",
    minimumRecords: 1,
    failOnIncomplete: false
  },
  {
    portal: "UNA-SUS",
    source: "https://www.unasus.gov.br/cursos/busca?status=com%20oferta%20aberta&busca=no_orgao::Universidade%20Federal%20de%20Santa%20Catarina&ordenacao=Relev%C3%A2ncia%20na%20busca",
    urls: ["https://www.unasus.gov.br/cursos/busca?status=com%20oferta%20aberta&busca=no_orgao::Universidade%20Federal%20de%20Santa%20Catarina&ordenacao=Relev%C3%A2ncia%20na%20busca"],
    hosts: ["www.unasus.gov.br"],
    match: /www\.unasus\.gov\.br\/cursos\/(?!busca)[^?#]+/i,
    // Links de navegação que entraram como "curso" no catálogo antigo.
    exclude: /unasus\.gov\.br\/cursos\/(?:sobre|matriculas|historico_educacional)(?:[/?#]|$)/i,
    category: "Saúde",
    cert: "check",
    description: "Curso com oferta aberta da UNA-SUS.",
    minimumRecords: 1,
    failOnIncomplete: true,
    maxPages: 20
  },
  {
    portal: "Futuro Digital",
    sitemap: true,
    source: "https://www.futuro.digital/cursos-gratuitos?estado=dn&estado=nacional&estado=PB&category-1=cursos-gratuitos&fuzzy=0&operator=and&facets=estado%2Ccategory-1%2Cfuzzy%2Coperator&sort=price_desc&page=0",
    urls: [
      "https://www.futuro.digital/cursos-gratuitos?estado=dn&estado=nacional&estado=PB&category-1=cursos-gratuitos&fuzzy=0&operator=and&facets=estado%2Ccategory-1%2Cfuzzy%2Coperator&sort=price_desc&page=0"
    ],
    hosts: ["www.futuro.digital"],
    match: /www\.futuro\.digital\/[^/?#]+\/p(?:[/?#]|$)/i,
    followMatch: /www\.futuro\.digital\/cursos-gratuitos\?[^#]*\bpage=\d+/i,
    anchorSelector: 'a[href$="/p"]',
    paginationSelector: 'a[href*="page="]',
    requiredAnchorText: /grátis/i,
    titleFromClosestSelector: "li",
    titleLine: 1,
    waitForSelector: 'a[href$="/p"]',
    waitForSelectorTimeout: 30000,
    waitMs: 2500,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito localizado no catálogo do Futuro Digital; consulte as condições do certificado na página original.",
    minimumRecords: 1,
    failOnIncomplete: false,
    replaceOnValid: true,
    maxPages: 6
  },
  {
    enabled: false,
    pendingReview: true,
    portal: "Cruzeiro do Sul Virtual",
    source: "https://cursos.cruzeirodosulvirtual.com.br/cursos-livres/gratuito?initialMap=c&initialQuery=cursos-livres&map=category-1,especialidade",
    urls: [
      "https://cursos.cruzeirodosulvirtual.com.br/cursos-livres/gratuito?initialMap=c&initialQuery=cursos-livres&map=category-1,especialidade"
    ],
    hosts: ["cursos.cruzeirodosulvirtual.com.br"],
    match: /cursos\.cruzeirodosulvirtual\.com\.br\/cursos-livres-[^/?#]+\/p(?:[/?#]|$)/i,
    httpOnly: true,
    httpVtex: true,
    httpVtexUrl: "https://cruzeirodosul.myvtex.com/api/catalog_system/pub/products/search/?fq=C%3A%2F4%2F",
    httpVtexLinkOrigin: "https://cursos.cruzeirodosulvirtual.com.br",
    httpVtexPageSize: 50,
    httpVtexProperty: "especialidade",
    httpVtexValue: "Gratuito",
    httpVtexMaxPages: 24,
    requireReportedCount: true,
    strictCoverage: true,
    coverageRatio: 1,
    failOnErrors: true,
    failOnIncomplete: false,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito localizado no catálogo da Cruzeiro do Sul Virtual.",
    maxPages: 12
  },
  {
    portal: "Harvard",
    sitemap: true,
    source: "https://pll.harvard.edu/catalog?price%5B1%5D=1&max_price=&start_date=&keywords=&url=",
    urls: [
      "https://pll.harvard.edu/catalog?price%5B1%5D=1&max_price=&start_date=&keywords=&url="
    ],
    hosts: ["pll.harvard.edu"],
    match: /pll\.harvard\.edu\/course\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso listado no catálogo gratuito da Harvard.",
    maxPages: 24
  },
  {
    portal: "Fundação Itaú Autoformativos",
    source: "https://fundacaoitau.org.br/escola/autoformativos",
    urls: ["https://fundacaoitau.org.br/escola/autoformativos"],
    hosts: ["fundacaoitau.org.br"],
    match: /fundacaoitau\.org\.br\/escola\/autoformativos\/[^/?#]+/i,
    titleLineFromEnd: 3,
    waitMs: 4500,
    waitForSelector: 'a[href*="/escola/autoformativos/"]',
    waitForSelectorTimeout: 20000,
    nextPageSelector: 'button[aria-label="Go to next page"]',
    clientPages: 24,
    pageWaitMs: 4500,
    category: "Arte, cultura e educação",
    cert: "check",
    description: "Curso gratuito da Escola Fundação Itaú.",
    maxPages: 24
  },
  {
    portal: "Fundação Itaú Mediados",
    source: "https://fundacaoitau.org.br/escola/mediados",
    urls: ["https://fundacaoitau.org.br/escola/mediados"],
    hosts: ["fundacaoitau.org.br"],
    match: /fundacaoitau\.org\.br\/escola\/mediados\/[^/?#]+/i,
    waitMs: 4500,
    waitForSelector: 'a[href*="/escola/mediados/"]',
    waitForSelectorTimeout: 20000,
    titleLineFromEnd: 3,
    category: "Arte, cultura e educação",
    cert: "check",
    description: "Curso mediado da Escola Fundação Itaú; condições de inscrição podem variar.",
    maxPages: 4
  },

  {
    enabled: false,
    portal: "Stanford Online",
    source: "https://online.stanford.edu/explore?filter%5B0%5D=free_or_paid%3Afree&keywords=&items_per_page=12",
    urls: [
      "https://online.stanford.edu/explore?filter%5B0%5D=free_or_paid%3Afree&keywords=&items_per_page=12"
    ],
    hosts: ["online.stanford.edu"],
    match: /online\.stanford\.edu\/courses\/[^/?#]+/i,
    sourceCountPattern: /Course\s*\((\d+)\)/i,
    waitMs: 2200,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso gratuito ou de acesso livre localizado no catálogo Stanford Online.",
    waitForSelector: 'a[href*="/courses/"]',
    waitForSelectorTimeout: 30000,
    waitMs: 6500,
    minimumRecords: 1,
    strictCoverage: true,
    requireReportedCount: true,
    coverageRatio: 1,
    failOnIncomplete: true,
    maxPages: 20
  },
  {
    portal: "Ensino Einstein",
    sitemap: true,
    source: "https://ensino.einstein.br/curta-duracao/cursos-gratuitos?O=OrderByScoreDESC",
    urls: [
      "https://ensino.einstein.br/curta-duracao/cursos-gratuitos?O=OrderByScoreDESC"
    ],
    hosts: ["ensino.einstein.br"],
    match: /ensino\.einstein\.br\/[^/?#]+_p\d+\/p(?:[/?#]|$)/i,
    anchorSelector: "a.prateleira__view-product[href]",
    titleFromClosestSelector: ".prateleira__content",
    titleLine: 1,
    clientPageSelector: "ul.pages li.page-number",
    clientPages: 20,
    sourceCountPattern: /(?:Todos|Cursos\s+Gratuitos)\s*\((\d+)\)/i,
    waitMs: 2200,
    pageWaitMs: 2400,
    category: "Saúde",
    cert: "maybe",
    description: "Curso gratuito localizado no catálogo do Ensino Einstein.",
    minimumRecords: 1,
    strictCoverage: true,
    requireReportedCount: false,
    coverageRatio: 1,
    failOnIncomplete: true,
    maxPages: 4
  },
  {
    portal: "LÚMINA UFRGS",
    source: "https://lumina.ufrgs.br/course/index.php",
    urls: [
      "https://lumina.ufrgs.br/course/index.php?categoryid=7",
      "https://lumina.ufrgs.br/course/index.php?categoryid=1",
      "https://lumina.ufrgs.br/course/index.php?categoryid=5",
      "https://lumina.ufrgs.br/course/index.php?categoryid=4",
      "https://lumina.ufrgs.br/course/index.php?categoryid=6"
    ],
    hosts: ["lumina.ufrgs.br"],
    match: /lumina\.ufrgs\.br\/course\/view\.php\?[^#]*\bid=\d+/i,
    anchorSelector: 'a[href*="/course/view.php?id="]',
    paginationSelector: "div.paginacao a",
    titleFromClosestSelector: ".coursebox, .vid-tit",
    titleLine: 1,
    waitForSelector: 'a[href*="/course/view.php?id="]',
    waitForSelectorTimeout: 20000,
    waitMs: 1600,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito da plataforma LÚMINA da UFRGS.",
    minimumRecords: 1,
    failOnIncomplete: true,
    maxPages: 120
  },
  {
    enabled: false,
    portal: "OpenLearn",
    source: "https://www.open.edu/openlearn/free-courses/full-catalogue",
    urls: [
      "https://www.open.edu/openlearn/free-courses/full-catalogue"
    ],
    hosts: ["www.open.edu"],
    match: /www\.open\.edu\/openlearn\/(?:[^/?#]+\/){2,4}content-section-0(?:[/?#]|$)/i,
    sourceCountPattern: /Results:\s*(\d+)\s+items/i,
    waitMs: 2200,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito do catálogo OpenLearn da The Open University.",
    minimumRecords: 1,
    strictCoverage: true,
    requireReportedCount: true,
    coverageRatio: 1,
    failOnIncomplete: true,
    maxPages: 60
  },
  {
    enabled: false,
    pendingReview: true,
    portal: "e-Aulas USP",
    source: "https://eaulas.usp.br/portal/profession.action?profession=Ci%C3%AAncia+da+Computa%C3%A7%C3%A3o+e+Inform%C3%A1tica",
    urls: [
      "https://eaulas.usp.br/portal/profession.action?profession=Ci%C3%AAncia+da+Computa%C3%A7%C3%A3o+e+Inform%C3%A1tica"
    ],
    hosts: ["eaulas.usp.br"],
    match: /eaulas\.usp\.br\/portal\/course\.action\?[^#]*\bcourse=\d+/i,
    anchorSelector: 'a.limit3lines[href*="/portal/course.action?course="]',
    paginationSelector: "div.paginacao a",
    titleFromClosestSelector: ".vid-tit",
    titleLine: 1,
    sourceCountPattern: /Há\s+\d+\s+vídeos\s+disponíveis\s+em\s+(\d+)\s+disciplinas/i,
    waitMs: 1800,
    category: "Tecnologia e educação",
    cert: "material",
    description: "Disciplina com videoaulas gratuitas disponível no e-Aulas USP.",
    minimumRecords: 1,
    strictCoverage: true,
    requireReportedCount: true,
    coverageRatio: 1,
    failOnIncomplete: false,
    maxPages: 4
  },
  {
    portal: "Life Global",
    source: "https://www.life-global.org/pt/allcourses?page=1",
    urls: [
      "https://www.life-global.org/pt/allcourses?page=1"
    ],
    hosts: ["www.life-global.org"],
    match: /www\.life-global\.org\/pt\/course\/\d+-[^/?#]+/i,
    anchorSelector: 'a[href*="/pt/course/"]',
    paginationSelector: 'a[href*="page="]',
    waitMs: 2200,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito da HP LIFE, com certificado de conclusão.",
    minimumRecords: 1,
    failOnIncomplete: true,
    maxPages: 20
  },
  {
    portal: "Khan Academy",
    sitemap: true,
    source: "https://pt.khanacademy.org/computing",
    urls: [
      "https://pt.khanacademy.org/computing",
      "https://pt.khanacademy.org/college-careers-more/"
    ],
    hosts: ["pt.khanacademy.org"],
    match: /pt\.khanacademy\.org\/(?:computing\/(?:computer-programming|computer-science|hour-of-code|intro-to-python-fundamentals)(?:\/[^/?#]+)*|college-careers-more\/(?:internet-safety|uma-introducao-a-inteligencia-artificial)(?:\/[^/?#]+)*)/i,
    exclude: /(?:hour-of-code-resources|teacher-resources)/i,
    waitMs: 1800,
    category: "Tecnologia e educação",
    cert: "free",
    description: "Curso e conteúdo formativo gratuito da Khan Academy em português.",
    minimumRecords: 1,
    failOnIncomplete: true,
    maxPages: 4
  },
  {
    httpOnly: true,
    // A exportação CSV antiga morreu com o novo SPA; a API oficial
    // api-evg.enap.gov.br/v1/cursos lista o catálogo (limit máx. 100).
    httpApiUrl: "https://api-evg.enap.gov.br/v1/cursos",
    httpApiPageSize: 100,
    httpApiMaxPages: 20,
    httpApiIdField: "id_curso",
    httpApiTitleField: "tx_nome_curso",
    httpCoursePath: "/curso/{id}",
    portal: "Escola Virtual Gov",
    source: "https://www.escolavirtual.gov.br/catalogo",
    urls: [
      "https://www.escolavirtual.gov.br/catalogo"
    ],
    hosts: ["www.escolavirtual.gov.br"],
    match: /www\.escolavirtual\.gov\.br\/curso\/\d+(?:[/?#]|$)/i,
    anchorSelector: 'a[href*="/curso/"]',
    waitForSelector: 'a[href*="/curso/"]',
    waitForSelectorTimeout: 30000,
    paginationSelector: 'a[href*="/catalogo?page="]',
    titleFromClosestSelector: ".card",
    sourceCountPattern: /(\d+)\s+de\s+(\d+)\s+resultados encontrados/i,
    sourceCountGroup: 2,
    waitMs: 5000,
    category: "Cursos gratuitos",
    cert: "check",
    description: "Curso gratuito da Escola Virtual de Governo.",
    minimumRecords: 1,
    strictCoverage: true,
    requireReportedCount: true,
    coverageRatio: 1,
    failOnIncomplete: true,
    maxPages: 90
  },
  {
    portal: "IBM SkillsBuild",
    source: "https://skillsbuild.org/pt-br/learning-catalog?languages=pt-br",
    urls: [
      "https://skillsbuild.org/pt-br/learning-catalog?languages=pt-br",
      "https://skillsbuild.org/pt-br/learning-catalog/university-catalog?languages=pt-br",
      "https://skillsbuild.org/pt-br/learning-catalog/high-school-catalog?languages=pt-br"
    ],
    hosts: ["skillsbuild.org", "skills.yourlearning.ibm.com"],
    match: /skills\.yourlearning\.ibm\.com\/activity\/ALM-COURSE_\d+/i,
    anchorSelector: 'a[href*="skills.yourlearning.ibm.com/activity/ALM-COURSE_"]',
    waitMs: 3000,
    category: "Tecnologia",
    cert: "maybe",
    description: "Curso ou atividade gratuita do catálogo IBM SkillsBuild em português.",
    minimumRecords: 200,
    failOnIncomplete: true,
    maxPages: 8
  },
  {
    portal: "Microsoft Learn",
    source: "https://learn.microsoft.com/pt-br/training/browse/",
    urls: [
      "https://learn.microsoft.com/pt-br/training/browse/",
      "https://learn.microsoft.com/pt-br/training/student-hub/",
      "https://learn.microsoft.com/pt-br/training/career-paths/"
    ],
    hosts: ["learn.microsoft.com"],
    match: /learn\.microsoft\.com\/pt-br\/training\/(?:modules|paths)\/[^/?#]+/i,
    followMatch: /learn\.microsoft\.com\/pt-br\/training\/career-paths\/[^/?#]+\/?$/i,
    waitMs: 1800,
    category: "Tecnologia",
    cert: "maybe",
    description: "Módulo ou roteiro gratuito do Microsoft Learn em português.",
    minimumRecords: 1,
    failOnIncomplete: true,
    maxPages: 120
  },
  {
    portal: "Escola de Pessoas",
    sitemap: true,
    source: "https://escoladepessoas.com.br/trilha/consultoria/",
    urls: [
      "https://escoladepessoas.com.br/trilha/consultoria/#cursos",
      "https://escoladepessoas.com.br/trilha/atracao-de-talentos/",
      "https://escoladepessoas.com.br/trilha/departamento-pessoal/",
      "https://escoladepessoas.com.br/trilha/desenvolvimento-e-performance/",
      "https://escoladepessoas.com.br/trilha/gestao-comportamental/",
      "https://escoladepessoas.com.br/trilha/gestao-de-pessoas/",
      "https://escoladepessoas.com.br/trilha/lideranca/",
      "https://escoladepessoas.com.br/trilha/negocios/",
      "https://escoladepessoas.com.br/trilha/retencao-e-engajamento/"
    ],
    hosts: ["escoladepessoas.com.br"],
    match: /escoladepessoas\.com\.br\/curso\/[^/?#]+/i,
    anchorSelector: 'a.elementor-button[href*="/curso/"]',
    titleFromClosestSelector: ".card-curso",
    waitMs: 1400,
    category: "Gestão de pessoas",
    cert: "maybe",
    description: "Curso gratuito da Escola de Pessoas.",
    minimumRecords: 1,
    failOnIncomplete: true,
    maxPages: 12
  },
  {
    portal: "Cisco CiberEducação",
    source: "https://www.cisco.com/c/m/pt_br/brasil-digital-e-inclusivo/cibereducacao/aluno.html",
    urls: [],
    hosts: ["www.cisco.com", "community.cisco.com", "netacad.com"],
    staticCourses: [
      {
        title: "Sensibilização para a Segurança Digital",
        url: "https://community.cisco.com/t5/programa-cibereduca%C3%A7%C3%A3o-cisco-do-brasil/maratona-cibereduca%C3%A7%C3%A3o-cisco-brasil-2026-inscri%C3%A7%C3%B5es-abertas/ba-p/5564710"
      }
    ],
    category: "Tecnologia",
    cert: "check",
    description: "Curso gratuito da Maratona CiberEducação Cisco Brasil."
  }
,
  {
    portal: "Kultivi",
    sitemap: true,
    source: "https://kultivi.com/cursos",
    urls: [],
    hosts: ["kultivi.com"],
    // Só /curso/ (gratuito); /loja/ é produto pago e fica fora.
    match: /kultivi\.com\/curso\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso gratuito da Kultivi, descoberto pelo sitemap oficial.",
    minimumRecords: 100,
    failOnIncomplete: true
  },
  {
    portal: "DIO",
    sitemap: true,
    source: "https://www.dio.me/catalog",
    urls: [],
    hosts: ["www.dio.me"],
    // Só bootcamps (programas gratuitos com parceiros); /courses/ inclui
    // conteúdo do plano pago DIO Pro e fica fora.
    match: /dio\.me\/bootcamp\/[^/?#]+/i,
    category: "Tecnologia",
    cert: "free",
    description: "Bootcamp gratuito da DIO com empresas parceiras, descoberto pelo sitemap oficial.",
    minimumRecords: 10,
    failOnIncomplete: true
  },
  {
    portal: "HubSpot Academy",
    sitemap: true,
    source: "https://academy.hubspot.com/courses",
    urls: [],
    hosts: ["academy.hubspot.com"],
    match: /academy\.hubspot\.com\/courses\/[^/?#]+/i,
    category: "Marketing e vendas",
    cert: "free",
    description: "Curso gratuito da HubSpot Academy, descoberto pelo sitemap oficial.",
    minimumRecords: 30,
    failOnIncomplete: true
  },
  {
    portal: "UFES MOOC",
    sitemap: true,
    source: "https://mooc.ufes.br/cursos/",
    urls: [],
    hosts: ["mooc.ufes.br"],
    // Só /cursos/ em português; /courses/ duplica em inglês.
    match: /mooc\.ufes\.br\/cursos\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso gratuito da Universidade Federal do Espírito Santo, descoberto pelo sitemap oficial.",
    minimumRecords: 10,
    failOnIncomplete: true
  },
  {
    portal: "Sebrae",
    source: "https://loja.sebrae.com.br/cursos/cursos-online?price=0--1",
    urls: ["https://loja.sebrae.com.br/cursos/cursos-online?price=0--1"],
    hosts: ["loja.sebrae.com.br"],
    // Filtro de gratuidade na fonte: price=0--1 (mesmo princípio do Sebrae PB).
    match: /loja\.sebrae\.com\.br\/[^/?#]+-\d{8,}(?:[/?#]|$)/i,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso online gratuito do Sebrae nacional, localizado no catálogo filtrado por preço zero.",
    waitMs: 3000,
    maxPages: 20,
    minimumRecords: 20,
    failOnIncomplete: true
  },
  {
    portal: "SEST SENAT",
    sitemap: true,
    source: "https://digital.sestsenat.org.br/cursos",
    urls: [],
    hosts: ["digital.sestsenat.org.br"],
    // EaD do Sistema S: cursos e certificado gratuitos, sem preço na página.
    match: /digital\.sestsenat\.org\.br\/cursos\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "free",
    description: "Curso online gratuito da EaD SEST SENAT, descoberto pelo sitemap oficial.",
    minimumRecords: 50,
    failOnIncomplete: true
  },
  {
    portal: "GINEAD",
    sitemap: true,
    source: "https://www.ginead.com.br/cursos",
    urls: [],
    hosts: ["www.ginead.com.br"],
    // Curso gratuito; certificado opcional pago (mesmo modelo do Prime Cursos).
    match: /ginead\.com\.br\/curso\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso online gratuito da GINEAD, descoberto pelo sitemap oficial.",
    minimumRecords: 100,
    failOnIncomplete: true
  },
  {
    portal: "Pensar Cursos",
    sitemap: true,
    source: "https://www.pensarcursos.com.br/cursos",
    urls: [],
    hosts: ["www.pensarcursos.com.br"],
    // Curso gratuito; certificado opcional pago (mesmo modelo do Prime Cursos).
    match: /pensarcursos\.com\.br\/curso\/[^/?#]+/i,
    category: "Cursos gratuitos",
    cert: "maybe",
    description: "Curso online gratuito da Pensar Cursos, descoberto pelo sitemap oficial.",
    minimumRecords: 500,
    failOnIncomplete: true
  }
];

function canonicalUrl(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) {
      return "";
    }
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(key) || /^(fbclid|gclid)$/i.test(key)) {
        url.searchParams.delete(key);
      }
    }
    if (url.pathname.length > 1) {
      url.pathname = url.pathname.replace(/\/+$/, "");
    }
    return url.toString();
  } catch {
    return "";
  }
}

function cleanText(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function titleFromSlug(value) {
  try {
    const url = new URL(value);
    const parts = url.pathname.split("/").filter(Boolean);
    let slug = parts.at(-1) || parts.at(-2) || "";
    if (slug.toLowerCase() === "p" && parts.length > 1) {
      slug = parts.at(-2);
    }
    return decodeURIComponent(slug)
      .replace(/\.(html?|php)$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (letter) => letter.toUpperCase())
      .trim();
  } catch {
    return "";
  }
}

const TITLE_OVERRIDES = new Map([
  [
    "https://app.santanderopenacademy.com/pt-BR/program/santander-certificacoes-financeiras-2026-2-semestre",
    "Santander Certificações Financeiras 2026"
  ],
  [
    "https://app.santanderopenacademy.com/pt-BR/program/como-investir-em-voce-2026",
    "Como Investir em você 2026"
  ],
  [
    "https://app.santanderopenacademy.com/pt-BR/program/ciberseguranca-do-zero-a-pratica",
    "Cibersegurança do Zero à Prática"
  ],
  [
    "https://app.santanderopenacademy.com/pt-BR/program/santander-fala-mundo-2026-3-edicao",
    "Santander Fala Mundo 2026"
  ],
  [
    "https://app.santanderopenacademy.com/pt-BR/program/santander-marketing-digital",
    "Santander Marketing Digital"
  ]
]);

const GENERIC_TITLE_PATTERN =
  /^(?:mais informações|mais informacoes|saiba mais|ver curso|acessar curso|learn more|search|comece a explorar|inscreva-se)$/i;

function usefulTitle(value) {
  let title = cleanText(value);
  if (!title || GENERIC_TITLE_PATTERN.test(title)) {
    return "";
  }
  title = title
    .replace(/^clique para acessar\s+/i, "")
    .replace(/^(ver|acessar|conheça|saiba mais|learn more)\s*(curso)?\s*$/i, "")
    .replace(/\s*(ver curso|saiba mais|learn more|acessar curso)\s*$/i, "")
    .trim();
  if (!title || GENERIC_TITLE_PATTERN.test(title)) {
    return "";
  }
  return title.length > 180 ? title.slice(0, 177).trimEnd() + "..." : title;
}

function allowedHost(hostname, config) {
  return config.hosts.some(
    (host) => hostname === host || hostname.endsWith("." + host)
  );
}

function shouldFollowPagination(anchor, url, config) {
  const label = cleanText(anchor.text || anchor.aria || anchor.title);
  const rel = cleanText(anchor.rel);
  const semantic = /\b(next|previous|próximo|anterior|seguinte|último|last)\b/i.test(label);
  if (!PAGINATION_PATTERN.test(url) && !semantic) {
    return false;
  }
  return semantic || /\bnext\b/i.test(rel) || /^\d{1,3}$/.test(label);
}

async function readPageAnchors(page, config = {}) {
  const selectors = [
    config.anchorSelector || "a[href]",
    config.paginationSelector
  ].filter(Boolean);
  const selector = [...new Set(selectors)].join(", ");
  return page.locator(selector).evaluateAll(
    (nodes, options) =>
      nodes.map((node) => {
        const onclick = node.getAttribute("onclick") || "";
        const callbackMatch = onclick.match(
          /(?:load|location(?:\.href)?|window\.open)\s*\(\s*['"]([^'"]+)/i
        );
        let href = node.href;
        if (callbackMatch?.[1]) {
          try {
            href = new URL(
              callbackMatch[1].replace(/&amp;/g, "&"),
              window.location.href
            ).href;
          } catch {
            href = node.href;
          }
        }

        const closest = options.closestSelector
          ? node.closest(options.closestSelector)
          : null;
        const nearbyTitle =
          closest?.querySelector("h1,h2,h3,h4,h5,h6")?.innerText || "";
        const closestText = closest?.innerText || "";

        return {
          href,
          text: node.innerText || node.textContent || "",
          title: node.getAttribute("title") || "",
          aria: node.getAttribute("aria-label") || "",
          rel: node.getAttribute("rel") || "",
          nearbyTitle,
          closestText
        };
      }),
    { closestSelector: config.titleFromClosestSelector || "" }
  );
}

async function readShadowCards(page, config) {
  if (!config.cardHostSelector || !config.cardSelector) {
    return [];
  }

  return page
    .evaluate(
      ({ hostSelector, cardSelector, itemAttribute }) => {
        const host = document.querySelector(hostSelector);
        const root = host?.shadowRoot;
        if (!root) {
          return [];
        }

        return [...root.querySelectorAll(cardSelector)]
          .map((node) => {
            const raw = node.getAttribute(itemAttribute);
            if (!raw) {
              return null;
            }
            try {
              return JSON.parse(raw);
            } catch {
              return null;
            }
          })
          .filter(Boolean);
      },
      {
        hostSelector: config.cardHostSelector,
        cardSelector: config.cardSelector,
        itemAttribute: config.cardAttribute || "data-item"
      }
    )
    .catch(() => []);
}

function registerCardItems(items, config, records) {
  for (const item of items) {
    const typeField = config.cardTypeField || "resourceType";
    if (config.cardTypes && !config.cardTypes.includes(item[typeField])) {
      continue;
    }

    const url = canonicalUrl(item[config.cardUrlField || "url"]);
    if (!url) {
      continue;
    }

    const parsed = new URL(url);
    if (!allowedHost(parsed.hostname, config)) {
      continue;
    }

    const title = usefulTitle(item[config.cardTitleField || "title"]) || titleFromSlug(url);
    const excludedByUrl = config.exclude && config.exclude.test(url);
    const excludedByTitle = config.excludeTitle && config.excludeTitle.test(title);
    if (config.match && config.match.test(url) && !excludedByUrl && !excludedByTitle && title) {
      records.set(url, { url, title });
    }
  }
}

function anchorTitle(anchor, config) {
  if (config.titleFromClosestSelector) {
    const nearbyTitle = usefulTitle(anchor.nearbyTitle);
    if (nearbyTitle) {
      return nearbyTitle;
    }

    const lines = String(anchor.closestText || "")
      .split(/\r?\n/)
      .map(cleanText)
      .filter(Boolean);
    const lineNumber = Number(config.titleLine || 1);
    const candidate = lines.at(Math.max(0, lineNumber - 1));
    if (candidate) {
      const title = usefulTitle(candidate);
      if (title) {
        return title;
      }
    }
  }

  if (config.titleLineFromEnd) {
    const lines = String(anchor.text || "")
      .split(/\r?\n/)
      .map(cleanText)
      .filter(Boolean);
    const candidate = lines.at(-config.titleLineFromEnd);
    if (candidate) {
      const title = usefulTitle(candidate);
      if (title) {
        return title;
      }
    }
  }

  return config.preferAnchorTitle
    ? usefulTitle(anchor.title) ||
        usefulTitle(anchor.text) ||
        usefulTitle(anchor.aria) ||
        titleFromSlug(anchor.href)
    : usefulTitle(anchor.text) ||
        usefulTitle(anchor.title) ||
        usefulTitle(anchor.aria) ||
        titleFromSlug(anchor.href);
}

async function scrollCatalog(page) {
  await page
    .evaluate(async () => {
      for (let index = 0; index < 7; index += 1) {
        window.scrollTo(0, document.body.scrollHeight);
        await new Promise((resolve) => setTimeout(resolve, 350));
      }
      window.scrollTo(0, 0);
    })
    .catch(() => {});
}

function registerAnchors(anchors, config, records, pending, queued, visited) {
  for (const anchor of anchors) {
    const url = canonicalUrl(anchor.href);
    if (!url) {
      continue;
    }
    const parsed = new URL(url);
    if (!allowedHost(parsed.hostname, config)) {
      continue;
    }

    const title = anchorTitle(anchor, config);
    const requiredAnchorText = config.requiredAnchorText;
    const failsRequiredText =
      requiredAnchorText &&
      !requiredAnchorText.test(cleanText(anchor.closestText || anchor.text));
    const excludedByUrl = config.exclude && config.exclude.test(url);
    const excludedByTitle = config.excludeTitle && config.excludeTitle.test(title);
    if (
      config.match &&
      config.match.test(url) &&
      !excludedByUrl &&
      !excludedByTitle &&
      !failsRequiredText
    ) {
      if (title) {
        const previous = records.get(url);
        if (!previous || previous.title === titleFromSlug(url)) {
          records.set(url, { url, title });
        }
      }
    }

    const followsConfiguredPage =
      config.followMatch && config.followMatch.test(url);
    if (
      pending.length + visited.size < (config.maxPages || 12) &&
      !visited.has(url) &&
      !queued.has(url) &&
      (followsConfiguredPage || shouldFollowPagination(anchor, url, config))
    ) {
      queued.add(url);
      pending.push(url);
    }
  }
}


function decodeHtmlEntities(value) {
  return String(value || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => {
      const number = parseInt(code, 16);
      return Number.isFinite(number) && number <= 0x10ffff
        ? String.fromCodePoint(number)
        : " ";
    })
    .replace(/&#(\d+);/g, (_, code) => {
      const number = Number(code);
      return Number.isFinite(number) && number <= 0x10ffff
        ? String.fromCodePoint(number)
        : " ";
    });
}

function stripMarkup(value) {
  return decodeHtmlEntities(
    String(value || "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  );
}

async function collectHttpPortal(config) {
  const pending = [...config.urls].map(canonicalUrl).filter(Boolean);
  const queued = new Set(pending);
  const visited = new Set();
  const records = new Map();
  const errors = [];
  let reportedCount = null;
  const maxPages = config.maxPages || 12;
  const anchorPattern =
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a\s*>/gi;
  const requestHeaders = {
    accept: "text/html,application/xhtml+xml",
    "accept-language": "pt-BR,pt;q=0.9,en;q=0.8",
    "cache-control": "no-cache",
    pragma: "no-cache",
    referer: "https://www.escolavirtual.gov.br/catalogo",
    "user-agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36"
  };



  if (config.httpVtex) {
    const pageSize = Math.max(1, Number(config.httpVtexPageSize || 50));
    const maxApiPages = Number(config.httpVtexMaxPages || 24);
    const apiBaseUrl = config.httpVtexUrl || config.source;
    let from = 0;
    let total = null;
    let reachedEnd = false;

    for (let pageNumber = 0; pageNumber < maxApiPages; pageNumber += 1) {
      const apiUrl = new URL(apiBaseUrl);
      apiUrl.searchParams.set("_from", String(from));
      apiUrl.searchParams.set("_to", String(from + pageSize - 1));
      const requestUrl = canonicalUrl(apiUrl.toString());
      if (!requestUrl) {
        errors.push(apiBaseUrl + " -> URL da API inválida");
        break;
      }
      visited.add(requestUrl);

      let response;
      let products;
      try {
        response = await fetchWithTimeout(requestUrl, {
          headers: {
            ...requestHeaders,
            accept: "application/json,text/plain,*/*",
            referer: config.source
          },
          redirect: "follow"
        });
        const payload = await response.text();
        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }
        try {
          products = JSON.parse(payload);
        } catch (error) {
          throw new Error(
            "JSON inválido: " +
              (error instanceof Error ? error.message : String(error))
          );
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(requestUrl + " -> " + message);
        break;
      }

      if (!Array.isArray(products)) {
        errors.push(requestUrl + " -> resposta não é uma lista de produtos");
        break;
      }

      const resourceRange = response.headers.get("resources") || "";
      const rangeMatch = resourceRange.match(/^(\d+)-(\d+)\/(\d+)$/);
      if (rangeMatch) {
        total = Number(rangeMatch[3]);
      }

      const propertyName = config.httpVtexProperty || "especialidade";
      const expectedValue = cleanText(config.httpVtexValue || "").toLowerCase();
      for (const product of products) {
        if (!product || typeof product !== "object") {
          continue;
        }

        const values = Array.isArray(product[propertyName])
          ? product[propertyName]
          : [product[propertyName]];
        if (
          expectedValue &&
          !values.some(
            (value) => cleanText(value).toLowerCase() === expectedValue
          )
        ) {
          continue;
        }

        const title = usefulTitle(product.productName);
        if (!title || !product.link) {
          continue;
        }

        let courseUrl = canonicalUrl(product.link);
        if (courseUrl && config.httpVtexLinkOrigin) {
          try {
            const publicOrigin = new URL(config.httpVtexLinkOrigin);
            const parsedCourseUrl = new URL(courseUrl);
            parsedCourseUrl.protocol = publicOrigin.protocol;
            parsedCourseUrl.host = publicOrigin.host;
            courseUrl = canonicalUrl(parsedCourseUrl.toString());
          } catch {
            courseUrl = "";
          }
        }
        if (
          courseUrl &&
          allowedHost(new URL(courseUrl).hostname, config) &&
          config.match.test(courseUrl)
        ) {
          records.set(courseUrl, { url: courseUrl, title });
        }
      }

      if (
        products.length === 0 ||
        (Number.isFinite(total) && from + products.length >= total) ||
        products.length < pageSize
      ) {
        reachedEnd = true;
        break;
      }
      from += products.length;
    }

    if (Number.isFinite(total) && !reachedEnd) {
      errors.push(
        apiBaseUrl +
          " -> paginação incompleta (" +
          from +
          " de " +
          total +
          " produtos)"
      );
    }
    if (reachedEnd) {
      reportedCount = records.size;
    }

    return {
      records: [...records.values()],
      visited: visited.size,
      reportedCount,
      errors
    };
  }

  if (config.httpState) {
    while (pending.length && visited.size < maxPages) {
      const catalogUrl = pending.shift();
      queued.delete(catalogUrl);
      if (visited.has(catalogUrl)) {
        continue;
      }
      visited.add(catalogUrl);

      try {
        const response = await fetchWithTimeout(catalogUrl, {
          headers: requestHeaders,
          redirect: "follow"
        });
        const html = await response.text();
        if (!response.ok) {
          throw new Error("HTTP " + response.status);
        }

        const stateMatch = html.match(
          /data-varname="__STATE__"[^>]*>\s*<script>([\s\S]*?)<\/script>/i
        );
        if (!stateMatch) {
          throw new Error(
            "estado estruturado __STATE__ não encontrado (" + html.length + " bytes)"
          );
        }

        let state;
        try {
          state = JSON.parse(stateMatch[1].trim());
        } catch (error) {
          throw new Error(
            "estado estruturado inválido: " +
              (error instanceof Error ? error.message : String(error))
          );
        }

        const searchKey = Object.keys(state).find((key) =>
          key.startsWith("$ROOT_QUERY.productSearch(")
        );
        const searchResult = searchKey ? state[searchKey] : null;
        const reported = Number(searchResult?.recordsFiltered);
        if (Number.isFinite(reported) && reported >= 0) {
          reportedCount = reported;
        }

        const productsFromSearch = Array.isArray(searchResult?.products)
          ? searchResult.products
              .map((reference) => state[reference?.id])
              .filter(Boolean)
          : [];
        const products =
          productsFromSearch.length > 0
            ? productsFromSearch
            : Object.entries(state)
                .filter(
                  ([key, value]) =>
                    /^Product:[^.]+$/.test(key) &&
                    value &&
                    typeof value === "object"
                )
                .map(([, value]) => value);

        for (const product of products) {
          const title = usefulTitle(product.productName);
          if (!title || !product.link) {
            continue;
          }

          let courseUrl = "";
          try {
            courseUrl = canonicalUrl(
              new URL(product.link, catalogUrl).toString()
            );
          } catch {
            continue;
          }

          if (
            courseUrl &&
            allowedHost(new URL(courseUrl).hostname, config) &&
            config.match.test(courseUrl)
          ) {
            records.set(courseUrl, { url: courseUrl, title });
          }
        }

        const pageUrl = new URL(catalogUrl);
        const currentPage = Math.max(
          1,
          Number(pageUrl.searchParams.get(config.httpStatePageParameter || "page")) || 1
        );
        const pageSize = Number(config.httpStatePageSize || 12);
        const totalPages =
          Number.isFinite(reportedCount) && pageSize > 0
            ? Math.ceil(reportedCount / pageSize)
            : currentPage;

        if (currentPage < totalPages && visited.size < maxPages) {
          pageUrl.searchParams.set(
            config.httpStatePageParameter || "page",
            String(currentPage + 1)
          );
          const nextUrl = canonicalUrl(pageUrl.toString());
          if (
            nextUrl &&
            !visited.has(nextUrl) &&
            !queued.has(nextUrl)
          ) {
            queued.add(nextUrl);
            pending.push(nextUrl);
          }
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        errors.push(catalogUrl + " -> " + message);
      }
    }

    return {
      records: [...records.values()],
      visited: visited.size,
      reportedCount,
      errors
    };
  }

  if (config.httpApiUrl) {
    try {
      const pageSize = Math.max(1, Number(config.httpApiPageSize || 100));
      const maxApiPages = Number(config.httpApiMaxPages || 20);
      for (let page = 1; page <= maxApiPages; page += 1) {
        const apiUrl = new URL(config.httpApiUrl);
        apiUrl.searchParams.set("limit", String(pageSize));
        apiUrl.searchParams.set("page", String(page));
        const response = await fetchWithTimeout(apiUrl.toString(), {
          headers: { ...requestHeaders, accept: "application/json" },
          redirect: "follow"
        });
        if (!response.ok) {
          throw new Error("HTTP " + response.status + " na página " + page);
        }
        const payload = await response.json();
        const items = Array.isArray(payload?.data) ? payload.data : [];
        if (Number.isFinite(payload?.meta?.total)) {
          reportedCount = payload.meta.total;
        }
        for (const item of items) {
          const title = usefulTitle(item?.[config.httpApiTitleField || "title"]);
          const id = item?.[config.httpApiIdField || "id"];
          if (!title || id === undefined || id === null) {
            continue;
          }
          const courseUrl = canonicalUrl(
            new URL(
              config.httpCoursePath.replace("{id}", String(id)),
              config.source
            ).toString()
          );
          if (courseUrl && config.match && config.match.test(courseUrl)) {
            records.set(courseUrl, { url: courseUrl, title });
          }
        }
        visited.add(apiUrl.toString());
        const lastPage = Number(payload?.meta?.last_page || page);
        if (!items.length || page >= lastPage) {
          break;
        }
      }
      if (records.size > 0) {
        return {
          records: [...records.values()],
          visited: visited.size,
          reportedCount,
          errors
        };
      }
      throw new Error("API sem registros reconhecíveis");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(config.httpApiUrl + " -> " + message);
    }
  }

  if (config.httpExportUrl) {
    try {
      const response = await fetchWithTimeout(config.httpExportUrl, {
        headers: {
          ...requestHeaders,
          accept: "text/csv,text/plain,*/*"
        },
        redirect: "follow"
      });
      const exported = await response.text();
      if (!response.ok) {
        throw new Error("HTTP " + response.status);
      }

      if (config.httpExportFormat === "pipe") {
        const rowPattern = /^(\d+)\|([^\r\n|]*)/gm;
        for (const row of exported.matchAll(rowPattern)) {
          const title = usefulTitle(decodeHtmlEntities(row[2]));
          if (!title) {
            continue;
          }
          const courseUrl = canonicalUrl(
            new URL(
              config.httpCoursePath.replace("{id}", row[1]),
              config.httpExportUrl
            ).toString()
          );
          if (courseUrl && config.match && config.match.test(courseUrl)) {
            records.set(courseUrl, { url: courseUrl, title });
          }
        }
      }

      if (records.size > 0) {
        reportedCount = records.size;
        return {
          records: [...records.values()],
          visited: 1,
          reportedCount,
          errors
        };
      }
      throw new Error(
        "exportação sem registros reconhecíveis (" + exported.length + " bytes)"
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(config.httpExportUrl + " -> " + message);
    }
  }

  while (pending.length && visited.size < maxPages) {
    const catalogUrl = pending.shift();
    queued.delete(catalogUrl);
    if (visited.has(catalogUrl)) {
      continue;
    }
    visited.add(catalogUrl);

    try {
      const requestUrls = [catalogUrl];
      try {
        const pageOneUrl = new URL(catalogUrl);
        if (!pageOneUrl.searchParams.has("page")) {
          pageOneUrl.searchParams.set("page", "1");
          requestUrls.push(pageOneUrl.toString());
        }
      } catch {}

      let html = "";
      let lastFailure = "";
      for (let attempt = 0; attempt < 3 && !html; attempt += 1) {
        const requestUrl = requestUrls[attempt % requestUrls.length];
        try {
          const response = await fetchWithTimeout(requestUrl, {
            headers: requestHeaders,
            redirect: "follow"
          });
          const candidate = await response.text();
          const bodyText = stripMarkup(candidate);
          const hasCourseLinks =
            config.match && config.match.test(candidate);
          const hasExpectedCount =
            config.sourceCountPattern &&
            config.sourceCountPattern.test(bodyText);

          if (!response.ok) {
            throw new Error("HTTP " + response.status);
          }
          if (!hasCourseLinks && !hasExpectedCount) {
            throw new Error(
              "resposta sem cursos/contador (" + candidate.length + " bytes)"
            );
          }

          html = candidate;
          break;
        } catch (error) {
          lastFailure = error instanceof Error ? error.message : String(error);
          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
          }
        }
      }

      if (!html) {
        errors.push(catalogUrl + " -> " + lastFailure);
        continue;
      }

      const bodyText = stripMarkup(html);
      if (config.sourceCountPattern) {
        const countMatch = bodyText.match(config.sourceCountPattern);
        if (countMatch) {
          reportedCount = Number(countMatch[config.sourceCountGroup || 1]);
        }
      }

      for (const match of html.matchAll(anchorPattern)) {
        const rawHref = decodeHtmlEntities(match[1] || match[2] || "").trim();
        let url = "";
        try {
          url = canonicalUrl(new URL(rawHref, catalogUrl).toString());
        } catch {
          continue;
        }
        if (!url || !allowedHost(new URL(url).hostname, config)) {
          continue;
        }

        const title = usefulTitle(stripMarkup(match[3]));
        if (config.match && config.match.test(url) && title) {
          records.set(url, { url, title });
        }

        const isCatalogPage =
          /\/catalogo\?[^#]*\bpage=\d+/i.test(url);
        if (
          isCatalogPage &&
          pending.length + visited.size < maxPages &&
          !visited.has(url) &&
          !queued.has(url)
        ) {
          queued.add(url);
          pending.push(url);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(catalogUrl + " -> " + message);
    }
  }

  return {
    records: [...records.values()],
    visited: visited.size,
    reportedCount,
    errors
  };
}

// Camada de descoberta por sitemap (piloto): lê robots.txt + sitemap.xml
// do domínio, segue índice de sitemaps (teto de 25 filhos) e devolve as
// URLs que casam o padrão de curso do portal. É fonte complementar em
// união com a coleta normal — erro aqui não derruba o portal.
async function collectSitemapRecords(config) {
  const headers = {
    accept: "application/xml,text/xml,text/plain,*/*",
    "accept-language": "pt-BR,pt;q=0.9,en;q=0.8",
    "user-agent":
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/140 Safari/537.36"
  };
  const records = new Map();
  const errors = [];
  const locs = (xml) =>
    [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((match) =>
      match[1].replace(/&amp;/g, "&")
    );
  const getText = async (url) => {
    const response = await fetchWithTimeout(url, { headers, redirect: "follow" });
    const text = (await response.text()).slice(0, 8_000_000);
    if (!response.ok) {
      throw new Error("HTTP " + response.status);
    }
    return text;
  };

  for (const host of (config.hosts || []).slice(0, 3)) {
    let declared = [];
    try {
      const robots = await getText("https://" + host + "/robots.txt");
      declared = [...robots.matchAll(/^sitemap:\s*(\S+)/gim)].map((match) => match[1]);
    } catch {
      // robots.txt ausente/ilegível: tenta os caminhos padrão mesmo assim
    }
    const candidates = [
      ...new Set([
        ...declared,
        "https://" + host + "/sitemap.xml",
        "https://" + host + "/sitemap_index.xml"
      ])
    ].slice(0, 4);

    for (const candidate of candidates) {
      let xml;
      try {
        xml = await getText(candidate);
      } catch (error) {
        errors.push(candidate + " -> " + (error instanceof Error ? error.message : String(error)));
        continue;
      }
      if (!xml.includes("<loc>")) {
        continue;
      }
      const urls = [];
      if (/<sitemapindex/i.test(xml)) {
        for (const child of locs(xml).slice(0, 25)) {
          try {
            urls.push(...locs(await getText(child)));
          } catch (error) {
            errors.push(child + " -> " + (error instanceof Error ? error.message : String(error)));
          }
          if (urls.length > 200000) break;
        }
      } else {
        urls.push(...locs(xml));
      }
      for (const rawUrl of urls) {
        const url = canonicalUrl(rawUrl);
        if (!url || records.has(url)) continue;
        let hostname;
        try {
          hostname = new URL(url).hostname;
        } catch {
          continue;
        }
        if (!allowedHost(hostname, config) || !config.match.test(url)) continue;
        // Título vazio de propósito: o merge preserva o título já
        // catalogado e só deriva do slug para curso realmente novo.
        if (usefulTitle(titleFromSlug(url))) records.set(url, { url, title: "" });
      }
    }
  }
  return { records: [...records.values()], errors };
}

async function collectPortal(browser, config) {
  if (config.httpOnly) {
    return collectHttpPortal(config);
  }
  const context = await browser.newContext();
  const pending = [...config.urls];
  const queued = new Set(pending);
  const visited = new Set();
  const records = new Map();
  const errors = [];
  let reportedCount = null;

  while (pending.length && visited.size < (config.maxPages || 12)) {
    const catalogUrl = pending.shift();
    queued.delete(catalogUrl);
    if (visited.has(catalogUrl)) {
      continue;
    }
    visited.add(catalogUrl);

    const page = await context.newPage();
    try {
      const response = await page.goto(catalogUrl, {
        waitUntil: "domcontentloaded",
        timeout: 45000
      });
      if (response && response.status() >= 400) {
        throw new Error("HTTP " + response.status());
      }

      await page.waitForTimeout(config.waitMs || 1400);
      if (config.pageSizeSelector) {
        const pageSize = page.locator(config.pageSizeSelector);
        if (await pageSize.count()) {
          await pageSize.selectOption({ label: config.pageSizeLabel });
          await page.waitForTimeout(config.waitMs || 3000);
        }
      }

      if (config.consentSelector) {
        const consent = page.locator(config.consentSelector);
        if (await consent.count() && await consent.isVisible().catch(() => false)) {
          try {
            await consent.click({ timeout: 10000 });
            await page.waitForTimeout(config.consentWaitMs || 1000);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            errors.push(catalogUrl + " -> consent: " + message);
          }
        }
      }

      if (config.waitForSelector) {
        try {
          await page.waitForSelector(config.waitForSelector, {
            state: "attached",
            timeout: config.waitForSelectorTimeout || 15000
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          errors.push(catalogUrl + " -> wait-for-content: " + message);
        }
      }

      if (config.tabSelector) {
        const tab = config.cardHostSelector
          ? page.locator(config.cardHostSelector).locator(config.tabSelector)
          : page.locator(config.tabSelector);
        if (await tab.count()) {
          try {
            await tab.click({ timeout: 10000 });
            await page.waitForTimeout(config.tabWaitMs || config.waitMs || 1800);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            errors.push(catalogUrl + " -> tab: " + message);
          }
        }
      }

      const captureCurrentPage = async (shouldScroll = true) => {
        if (shouldScroll) {
          await scrollCatalog(page);
        }
        const anchors = await readPageAnchors(page, config);
        registerAnchors(anchors, config, records, pending, queued, visited);
        if (config.cardHostSelector) {
          const items = await readShadowCards(page, config);
          registerCardItems(items, config, records);
        }
        if (config.sourceCountPattern) {
          const bodyText = await page.locator("body").innerText().catch(() => "");
          const countMatch = bodyText.match(config.sourceCountPattern);
          if (countMatch) {
            reportedCount = Number(countMatch[config.sourceCountGroup || 1]);
          }
        }
      };

      if (config.nextPageSelector) {
        let stagnant = 0;
        for (let pageNumber = 0; pageNumber < (config.clientPages || 24); pageNumber += 1) {
          const before = records.size;
          await captureCurrentPage();
          if (pageNumber + 1 >= (config.clientPages || 24)) {
            break;
          }

          const next = config.cardHostSelector
            ? page.locator(config.cardHostSelector).locator(config.nextPageSelector)
            : page.locator(config.nextPageSelector);
          if (!(await next.count())) {
            break;
          }
          if (!(await next.isVisible().catch(() => false))) {
            break;
          }
          if (!(await next.isEnabled().catch(() => false))) {
            break;
          }
          if ((await next.getAttribute("aria-disabled").catch(() => null)) === "true") {
            break;
          }

          try {
            await next.click({ timeout: 10000 });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            errors.push(catalogUrl + " -> next-page: " + message);
            break;
          }
          await page.waitForTimeout(config.pageWaitMs || config.waitMs || 1800);
          if (records.size === before) {
            stagnant += 1;
          } else {
            stagnant = 0;
          }
          if (stagnant >= 2) {
            break;
          }
        }
      } else if (config.clientPageSelector) {
        for (let pageNumber = 0; pageNumber < (config.clientPages || 1); pageNumber += 1) {
          await captureCurrentPage();
          const controls = page.locator(config.clientPageSelector);
          const count = await controls.count();
          if (pageNumber + 1 >= count || pageNumber + 1 >= (config.clientPages || 1)) {
            break;
          }
          await controls.nth(pageNumber + 1).click();
          await page.waitForTimeout(config.waitMs || 2000);
        }
      } else {
        await captureCurrentPage();
      }

      if (config.loadMoreSelector) {
        let stagnant = 0;
        for (let clickNumber = 0; clickNumber < (config.loadMoreLimit || 24); clickNumber += 1) {
          const loadMore = config.cardHostSelector
            ? page.locator(config.cardHostSelector).locator(config.loadMoreSelector)
            : page.locator(config.loadMoreSelector);
          if (!(await loadMore.count())) {
            break;
          }
          if (!(await loadMore.isVisible().catch(() => false))) {
            break;
          }
          if (!(await loadMore.isEnabled().catch(() => false))) {
            break;
          }

          const before = records.size;
          try {
            await loadMore.click({ timeout: 10000 });
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            errors.push(catalogUrl + " -> load-more: " + message);
          }
          await page.waitForTimeout(config.loadMoreWaitMs || config.waitMs || 1800);
          await captureCurrentPage(false);

          if (records.size === before) {
            stagnant += 1;
          } else {
            stagnant = 0;
          }
          if (stagnant >= 2) {
            break;
          }
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(catalogUrl + " -> " + message);
    } finally {
      await page.close();
    }
  }

  await context.close();
  return {
    records: [...records.values()],
    visited: visited.size,
    reportedCount,
    errors
  };
}

function buildRecord(config, item, previous) {
  const itemTitle = usefulTitle(item.title);
  const previousTitle = usefulTitle(previous?.title);
  const title =
    TITLE_OVERRIDES.get(canonicalUrl(item.url)) ||
    itemTitle ||
    previousTitle ||
    titleFromSlug(item.url);

  return {
    ...(previous || {}),
    category: item.category || previous?.category || config.category,
    cert: item.cert || previous?.cert || config.cert,
    description: item.description || previous?.description || config.description,
    portal: config.portal,
    source: config.source,
    title,
    url: previous?.url || item.url,
    lastSeen: today
  };
}

function validateCollectedResult(result, config) {
  const reasons = [];
  const discovered = result.records.length;
  const minimumRecords = Number(config.minimumRecords || (config.match ? 1 : 0));

  if (discovered < minimumRecords) {
    reasons.push(
      "encontrados " + discovered + ", mínimo esperado " + minimumRecords
    );
  }

  if (config.requireReportedCount && !Number.isFinite(result.reportedCount)) {
    reasons.push("a fonte não informou a quantidade esperada");
  }

  if (
    config.strictCoverage &&
    Number.isFinite(result.reportedCount) &&
    Number.isFinite(Number(config.coverageRatio))
  ) {
    const required = Math.ceil(
      result.reportedCount * Number(config.coverageRatio)
    );
    if (discovered < required) {
      reasons.push(
        "encontrados " +
          discovered +
          " de " +
          result.reportedCount +
          " informados pela fonte"
      );
    }
  }

  if (config.failOnErrors && result.errors.length) {
    reasons.push("erros de coleta: " + result.errors.join("; "));
  }

  return { valid: reasons.length === 0, reasons };
}

function mergePortalCourses(
  previous,
  discovered,
  config,
  validation = { valid: true, reasons: [] }
) {
  const validPrevious = previous.filter((course) => {
    if (config.exclude && config.exclude.test(course.url)) {
      return false;
    }
    if (config.excludeTitle && config.excludeTitle.test(course.title || "")) {
      return false;
    }
    return true;
  });

  const byUrl = new Map(
    validPrevious.map((course) => [canonicalUrl(course.url), course])
  );

  const staticKeys = new Set();
  for (const item of config.staticCourses || []) {
    const key = canonicalUrl(item.url);
    if (!key) {
      continue;
    }
    staticKeys.add(key);
    const old = byUrl.get(key);
    byUrl.set(key, buildRecord(config, item, old));
  }

  if (!config.match) {
    return {
      courses: [...byUrl.values()],
      status: config.staticCourses?.length ? "seeded" : "static",
      discovered: config.staticCourses?.length || 0
    };
  }

  const minimum = Math.max(
    validPrevious.length
      ? Math.max(
          1,
          Math.floor(
            validPrevious.length * Number(config.mergeMinimumRatio || 0.25)
          )
        )
      : 1,
    Number(config.minimumRecords || 0)
  );

  if (!validation.valid || discovered.length < minimum) {
    return {
      courses: validPrevious,
      status: validation.valid ? "preserved" : "incomplete",
      discovered: discovered.length,
      minimum,
      reasons: validation.reasons
    };
  }

  if (config.replaceOnValid) {
    const freshByUrl = new Map();
    for (const item of discovered) {
      const key = canonicalUrl(item.url);
      const old = byUrl.get(key);
      freshByUrl.set(key, buildRecord(config, item, old));
    }
    return {
      courses: [...freshByUrl.values()],
      status: "updated",
      discovered: discovered.length
    };
  }

  const discoveredKeys = new Set();
  for (const item of discovered) {
    const key = canonicalUrl(item.url);
    discoveredKeys.add(key);
    const old = byUrl.get(key);
    byUrl.set(key, buildRecord(config, item, old));
  }

  // Expiração: curso anterior não descoberto nesta coleta e sem ser visto
  // há mais de COURSE_EXPIRY_DAYS sai. Sem lastSeen (catálogo antigo) ganha
  // a data de hoje como linha de base, sem expirar na migração.
  let expired = 0;
  const expirable = [];
  for (const [key, course] of byUrl) {
    if (discoveredKeys.has(key) || staticKeys.has(key)) continue;
    const age = daysSince(course.lastSeen);
    if (age === null) {
      byUrl.set(key, { ...course, lastSeen: today });
    } else if (age > COURSE_EXPIRY_DAYS) {
      expirable.push([key, age]);
    }
  }
  expirable.sort((a, b) => b[1] - a[1]);
  const expiryCap = Math.max(1, Math.floor(validPrevious.length * 0.25));
  for (const [key] of expirable.slice(0, expiryCap)) {
    byUrl.delete(key);
    expired += 1;
  }

  return {
    courses: [...byUrl.values()],
    status: "updated",
    discovered: discovered.length,
    expired
  };
}

const catalogText = await fs.readFile(catalogPath, "utf8");
const catalog = JSON.parse(catalogText);
const previousCourses = Array.isArray(catalog.courses) ? catalog.courses : [];
const previousByPortal = new Map();

for (const course of previousCourses) {
  const portal = course.portal || "Portal não informado";
  if (!previousByPortal.has(portal)) {
    previousByPortal.set(portal, []);
  }
  previousByPortal.get(portal).push(course);
}

const browser = await chromium.launch({ headless: true });
const mergedByPortal = new Map();
const stats = [];
const degradedSources = [];
let successfulCatalogs = 0;

try {
  for (const config of CATALOGS) {
    if (config.enabled === false) {
      stats.push({
        portal: config.portal,
        status: "disabled",
        discovered: 0,
        total: (previousByPortal.get(config.portal) || []).length
      });
      continue;
    }

    const previous = previousByPortal.get(config.portal) || [];
    if (!config.match) {
      const merged = mergePortalCourses(previous, [], config);
      mergedByPortal.set(config.portal, merged.courses);
      stats.push({
        portal: config.portal,
        status: merged.status,
        discovered: merged.discovered,
        total: merged.courses.length
      });
      if (merged.courses.length > 0) {
        successfulCatalogs += 1;
      }
      continue;
    }

    // Degradação graciosa: um portal que falha (validação ou exceção)
    // preserva o catálogo anterior dele e a coleta segue para os demais.
    // A falha fica registrada em degradedSources e no log, sem derrubar
    // a atualização dos outros portais.
    let result;
    let validation;
    let merged;
    try {
      result = await collectPortal(browser, config);
      if (config.sitemap) {
        const fromSitemap = await collectSitemapRecords(config);
        const known = new Set(result.records.map((record) => canonicalUrl(record.url)));
        const added = fromSitemap.records.filter(
          (record) => !known.has(canonicalUrl(record.url))
        );
        result.records.push(...added);
        result.sitemapDiscovered = fromSitemap.records.length;
        result.errors.push(...fromSitemap.errors.map((error) => "sitemap: " + error));
      }
      validation = validateCollectedResult(result, config);
      merged = mergePortalCourses(previous, result.records, config, validation);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(config.portal + ": coleta falhou, anterior preservado: " + message);
      degradedSources.push({ portal: config.portal, reasons: [message] });
      merged = mergePortalCourses(previous, [], config, {
        valid: false,
        reasons: [message]
      });
      mergedByPortal.set(config.portal, merged.courses);
      stats.push({
        portal: config.portal,
        status: merged.status,
        discovered: 0,
        total: merged.courses.length,
        validation: [message],
        errors: [message]
      });
      continue;
    }

    if (!validation.valid && config.failOnIncomplete) {
      console.warn(
        config.portal + " não passou na validação de cobertura (" +
          validation.reasons.join("; ") + "); anterior preservado, coleta segue."
      );
      degradedSources.push({ portal: config.portal, reasons: validation.reasons });
    }

    // Preservação silenciosa não existe mais: portal que não atualizou
    // entra no degradedSources com o motivo, mesmo sem failOnIncomplete.
    if (
      (merged.status === "preserved" || merged.status === "incomplete") &&
      !degradedSources.some((entry) => entry.portal === config.portal)
    ) {
      const reasons = validation.reasons.length
        ? validation.reasons
        : [
            "encontrados " + merged.discovered +
              ", mínimo para atualizar " + (merged.minimum || "?") +
              "; catálogo anterior preservado"
          ];
      console.warn(
        config.portal + " preservado sem atualizar: " + reasons.join("; ")
      );
      degradedSources.push({ portal: config.portal, reasons, preserved: true });
    }

    mergedByPortal.set(config.portal, merged.courses);
    stats.push({
      portal: config.portal,
      status: merged.status,
      discovered: merged.discovered,
      total: merged.courses.length,
      visited: result.visited,
      reported: result.reportedCount,
      validation: validation.reasons,
      errors: result.errors
    });
    console.log(
      config.portal + ": " + merged.status +
        ", encontrados=" + merged.discovered + ", total=" + merged.courses.length +
        (merged.expired ? ", expirados=" + merged.expired : "") +
        (result.sitemapDiscovered !== undefined
          ? ", sitemap=" + result.sitemapDiscovered
          : "")
    );

    if (result.records.length > 0 && validation.valid) {
      successfulCatalogs += 1;
    }
  }
} finally {
  await browser.close();
}

if (successfulCatalogs === 0) {
  console.error("Nenhum catálogo dinâmico respondeu com cursos.");
  process.exit(1);
}

const outputCourses = [];
const emitted = new Set();

for (const course of previousCourses) {
  const portal = course.portal || "Portal não informado";
  if (mergedByPortal.has(portal)) {
    if (!emitted.has(portal)) {
      outputCourses.push(...mergedByPortal.get(portal));
      emitted.add(portal);
    }
  } else {
    outputCourses.push(course);
  }
}

for (const config of CATALOGS) {
  if (!emitted.has(config.portal) && mergedByPortal.has(config.portal)) {
    outputCourses.push(...mergedByPortal.get(config.portal));
    emitted.add(config.portal);
  }
}

const deduplicated = [];
const seenUrls = new Set();
for (const course of outputCourses) {
  const key = canonicalUrl(course.url);
  if (!key || seenUrls.has(key)) {
    continue;
  }
  seenUrls.add(key);
  deduplicated.push(course);
}

const coverage = { ...(catalog.coverage || {}) };
for (const stat of stats) {
  if (
    stat.status === "updated" ||
    stat.status === "preserved" ||
    stat.status === "seeded"
  ) {
    const reported =
      Number.isFinite(stat.reported) && stat.reported > 0
        ? " Fonte reportou " + stat.reported + "."
        : "";
    coverage[stat.portal] =
      stat.discovered > 0
        ? stat.discovered +
          " cursos encontrados; " +
          stat.total +
          " mantidos no catálogo." +
          reported
        : stat.total + " cursos mantidos no catálogo." + reported;
  } else if (stat.status === "incomplete") {
    coverage[stat.portal] =
      "Atualização bloqueada por cobertura incompleta; catálogo anterior preservado.";
  }
}

const pendingSources = CATALOGS
  .filter(({ enabled, pendingReview }) => enabled === false && pendingReview)
  .map(({ portal, source }) => ({ portal, url: source }));

// Guardas globais: nunca publicar um catálogo drasticamente menor que o
// anterior, nem fingir atualização quando a maioria dos portais falhou.
// Falhar aqui dispara o alerta de issue do workflow, sem escrever nada.
const enabledDynamic = CATALOGS.filter(
  (config) => config.enabled !== false && config.match
).length;
const hardDegraded = degradedSources.filter((entry) => !entry.preserved);
if (hardDegraded.length > enabledDynamic / 2) {
  console.error(
    hardDegraded.length + " de " + enabledDynamic +
      " portais dinâmicos degradaram; abortando sem publicar."
  );
  process.exit(1);
}
if (
  previousCourses.length > 0 &&
  deduplicated.length < previousCourses.length * 0.5
) {
  console.error(
    "Catálogo encolheria de " + previousCourses.length + " para " +
      deduplicated.length + " cursos; abortando sem publicar."
  );
  process.exit(1);
}

const updatedCatalog = {
  ...catalog,
  generatedAt: today,
  coverage,
  degradedSources,
  pendingSources,
  sources: CATALOGS.filter(({ enabled }) => enabled !== false).map(({ portal, source }) => ({ portal, url: source })),
  courses: deduplicated
};

const outputText = JSON.stringify(updatedCatalog, null, 2) + "\n";
if (outputText !== catalogText) {
  await fs.writeFile(catalogPath, outputText, "utf8");
  console.log("courses.json atualizado.");
} else {
  console.log("Nenhuma alteração encontrada no catálogo.");
}

for (const stat of stats) {
  const errors =
    stat.errors && stat.errors.length ? " | erros: " + stat.errors.join("; ") : "";
  console.log(
    stat.portal +
      ": " +
      stat.status +
      ", encontrados=" +
      stat.discovered +
      ", total=" +
      stat.total +
      (stat.visited ? ", páginas=" + stat.visited : "") +
      (stat.reported ? ", reportado=" + stat.reported : "") +
      errors
  );
}