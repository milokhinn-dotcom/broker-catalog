// Конвейер страниц компаний.
// 1) берёт свежие записи из списка Банка России;
// 2) собирает факты без ИИ (RDAP-данные домена, доступность сайта);
// 3) просит OpenAI написать текст строго по фактам;
// 4) прогоняет автопроверки и публикует только прошедшие (JSON в src/data/companies).
//
// Переменные окружения:
//   OPENAI_API_KEY  — обязателен для генерации (без него: только импорт и факты, ничего не публикуется)
//   OPENAI_MODEL    — модель, по умолчанию gpt-4.1-mini
//   DAILY_LIMIT     — сколько новых страниц за запуск, по умолчанию 15
//   DRY_RUN=1       — ничего не записывать, только показать, что было бы сделано
//   CBR_JSON_FILE   — взять выгрузку из файла вместо загрузки с cbr.ru (для отладки)

import fs from 'node:fs/promises';
import path from 'node:path';
import { runChecks, TRUSTED_SOURCES } from './checks.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT_DIR = path.join(ROOT, 'src/data/companies');
const STATE_FILE = path.join(ROOT, 'data/pipeline-state.json');
const REJECT_LOG = path.join(ROOT, 'data/rejected.jsonl');

const CBR_URL = 'https://www.cbr.ru/inside/warning-list/black-list-json';
const MODEL = process.env.OPENAI_MODEL || 'gpt-4.1-mini';
const LIMIT = Number(process.env.DAILY_LIMIT || 15);
const DRY = process.env.DRY_RUN === '1';
const MAX_ATTEMPTS = 2;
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
function selectCandidates(rc, state, hot = new Set(), knownDomains = new Set()) {
  return rc
    .filter((r) => r.OrgType === 'Интернет-проект' && r.Site && !r.Closed)
    .filter((r) => !/легального участника/i.test(r.Comment || ''))
    .map((r) => ({ ...r, baseCategory: SIGN_TO_CATEGORY.find(([re]) => re.test(r.Sign || ''))?.[1] }))
    .filter((r) => r.baseCategory)
    .filter((r) => {
      const s = state.records[r.Id];
      return !s || (s.status === 'rejected' && s.attempts < MAX_ATTEMPTS);
    })
    // Дубли: если любой сайт записи уже есть на опубликованной странице (зеркало того же проекта) — пропускаем.
    .filter((r) => !splitSites(r.Site).some((site) => knownDomains.has(rootDomain(site))))
    .map((r) => ({ ...r, hot: [...recordKeys(r)].some((k) => hot.has(k)) }))
    .sort((a, b) => Number(b.hot) - Number(a.hot) || b.DT.localeCompare(a.DT) || b.Id - a.Id);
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

const splitSites = (s) =>
  [...new Set(s.split(/[,;\s]+/).map((x) => x.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '')).filter(Boolean))];

const isTelegram = (s) => /^t\.me\//.test(s);
const rootDomain = (s) => s.split('/')[0].replace(/^www\./, '');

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

