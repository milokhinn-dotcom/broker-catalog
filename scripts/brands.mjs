// Определяет, что разные сайты принадлежат одной компании, чтобы у компании была одна страница.
// Мошенники регистрируют один бренд в разных зонах и с дефисом: felizagu.net и feli-zagu.site.

export const splitSites = (s) =>
  [...new Set(String(s || '').split(/[,;\s]+/).map((x) => x.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '')).filter(Boolean))];
export const isTelegram = (s) => /^t\.me\//.test(s);
export const rootDomain = (s) => s.split('/')[0].replace(/^www\./, '');

// Зоны второго уровня (my.id, co.za) и хостинги, где бренд стоит перед именем хостинга.
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'my', 'web', 'biz', 'in', 'ac']);
const HOSTINGS = new Set(['netlify', 'vercel', 'github', 'web', 'firebaseapp', 'pages', 'weebly', 'wixsite', 'webflow', 'framer', 'blogspot', 'herokuapp']);

// Имя бренда в домене: app.bitfiscaledge.live → bitfiscaledge, bitget-pro.my.id → bitget-pro.
export function brandLabel(site) {
  const labels = rootDomain(site).split('.').slice(0, -1);
  while (labels.length > 1 && (SECOND_LEVEL.has(labels.at(-1)) || HOSTINGS.has(labels.at(-1)))) labels.pop();
  return labels.at(-1) || rootDomain(site);
}

// Общие слова: по ним одним разные компании не объединяем.
const COMMON = new Set(['trade', 'trades', 'trader', 'trading', 'invest', 'investment', 'investments', 'crypto', 'capital', 'finance', 'broker', 'brokers', 'market', 'markets', 'forex', 'bank', 'wallet', 'exchange', 'profit', 'token', 'coin', 'bitcoin', 'group', 'online', 'platform', 'global', 'client', 'login', 'my', 'app', 'test']);
const key = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');

// ЦБ иногда вместо бренда пишет общее описание, под которым собраны десятки разных сайтов.
export const isGenericName = (name) => /шаблонизированн/i.test(name || '');

// Ключи бренда: имя основного домена и названия без дефисов, пробелов и доменной зоны.
// Зеркала не учитываем: в одной записи ЦБ бывают сайты с именами других компаний.
export function brandKeys({ name, sites }) {
  const keys = new Set(sites.slice(0, 1).filter((s) => !isTelegram(s)).map((s) => key(brandLabel(s))));
  if (!isGenericName(name)) {
    for (const n of String(name || '').split(/,\s*/)) keys.add(key(/^[^\s]+\.[a-z]{2,}$/i.test(n) ? brandLabel(n.toLowerCase()) : n));
  }
  return new Set([...keys].filter((k) => k.length >= 4 && !COMMON.has(k)));
}

// Делит список на группы одного бренда. keysOf(item) → Set ключей.
export function groupByBrand(items, keysOf) {
  const groups = [];
  for (const item of items) {
    const keys = keysOf(item);
    const same = groups.filter((g) => [...keys].some((k) => g.keys.has(k)));
    const merged = { keys: new Set(keys), items: [] };
    for (const g of same) {
      g.keys.forEach((k) => merged.keys.add(k));
      merged.items.push(...g.items);
      groups.splice(groups.indexOf(g), 1);
    }
    merged.items.push(item);
    groups.push(merged);
  }
  return groups.map((g) => g.items);
}

// Основным делаем сайт без дефиса: он и даёт адрес страницы.
export const mainSiteFirst = (sites) =>
  [...sites].sort((a, b) => Number(brandLabel(a).includes('-')) - Number(brandLabel(b).includes('-')) || brandLabel(a).length - brandLabel(b).length);

// Опубликованная страница того же бренда. Только страницы из списка ЦБ: к странице,
// где записи ЦБ нет, сайт из списка не присоединяем (и наоборот).
export function findBrandPage(pages, { name, sites }) {
  const keys = brandKeys({ name, sites });
  return pages.find((p) => p.status === 'cbr_warning' && [...brandKeys({ name: p.name, sites: p.domains })].some((k) => keys.has(k)));
}

// Фразы «у проекта только один сайт», «других сайтов нет» после объединения неверны — убираем их.
// В новых текстах они тоже бывают ошибкой: у ЦБ в той же записи могут быть другие сайты сети.
const SOLE = [
  /единственн[а-яё]*\s+(?:[а-яё-]+\s+){0,2}(?:сайт|домен|ресурс|интернет-ресурс|идентификатор)/i,
  /(?:только|всего|лишь|на|в|с|есть|имеет|представлен[а-яё]*)\s+од(?:ин|н[а-яё]+)\s+(?:[а-яё-]+\s+){0,4}(?:сайт|домен|ресурс)/i,
  /одним\s+(?:[а-яё-]+\s+){0,2}сайтом|по одному сайту|под одной доменной|исключительно через домен|одного сайта/i,
  /(?:нет|без|не имеет|не зарегистрирован[а-яё]*|не зафиксирован[а-яё]*|не упоминается|не числится|отсутств[а-яё]+)[^.!?]*(?:други[а-яё]+|ины[а-яё]+|дополнительны[а-яё]+|альтернативны[а-яё]+)[^.!?]*(?:сайт|назван|наименован|им[её]н)/i,
  /(?:други[а-яё]+|ины[а-яё]+|дополнительны[а-яё]+|альтернативны[а-яё]+)[^.!?]*(?:сайт|назван|наименован|им[её]н)[^.!?]*(?:нет|не зарегистрирован|не зафиксирован|отсутств)/i,
];
export function dropSoleSiteClaims(text) {
  return text
    .split('\n\n')
    .map((p) => p.split(/(?<=[.!?])\s+(?=[А-ЯЁA-Z«])/).filter((s) => !SOLE.some((re) => re.test(s))).join(' '))
    .filter(Boolean)
    .join('\n\n');
}

// Добавляет сайты к странице и приводит текст в соответствие. record — другая запись ЦБ, если сайт из неё.
export function addSites(page, sites, record = null) {
  const known = new Set(page.domains.map(rootDomain));
  const fresh = sites.filter((s) => !known.has(rootDomain(s)));
  if (!fresh.length) return false;
  page.domains.push(...fresh);
  const listed = page.facts.find((f) => f.label === 'Сайты и каналы из записи ЦБ');
  if (listed && !record && !/ и ещё \d+$/.test(listed.value)) listed.value += `, ${fresh.join(', ')}`;
  if (record) page.facts.push({ label: `Запись Банка России о ${fresh[0]}`, value: `Внесена ${record.date}`, source: { title: 'cbr.ru', url: record.url } });
  page.summary = dropSoleSiteClaims(page.summary) || page.summary;
  for (const s of page.sections) s.body = dropSoleSiteClaims(s.body) || s.body;
  return true;
}
