// Шаблоны title и description для страниц компаний.
// Компании из списка Банка России: прямо, с «мошенник» (решение владельца сайта, основание — запись ЦБ).
// Компании не из списка (добавлены вручную): нейтрально; если есть обращения пострадавших — упоминаем их.
// Возврат денег не обещаем: «как вернуть деньги» — только как тема инструкции.
import type { Company } from '../data/companies';
import { CATEGORIES } from '../config';

const TITLE_MAX = 60;
const DESC_MIN = 120;
const DESC_MAX = 160;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const fit = (options: string[], max: number) => options.find((o) => o.length <= max) || options[options.length - 1].slice(0, max);

export function companyMeta(c: Company & { manual?: boolean; hasReports?: boolean }) {
  const noun = CATEGORIES.find((x) => x.slug === c.category)?.single || 'компания';
  const brand = c.name.length > 32 ? c.name.slice(0, 32).replace(/[\s,]+\S*$/, '') : c.name;
  const domain = c.domains[0] || '';

  if (c.status === 'cbr_warning') {
    const title = fit([
      `${brand}: ${noun}-мошенник — отзывы и как вернуть деньги`,
      `${brand}: ${noun}-мошенник — отзывы и что делать`,
      `${brand}: ${noun}-мошенник, отзывы`,
      `${brand}: отзывы и проверка`,
    ], TITLE_MAX);
    const description = fit([
      `${cap(noun)}-мошенник ${brand} (${domain}) в списке Банка России. Отзывы пострадавших, факты о сайте и пошаговая инструкция: что делать, если вы перевели деньги.`,
      `${cap(noun)}-мошенник ${brand} (${domain}) в списке Банка России. Отзывы пострадавших и инструкция: что делать, если вы перевели деньги.`,
      `${brand} (${domain}) в списке Банка России. Отзывы пострадавших и что делать, если вы перевели деньги.`,
    ], DESC_MAX);
    return { title, description };
  }

  if (c.hasReports) {
    const title = fit([
      `${brand}: отзывы пострадавших и проверка ${domain}`,
      `${brand}: отзывы пострадавших и проверка`,
      `${brand}: отзывы и проверка`,
    ], TITLE_MAX);
    const description = fit([
      `${brand} (${domain}): что сообщают пострадавшие, данные о домене и сайте, проверка по реестрам Банка России. Что делать, если вы перевели деньги.`,
      `${brand} (${domain}): что сообщают пострадавшие и проверка по открытым данным. Что делать, если вы перевели деньги.`,
    ], DESC_MAX);
    return { title, description };
  }

  const title = fit([`${brand} — отзывы и проверка ${domain}`, `${brand} — отзывы и проверка`], TITLE_MAX);
  let description = `${cap(noun)} ${brand} (${domain}): проверка по реестрам Банка России, возраст домена и доступность сайта. Как проверить компанию перед тем, как переводить деньги.`;
  if (description.length > DESC_MAX) description = `${brand} (${domain}): проверка по реестрам Банка России, данные о домене и сайте. Как проверить компанию до перевода денег.`;
  return { title, description: description.length >= DESC_MIN ? description : description };
}
