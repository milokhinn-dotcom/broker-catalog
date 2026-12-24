// Конвейер страниц компаний.
// 1) берёт свежие записи из списка Банка России;
// 2) собирает факты без ИИ (RDAP-данные домена, доступность сайта);
// 3) просит OpenAI написать текст строго по фактам;
// 4) прогоняет автопроверки; если что-то не так — чинит текст, а не выбрасывает его:
//    убирает лишние сайты, переписывает только проблемные разделы, просит дописать короткий
//    текст, при дубле пишет заново с другой подачей. Публикуются только прошедшие проверки.
// 5) не прошедшие остаются в очереди первыми и повторяются в следующих запусках, без лимита.
//
// Переменные окружения:
//   OPENAI_API_KEY  — обязателен для генерации (без него: только импорт и факты, ничего не публикуется)
//   OPENAI_MODEL    — модель, по умолчанию gpt-4.1-mini
//   DAILY_LIMIT     — сколько новых страниц за запуск, по умолчанию 15
//   DRY_RUN=1       — ничего не записывать, только показать, что было бы сделано
//   CBR_JSON_FILE   — взять выгрузку из файла вместо загрузки с cbr.ru (для отладки)

import fs from 'node:fs/promises';
import path from 'node:path';
import { runChecks, contentProblems, stripForeignDomains, TRUSTED_SOURCES } from './checks.mjs';
import { splitSites, isTelegram, rootDomain, brandLabel, brandKeys, isGenericName, groupByBrand, mainSiteFirst, findBrandPage, addSites, dropSoleSiteClaims } from './brands.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT_DIR = path.join(ROOT, 'src/data/companies');
const STATE_FILE = path.join(ROOT, 'data/pipeline-state.json');
const REJECT_LOG = path.join(ROOT, 'data/rejected.jsonl');

const CBR_URL = 'https://www.cbr.ru/inside/warning-list/black-list-json';
const MODEL = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const LIMIT = Number(process.env.DAILY_LIMIT || 15);
const DRY = process.env.DRY_RUN === '1';
const STUCK_AFTER = 5;   // после стольких запусков без успеха компания попадает в отчёт как «застрявшая»
const REPAIR_ROUNDS = 4; // раундов починки текста за одну попытку
const SITE_URL = (process.env.SITE_URL || 'https://rubroker.info').replace(/\/$/, '');

const today = new Date().toISOString().slice(0, 10);
const log = (...a) => console.log(...a);

// ---------- 1. Список Банка России ----------

async function loadCbr() {
  if (process.env.CBR_JSON_FILE) return JSON.parse(await fs.readFile(process.env.CBR_JSON_FILE, 'utf8')).RC;
  const res = await fetch(CBR_URL, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; catalog-bot/1.0)', Accept: 'application/json' },
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`cbr.ru ответил ${res.status}`);
  return (await res.json()).RC;
}

const SIGN_TO_CATEGORY = [
  [/профессионального участника рынка ценных бумаг/i, 'brokers'],
  [/финансовой пирамиды|незаконного привлечения инвестиций|оператора инвестиционной платформы/i, 'investments'],
];

// Отбираем только интернет-проекты с сайтом. Не берём:
//  - юрлица и ИП (реальные люди и компании — отдельный риск, решим позже);
//  - записи «использует данные легального участника» (клоны: страница по имени задела бы настоящую компанию);
//  - нелегальных кредиторов и страхование (не наша тематика).
// Мошенники часто делают под каждый сайт новый бренд, а ЦБ сводит их в одну запись.
// Человек ищет тот бренд или сайт, который его обманул, поэтому такую запись делим:
// одна страница на каждый бренд, со своим названием и без списка остальной сети.
// Сайты одного бренда (felizagu.net и feli-zagu.site) остаются вместе на одной странице.
// Запись с одним названием и несколькими зеркалами остаётся одной страницей.
function expandRecord(r) {
  const names = isGenericName(r.Name) ? [] : String(r.Name || '').split(/,\s*/).map((x) => x.trim()).filter(Boolean);
  const web = splitSites(r.Site || '').filter((x) => !isTelegram(x));
  if (names.length === 1 || web.length < 2) return [{ ...r, ...(names.length ? {} : { Name: nameFromDomain(web[0] || r.Site) }), key: String(r.Id) }];
  const parts = web.map((site) => ({ site, name: matchName(names, site) || nameFromDomain(site) }));
  return groupByBrand(parts, (p) => brandKeys({ name: p.name, sites: [p.site] })).map((group) => {
    const sites = mainSiteFirst(group.map((p) => p.site));
    const name = group.find((p) => p.site === sites[0]).name;
    return { ...r, Name: name, Site: sites.join(', '), key: `${r.Id}:${rootDomain(sites[0])}`, split: true };
  });
}

// Название из записи, которое подходит к сайту: точное совпадение, иначе самое длинное.
function matchName(names, site) {
  const key = normKey(brandLabel(site));
  const fit = names.filter((n) => normKey(n) && (key.includes(normKey(n)) || normKey(n).includes(key)));
  return fit.find((n) => normKey(n) === key) || fit.sort((a, b) => normKey(b).length - normKey(a).length)[0];
}

function eligibleRecords(rc) {
  return rc
    .filter((r) => r.OrgType === 'Интернет-проект' && r.Site && !r.Closed)
    .filter((r) => !/легального участника/i.test(r.Comment || ''))
    .map((r) => ({ ...r, baseCategory: SIGN_TO_CATEGORY.find(([re]) => re.test(r.Sign || ''))?.[1] }))
    .filter((r) => r.baseCategory)
    .flatMap(expandRecord);
}

