// Объединяет страницы одной компании в одну: сайты переносятся на основную страницу,
// лишние страницы удаляются, с их адресов ставятся 301-редиректы.
// Запуск: node scripts/dedupe.mjs [--dry]

import fs from 'node:fs/promises';
import path from 'node:path';
import { brandKeys, groupByBrand, addSites, rootDomain } from './brands.mjs';
import { addRedirects } from './redirects.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DIR = path.join(ROOT, 'src/data/companies');
const STATE = path.join(ROOT, 'data/pipeline-state.json');
const DRY = process.argv.includes('--dry');

const files = (await fs.readdir(DIR)).filter((f) => f.endsWith('.json')).sort();
const pages = await Promise.all(files.map(async (f) => JSON.parse(await fs.readFile(path.join(DIR, f), 'utf8'))));
const state = JSON.parse(await fs.readFile(STATE, 'utf8'));
const listed = pages.filter((p) => p.status === 'cbr_warning');
const groups = groupByBrand(listed, (p) => brandKeys({ name: p.name, sites: p.domains })).filter((g) => g.length > 1);

// Основная страница: с обращениями пострадавших, затем с адресом без дефисов и добавок, затем более ранняя.
const rank = (p) => [p.hasReports ? 0 : 1, brandKeys({ name: '', sites: p.domains }).has(p.slug) ? 0 : 1, p.checkedAt, p.slug.length];
const cmp = (a, b) => {
  const [x, y] = [rank(a), rank(b)];
  const i = x.findIndex((v, k) => v !== y[k]);
  return i < 0 ? 0 : x[i] < y[i] ? -1 : 1;
};

const moves = [];
for (const group of groups) {
  const [main, ...rest] = group.sort(cmp);
  for (const dup of rest) {
    const cbr = dup.facts.find((f) => f.label === 'Список Банка России');
    const other = dup.cbrId !== main.cbrId && cbr ? { date: cbr.value.replace(/^Внесена /, ''), url: cbr.source.url } : null;
    addSites(main, dup.domains, other);
    // Сведения о домене переносим с указанием, о каком сайте речь.
    const site = rootDomain(dup.domains[0]);
    for (const f of dup.facts) {
      if (f.label === 'Домен зарегистрирован') main.facts.push({ ...f, label: `Домен ${site} зарегистрирован` });
      else if (f.label.startsWith('Сайт ') && !main.facts.some((x) => x.label === f.label)) main.facts.push(f);
    }
    for (const r of Object.values(state.records)) if (r.slug === dup.slug) r.slug = main.slug;
    moves.push({ from: `/${dup.category}/${dup.slug}/`, to: `/${main.category}/${main.slug}/` });
    console.log(`${dup.name} (${dup.domains[0]}) → ${main.name} (${main.domains[0]})`);
    if (!DRY) await fs.unlink(path.join(DIR, `${dup.slug}.json`));
  }
  if (!DRY) await fs.writeFile(path.join(DIR, `${main.slug}.json`), JSON.stringify(main, null, 2) + '\n');
}
console.log(`Компаний с дублями: ${groups.length}, лишних страниц: ${moves.length}`);
if (!DRY && moves.length) {
  await fs.writeFile(STATE, JSON.stringify(state, null, 1) + '\n');
  await addRedirects(moves);
}
