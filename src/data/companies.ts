import type { CategorySlug } from '../config';

// Статус — только то, что подтверждается источником. Слово «мошенник» не используем.
export type Status = 'cbr_warning' | 'no_license' | 'licensed' | 'checking';

export const STATUS_LABEL: Record<Status, string> = {
  cbr_warning: 'В списке Банка России с признаками нелегальной деятельности',
  no_license: 'Лицензия в реестрах Банка России не найдена',
  licensed: 'Лицензия Банка России подтверждена',
  checking: 'Проверка продолжается',
};

export interface Fact {
  label: string;
  value: string;
  source?: { title: string; url: string };
}

export interface Section {
  heading: string;
  body: string; // простой текст, абзацы через пустую строку
}

export interface Company {
  slug: string;
  category: CategorySlug;
  name: string;
  domains: string[];
  status: Status;
  checkedAt: string; // YYYY-MM-DD
  summary: string;
  facts: Fact[];
  sections: Section[];
  demo?: boolean;
  manual?: boolean; // добавлена вручную
  hasReports?: boolean; // есть обращения пострадавших
  logo?: string; // необязательный путь к файлу логотипа в /public, иначе значок генерируется
}

// Демо-записи: вымышленные компании на example-доменах. Показываются, только пока
// конвейер не опубликовал ни одной настоящей страницы. Демо не индексируются.
const demoCompanies: Company[] = [
  {
    slug: 'primer-trade',
    category: 'brokers',
    name: 'Primer Trade (демо)',
    domains: ['primer-trade.example', 'primer-trade2.example'],
    status: 'cbr_warning',
    checkedAt: '2026-12-09',
    summary:
      'Вымышленный брокер для демонстрации шаблона. Компания внесена в список Банка России, лицензии на брокерскую деятельность нет, домен зарегистрирован 4 месяца назад.',
    facts: [
      { label: 'Список Банка России', value: 'Внесена, есть признаки нелегального профучастника', source: { title: 'cbr.ru', url: 'https://cbr.ru/inside/warning-list' } },
      { label: 'Лицензия ЦБ', value: 'Не найдена' },
      { label: 'Домен зарегистрирован', value: 'август 2026 (4 месяца)' },
      { label: 'Зеркала', value: 'primer-trade2.example' },
      { label: 'Заявленный регулятор', value: 'Не указан на сайте' },
    ],
    sections: [
      {
        heading: 'Что известно о компании',
        body: 'Primer Trade предлагает торговлю валютными парами и CFD с кредитным плечом. На сайте нет названия юрлица и адреса.\n\nДомен зарегистрирован в августе 2026 года, у сайта есть как минимум одно зеркало.',
      },
      {
        heading: 'Лицензии и регулирование',
        body: 'В реестрах Банка России лицензия брокера или форекс-дилера не найдена. Компания внесена в список Банка России с выявленными признаками нелегальной деятельности.',
      },
      {
        heading: 'Если вы уже перевели деньги',
        body: 'Сохраните переписку, скриншоты личного кабинета и подтверждения платежей. Если платили картой, обратитесь в банк с заявлением об оспаривании операции (чарджбэк): сроки ограничены и зависят от платёжной системы. Подайте заявление в полицию и обращение в Банк России через интернет-приёмную.\n\nНе платите тем, кто обещает «гарантированно вернуть деньги» за предоплату, — это частая вторая волна обмана.',
      },
    ],
    demo: true,
  },
  {
    slug: 'coinvault-demo',
    category: 'wallets',
    name: 'CoinVault (демо)',
    domains: ['coinvault.example'],
    status: 'checking',
    checkedAt: '2026-12-08',
    summary: 'Вымышленный криптокошелёк для демонстрации шаблона. Данные ещё собираются.',
    facts: [
      { label: 'Домен зарегистрирован', value: 'март 2025' },
      { label: 'Юрлицо', value: 'Не указано на сайте' },
    ],
    sections: [
      { heading: 'Что известно о сервисе', body: 'CoinVault предлагает хранение криптовалюты и «стейкинг» с фиксированной доходностью. Проверка продолжается.' },
    ],
    demo: true,
  },
];

// Настоящие страницы: JSON-файлы, которые создаёт конвейер (scripts/pipeline.mjs).
const generated = Object.values(
  import.meta.glob<Company>('./companies/*.json', { eager: true, import: 'default' }),
);

export const companies: Company[] = generated.length ? generated : demoCompanies;