// Если у бренда уже есть страница, новый сайт добавляем на неё, а не создаём дубль.
// Возвращает страницу, если запись к ней относится; changed — появились новые сайты.
function attachToBrandPage(pages, r) {
  const sites = splitSites(r.Site);
  const page = findBrandPage(pages, { name: r.Name, sites });
  if (!page) return null;
  const record = page.cbrId === r.Id ? null : { date: ruDate(r.DT), url: `https://www.cbr.ru/inside/warning-list/detail/?id=${r.Id}` };
  return { page, changed: addSites(page, sites, record) };
}

function selectCandidates(records, state, hot = new Set(), knownDomains = new Set()) {
  return records
    .filter((r) => {
      const s = state.records[r.key];
      return !s || s.status === 'rejected'; // не прошедшие повторяются без лимита
    })
    // Дубли: если любой сайт записи уже есть на опубликованной странице (зеркало того же проекта) — пропускаем.
    .filter((r) => !splitSites(r.Site).some((site) => knownDomains.has(rootDomain(site))))
    .map((r) => ({ ...r, hot: [...recordKeys(r)].some((k) => hot.has(k)) }))
    // Сначала повторы (чтобы их не «закопало» очередью), затем то, что есть у конкурентов, затем свежие.
    // «Застрявшие» (STUCK_AFTER+ попыток) тоже повторяются, но не больше 3 за запуск, чтобы не съедать очередь.
    .map((r) => {
      const s = state.records[r.key];
      return { ...r, retry: s?.status === 'rejected', stuck: s?.status === 'rejected' && s.attempts >= STUCK_AFTER };
    })
    .sort((a, b) => Number(b.retry && !b.stuck) - Number(a.retry && !a.stuck) || Number(b.hot) - Number(a.hot) || b.DT.localeCompare(a.DT) || b.Id - a.Id)
    .reduce((acc, r) => {
      if (r.stuck && acc.stuck.length < 3) acc.stuck.push(r); else acc.rest.push(r);
      return acc;
    }, { stuck: [], rest: [] });
}

function orderCandidates({ stuck, rest }) {
  const fresh = rest.filter((r) => r.retry && !r.stuck);
  const others = rest.filter((r) => !(r.retry && !r.stuck));
  return [...fresh, ...stuck, ...others];
}

// ---------- 1б. Приоритет по сайтмапам конкурентов ----------
// Из сайтмапов берём только последний сегмент адреса (слаг вроде /brokers/acerra).
// Совпавшие со списком ЦБ записи обрабатываем первыми: о них уже ищут.

const normKey = (s) => String(s || '').toLowerCase().replace(/^www\./, '').replace(/[^a-z0-9]/g, '');

async function fetchText(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; catalog-bot/1.0)' }, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  return res.text();
}

async function loadCompetitorSlugs() {
  let cfg;
  try { cfg = JSON.parse(await fs.readFile(path.join(ROOT, 'scripts/sources.json'), 'utf8')); } catch { return new Set(); }
  const slugs = new Set();
  const childRe = new RegExp(cfg.latestChildPattern || 'post-sitemap(\\d+)\\.xml');
  for (const url of cfg.sitemaps || []) {
    try {
      let xml = await fetchText(url);
      let urls = [xml];
      if (/<sitemapindex/i.test(xml)) {
        // Индекс: берём самые свежие дочерние сайтмапы (наибольший номер).
        const children = [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)].map((m) => m[1]);
        const numbered = children.filter((c) => childRe.test(c)).sort((a, b) => Number(b.match(childRe)[1]) - Number(a.match(childRe)[1]));
        const pick = (numbered.length ? numbered : children).slice(0, cfg.latestChildCount || 2);
        urls = await Promise.all(pick.map(fetchText));
      }
      let n = 0;
      for (const part of urls) {
        for (const m of part.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
          const seg = m[1].replace(/\/+$/, '').split('/').pop();
          const key = normKey(seg);
          if (key.length >= 6) { slugs.add(key); n++; }
        }
      }
      log(`Сайтмап ${url}: ${n} адресов`);
    } catch (e) {
      log(`Сайтмап ${url}: не удалось загрузить (${e.message})`);
    }
  }
  return slugs;
}

// Ключи записи ЦБ для сравнения со слагами: название и имена доменов без зоны.
function recordKeys(r) {
  const keys = new Set([normKey(r.Name)]);
  for (const site of splitSites(r.Site || '')) {
    const host = rootDomain(site);
    keys.add(normKey(host));
    keys.add(normKey(host.split('.').slice(0, -1).join('.')));
  }
  keys.delete('');
  return keys;
}

// ---------- 2. Факты без ИИ ----------

// RDAP-сервер для зоны домена берём из официального реестра IANA.
let rdapBootstrap = null;
async function rdapBase(tld) {
  if (!rdapBootstrap) {
    try {
      const j = await (await fetch('https://data.iana.org/rdap/dns.json', { signal: AbortSignal.timeout(20_000) })).json();
      rdapBootstrap = new Map();
      for (const [tlds, urls] of j.services) for (const t of tlds) rdapBootstrap.set(t, urls.find((u) => u.startsWith('https')) || urls[0]);
    } catch (e) {
      log('RDAP: не удалось загрузить реестр IANA', e.message);
      rdapBootstrap = new Map();
    }
  }
  return rdapBootstrap.get(tld);
}

async function rdap(domain) {
  const base = await rdapBase(domain.split('.').pop());
  if (!base) return null;
  try {
    const res = await fetch(`${base.replace(/\/$/, '')}/domain/${encodeURIComponent(domain)}`, {
      headers: { Accept: 'application/rdap+json, application/json' },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return null;
    const j = await res.json();
    const ev = (name) => j.events?.find((e) => e.eventAction === name)?.eventDate?.slice(0, 10);
    const registrar = j.entities
      ?.find((e) => e.roles?.includes('registrar'))
      ?.vcardArray?.[1]?.find((v) => v[0] === 'fn')?.[3];
    return { created: ev('registration'), expires: ev('expiration'), registrar: registrar || null, url: res.url };
  } catch {
    return null;
  }
}

async function siteStatus(domain) {
  try {
    const res = await fetch(`https://${domain}/`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) });
    return res.status < 500 ? 'сайт доступен' : 'сайт недоступен';
  } catch {
    return 'сайт недоступен';
  }
}

