// Всё, что зависит от бренда и аккаунтов, — в одном месте.
// Название рабочее: поменяйте, когда определитесь с брендом и доменом.
export const SITE = {
  name: 'ФинРадар',
  tagline: 'Проверка финансовых компаний по открытым данным',
  description:
    'Проверяем брокеров, инвестпроекты и криптосервисы по реестрам Банка России, WHOIS и данным сайтов. Если вы уже вложили деньги — подскажем, что делать.',
  email: 'info@example.com', // заменить на реальный адрес
  telegram: '', // ссылка на бота или канал, например https://t.me/your_bot
  // Реквизиты появятся после регистрации ИП / самозанятости.
  operator: {
    name: '',
    inn: '',
    ogrn: '',
  },
};

// Идентификаторы Яндекса берутся из переменных окружения при сборке.
export const YANDEX = {
  metrikaId: import.meta.env.PUBLIC_YM_ID || '',
  webmasterVerification: import.meta.env.PUBLIC_YANDEX_VERIFICATION || '',
};

export const CATEGORIES = [
  { slug: 'brokers', title: 'Брокеры', single: 'брокер', intro: 'Форекс- и CFD-брокеры, торговые платформы.' },
  { slug: 'investments', title: 'Инвестпроекты', single: 'инвестпроект', intro: 'Проекты, обещающие доход от вложений.' },
  { slug: 'exchanges', title: 'Криптобиржи', single: 'криптобиржа', intro: 'Площадки для обмена и торговли криптовалютой.' },
  { slug: 'wallets', title: 'Криптокошельки', single: 'криптокошелёк', intro: 'Сервисы хранения криптовалюты.' },
] as const;

export type CategorySlug = (typeof CATEGORIES)[number]['slug'];
