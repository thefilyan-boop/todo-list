<?php
declare(strict_types=1);
ini_set('display_errors', '0');
header('Content-Type: text/plain; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');

// One-time bootstrap. This script runs only fixed CREATE TABLE statements from
// schema.sql; it accepts no SQL or user data and deletes itself after success.
try {
    $configPath = __DIR__ . '/todo-db-config.php';
    if (!is_file($configPath)) throw new RuntimeException('missing config');
    $cfg = require $configPath;
    if (!is_array($cfg)) throw new RuntimeException('invalid config');
    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $cfg['host'], (int)$cfg['port'], $cfg['database']);
    $pdo = new PDO($dsn, (string)$cfg['username'], (string)$cfg['password'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    $schemaPath = __DIR__ . '/schema.sql';
    if (!is_file($schemaPath)) throw new RuntimeException('missing schema');
    $schema = preg_replace('/^\s*--.*$/m', '', file_get_contents($schemaPath));
    foreach (array_filter(array_map('trim', explode(';', (string)$schema))) as $statement) $pdo->exec($statement);
    @unlink($schemaPath);
    $removed = @unlink(__FILE__);
    if ($removed || !is_file(__FILE__)) echo "База готова. Установочный файл удалён; теперь открой главную страницу.";
    else echo "Таблицы созданы. Удали install.php в файловом менеджере и открой главную страницу.";
} catch (Throwable $e) {
    http_response_code(503);
    error_log('ToDo schema installation failed (' . get_class($e) . ')');
    echo "База не настроена. Проверь файл конфигурации и доступность MySQL в панели хостинга. После исправления открой эту страницу ещё раз.";
}