const RU_MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const ruDate = (iso) => `${Number(iso.slice(8, 10))} ${RU_MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

function monthsBetween(a, b) {
  const d1 = new Date(a), d2 = new Date(b);
  return (d2.getFullYear() - d1.getFullYear()) * 12 + (d2.getMonth() - d1.getMonth());
}

// Красивое имя из домена: aequitaxes.com → Aequitaxes.
const nameFromDomain = (d) => {
  const label = isTelegram(d) ? d.slice(5) : brandLabel(d);
  return label.charAt(0).toUpperCase() + label.slice(1);
};

// В некоторых записях ЦБ десятки названий и сотни сайтов одной сети.
// Страницу делаем про один сайт: берём название, которое совпадает с ним, иначе первое.
function pickName(fullName, domain) {
  const names = String(fullName || '').split(/,\s*/).map((x) => x.trim()).filter(Boolean);
  if (names.length <= 3) return fullName;
  const key = normKey(rootDomain(domain).split('.')[0]);
  return names.find((n) => normKey(n) && (key.includes(normKey(n)) || normKey(n).includes(key))) || names[0];
}

const MAX_LISTED_SITES = 15;

async function collectFacts(r, focus = null) {
  let sites = splitSites(r.Site);
  if (focus) sites = [focus, ...sites.filter((s) => rootDomain(s) !== rootDomain(focus))];
  const webSites = sites.filter((s) => !isTelegram(s));
  const main = focus || webSites[0] || sites[0];
  const domain = rootDomain(main);
  const allNames = String(r.Name || '').split(/,\s*/).filter(Boolean);
  const name = pickName(r.Name, main);
  const [whois, status] = isTelegram(main) ? [null, null] : await Promise.all([rdap(domain), siteStatus(domain)]);
  const signs = (r.Sign || '').split(/,\s*(?=Признаки)/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const cbrUrl = `https://www.cbr.ru/inside/warning-list/detail/?id=${r.Id}`;

  const facts = [
    { label: 'Список Банка России', value: `Внесена ${ruDate(r.DT)}`, source: { title: 'cbr.ru', url: cbrUrl } },
    { label: 'Признаки по данным Банка России', value: signs.join('; '), source: { title: 'cbr.ru', url: cbrUrl } },
    { label: 'Тип записи', value: r.OrgType },
  ];
  if (sites.length > 1) {
    const listed = sites.slice(0, MAX_LISTED_SITES).join(', ') + (sites.length > MAX_LISTED_SITES ? ` и ещё ${sites.length - MAX_LISTED_SITES}` : '');
    facts.push({ label: 'Сайты и каналы из записи ЦБ', value: listed, source: { title: 'cbr.ru', url: cbrUrl } });
  }
  if (allNames.length > 3) facts.push({ label: 'Других названий в той же записи ЦБ', value: String(allNames.length - 1), source: { title: 'cbr.ru', url: cbrUrl } });
  if (whois?.created) {
    const age = monthsBetween(whois.created, today);
    facts.push({
      label: 'Домен зарегистрирован',
      value: `${ruDate(whois.created)} (${age < 1 ? 'меньше месяца' : `${age} мес.`} назад)`,
      source: { title: 'RDAP', url: whois.url },
    });
  }
  if (whois?.registrar) facts.push({ label: 'Регистратор домена', value: whois.registrar });
  if (status) facts.push({ label: `Сайт ${domain} на ${ruDate(today)}`, value: status });

  return {
    raw: {
      name,
      sites: sites.slice(0, 10),
      totalSitesInCbrRecord: sites.length,
      otherNamesInCbrRecord: allNames.length > 3 ? allNames.length - 1 : 0,
      cbrDate: r.DT,
      cbrSigns: signs,
      orgType: r.OrgType,
      domainCreated: whois?.created || null,
      registrar: whois?.registrar || null,
      siteStatus: status,
      checkedAt: today,
    },
    facts,
    domain,
    sites,
    name,
  };
}

// ---------- 3. Генерация ----------

const SYSTEM_PROMPT = `Ты пишешь справочные страницы для русскоязычного сайта, который помогает людям проверить финансовую компанию.
Правила, которые нельзя нарушать:
- Используй ТОЛЬКО факты из переданного JSON. Не придумывай даты, суммы, адреса, лицензии, отзывы, людей и события.
- Можно использовать слова «мошенники», «мошенничество», «скам». Любое утверждение о самом проекте опирай на запись Банка России: «проект внесён в список Банка России с признаками…».
- Не обещай возврат денег и не используй слово «гарантируем».
- Любую дату пиши словами в том же виде, что в фактах (например «8 декабря 2026»), числа не меняй.
- Из сайтов можно упоминать только сайты проекта из sites и официальные источники: ${TRUSTED_SOURCES.join(', ')}. Их стоит упоминать там, где они помогают читателю (проверить лицензию, подать обращение, заявление в полицию). Другие домены, в том числе регистраторов и любых компаний, не пиши.
- Не пиши, что у проекта один сайт, единственный домен или нет других сайтов и названий: этого в фактах нет.
- Простой язык, короткие абзацы, без канцелярита и без воды.
- Пиши от лица редакции сайта. Не упоминай, что текст написан автоматически, нейросетью, ИИ или по шаблону.
Ответ — строго JSON.`;

