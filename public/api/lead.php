<?php
// Приём заявок из форм сайта и отправка в Telegram.
// Токен бота и ID чата НЕ хранятся в коде: они лежат в файле lead-config.php
// на уровень выше public_html (создаётся вручную через файловый менеджер cPanel):
//
//   <?php return ['bot_token' => '123:ABC...', 'chat_id' => '-100123...'];

header('Content-Type: application/json; charset=utf-8');
header('X-Robots-Tag: noindex');

function respond(int $code, array $body): void {
    http_response_code($code);
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
    exit;
}

if ($_SERVER['REQUEST_METHOD'] !== 'POST') respond(405, ['ok' => false]);

// Только с нашего домена.
$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
$host = $_SERVER['HTTP_HOST'] ?? '';
if ($origin && parse_url($origin, PHP_URL_HOST) !== $host) respond(403, ['ok' => false]);

$configPath = dirname($_SERVER['DOCUMENT_ROOT']) . '/lead-config.php';
if (!is_file($configPath)) respond(500, ['ok' => false, 'error' => 'not configured']);
$config = require $configPath;

$raw = file_get_contents('php://input', false, null, 0, 20000);
$data = json_decode($raw ?: '', true);
if (!is_array($data)) respond(400, ['ok' => false]);

// Honeypot: боты заполняют скрытое поле.
if (!empty($data['website'])) respond(200, ['ok' => true]);

// Простое ограничение: не больше 5 заявок с одного IP за 10 минут.
$ip = $_SERVER['REMOTE_ADDR'] ?? '0';
$rateFile = sys_get_temp_dir() . '/lead_rate_' . md5($ip);
$now = time();
$hits = array_filter(
    is_file($rateFile) ? (array) json_decode((string) file_get_contents($rateFile), true) : [],
    fn($t) => $t > $now - 600
);
if (count($hits) >= 5) respond(429, ['ok' => false]);
$hits[] = $now;
file_put_contents($rateFile, json_encode(array_values($hits)));

$clean = fn($v, $max = 300) => mb_substr(trim(strip_tags((string) ($v ?? ''))), 0, $max);
$contact = $clean($data['contact'] ?? '', 100);
if ($contact === '' || empty($data['consent_pd'])) respond(422, ['ok' => false]);

$situations = ['check' => 'Проверка до вложения', 'card' => 'Перевёл с карты', 'crypto' => 'Перевёл криптовалюту', 'bank' => 'Банковский перевод'];
$situation = $situations[$data['situation'] ?? ''] ?? '—';

$lines = [
    '📩 Новая заявка',
    'Имя: ' . ($clean($data['name'] ?? '', 80) ?: '—'),
    'Контакт: ' . $contact,
    'Компания: ' . ($clean($data['company'] ?? '', 200) ?: '—'),
    'Ситуация: ' . $situation,
    'Сумма: ' . ($clean($data['amount'] ?? '', 40) ?: '—'),
    'Страница: ' . $clean($data['page'] ?? '', 200),
    'Откуда: ' . ($clean($data['referrer'] ?? '', 200) ?: 'прямой заход'),
    'UTM: ' . ($clean($data['utm'] ?? '', 300) ?: '—'),
];

$ch = curl_init('https://api.telegram.org/bot' . $config['bot_token'] . '/sendMessage');
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => ['chat_id' => $config['chat_id'], 'text' => implode("\n", $lines), 'disable_web_page_preview' => 'true'],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_TIMEOUT => 10,
]);
$res = curl_exec($ch);
$status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
curl_close($ch);

if ($status !== 200) respond(502, ['ok' => false]);
respond(200, ['ok' => true]);
