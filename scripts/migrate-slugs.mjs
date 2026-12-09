// Разовая миграция адресов: /brokers/fructuaria-com/ → /brokers/fructuaria/.
// Переименовывает файлы страниц, обновляет slug, пишет 301-редиректы в public/.htaccess
// и список старых адресов в data/redirects.json (для IndexNow).
// Запуск: node scripts/migrate-slugs.mjs [--dry]

import fs from 'node:fs/promises';
import path from 'node:path';
import { uniqueSlug } from './pipeline.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIR = path.join(ROOT, 'src/data/companies');
const DRY = process.argv.includes('--dry');

const files = (await fs.readdir(DIR)).filter((f) => f.endsWith('.json')).sort();
const pages = await Promise.all(files.map(async (f) => ({ f, c: JSON.parse(await fs.readFile(path.join(DIR, f), 'utf8')) })));

const redirectsFile = path.join(ROOT, 'data/redirects.json');
const redirects = JSON.parse(await fs.readFile(redirectsFile, 'utf8').catch(() => '[]'));
const used = new Set();
const moves = [];
// Сначала страницы, у которых адрес уже правильный, чтобы они его сохранили.
const plan = pages.map((p) => ({ ...p, want: uniqueSlug(p.c.domains[0], new Set()) }));
for (const p of plan) if (p.c.slug === p.want) used.add(p.want);
for (const p of plan) {
  if (p.c.slug === p.want) continue;
  const next = uniqueSlug(p.c.domains[0], used);
  used.add(next);
  if (next === p.c.slug) continue;
  moves.push({ from: `/${p.c.category}/${p.c.slug}/`, to: `/${p.c.category}/${next}/`, file: p.f, next });
}

for (const m of moves) console.log(`${m.from} → ${m.to}`);
console.log(`Всего: ${moves.length}`);
if (DRY) process.exit(0);

const statePath = path.join(ROOT, 'data/pipeline-state.json');
const state = JSON.parse(await fs.readFile(statePath, 'utf8').catch(() => '{"records":{}}'));
for (const m of moves) {
  const p = pages.find((x) => x.f === m.file);
  const oldSlug = p.c.slug;
  p.c.slug = m.next;
  await fs.writeFile(path.join(DIR, `${m.next}.json`), JSON.stringify(p.c, null, 2) + '\n');
  await fs.unlink(path.join(DIR, m.file));
  for (const r of Object.values(state.records)) if (r.slug === oldSlug) r.slug = m.next;
  redirects.push({ from: m.from, to: m.to });
}
await fs.writeFile(statePath, JSON.stringify(state, null, 1) + '\n');
await fs.writeFile(redirectsFile, JSON.stringify(redirects, null, 1) + '\n');

// Блок редиректов в .htaccess (перезаписывается целиком при каждом запуске).
const htPath = path.join(ROOT, 'public/.htaccess');
let ht = await fs.readFile(htPath, 'utf8');
const esc = (s) => s.replace(/^\//, '').replace(/\/$/, '').replace(/[.+?*()[\]{}^$|\\]/g, '\\$&');
const block = ['# BEGIN старые адреса компаний', ...redirects.map((r) => `RewriteRule ^${esc(r.from)}/?$ ${r.to} [L,R=301]`), '# END старые адреса компаний'].join('\n');
ht = ht.replace(/\n?# BEGIN старые адреса компаний[\s\S]*?# END старые адреса компаний\n?/, '\n');
// После правил HTTPS/www, до остальных настроек.
ht = ht.replace(/(RewriteRule \^ https:\/\/%1%\{REQUEST_URI\} \[L,R=301\]\n)/, `$1${block}\n`);
await fs.writeFile(htPath, ht);
console.log('Готово: файлы переименованы, редиректы записаны в public/.htaccess');