function userPrompt(raw, baseCategory) {
  if (raw.cbrFound === false) return manualPrompt(raw, baseCategory);
  return `Факты о проекте:
${JSON.stringify(raw, null, 2)}

${reportsBlock(raw)}${raw.otherNamesInCbrRecord ? `Страница про проект ${raw.name} (сайт ${raw.sites[0]}). В той же записи ЦБ ещё ${raw.otherNamesInCbrRecord} названий и ${raw.totalSitesInCbrRecord} сайтов одной сети: упомяни это одной-двумя фразами, не перечисляй их.\n` : ''}Раздел сайта по умолчанию: "${baseCategory}". Если из названия и сайтов явно следует криптобиржа (обмен, торговля криптовалютой) — "exchanges", криптокошелёк — "wallets". Иначе оставь раздел по умолчанию.

Верни JSON:
{
  "category": "brokers" | "investments" | "exchanges" | "wallets",
  "summary": "2–3 предложения: что за проект и главный факт из реестра ЦБ",
  "sections": [
    {"heading": "Что известно о проекте", "body": "..."},
    {"heading": "Что означает запись в списке Банка России", "body": "объясни признаки из cbrSigns простыми словами"},
    {"heading": "На что обратить внимание", "body": "по фактам о домене и сайте; если фактов нет — общие признаки риска"},
    {"heading": "Если вы уже перевели деньги", "body": "чарджбэк через банк, заявление в полицию, обращение в Банк России, не платить «возвратчикам» за предоплату"}
  ]
}
Заголовки можно перефразировать. Каждый раздел о своём, не повторяй мысли и фразы из других разделов. В каждом разделе 2–3 абзаца, абзацы разделяй пустой строкой. Общий объём ОБЯЗАТЕЛЬНО не меньше 3000 символов (лучше 3500–4500).`;
}

// Обращения пострадавших, которые владелец сайта ввёл вручную при добавлении компании.
function reportsBlock(raw) {
  if (!raw.readerReports) return '';
  return `Обращения пострадавших в редакцию (проверены редакцией): «${raw.readerReports}».
Используй их отдельным абзацем в разделе «Что известно о проекте» и ссылайся на источник: «к нам обращались пострадавшие, они сообщают…». Не добавляй деталей, которых в обращениях нет: сумм, дат, числа людей, способов обмана.
`;
}

// Компания, добавленная вручную и не найденная в списке Банка России: нейтральный тон.
function manualPrompt(raw, baseCategory) {
  return `Факты о проекте:
${JSON.stringify(raw, null, 2)}

ВАЖНО: этого проекта НЕТ в списке предупреждений Банка России (cbrFound: false). Поэтому:
${raw.readerReports ? '- называть проект мошенническим можно только со ссылкой на обращения пострадавших (см. ниже), не от себя; не утверждай, что Банк России или суд это подтвердили;' : '- не называй сам проект мошенническим, скамом или пирамидой и не утверждай, что он нарушает закон;'}
- пиши нейтрально: что известно из открытых данных, как проверить компанию самостоятельно, на какие общие признаки риска смотреть;
- отсутствие в списке ЦБ не означает, что у компании есть лицензия; так и объясни;
- общие признаки мошенничества можно описывать как общие советы читателю.
${reportsBlock(raw)}
Раздел сайта по умолчанию: "${baseCategory}". Если из названия и сайтов явно следует криптобиржа — "exchanges", криптокошелёк — "wallets". Иначе оставь раздел по умолчанию.

Верни JSON:
{
  "category": "brokers" | "investments" | "exchanges" | "wallets",
  "summary": "2–3 предложения: что за проект и что показала проверка по открытым данным",
  "sections": [
    {"heading": "Что известно о проекте", "body": "..."},
    {"heading": "Проверка по открытым данным", "body": "список Банка России, реестры лицензий на cbr.ru, данные о домене"},
    {"heading": "На что обратить внимание", "body": "по фактам о домене и сайте и общие признаки риска"},
    {"heading": "Если вы уже перевели деньги и не можете их вернуть", "body": "чарджбэк через банк, заявление в полицию, обращение в Банк России, не платить «возвратчикам» за предоплату"}
  ]
}
Заголовки можно перефразировать. Каждый раздел о своём, не повторяй мысли и фразы из других разделов. В каждом разделе 2–3 абзаца, абзацы разделяй пустой строкой. Общий объём ОБЯЗАТЕЛЬНО не меньше 3000 символов (лучше 3500–4500).`;
}

async function chat(messages) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: MODEL, response_format: { type: 'json_object' }, messages }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) {
    const e = new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
    e.api = true;
    throw e;
  }
  const j = await res.json();
  try {
    return JSON.parse(j.choices[0].message.content);
  } catch {
    return {}; // битый JSON — починка ниже это заметит как пустой текст
  }
}

const base = (raw, baseCategory) => [
  { role: 'system', content: SYSTEM_PROMPT },
  { role: 'user', content: userPrompt(raw, baseCategory) },
];

// Полный текст. angle — подсказка «напиши иначе» при дубле.
function generate(raw, baseCategory, angle = '') {
  const m = base(raw, baseCategory);
  if (angle) m[1].content += `\n\nВажно: ${angle}`;
  return chat(m);
}

// Переписать только указанные разделы, остальное не трогать.
async function rewriteSections(raw, baseCategory, out, items) {
  const m = base(raw, baseCategory);
  m.push({ role: 'assistant', content: JSON.stringify(out) });
  m.push({
    role: 'user',
    content: `Перепиши только эти части, исправив проблемы. Смысл и объём сохрани, правила те же.
${items.map((x) => `- ${x.key}: ${x.problems.join('; ')}`).join('\n')}
Верни JSON: {"parts": {${items.map((x) => `"${x.key}": "новый текст"`).join(', ')}}}`,
  });
  const r = await chat(m);
  return r.parts || {};
}

