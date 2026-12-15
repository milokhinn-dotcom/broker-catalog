// Всё, что зависит от бренда и аккаунтов, — в одном месте.
// Название рабочее: поменяйте, когда определитесь с брендом и доменом.
export const SITE = {
  name: 'RU Брокер',
  // Логотип: значок с буквами + слово рядом.
  logo: { mark: 'RU', text: 'Брокер' },
  tagline: 'Проверка финансовых компаний по открытым данным',
  description:
    'Проверяем брокеров, инвестпроекты и криптосервисы по реестрам Банка России, WHOIS и данным сайтов. Если вы уже вложили деньги — подскажем, что делать.',
  email: 'support@rubroker.info',
  telegram: '', // ссылка на бота или канал, например https://t.me/your_bot
  // Передача заявок юрфирмам-партнёрам. Пока false: сайт информационный,
  // в форме одно согласие, страница партнёров скрыта. Перед включением
  // обновите политику ПДн (раздел о передаче данных).
  leadSales: false,
  // Реквизиты появятся после регистрации ИП / самозанятости.
  operator: {
    name: '',
    inn: '',
    ogrn: '',
  },
};

// Идентификаторы Яндекса берутся из переменных окружения при сборке.
export const YANDEX = {
  metrikaId: import.meta.env.PUBLIC_YM_ID || '114979366',
  webmasterVerification: import.meta.env.PUBLIC_YANDEX_VERIFICATION || '',
};

// Подтверждение прав в Google Search Console.
export const GOOGLE = {
  siteVerification: import.meta.env.PUBLIC_GOOGLE_VERIFICATION || '4BKN2LpsqrlNzRrfojQtY9AqxwC0MjdTUhUJQM7PiGA',
};

export const CATEGORIES = [
  { slug: 'brokers', title: 'Брокеры', single: 'брокер', intro: 'Форекс- и CFD-брокеры, торговые платформы.' },
  { slug: 'investments', title: 'Инвестпроекты', single: 'инвестпроект', intro: 'Проекты, обещающие доход от вложений.' },
  { slug: 'exchanges', title: 'Криптобиржи', single: 'криптобиржа', intro: 'Площадки для обмена и торговли криптовалютой.' },
  { slug: 'wallets', title: 'Криптокошельки', single: 'криптокошелёк', intro: 'Сервисы хранения криптовалюты.' },
] as const;

export type CategorySlug = (typeof CATEGORIES)[number]['slug'];
