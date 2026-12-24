// Сообщает Яндексу (IndexNow) о новых и обновлённых страницах после выкладки.
// По умолчанию отправляет страницы компаний, проверенные за последние 2 дня.
// INDEXNOW_ALL=1 — отправить все страницы сайта (для первого раза).
// Ключ не секретный: файл с ним лежит в корне сайта, так Яндекс подтверждает владение.

import fs from 'node:fs/promises';
import path from 'node:path';

const KEY = '514246da624969f4890d4488f9801719';
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SITE = (process.env.SITE_URL || 'https://rubroker.info').replace(/\/$/, '');
const ALL = process.env.INDEXNOW_ALL === '1';

const dir = path.join(ROOT, 'src/data/companies');
const files = (await fs.readdir(dir).catch(() => [])).filter((f) => f.endsWith('.json'));
const companies = await Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join(dir, f), 'utf8'))));

const since = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
const fresh = companies.filter((c) => ALL || (c.checkedAt || '') >= since);
const urls = fresh.map((c) => `${SITE}/${c.category}/${c.slug}/`);
if (ALL || urls.length) {
  // Главная и разделы каталога меняются вместе с новыми страницами.
  urls.push(`${SITE}/`, ...[...new Set(fresh.map((c) => c.category))].map((cat) => `${SITE}/${cat}/`));
}
if (ALL) {
  urls.push(`${SITE}/how-we-check/`);
}
// Старые адреса после смены URL: Яндекс увидит 301 и перенесёт их на новые.
const redirects = JSON.parse(await fs.readFile(path.join(ROOT, 'data/redirects.json'), 'utf8').catch(() => '[]'));
urls.push(...redirects.filter((r) => ALL || (r.at || '') >= since).map((r) => `${SITE}${r.from}`));

if (!urls.length) {
  console.log('IndexNow: новых страниц нет, ничего не отправляю.');
  process.exit(0);
}

const body = { host: new URL(SITE).host, key: KEY, keyLocation: `${SITE}/${KEY}.txt`, urlList: [...new Set(urls)].slice(0, 10000) };
try {
  const res = await fetch('https://yandex.com/indexnow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  console.log(`IndexNow: отправлено ${body.urlList.length} адресов, ответ Яндекса ${res.status}`);
  if (res.status >= 400) console.log(await res.text());
  if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `\n**IndexNow:** отправлено в Яндекс ${body.urlList.length} адресов (ответ ${res.status})\n`);
} catch (e) {
  // Не роняем выкладку из-за IndexNow.
  console.log(`IndexNow: не удалось отправить (${e.message})`);
}