// Дописать или сократить текст до нужного объёма, сохранив структуру.
async function resize(raw, baseCategory, out, longer) {
  const m = base(raw, baseCategory);
  m.push({ role: 'assistant', content: JSON.stringify(out) });
  m.push({
    role: 'user',
    content: longer
      ? 'Текст слишком короткий. Дополни каждый раздел (2–3 абзаца, всего 3500–4500 символов) только за счёт пояснений по фактам и практических советов, без новых фактов. Верни полный JSON в том же формате.'
      : 'Текст слишком длинный. Сократи до 4000–6000 символов, сохранив все разделы и факты. Верни полный JSON в том же формате.',
  });
  return chat(m);
}

// ---------- Утилиты состояния ----------

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

// Адрес страницы — только бренд, без зоны: fructuaria.com → fructuaria, bitget-pro.my.id → bitget-pro-my.
export const slugify = (domain) => {
  const d = String(domain).toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  const raw = d.startsWith('t.me/') ? `tg-${d.slice(5)}` : d.split('/')[0].split('.').slice(0, -1).join('-') || d;
  return raw.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
};
// Если бренд уже занят (тот же бренд в другой зоне) — добавляем зону, потом номер.
export function uniqueSlug(domain, used) {
  const base = slugify(domain);
  if (!base) return '';
  if (!used.has(base)) return base;
  const tld = String(domain).toLowerCase().split('/')[0].split('.').pop().replace(/[^a-z0-9]/g, '');
  if (tld && !used.has(`${base}-${tld}`)) return `${base}-${tld}`;
  let n = 2;
  while (used.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

async function loadExisting() {
  const files = (await fs.readdir(OUT_DIR).catch(() => [])).filter((f) => f.endsWith('.json'));
  return Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join(OUT_DIR, f), 'utf8'))));
}

// ---------- Отчёт о запуске ----------
// Сводка на странице запуска в GitHub Actions и короткое сообщение в Telegram
// (если заданы секреты TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID).

async function sendReport(report, queueLeft) {
  const p = report.published, r = report.rejected, stuck = r.filter((x) => x.attempt >= STUCK_AFTER);
  const md = [
    `## Генерация страниц: опубликовано ${p.length}, перенесено на следующий запуск ${r.length}${stuck.length ? `, застряли ${stuck.length}` : ''}`,
    report.stopReason ? `\n**Остановлено:** ${report.stopReason}` : '',
    stuck.length ? `\n### ⚠️ Застряли (${STUCK_AFTER}+ попыток, стоит посмотреть)\n${stuck.map((x) => `- ${x.name} (${x.cbr}), попыток ${x.attempt}: ${x.why}`).join('\n')}` : '',
    p.length ? `\n### Опубликовано\n${p.map((x) => `- [${x.name}](${x.url})${x.hot ? ' — есть у конкурентов' : ''}${x.repaired ? ' — текст исправлен автоматически' : ''}`).join('\n')}` : '',
    report.attached.length ? `\n### Новые сайты добавлены на страницы уже опубликованных компаний\n${report.attached.map((x) => `- [${x.name}](${x.url})`).join('\n')}` : '',
    r.length > stuck.length ? `\n### Не прошли проверку, повтор в следующем запуске\n${r.filter((x) => x.attempt < STUCK_AFTER).map((x) => `- ${x.name} (попытка ${x.attempt}): ${x.why}`).join('\n')}` : '',
    `\nВ очереди осталось кандидатов: ${queueLeft - p.length}`,
  ].filter(Boolean).join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, md + '\n');

  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || DRY) return;
  const lines = [
    `📊 Генерация страниц ${today}`,
    `Опубликовано: ${p.length}, на повтор: ${r.length}${stuck.length ? `, застряли: ${stuck.length}` : ''}`,
    report.attached.length ? `🔗 Новые сайты добавлены к уже опубликованным компаниям: ${report.attached.length}` : '',
    report.stopReason ? `⚠️ Остановлено: ${report.stopReason}` : '',
    ...stuck.slice(0, 10).map((x) => `⚠️ Застряла: ${x.name}, попыток ${x.attempt} — ${x.cbr}\n   ${x.why.slice(0, 150)}`),
    ...p.slice(0, 15).map((x) => `✅ ${x.name} — ${x.url}`),
    ...r.filter((x) => x.attempt < STUCK_AFTER).slice(0, 10).map((x) => `🔁 ${x.name} (${x.attempt}): ${x.why.slice(0, 120)}`),
  ].filter(Boolean);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: lines.join('\n').slice(0, 4000), disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) log(`Telegram: ответ ${res.status}`);
  } catch (e) {
    log(`Telegram: не удалось отправить отчёт (${e.message})`);
  }
}

// ---------- Текст страницы: генерация и починка ----------

let apiErrorsInRow = 0;
const ask = async (fn) => {
  try {
    const o = await fn();
    apiErrorsInRow = 0;
    return o;
  } catch (e) {
    if (e.api) apiErrorsInRow++;
    throw e;
  }
};

