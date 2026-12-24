// 301-редиректы со старых адресов: список в data/redirects.json, правила в public/.htaccess.
import fs from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const FILE = path.join(ROOT, 'data/redirects.json');
const HTACCESS = path.join(ROOT, 'public/.htaccess');

// moves: [{ from: '/brokers/a/', to: '/brokers/b/' }]
export async function addRedirects(moves) {
  const at = new Date().toISOString().slice(0, 10);
  const redirects = JSON.parse(await fs.readFile(FILE, 'utf8').catch(() => '[]'));
  for (const m of moves) {
    // Старые редиректы на переехавшую страницу ведём сразу на новый адрес, без цепочек.
    for (const r of redirects) if (r.to === m.from) r.to = m.to;
    redirects.push({ from: m.from, to: m.to, at });
  }
  await fs.writeFile(FILE, JSON.stringify(redirects, null, 1) + '\n');

  // Блок редиректов в .htaccess перезаписывается целиком.
  let ht = await fs.readFile(HTACCESS, 'utf8');
  const esc = (s) => s.replace(/^\//, '').replace(/\/$/, '').replace(/[.+?*()[\]{}^$|\\]/g, '\\$&');
  const block = ['# BEGIN старые адреса компаний', ...redirects.map((r) => `RewriteRule ^${esc(r.from)}/?$ ${r.to} [L,R=301]`), '# END старые адреса компаний'].join('\n');
  ht = ht.replace(/\n?# BEGIN старые адреса компаний[\s\S]*?# END старые адреса компаний\n?/, '\n');
  // После правил HTTPS/www, до остальных настроек.
  ht = ht.replace(/(RewriteRule \^ https:\/\/%1%\{REQUEST_URI\} \[L,R=301\]\n)/, `$1${block}\n`);
  await fs.writeFile(HTACCESS, ht);
}
