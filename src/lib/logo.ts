// Генератор значков компаний: цветной скруглённый квадрат с геометрическим знаком.
// Детерминированный: одно и то же название всегда даёт один и тот же значок.
// Это не настоящие логотипы компаний, а наши условные обозначения.

const PALETTE: [string, string][] = [
  ['#e8590c', '#f08c00'], ['#1c7ed6', '#4263eb'], ['#0ca678', '#12b886'], ['#d6336c', '#f03e3e'],
  ['#7048e8', '#9c36b5'], ['#f59f00', '#fab005'], ['#0b7285', '#1098ad'], ['#c92a2a', '#e8590c'],
  ['#2b8a3e', '#5c940d'], ['#364fc7', '#1971c2'], ['#e64980', '#be4bdb'], ['#495057', '#212529'],
  ['#087f5b', '#0b7285'], ['#d9480f', '#c2255c'],
];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function initial(name: string): string {
  const clean = name.replace(/\(.*?\)/g, '').trim();
  const m = clean.match(/[A-Za-zА-Яа-яЁё0-9]/);
  return (m ? m[0] : '?').toUpperCase();
}

const W = '#fff';
const letter = (ch: string, size = 30, y = 35) =>
  `<text x="24" y="${y}" text-anchor="middle" font-family="Arial,Helvetica,sans-serif" font-weight="800" font-size="${size}" fill="${W}">${ch}</text>`;

// Каждый знак рисуется в поле 48×48 поверх фона.
const GLYPHS: ((ch: string) => string)[] = [
  // буква со «срезом» в углу
  (ch) => `${letter(ch)}<path d="M33 9h6v6z" fill="${W}" opacity=".8"/>`,
  // буква в кольце
  (ch) => `<circle cx="24" cy="24" r="14.5" fill="none" stroke="${W}" stroke-width="3"/>${letter(ch, 17, 30)}`,
  // шеврон-молния
  () => `<path d="M14 30l10-14h10L24 30z" fill="${W}"/><path d="M20 36l6-8h8l-6 8z" fill="${W}" opacity=".7"/>`,
  // растущие столбики
  () => `<rect x="12" y="27" width="6" height="9" rx="1.5" fill="${W}" opacity=".7"/><rect x="21" y="20" width="6" height="16" rx="1.5" fill="${W}" opacity=".85"/><rect x="30" y="12" width="6" height="24" rx="1.5" fill="${W}"/>`,
  // шестиугольник с буквой
  (ch) => `<path d="M24 9l13 7.5v15L24 39l-13-7.5v-15z" fill="none" stroke="${W}" stroke-width="3" stroke-linejoin="round"/>${letter(ch, 15, 29.5)}`,
  // два пересекающихся круга
  () => `<circle cx="19" cy="24" r="9" fill="${W}" opacity=".7"/><circle cx="29" cy="24" r="9" fill="none" stroke="${W}" stroke-width="3.5"/>`,
  // ромб из двух половин
  () => `<path d="M24 10l12 14H12z" fill="${W}"/><path d="M12 24h24L24 38z" fill="${W}" opacity=".6"/>`,
  // вертушка из четвертей
  () => `<path d="M24 24V12a12 12 0 0112 12z" fill="${W}"/><path d="M24 24h-12a12 12 0 0112-12z" fill="${W}" opacity=".55"/><path d="M24 24v12a12 12 0 01-12-12z" fill="${W}"/><path d="M24 24h12a12 12 0 01-12 12z" fill="${W}" opacity=".55"/>`,
  // свечи графика
  () => `<path d="M15 12v24M24 9v26M33 14v22" stroke="${W}" stroke-width="2"/><rect x="12" y="17" width="6" height="11" rx="1" fill="${W}"/><rect x="21" y="15" width="6" height="8" rx="1" fill="${W}" opacity=".7"/><rect x="30" y="20" width="6" height="12" rx="1" fill="${W}"/>`,
  // стрелка вверх-вправо
  () => `<path d="M14 34L32 16M20 15h13v13" fill="none" stroke="${W}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`,
  // буква с подчёркиванием
  (ch) => `${letter(ch, 26, 31)}<rect x="15" y="35" width="18" height="3.5" rx="1.75" fill="${W}" opacity=".8"/>`,
  // наклонные полосы
  () => `<path d="M13 34l9-20h6l-9 20zM24 34l9-20h4l-9 20z" fill="${W}"/>`,
  // треугольник-гора с точкой
  () => `<path d="M10 36l11-20 7 12 4-6 6 14z" fill="${W}"/><circle cx="34" cy="13" r="3" fill="${W}" opacity=".75"/>`,
  // буква на диагонально разделённом фоне
  (ch) => `<path d="M48 0v48H0z" fill="#000" opacity=".14"/>${letter(ch)}`,
  // буква с точкой
  (ch) => `${letter(ch, 28, 34)}<circle cx="36" cy="33" r="3" fill="${W}" opacity=".8"/>`,
  // буква в круге-пятне
  (ch) => `<circle cx="24" cy="24" r="15" fill="${W}" opacity=".2"/>${letter(ch, 22, 32)}`,
  // буква внутри квадрата
  (ch) => `<rect x="11" y="11" width="26" height="26" rx="6" fill="none" stroke="${W}" stroke-width="3"/>${letter(ch, 16, 29.5)}`,
];

export function companyLogoSvg(name: string, slug = name): string {
  const h = hash(slug || name);
  const [c1, c2] = PALETTE[h % PALETTE.length];
  const glyph = GLYPHS[hash(`${slug || name}#glyph`) % GLYPHS.length];
  const gradient = ((h >>> 16) & 3) !== 0; // 3 из 4 — с градиентом
  const id = `g${h.toString(36)}`;
  const fill = gradient ? `url(#${id})` : c1;
  const grad = gradient
    ? `<linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></linearGradient>`
    : '';
  const defs = `<defs>${grad}<clipPath id="${id}c"><rect width="48" height="48" rx="11"/></clipPath></defs>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" aria-hidden="true">${defs}<g clip-path="url(#${id}c)"><rect width="48" height="48" fill="${fill}"/>${glyph(initial(name))}</g></svg>`;
}