// Пишет текст и чинит его, пока не пройдут проверки (до REPAIR_ROUNDS раундов).
// build(out) собирает объект страницы из ответа модели.
async function writePage(name, baseCategory, f, build, existing) {
  let out = await ask(() => generate(f.raw, baseCategory));
  let company = build(out);
  let problems = runChecks(company, f, existing);
  let repaired = false;
  for (let round = 0; problems.length && round < REPAIR_ROUNDS; round++) {
    repaired = true;
    log(`  ↻ ${name}: чиню (${problems.join('; ')})`);
    // 1) Чужие сайты просто вырезаем, без ИИ.
    if (problems.some((p) => p.startsWith('сайт не из фактов'))) {
      out = { ...out, summary: stripForeignDomains(String(out.summary || ''), f), sections: (out.sections || []).map((s) => ({ ...s, body: stripForeignDomains(String(s.body || ''), f) })) };
    }
    // 2) Дубль — пишем заново с другой структурой и подачей.
    else if (problems.some((p) => p.startsWith('текст слишком похож'))) {
      out = await ask(() => generate(f.raw, baseCategory, 'текст другой страницы получился слишком похожим. Выбери другую структуру и подачу: другие заголовки, другой порядок мыслей, начни с другого факта, не используй типовые фразы.'));
    }
    // 3) Факты (даты, годы, суммы, запрещённые фразы) — переписываем только проблемные разделы.
    else if (contentProblems(company.summary + '\n' + company.sections.map((s) => s.body).join('\n'), f).length) {
      const items = [];
      const sp = contentProblems(company.summary, f);
      if (sp.length) items.push({ key: 'summary', problems: sp });
      company.sections.forEach((s, i) => {
        const pr = contentProblems(`${s.heading}\n${s.body}`, f);
        if (pr.length) items.push({ key: `section_${i}`, problems: pr });
      });
      const parts = await ask(() => rewriteSections(f.raw, baseCategory, out, items));
      out = { ...out, sections: [...(out.sections || [])] };
      if (typeof parts.summary === 'string') out.summary = parts.summary;
      for (const [k, v] of Object.entries(parts)) {
        const i = Number(k.replace('section_', ''));
        if (k.startsWith('section_') && out.sections[i] && typeof v === 'string') out.sections[i] = { ...out.sections[i], body: v };
      }
    }
    // 3б) Раздел повторяет другой раздел — переписываем только повторяющийся.
    else if (problems.some((p) => p.startsWith('раздел '))) {
      const items = problems
        .map((p) => p.match(/^раздел (\d+) повторяет раздел (\d+)/))
        .filter(Boolean)
        .map((m) => ({ key: `section_${Number(m[1]) - 1}`, problems: [`почти дословно повторяет раздел «${company.sections[Number(m[2]) - 1]?.heading}». Напиши этот раздел о своей теме («${company.sections[Number(m[1]) - 1]?.heading}»), другими словами и с другими мыслями`] }));
      const parts = await ask(() => rewriteSections(f.raw, baseCategory, out, items));
      out = { ...out, sections: [...(out.sections || [])] };
      for (const [k, v] of Object.entries(parts)) {
        const i = Number(k.replace('section_', ''));
        if (k.startsWith('section_') && out.sections[i] && typeof v === 'string') out.sections[i] = { ...out.sections[i], body: v };
      }
    }
    // 4) Объём или структура — дописать/сократить; если совсем пусто — написать заново.
    else if (problems.some((p) => p.startsWith('слишком много текста'))) {
      out = await ask(() => resize(f.raw, baseCategory, out, false));
    } else if (company.sections.length < 3 || !company.summary) {
      out = await ask(() => generate(f.raw, baseCategory));
    } else {
      out = await ask(() => resize(f.raw, baseCategory, out, true));
    }
    company = build(out);
    problems = runChecks(company, f, existing);
  }
  return { company, problems, repaired };
}

// ---------- Запуск ----------

