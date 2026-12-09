# Каталог проверки финансовых компаний

Статический сайт на [Astro](https://astro.build): брокеры, инвестпроекты, криптобиржи и криптокошельки, проверенные по открытым данным. Заточен под Яндекс: быстрые страницы, микроразметка, Метрика и Вебмастер.

## Запуск

```bash
npm install
cp .env.example .env   # заполнить по мере готовности
npm run dev            # http://localhost:4321
npm run build          # готовый сайт в dist/
```

## Что где

| Путь | Что там |
| --- | --- |
| `src/config.ts` | Название бренда, почта, реквизиты оператора, разделы |
| `src/data/companies.ts` | Модель данных компании и демо-записи (их заменит ИИ-конвейер) |
| `src/pages/[category]/[slug].astro` | Шаблон страницы компании |
| `src/components/LeadForm.astro` | Форма заявки в 2 шага с двумя согласиями |
| `src/components/LeadPopup.astro` | Попап на уходе (не чаще раза в 3 дня) и плавающая кнопка |
| `src/pages/privacy.astro` | Политика обработки ПДн |
| `src/pages/partners.astro` | Список юрфирм-партнёров (заполнить) |

## Яндекс Метрика и Вебмастер

1. Создайте счётчик в [Метрике](https://metrika.yandex.ru/), включите Вебвизор. Номер счётчика — в `PUBLIC_YM_ID`.
2. Добавьте цели типа «JavaScript-событие»: `lead_step2` (перешёл ко второму шагу формы) и `lead_sent` (заявка отправлена).
3. Добавьте сайт в [Вебмастер](https://webmaster.yandex.ru/), выберите подтверждение через мета-тег и положите код в `PUBLIC_YANDEX_VERIFICATION`.
4. В Вебмастере укажите `sitemap-index.xml`, регион и свяжите сайт со счётчиком Метрики.

## Деплой на хостинг (cPanel)

Каждый push в `main` собирает сайт и выкладывает `dist/` по FTPS (`.github/workflows/deploy.yml`).

В GitHub: **Settings → Secrets and variables → Actions**.

| Тип | Имя | Значение |
| --- | --- | --- |
| Secret | `FTP_SERVER` | FTP-сервер из cPanel (раздел FTP Accounts) |
| Secret | `FTP_USERNAME` | логин FTP |
| Secret | `FTP_PASSWORD` | пароль FTP |
| Variable | `FTP_DIR` | папка сайта, по умолчанию `public_html/` |
| Variable | `PUBLIC_YM_ID` | номер счётчика Метрики |
| Variable | `PUBLIC_YANDEX_VERIFICATION` | код из мета-тега Вебмастера |

## Заявки в Telegram

Формы отправляют заявку в `public/api/lead.php`, он пересылает её в Telegram. Токен бота в репозиторий не попадает: создайте через файловый менеджер cPanel файл `lead-config.php` **на уровень выше** `public_html`:

```php
<?php return ['bot_token' => 'токен от BotFather', 'chat_id' => 'ID чата'];
```

## Секреты

Ключи (`OPENAI_API_KEY`, `TELEGRAM_BOT_TOKEN`) хранятся только в `.env` на сервере. Файл `.env` в git не попадает.

## Что дальше

- Неделя 2: приём заявок — API, запись в базу в РФ, уведомление в Telegram (`PUBLIC_LEAD_ENDPOINT`).
- Неделя 3–4: ИИ-конвейер — импорт списка Банка России, сбор фактов, генерация текстов через OpenAI, автопроверки, автопубликация.