async function collectFacts(r) {
  const sites = splitSites(r.Site);
  const webSites = sites.filter((s) => !isTelegram(s));
  const main = webSites[0] || sites[0];
  const domain = rootDomain(main);
  const [whois, status] = isTelegram(main) ? [null, null] : await Promise.all([rdap(domain), siteStatus(domain)]);
  const signs = (r.Sign || '').split(/,\s*(?=Признаки)/).map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const cbrUrl = `https://www.cbr.ru/inside/warning-list/detail/?id=${r.Id}`;

  const facts = [
    { label: 'Список Банка России', value: `Внесена ${ruDate(r.DT)}`, source: { title: 'cbr.ru', url: cbrUrl } },
    { label: 'Признаки по данным Банка России', value: signs.join('; '), source: { title: 'cbr.ru', url: cbrUrl } },
    { label: 'Тип записи', value: r.OrgType },
  ];
  if (sites.length > 1) facts.push({ label: 'Сайты и каналы из записи ЦБ', value: sites.join(', '), source: { title: 'cbr.ru', url: cbrUrl } });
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
      name: r.Name,
      sites,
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
- Простой язык, короткие абзацы, без канцелярита и без воды.
Ответ — строго JSON.`;

function userPrompt(raw, baseCategory) {
  return `Факты о проекте:
${JSON.stringify(raw, null, 2)}

Раздел сайта по умолчанию: "${baseCategory}". Если из названия и сайтов явно следует криптобиржа (обмен, торговля криптовалютой) — "exchanges", криптокошелёк — "wallets". Иначе оставь раздел по умолчанию.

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
Заголовки можно перефразировать. В каждом разделе 2–3 абзаца, абзацы разделяй пустой строкой. Общий объём ОБЯЗАТЕЛЬНО не меньше 3000 символов (лучше 3500–4500).`;
}

async function generate(raw, baseCategory, previous = null, problems = []) {
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userPrompt(raw, baseCategory) },
  ];
  if (previous) {
    messages.push({ role: 'assistant', content: JSON.stringify(previous) });
    messages.push({ role: 'user', content: `Автопроверка нашла проблемы: ${problems.join('; ')}. Исправь их и верни полный JSON заново, соблюдая все правила.` });
  }
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      response_format: { type: 'json_object' },
      messages,
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  return JSON.parse(j.choices[0].message.content);
}

// ---------- Утилиты состояния ----------

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch { return fallback; }
}

const slugify = (domain) => domain.toLowerCase().replace(/^t\.me\//, 'tg-').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);

async function loadExisting() {
  const files = (await fs.readdir(OUT_DIR).catch(() => [])).filter((f) => f.endsWith('.json'));
  return Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join(OUT_DIR, f), 'utf8'))));
}

// ---------- Отчёт о запуске ----------
// Сводка на странице запуска в GitHub Actions и короткое сообщение в Telegram
// (если заданы секреты TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID).

async function sendReport(report, queueLeft) {
  const p = report.published, r = report.rejected;
  const md = [
    `## Генерация страниц: опубликовано ${p.length}, отклонено ${r.length}`,
    report.stopReason ? `\n**Остановлено:** ${report.stopReason}` : '',
    p.length ? `\n### Опубликовано\n${p.map((x) => `- [${x.name}](${x.url})${x.hot ? ' — есть у конкурентов' : ''}`).join('\n')}` : '',
    r.length ? `\n### Отклонено\n${r.map((x) => `- ${x.name}: ${x.why}`).join('\n')}` : '',
    `\nВ очереди осталось кандидатов: ${queueLeft - p.length}`,
  ].filter(Boolean).join('\n');
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, md + '\n');

  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || DRY) return;
  const lines = [
    `📊 Генерация страниц ${today}`,
    `Опубликовано: ${p.length}, отклонено: ${r.length}`,
    report.stopReason ? `⚠️ Остановлено: ${report.stopReason}` : '',
    ...p.slice(0, 15).map((x) => `✅ ${x.name} — ${x.url}`),
    ...r.slice(0, 10).map((x) => `❌ ${x.name}: ${x.why.slice(0, 120)}`),
    r.length > 10 ? `…и ещё ${r.length - 10} отклонённых` : '',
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
  const candidates = selectCandidates(rc, state, hot, knownDomains);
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
  let published = 0, rejected = 0, tries = 0, apiErrorsInRow = 0;
  const report = { published: [], rejected: [], stopReason: '' };
  for (const r of candidates) {
    if (published >= LIMIT) break;
    if (tries >= MAX_TRIES) { report.stopReason = `достигнут предел попыток (${MAX_TRIES})`; log(`Достигнут предел попыток (${MAX_TRIES}), остановка.`); break; }
    if (apiErrorsInRow >= 3) { report.stopReason = '3 ошибки OpenAI подряд: проверьте ключ, модель и баланс'; log('3 ошибки OpenAI подряд, остановка. Проверьте ключ, модель и баланс.'); break; }
    tries++;
    const prev = state.records[r.Id] || { attempts: 0 };
    if (splitSites(r.Site).some((site) => knownDomains.has(rootDomain(site)))) continue;
    try {
      const f = await collectFacts(r);
      let slug = slugify(f.domain);
      if (!slug) throw new Error('пустой slug');
      if (usedSlugs.has(slug)) slug = `${slug}-${r.Id}`;

      const build = (out) => ({
        slug,
        category: out.category,
        name: r.Name,
        domains: f.sites,
        status: 'cbr_warning',
        checkedAt: today,
        summary: String(out.summary || '').trim(),
        facts: f.facts,
        sections: (out.sections || []).map((s) => ({ heading: String(s.heading || '').trim(), body: String(s.body || '').trim() })),
        cbrId: r.Id,
        sources: { cbr: `https://www.cbr.ru/inside/warning-list/detail/?id=${r.Id}` },
      });
      const ask = async (prevOut, probs) => {
        try {
          const o = await generate(f.raw, r.baseCategory, prevOut, probs);
          apiErrorsInRow = 0;
          return o;
        } catch (e) {
          apiErrorsInRow++;
          throw e;
        }
      };

      // Первая попытка, и если проверки не прошли — одна попытка исправить с подсказкой.
      let out = await ask();
      let company = build(out);
      let problems = runChecks(company, f, existing);
      if (problems.length) {
        log(`  ↻ ${r.Name}: исправляю (${problems.join('; ')})`);
        out = await ask(out, problems);
        company = build(out);
        problems = runChecks(company, f, existing);
      }
      if (problems.length) {
        rejected++;
        state.records[r.Id] = { status: 'rejected', attempts: prev.attempts + 1, problems, at: today };
        log(`✗ ${r.Name}: ${problems.join('; ')}`);
        report.rejected.push({ name: r.Name, why: problems.join('; ') });
        if (!DRY) await fs.appendFile(REJECT_LOG, JSON.stringify({ id: r.Id, name: r.Name, at: today, problems }) + '\n');
        continue;
      }

      if (!DRY) await fs.writeFile(path.join(OUT_DIR, `${slug}.json`), JSON.stringify(company, null, 2) + '\n');
      existing.push(company);
      f.sites.forEach((site) => knownDomains.add(rootDomain(site)));
      usedSlugs.add(slug);
      state.records[r.Id] = { status: 'published', slug, at: today };
      published++;
      report.published.push({ name: r.Name, url: `${SITE_URL}/${company.category}/${slug}/`, hot: !!r.hot });
      log(`✓ ${r.Name}${r.hot ? ' [есть у конкурентов]' : ''} → /${company.category}/${slug}/`);
    } catch (e) {
      rejected++;
      state.records[r.Id] = { status: 'rejected', attempts: prev.attempts + 1, problems: [String(e.message)], at: today };
      log(`✗ ${r.Name}: ошибка ${e.message}`);
      report.rejected.push({ name: r.Name, why: `ошибка: ${e.message}`.slice(0, 200) });
    }
  }

  if (!DRY) {
    await fs.mkdir(path.dirname(STATE_FILE), { recursive: true });
    await fs.writeFile(STATE_FILE, JSON.stringify(state, null, 1) + '\n');
  }
  log(`Итог: опубликовано ${published}, отклонено ${rejected}`);
  await sendReport(report, candidates.length);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