async function main() {
  await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
  await fs.mkdir(OUT_DIR, { recursive: true });
  const state = await readJson(STATE_FILE, { records: {} });
  const existing = await loadExisting();
  const usedSlugs = new Set(existing.map((c) => c.slug));

  const rc = await loadCbr();
  log(`Список ЦБ: ${rc.length} записей`);
  const hot = await loadCompetitorSlugs();
  const knownDomains = new Set(existing.flatMap((c) => c.domains.map(rootDomain)));
  const records = eligibleRecords(rc);
  const attached = [];
  const attach = async (r) => {
    const hit = attachToBrandPage(existing, r);
    if (!hit) return false;
    if (hit.changed) {
      if (!DRY) await fs.writeFile(path.join(OUT_DIR, `${hit.page.slug}.json`), JSON.stringify(hit.page, null, 2) + '\n');
      hit.page.domains.forEach((d) => knownDomains.add(rootDomain(d)));
      attached.push({ name: hit.page.name, url: `${SITE_URL}/${hit.page.category}/${hit.page.slug}/` });
      log(`+ ${r.Site}: сайт добавлен на страницу ${hit.page.name} → /${hit.page.category}/${hit.page.slug}/`);
    }
    if (state.records[r.key]?.status !== 'published') state.records[r.key] = { status: 'published', slug: hit.page.slug, at: today };
    return true;
  };
  for (const r of records) await attach(r);
  const candidates = orderCandidates(selectCandidates(records, state, hot, knownDomains));
  log(`Кандидатов: ${candidates.length} (из них есть у конкурентов: ${candidates.filter((c) => c.hot).length}), лимит за запуск: ${LIMIT}`);

  if (!process.env.OPENAI_API_KEY) {
    log('OPENAI_API_KEY не задан: генерация пропущена, ничего не публикуется.');
    log('  первые кандидаты:', candidates.slice(0, 8).map((c) => `${c.Name}${c.hot ? ' [конкуренты]' : ''}`).join(' | '));
    for (const r of candidates.slice(0, 2)) {
      const f = await collectFacts(r);
      log(`  пример фактов для ${r.Name}:`, JSON.stringify(f.raw));
    }
    return;
  }

  // Защита от бесконечного прогона: не больше LIMIT*3 попыток за запуск,
  // и остановка после 3 ошибок OpenAI подряд (неверный ключ, модель, лимиты).
  const MAX_TRIES = LIMIT * 3;
  let published = 0, rejected = 0, tries = 0;
  const report = { published: [], rejected: [], attached, stopReason: '' };
  for (const r of candidates) {
    if (published >= LIMIT) break;
    if (tries >= MAX_TRIES) { report.stopReason = `достигнут предел попыток (${MAX_TRIES})`; log(`Достигнут предел попыток (${MAX_TRIES}), остановка.`); break; }
    if (apiErrorsInRow >= 3) { report.stopReason = '3 ошибки OpenAI подряд: проверьте ключ, модель и баланс'; log('3 ошибки OpenAI подряд, остановка. Проверьте ключ, модель и баланс.'); break; }
    tries++;
    const prev = state.records[r.key] || { attempts: 0 };
    if (splitSites(r.Site).some((site) => knownDomains.has(rootDomain(site))) || (await attach(r))) continue;
    try {
      const f = await collectFacts(r);
      const slug = uniqueSlug(f.domain, usedSlugs);
      if (!slug) throw new Error('пустой slug');

      const build = (out) => ({
        slug,
        category: out.category,
        name: f.name,
        domains: f.sites,
        status: 'cbr_warning',
        checkedAt: today,
        summary: dropSoleSiteClaims(String(out.summary || '').trim()),
        facts: f.facts,
        sections: (out.sections || []).map((s) => ({ heading: String(s.heading || '').trim(), body: dropSoleSiteClaims(String(s.body || '').trim()) })),
        cbrId: r.Id,
        sources: { cbr: `https://www.cbr.ru/inside/warning-list/detail/?id=${r.Id}` },
      });
      const { company, problems, repaired } = await writePage(f.name, r.baseCategory, f, build, existing);

      if (problems.length) {
        rejected++;
        const attempt = prev.attempts + 1;
        state.records[r.key] = { status: 'rejected', attempts: attempt, problems, at: today };
        log(`✗ ${r.Name} (попытка ${attempt}, повтор в следующем запуске): ${problems.join('; ')}`);
        report.rejected.push({ name: r.Name, attempt, why: problems.join('; '), cbr: `https://www.cbr.ru/inside/warning-list/detail/?id=${r.Id}` });
        if (!DRY) await fs.appendFile(REJECT_LOG, JSON.stringify({ id: r.Id, name: r.Name, at: today, attempt, problems }) + '\n');
        continue;
      }

      if (!DRY) await fs.writeFile(path.join(OUT_DIR, `${slug}.json`), JSON.stringify(company, null, 2) + '\n');
      existing.push(company);
      f.sites.forEach((site) => knownDomains.add(rootDomain(site)));
      usedSlugs.add(slug);
      state.records[r.key] = { status: 'published', slug, at: today };
      published++;
      report.published.push({ name: company.name, url: `${SITE_URL}/${company.category}/${slug}/`, hot: !!r.hot, repaired });
      log(`✓ ${company.name}${r.hot ? ' [есть у конкурентов]' : ''} → /${company.category}/${slug}/`);
    } catch (e) {
      if (e.api) {
        // Сбой OpenAI — не вина компании: попытку не засчитываем, компания остаётся в очереди.
        log(`… ${r.Name}: ошибка OpenAI, останется в очереди (${e.message})`);
        continue;
      }
      rejected++;
      const attempt = prev.attempts + 1;
      state.records[r.key] = { status: 'rejected', attempts: attempt, problems: [String(e.message)], at: today };
      log(`✗ ${r.Name}: ошибка ${e.message}`);
      report.rejected.push({ name: r.Name, attempt, why: `ошибка: ${e.message}`.slice(0, 200), cbr: `https://www.cbr.ru/inside/warning-list/detail/?id=${r.Id}` });
    }
  }

  if (!DRY) {
    await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 1) + '\n');
  }
  log(`Итог: опубликовано ${published}, перенесено на следующий запуск ${rejected}`);
  await sendReport(report, candidates.length);
}

// ---------- Ручное добавление компании ----------
// ADD_SITE=example.com [ADD_NAME=...] [ADD_CATEGORY=brokers] [ADD_NOTE=...]
// Если сайт есть в списке Банка России — обычная страница по записи ЦБ.
// Если нет — нейтральная страница по открытым данным (статус «Проверка продолжается»).

