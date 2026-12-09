// Автопроверки сгенерированной страницы. Возвращают список проблем;
// пустой список = страницу можно публиковать.

const CATEGORIES = ['brokers', 'investments', 'exchanges', 'wallets'];
// Слова «мошенники», «скам» и т.п. разрешены (решение владельца сайта: проекты из списка ЦБ).
// Запрещены только обещания от нашего имени.
const BANNED = /гарантир(ую|уем|ованн)|100\s*%\s*возврат/i;
const MONTHS = 'января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря';
// Полезные официальные источники, которые можно упоминать всегда.
// Список общий с промптом (scripts/pipeline.mjs). Остальные домены отклоняются,
// чтобы в текст не попали выдуманные адреса и сайты конкурентов.
export const TRUSTED_SOURCES = [
  'cbr.ru',          // Банк России, реестры и интернет-приёмная
  'fincult.info',    // Финансовая культура (проект Банка России)
  'gosuslugi.ru',    // Госуслуги
  'mvd.ru',          // МВД
  'мвд.рф',
  'nalog.gov.ru',    // ФНС: проверка юрлиц
  'egrul.nalog.ru',
  'consultant.ru',   // законы и разъяснения
  'garant.ru',
  'rospotrebnadzor.ru',
  'genproc.gov.ru',  // Генпрокуратура
  'fssp.gov.ru',
];
const SAFE_DOMAINS = new RegExp(
  `(^|\\.)(${[...TRUSTED_SOURCES, 'xn--b1aew.xn--p1ai', 'rdap.org', 't.me'].map((d) => d.replace(/\./g, '\\.')).join('|')})$`,
  'i',
);

const allowedSet = (f) => new Set(f.sites.map((s) => s.split('/')[0].replace(/^www\./, '').toLowerCase()));
const isAllowedHost = (host, f) => allowedSet(f).has(host) || SAFE_DOMAINS.test(host);
const DOMAIN_RE = /(?:https?:\/\/)?(?:www\.)?\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})\b(?:\/[^\s)»"]*)?/gi;

// Механическая починка: убирает из текста сайты не из фактов и не из белого списка.
export function stripForeignDomains(text, f) {
  return text
    .replace(DOMAIN_RE, (m, host) => (isAllowedHost(host.toLowerCase().replace(/^www\./, ''), f) ? m : ''))
    .replace(/\(\s*\)/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1');
}

// Проблемы содержания в куске текста (используется и для всей страницы, и для одного раздела).
export function contentProblems(text, f) {
  const problems = [];
  const factsText = norm([JSON.stringify(f.raw), ...f.facts.map((x) => `${x.label} ${x.value}`)].join(' '));
  // Запрещённые формулировки
  const banned = text.match(BANNED);
  if (banned) problems.push(`запрещённая формулировка «${banned[0]}»`);

  // Упоминания автогенерации — поисковики относятся к ним плохо
  const gen = text.match(/нейросет[а-яё]*|искусственн[а-яё]* интеллект[а-яё]*|(?<![а-яё])ИИ(?![а-яё])|сгенерирован[а-яё]*|(составлен|написан|создан)[а-яё]* автоматически/i);
  if (gen) problems.push(`упоминание генерации «${gen[0]}»`);

  // Даты: каждая дата словами должна быть в фактах
  for (const m of text.matchAll(new RegExp(`(\\d{1,2})\\s+(${MONTHS})\\s+(\\d{4})`, 'gi'))) {
    if (!factsText.includes(norm(`${Number(m[1])} ${m[2]} ${m[3]}`))) problems.push(`дата не из фактов: «${m[0]}»`);
  }
  // Годы: только встречающиеся в фактах
  const allowedYears = new Set(factsText.match(/\b(19|20)\d{2}\b/g) || []);
  for (const y of new Set(text.match(/\b(19|20)\d{2}\b/g) || [])) {
    if (!allowedYears.has(y)) problems.push(`год не из фактов: ${y}`);
  }
  // Суммы и проценты — в фактах их нет, значит в тексте быть не должно
  const money = text.match(/\d[\d\s]*(?:[.,]\d+)?\s*(%|₽|руб|\$|долл|usd|евро|usdt)/i);
  if (money) problems.push(`выдуманная сумма или процент: «${money[0].trim()}»`);

  // Сайты: только из записи ЦБ или справочные
  for (const d of new Set(norm(text).match(/\b[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}\b/g) || [])) {
    const host = d.replace(/^www\./, '');
    if (!isAllowedHost(host, f)) problems.push(`сайт не из фактов: ${host}`);
  }
  return problems;
}


export const textOf = (c) => [c.summary, ...c.sections.flatMap((s) => [s.heading, s.body])].join('\n');
const norm = (s) => s.toLowerCase().replace(/ё/g, 'е');

function shingles(text, n = 5) {
  const w = norm(text).replace(/[^a-zа-я0-9\s]/g, ' ').split(/\s+/).filter(Boolean);
  const set = new Set();
  for (let i = 0; i + n <= w.length; i++) set.add(w.slice(i, i + n).join(' '));
  return set;
}

function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export function runChecks(company, f, existing) {
  const problems = [];
  const text = textOf(company);
  // Структура и объём
  if (!CATEGORIES.includes(company.category)) problems.push(`неизвестный раздел «${company.category}»`);
  if (company.summary.length < 80) problems.push('слишком короткое описание');
  if (company.sections.length < 3 || company.sections.some((s) => !s.heading || s.body.length < 150)) problems.push('мало разделов или пустые разделы');
  if (text.length < 2000) problems.push(`мало текста (${text.length} симв.)`);
  if (text.length > 8000) problems.push(`слишком много текста (${text.length} симв.)`);

  problems.push(...contentProblems(text, f));

  // Разделы не должны повторять друг друга
  const secSh = company.sections.map((s) => shingles(s.body, 3));
  for (let i = 0; i < secSh.length; i++) {
    for (let j = 0; j < i; j++) {
      if (jaccard(secSh[i], secSh[j]) > 0.2) problems.push(`раздел ${i + 1} повторяет раздел ${j + 1}`);
    }
  }

  // Похожесть на уже опубликованные страницы
  const mine = shingles(text);
  for (const other of existing) {
    const sim = jaccard(mine, shingles(textOf(other)));
    if (sim > 0.45) {
      problems.push(`текст слишком похож на /${other.category}/${other.slug}/ (${Math.round(sim * 100)}%)`);
      break;
    }
  }

  return problems;
}