async function addManual() {
  const site = splitSites(process.env.ADD_SITE || '')[0];
  if (!site) throw new Error('Не указан сайт компании');
  const domain = rootDomain(site);
  const category = ['brokers', 'investments', 'exchanges', 'wallets'].includes(process.env.ADD_CATEGORY) ? process.env.ADD_CATEGORY : '';
  if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY не задан');

  await fs.mkdir(OUT_DIR, { recursive: true });
  const state = await readJson(STATE_FILE, { records: {} });
  const existing = await loadExisting();
  const replace = process.env.ADD_REPLACE === 'true' || process.env.ADD_REPLACE === '1';
  const dup = existing.find((c) => c.domains.some((d) => rootDomain(d) === domain));
  if (dup && !replace) {
    log(`Страница уже есть: ${SITE_URL}/${dup.category}/${dup.slug}/`);
    await summary(`Компания **${domain}** уже есть на сайте: ${SITE_URL}/${dup.category}/${dup.slug}/. Чтобы переписать страницу, запустите ещё раз с галочкой «Перезаписать».`);
    return;
  }

  let rc = [];
  try { rc = await loadCbr(); } catch (e) { log(`Список ЦБ недоступен (${e.message}), продолжаю без него`); }
  const hit = rc.find((r) => r.Site && splitSites(r.Site).some((s) => rootDomain(s) === domain));

  let r, f, status;
  if (hit) {
    const part = expandRecord(hit).find((x) => splitSites(x.Site).some((s) => rootDomain(s) === domain)) || { ...hit, key: String(hit.Id) };
    // У бренда уже есть страница с другим сайтом — добавляем сайт на неё, а не создаём дубль.
    const same = dup ? null : attachToBrandPage(existing, part);
    if (same) {
      const url = `${SITE_URL}/${same.page.category}/${same.page.slug}/`;
      if (!DRY) {
        await fs.writeFile(path.join(OUT_DIR, `${same.page.slug}.json`), JSON.stringify(same.page, null, 2) + '\n');
        state.records[part.key] = { status: 'published', slug: same.page.slug, at: today, manual: true };
        await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 1) + '\n');
      }
      log(`${domain} добавлен на страницу ${same.page.name} → ${url}`);
      await summary(`У компании **${same.page.name}** уже есть страница, сайт **${domain}** добавлен на неё: ${url}`);
      return;
    }
    r = { ...part, baseCategory: category || SIGN_TO_CATEGORY.find(([re]) => re.test(hit.Sign || ''))?.[1] || 'investments' };
    f = await collectFacts(r, part.split ? null : site);
    if (process.env.ADD_NAME) f.name = f.raw.name = process.env.ADD_NAME;
    status = 'cbr_warning';
    log(`${domain} найден в списке Банка России (запись ${hit.Id})`);
  } else {
    r = { Id: null, Name: process.env.ADD_NAME || nameFromDomain(domain), Site: site, baseCategory: category || 'brokers' };
    f = await collectManualFacts(r, site);
    f.name = r.Name;
    status = 'checking';
    log(`${domain} в списке Банка России не найден, страница по открытым данным`);
  }
  if (process.env.ADD_REPORTS) f.raw.readerReports = String(process.env.ADD_REPORTS).trim().slice(0, 500);

  // При перезаписи сохраняем сайты того же бренда из других записей ЦБ.
  if (dup && hit) {
    const keys = brandKeys({ name: f.name, sites: f.sites });
    const kept = dup.domains.filter((d) => !f.sites.some((s) => rootDomain(s) === rootDomain(d)) && [...brandKeys({ name: '', sites: [d] })].some((k) => keys.has(k)));
    f.sites = [...f.sites, ...kept];
    f.facts.push(...dup.facts.filter((x) => kept.some((d) => x.label === `Запись Банка России о ${d}`)));
  }
  const others = dup ? existing.filter((c) => c !== dup) : existing;
  const usedSlugs = new Set(others.map((c) => c.slug));
  const slug = dup ? dup.slug : uniqueSlug(domain, usedSlugs);
  const build = (out) => ({
    slug,
    category: dup ? dup.category : category || out.category,
    name: f.name,
    domains: f.sites,
    status,
    checkedAt: today,
    summary: dropSoleSiteClaims(String(out.summary || '').trim()),
    facts: f.facts,
    sections: (out.sections || []).map((s) => ({ heading: String(s.heading || '').trim(), body: dropSoleSiteClaims(String(s.body || '').trim()) })),
    ...(hit ? { cbrId: hit.Id, sources: { cbr: `https://www.cbr.ru/inside/warning-list/detail/?id=${hit.Id}` } } : { manual: true }),
    ...(f.raw.readerReports ? { hasReports: true } : {}),
  });

  const { company, problems } = await writePage(f.name, r.baseCategory, f, build, others);
  if (problems.length) {
    const msg = `Не удалось добавить ${domain}: текст не прошёл проверки (${problems.join('; ')}). Запустите ещё раз.`;
    await summary(msg);
    throw new Error(msg);
  }
  if (!DRY) {
    await fs.writeFile(path.join(OUT_DIR, `${slug}.json`), JSON.stringify(company, null, 2) + '\n');
    state.records[hit ? r.key : `manual:${domain}`] = { status: 'published', slug, at: today, manual: true };
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 1) + '\n');
  }
  const url = `${SITE_URL}/${company.category}/${slug}/`;
  log(`✓ ${f.name} → ${url}`);
  await summary(`## Компания ${dup ? 'обновлена' : 'добавлена'}: [${f.name}](${url})\n\n${hit ? 'Найдена в списке Банка России.' : 'В списке Банка России не найдена: страница нейтральная, статус «Проверка продолжается».'} Страница появится на сайте после выкладки (пара минут).`);
  await telegram(`➕ Компания ${dup ? 'обновлена' : 'добавлена'} вручную: ${f.name} — ${url}`);
}

async function collectManualFacts(r, site) {
  const sites = [site];
  const domain = rootDomain(site);
  const [whois, status] = isTelegram(site) ? [null, null] : await Promise.all([rdap(domain), siteStatus(domain)]);
  const facts = [
    { label: 'Список Банка России', value: `Не найдена на ${ruDate(today)}`, source: { title: 'cbr.ru', url: 'https://www.cbr.ru/inside/warning-list/' } },
  ];
  if (whois?.created) {
    const age = monthsBetween(whois.created, today);
    facts.push({ label: 'Домен зарегистрирован', value: `${ruDate(whois.created)} (${age < 1 ? 'меньше месяца' : `${age} мес.`} назад)`, source: { title: 'RDAP', url: whois.url } });
  }
  if (whois?.registrar) facts.push({ label: 'Регистратор домена', value: whois.registrar });
  if (status) facts.push({ label: `Сайт ${domain} на ${ruDate(today)}`, value: status });
  return {
    raw: { name: r.Name, sites, cbrFound: false, domainCreated: whois?.created || null, registrar: whois?.registrar || null, siteStatus: status, checkedAt: today },
    facts,
    domain,
    sites,
  };
}

async function summary(md) {
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, md + '\n');
}

async function telegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || DRY) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    log(`Telegram: не удалось отправить (${e.message})`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) (process.env.ADD_SITE ? addManual() : main()).catch((e) => {
  console.error(e);
  process.exit(1);
});
