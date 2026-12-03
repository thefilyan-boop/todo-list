<?php
declare(strict_types=1);

ini_set('display_errors', '0');
ini_set('session.use_strict_mode', '1');
ini_set('session.use_only_cookies', '1');
ini_set('session.cookie_httponly', '1');
header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('Cross-Origin-Resource-Policy: same-origin');

$isHttps = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off')
    || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
session_set_cookie_params([
    'lifetime' => 0,
    'path' => '/',
    'secure' => $isHttps,
    'httponly' => true,
    'samesite' => 'Lax',
]);
session_start();

function respond(int $status, array $data): never
{
    http_response_code($status);
    echo json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function fail(int $status, string $message): never
{
    respond($status, ['error' => $message]);
}

function body(): array
{
    $length = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($length > 12000) fail(413, 'Слишком большой запрос.');
    $raw = file_get_contents('php://input');
    $value = json_decode($raw ?: '[]', true);
    if (!is_array($value)) fail(400, 'Некорректный запрос.');
    return $value;
}

function config(): array
{
    static $config = null;
    if ($config !== null) return $config;
    $path = __DIR__ . '/todo-db-config.php';
    if (!is_file($path)) fail(503, 'Сервер ещё не настроен: отсутствует конфигурация базы данных.');
    $loaded = require $path;
    if (!is_array($loaded) || !preg_match('/^[a-zA-Z0-9_-]{32,}$/', (string)($loaded['rate_key'] ?? ''))) {
        fail(503, 'Сервер ещё не настроен.');
    }
    $config = $loaded;
    return $config;
}

function db(): PDO
{
    static $pdo = null;
    if ($pdo instanceof PDO) return $pdo;
    $cfg = config();
    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $cfg['host'], (int)$cfg['port'], $cfg['database']);
    $pdo = new PDO($dsn, (string)$cfg['username'], (string)$cfg['password'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);
    return $pdo;
}

function requestBody(): array
{
    static $parsed = null;
    if ($parsed === null) $parsed = body();
    return $parsed;
}

function requireMethod(string $method): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== $method) fail(405, 'Метод не поддерживается.');
}

function requireCsrf(): void
{
    $token = (string)($_SERVER['HTTP_X_CSRF_TOKEN'] ?? '');
    if (!isset($_SESSION['csrf']) || $token === '' || !hash_equals((string)$_SESSION['csrf'], $token)) {
        fail(403, 'Сессия устарела. Обнови страницу и повтори запрос.');
    }
    $origin = (string)($_SERVER['HTTP_ORIGIN'] ?? '');
    if ($origin !== '') {
        $originHost = strtolower((string)parse_url($origin, PHP_URL_HOST));
        $requestHost = strtolower((string)($_SERVER['HTTP_HOST'] ?? ''));
        if ($originHost === '' || $requestHost === '' || !hash_equals($requestHost, $originHost)) {
            fail(403, 'Запрос отклонён.');
        }
    }
}

function requireUser(): int
{
    $id = (int)($_SESSION['user_id'] ?? 0);
    if ($id < 1) fail(401, 'Сначала войди в аккаунт.');
    return $id;
}

function cleanText(mixed $value, int $max, string $message): string
{
    if (!is_string($value)) fail(422, $message);
    $value = trim($value);
    preg_match_all('/./us', $value, $matches);
    if ($value === '' || count($matches[0]) > $max) fail(422, $message);
    return $value;
}

function groupId(array $input): int
{
    $id = filter_var($input['group_id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    if (!$id) fail(422, 'Выбери рабочую группу.');
    return (int)$id;
}

function requireMember(PDO $pdo, int $groupId, int $userId): string
{
    $stmt = $pdo->prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?');
    $stmt->execute([$groupId, $userId]);
    $role = $stmt->fetchColumn();
    if ($role === false) fail(404, 'Группа не найдена.');
    return (string)$role;
}

function userView(array $user): array
{
    return ['id' => (int)$user['id'], 'nickname' => (string)$user['nickname'], 'email' => (string)$user['email']];
}

function passwordAlgorithm(): string|int
{
    return defined('PASSWORD_ARGON2ID') ? PASSWORD_ARGON2ID : PASSWORD_DEFAULT;
}

function rateLimit(PDO $pdo, string $email, array $cfg, bool $record = true): void
{
    $key = (string)$cfg['rate_key'];
    $emailHash = hash_hmac('sha256', strtolower($email), $key);
    $ip = (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown');
    $ipHash = hash_hmac('sha256', $ip, $key);
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM auth_attempts WHERE email_hash = ? AND attempted_at > (NOW() - INTERVAL 15 MINUTE)');
    $stmt->execute([$emailHash]);
    $byEmail = (int)$stmt->fetchColumn();
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM auth_attempts WHERE ip_hash = ? AND attempted_at > (NOW() - INTERVAL 15 MINUTE)');
    $stmt->execute([$ipHash]);
    $byIp = (int)$stmt->fetchColumn();
    if ($byEmail >= 8 || $byIp >= 20) fail(429, 'Слишком много попыток. Подожди 15 минут и попробуй снова.');
    if ($record) {
        $pdo->exec('DELETE FROM auth_attempts WHERE attempted_at < (NOW() - INTERVAL 1 DAY)');
        $stmt = $pdo->prepare('INSERT INTO auth_attempts (email_hash, ip_hash) VALUES (?, ?)');
        $stmt->execute([$emailHash, $ipHash]);
    }
}

try {
    $action = (string)($_GET['action'] ?? '');
    if ($action === 'bootstrap') {
        requireMethod('GET');
        if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
        $user = null;
        if (!empty($_SESSION['user_id'])) {
            $stmt = db()->prepare('SELECT id,nickname,email FROM users WHERE id = ?');
            $stmt->execute([(int)$_SESSION['user_id']]);
            $record = $stmt->fetch();
            if ($record) $user = userView($record);
            else unset($_SESSION['user_id']);
        }
        respond(200, ['user' => $user, 'csrf' => $_SESSION['csrf']]);
    }

    if ($action === 'register') {
        requireMethod('POST'); requireCsrf();
        $input = requestBody();
        $nickname = cleanText($input['nickname'] ?? null, 24, 'Ник должен содержать от 3 до 24 букв или цифр.');
        if (!preg_match('/^[\p{L}\p{N}_-]{3,24}$/u', $nickname)) fail(422, 'Ник должен содержать от 3 до 24 букв, цифр, дефисов или подчёркиваний.');
        $email = strtolower(trim((string)($input['email'] ?? '')));
        if (strlen($email) > 190 || !filter_var($email, FILTER_VALIDATE_EMAIL)) fail(422, 'Проверь адрес почты.');
        $password = $input['password'] ?? null;
        if (!is_string($password) || strlen($password) < 10 || strlen($password) > 72) fail(422, 'Пароль должен содержать от 10 до 72 байт.');
        $pdo = db(); $cfg = config(); rateLimit($pdo, $email, $cfg);
        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare('INSERT INTO users (nickname,email,password_hash) VALUES (?,?,?)');
            $stmt->execute([$nickname, $email, password_hash($password, passwordAlgorithm())]);
            $userId = (int)$pdo->lastInsertId();
            $stmt = $pdo->prepare('INSERT INTO task_groups (name,owner_id) VALUES (?,?)');
            $stmt->execute(['Мои задачи', $userId]);
            $groupId = (int)$pdo->lastInsertId();
            $stmt = $pdo->prepare("INSERT INTO group_members (group_id,user_id,role) VALUES (?,?,'owner')");
            $stmt->execute([$groupId, $userId]);
            $pdo->commit();
        } catch (Throwable $e) { $pdo->rollBack(); throw $e; }
        session_regenerate_id(true); $_SESSION['user_id'] = $userId; $_SESSION['csrf'] = bin2hex(random_bytes(32));
        respond(201, ['user' => ['id' => $userId, 'nickname' => $nickname, 'email' => $email], 'csrf' => $_SESSION['csrf']]);
    }

    if ($action === 'login') {
        requireMethod('POST'); requireCsrf();
        $input = requestBody();
        $email = strtolower(trim((string)($input['email'] ?? '')));
        $password = $input['password'] ?? null;
        if (strlen($email) > 190 || !filter_var($email, FILTER_VALIDATE_EMAIL) || !is_string($password) || strlen($password) > 72) {
            fail(401, 'Не удалось войти. Проверь почту и пароль.');
        }
        $pdo = db(); rateLimit($pdo, $email, config(), false);
        $stmt = $pdo->prepare('SELECT id,nickname,email,password_hash FROM users WHERE email = ? LIMIT 1');
        $stmt->execute([$email]); $record = $stmt->fetch();
        if (!$record || !password_verify($password, (string)$record['password_hash'])) {
            rateLimit($pdo, $email, config(), true);
            fail(401, 'Не удалось войти. Проверь почту и пароль.');
        }
        if (password_needs_rehash((string)$record['password_hash'], passwordAlgorithm())) {
            $update = $pdo->prepare('UPDATE users SET password_hash = ? WHERE id = ?');
            $update->execute([password_hash($password, passwordAlgorithm()), (int)$record['id']]);
        }
        session_regenerate_id(true); $_SESSION['user_id'] = (int)$record['id']; $_SESSION['csrf'] = bin2hex(random_bytes(32));
        respond(200, ['user' => userView($record), 'csrf' => $_SESSION['csrf']]);
    }

    if ($action === 'logout') {
        requireMethod('POST'); requireCsrf();
        $_SESSION = [];
        if (ini_get('session.use_cookies')) {
            $params = session_get_cookie_params();
            setcookie(session_name(), '', ['expires' => time() - 42000, 'path' => $params['path'], 'secure' => $params['secure'], 'httponly' => true, 'samesite' => 'Lax']);
        }
        session_destroy(); respond(200, ['ok' => true]);
    }

    $userId = requireUser();
    if ($action === 'groups') {
        requireMethod('GET');
        $stmt = db()->prepare('SELECT g.id,g.name,m.role,(SELECT COUNT(*) FROM group_members x WHERE x.group_id=g.id) member_count FROM task_groups g JOIN group_members m ON m.group_id=g.id WHERE m.user_id=? ORDER BY g.created_at,g.id');
        $stmt->execute([$userId]); respond(200, ['groups' => array_map(static fn($r) => ['id'=>(int)$r['id'],'name'=>$r['name'],'role'=>$r['role'],'member_count'=>(int)$r['member_count']], $stmt->fetchAll())]);
    }

    if ($action === 'group.create') {
        requireMethod('POST'); requireCsrf(); $input = requestBody();
        $name = cleanText($input['name'] ?? null, 60, 'Название группы должно содержать от 1 до 60 символов.');
        $pdo = db(); $pdo->beginTransaction();
        $stmt = $pdo->prepare('INSERT INTO task_groups (name,owner_id) VALUES (?,?)'); $stmt->execute([$name,$userId]);
        $id = (int)$pdo->lastInsertId();
        $stmt = $pdo->prepare("INSERT INTO group_members (group_id,user_id,role) VALUES (?,?,'owner')"); $stmt->execute([$id,$userId]); $pdo->commit();
        respond(201, ['group' => ['id'=>$id,'name'=>$name,'role'=>'owner','member_count'=>1]]);
    }

    if ($action === 'group.members') {
        requireMethod('GET'); $gid = groupId($_GET); $pdo = db(); requireMember($pdo,$gid,$userId);
        $stmt = $pdo->prepare('SELECT u.id,u.nickname,m.role FROM group_members m JOIN users u ON u.id=m.user_id WHERE m.group_id=? ORDER BY m.role DESC,u.nickname');
        $stmt->execute([$gid]); respond(200, ['members'=>array_map(static fn($r)=>['id'=>(int)$r['id'],'nickname'=>$r['nickname'],'role'=>$r['role']],$stmt->fetchAll())]);
    }

    if ($action === 'invite.create') {
        requireMethod('POST'); requireCsrf(); $input = requestBody(); $gid = groupId($input); $pdo = db();
        if (requireMember($pdo,$gid,$userId) !== 'owner') fail(403,'Создать приглашение может владелец группы.');
        $pdo->beginTransaction();
        $lock=$pdo->prepare('SELECT id FROM task_groups WHERE id=? FOR UPDATE'); $lock->execute([$gid]);
        $stmt = $pdo->prepare('SELECT COUNT(*) FROM group_members WHERE group_id=?'); $stmt->execute([$gid]);
        if ((int)$stmt->fetchColumn() >= 8) { $pdo->rollBack(); fail(409,'В группе уже максимальное число участников (8).'); }
        $stmt=$pdo->prepare('UPDATE group_invites SET revoked_at=NOW() WHERE group_id=? AND revoked_at IS NULL'); $stmt->execute([$gid]);
        $token = bin2hex(random_bytes(32)); $hash = hash('sha256',$token);
        $stmt = $pdo->prepare('INSERT INTO group_invites (group_id,token_hash,created_by,expires_at,max_uses) VALUES (?,?,?,DATE_ADD(NOW(),INTERVAL 7 DAY),7)');
        $stmt->execute([$gid,$hash,$userId]);
        $pdo->commit();
        respond(201,['invite_url'=>((!empty($_SERVER['HTTPS'])?'https':'http').'://'.($_SERVER['HTTP_HOST']??'').'/#invite='.$token),'expires_in_days'=>7,'max_uses'=>7]);
    }

    if ($action === 'invite.accept') {
        requireMethod('POST'); requireCsrf(); $input = requestBody();
        $token = (string)($input['token'] ?? '');
        if (!preg_match('/^[a-f0-9]{64}$/',$token)) fail(422,'Ссылка-приглашение неверная или устарела.');
        $pdo = db(); $pdo->beginTransaction();
        $stmt = $pdo->prepare('SELECT id,group_id,max_uses,used_count,revoked_at,(expires_at > NOW()) valid FROM group_invites WHERE token_hash=? FOR UPDATE');
        $stmt->execute([hash('sha256',$token)]); $invite=$stmt->fetch();
        if (!$invite || !$invite['valid'] || $invite['revoked_at'] !== null || (int)$invite['used_count'] >= (int)$invite['max_uses']) { $pdo->rollBack(); fail(410,'Ссылка-приглашение недействительна или закончился срок её действия.'); }
        $gid=(int)$invite['group_id'];
        $lock=$pdo->prepare('SELECT id FROM task_groups WHERE id=? FOR UPDATE'); $lock->execute([$gid]);
        if (!$lock->fetch()) { $pdo->rollBack(); fail(404,'Группа не найдена.'); }
        $stmt=$pdo->prepare('SELECT 1 FROM group_members WHERE group_id=? AND user_id=?'); $stmt->execute([$gid,$userId]); $already=(bool)$stmt->fetchColumn();
        $stmt=$pdo->prepare('SELECT COUNT(*) FROM group_members WHERE group_id=?'); $stmt->execute([$gid]);
        if (!$already && (int)$stmt->fetchColumn() >= 8) { $pdo->rollBack(); fail(409,'В группе уже максимальное число участников (8).'); }
        if (!$already) {
            $stmt=$pdo->prepare("INSERT INTO group_members (group_id,user_id,role) VALUES (?,?,'member')"); $stmt->execute([$gid,$userId]);
            $stmt=$pdo->prepare('UPDATE group_invites SET used_count=used_count+1 WHERE id=?'); $stmt->execute([(int)$invite['id']]);
        }
        $stmt=$pdo->prepare('SELECT id,name FROM task_groups WHERE id=?'); $stmt->execute([$gid]); $group=$stmt->fetch();
        $pdo->commit();
        if (!$group) fail(404,'Группа не найдена.');
        respond(200,['group'=>['id'=>(int)$group['id'],'name'=>$group['name']]]);
    }

    if ($action === 'tasks') {
        requireMethod('GET'); $gid=groupId($_GET); $pdo=db(); requireMember($pdo,$gid,$userId);
        $stmt=$pdo->prepare('SELECT t.id,t.title text,t.status,t.deadline,t.priority,t.created_by,t.assignee_id,u.nickname assignee,(SELECT COUNT(*) FROM task_comments c WHERE c.task_id=t.id) comments_count,(SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id=t.id) subtasks_total,(SELECT COUNT(*) FROM task_subtasks s WHERE s.task_id=t.id AND s.is_done=1) subtasks_done FROM tasks t LEFT JOIN users u ON u.id=t.assignee_id WHERE t.group_id=? ORDER BY t.created_at DESC,t.id DESC');
        $stmt->execute([$gid]);
        $tasks=array_map(static fn($r)=>['id'=>(string)$r['id'],'text'=>$r['text'],'status'=>$r['status'],'deadline'=>$r['deadline']??'','priority'=>$r['priority'],'createdBy'=>(int)$r['created_by'],'assigneeId'=>$r['assignee_id']===null?null:(int)$r['assignee_id'],'assignee'=>$r['assignee'],'commentsCount'=>(int)$r['comments_count'],'subtasksTotal'=>(int)$r['subtasks_total'],'subtasksDone'=>(int)$r['subtasks_done']],$stmt->fetchAll());
        respond(200,['tasks'=>$tasks]);
    }

    if ($action === 'task.details') {
        requireMethod('GET'); $gid=groupId($_GET); $taskId=filter_var($_GET['task_id']??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$taskId) fail(422,'Задача не найдена.'); $pdo=db(); requireMember($pdo,$gid,$userId);
        $stmt=$pdo->prepare('SELECT id FROM tasks WHERE id=? AND group_id=?'); $stmt->execute([(int)$taskId,$gid]); if (!$stmt->fetch()) fail(404,'Задача не найдена.');
        $stmt=$pdo->prepare('SELECT c.id,c.body text,c.created_at,u.id user_id,u.nickname FROM task_comments c JOIN users u ON u.id=c.user_id WHERE c.task_id=? ORDER BY c.created_at ASC,c.id ASC LIMIT 500');
        $stmt->execute([(int)$taskId]); $comments=array_map(static fn($r)=>['id'=>(string)$r['id'],'text'=>$r['text'],'createdAt'=>$r['created_at'],'userId'=>(int)$r['user_id'],'nickname'=>$r['nickname']],$stmt->fetchAll());
        $stmt=$pdo->prepare('SELECT id,title text,is_done,created_by FROM task_subtasks WHERE task_id=? ORDER BY created_at ASC,id ASC');
        $stmt->execute([(int)$taskId]); $subtasks=array_map(static fn($r)=>['id'=>(string)$r['id'],'text'=>$r['text'],'done'=>(bool)$r['is_done'],'createdBy'=>(int)$r['created_by']],$stmt->fetchAll());
        respond(200,['comments'=>$comments,'subtasks'=>$subtasks]);
    }

    if ($action === 'comment.create') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $taskId=filter_var($input['task_id']??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$taskId) fail(422,'Задача не найдена.'); $text=cleanText($input['text']??null,2000,'Комментарий должен содержать от 1 до 2000 символов.');
        $pdo=db(); requireMember($pdo,$gid,$userId); $stmt=$pdo->prepare('SELECT id FROM tasks WHERE id=? AND group_id=?'); $stmt->execute([(int)$taskId,$gid]); if (!$stmt->fetch()) fail(404,'Задача не найдена.');
        $stmt=$pdo->prepare('SELECT COUNT(*) FROM task_comments WHERE task_id=?'); $stmt->execute([(int)$taskId]); if ((int)$stmt->fetchColumn()>=500) fail(409,'В обсуждении достигнут лимит в 500 комментариев.');
        $stmt=$pdo->prepare('INSERT INTO task_comments (task_id,user_id,body) VALUES (?,?,?)'); $stmt->execute([(int)$taskId,$userId,$text]); respond(201,['id'=>(string)$pdo->lastInsertId()]);
    }

    if ($action === 'subtask.create') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $taskId=filter_var($input['task_id']??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$taskId) fail(422,'Задача не найдена.'); $text=cleanText($input['text']??null,160,'Подзадача должна содержать от 1 до 160 символов.');
        $pdo=db(); requireMember($pdo,$gid,$userId); $stmt=$pdo->prepare('SELECT id FROM tasks WHERE id=? AND group_id=?'); $stmt->execute([(int)$taskId,$gid]); if (!$stmt->fetch()) fail(404,'Задача не найдена.');
        $stmt=$pdo->prepare('SELECT COUNT(*) FROM task_subtasks WHERE task_id=?'); $stmt->execute([(int)$taskId]); if ((int)$stmt->fetchColumn()>=100) fail(409,'У одной задачи может быть не больше 100 подзадач.');
        $stmt=$pdo->prepare('INSERT INTO task_subtasks (task_id,created_by,title) VALUES (?,?,?)'); $stmt->execute([(int)$taskId,$userId,$text]); respond(201,['id'=>(string)$pdo->lastInsertId()]);
    }

    if ($action === 'subtask.update') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $subtaskId=filter_var($input['subtask_id']??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$subtaskId || !is_bool($input['done']??null)) fail(422,'Некорректное состояние подзадачи.'); $pdo=db(); requireMember($pdo,$gid,$userId);
        $stmt=$pdo->prepare('UPDATE task_subtasks s JOIN tasks t ON t.id=s.task_id SET s.is_done=? WHERE s.id=? AND t.group_id=?'); $stmt->execute([$input['done']?1:0,(int)$subtaskId,$gid]); if (!$stmt->rowCount()) { $check=$pdo->prepare('SELECT s.id FROM task_subtasks s JOIN tasks t ON t.id=s.task_id WHERE s.id=? AND t.group_id=?'); $check->execute([(int)$subtaskId,$gid]); if (!$check->fetch()) fail(404,'Подзадача не найдена.'); }
        respond(200,['ok'=>true]);
    }

    if ($action === 'subtask.delete') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $subtaskId=filter_var($input['subtask_id']??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$subtaskId) fail(422,'Подзадача не найдена.'); $pdo=db(); requireMember($pdo,$gid,$userId);
        $stmt=$pdo->prepare('DELETE s FROM task_subtasks s JOIN tasks t ON t.id=s.task_id WHERE s.id=? AND t.group_id=?'); $stmt->execute([(int)$subtaskId,$gid]); if (!$stmt->rowCount()) fail(404,'Подзадача не найдена.'); respond(200,['ok'=>true]);
    }

    if ($action === 'task.create') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $pdo=db(); requireMember($pdo,$gid,$userId);
        $title=cleanText($input['text']??null,160,'Название задачи должно содержать от 1 до 160 символов.');
        $priority=$input['priority']??'low';
        if (!in_array($priority,['low','medium','high'],true)) fail(422,'Некорректный приоритет.');
        $assignee=filter_var($input['assignee_id']??$userId,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$assignee) fail(422,'Выбери участника группы.');
        requireMember($pdo,$gid,(int)$assignee);
        $stmt=$pdo->prepare("INSERT INTO tasks (group_id,created_by,assignee_id,title,status,priority) VALUES (?,?,?,?,'inbox',?)");
        $stmt->execute([$gid,$userId,(int)$assignee,$title,$priority]); respond(201,['id'=>(string)$pdo->lastInsertId()]);
    }

    if ($action === 'task.update') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $id=filter_var($input['id']??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$id) fail(422,'Задача не найдена.'); $pdo=db(); requireMember($pdo,$gid,$userId);
        $stmt=$pdo->prepare('SELECT id FROM tasks WHERE id=? AND group_id=?'); $stmt->execute([(int)$id,$gid]); if (!$stmt->fetch()) fail(404,'Задача не найдена.');
        $columns=['text'=>'title','status'=>'status','priority'=>'priority','deadline'=>'deadline','assignee_id'=>'assignee_id']; $sets=[]; $values=[];
        foreach ($columns as $key=>$column) {
            if (!array_key_exists($key,$input)) continue;
            $value=$input[$key];
            if ($key==='text') $value=cleanText($value,160,'Название задачи должно содержать от 1 до 160 символов.');
            elseif ($key==='status'&&!in_array($value,['inbox','active','done'],true)) fail(422,'Некорректный статус.');
            elseif ($key==='priority'&&!in_array($value,['low','medium','high'],true)) fail(422,'Некорректный приоритет.');
            elseif ($key==='deadline') {
                if ($value==='') $value=null;
                elseif (!is_string($value) || !preg_match('/^\d{4}-\d{2}-\d{2}$/',$value) || !DateTime::createFromFormat('!Y-m-d',$value) || DateTime::createFromFormat('!Y-m-d',$value)->format('Y-m-d')!==$value) fail(422,'Некорректный дедлайн.');
            } elseif ($key==='assignee_id') {
                if ($value===null||$value==='') $value=null;
                else { $value=filter_var($value,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]); if (!$value) fail(422,'Выбери участника группы.'); requireMember($pdo,$gid,(int)$value); }
            }
            $sets[]="`$column`=?"; $values[]=$value;
        }
        if (!$sets) fail(422,'Нет изменений.'); $values[]=(int)$id; $values[]=$gid;
        $stmt=$pdo->prepare('UPDATE tasks SET '.implode(',',$sets).' WHERE id=? AND group_id=?'); $stmt->execute($values); respond(200,['ok'=>true]);
    }

    if ($action === 'task.delete') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $id=filter_var($input['id']??null,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]);
        if (!$id) fail(422,'Задача не найдена.'); $pdo=db(); requireMember($pdo,$gid,$userId);
        $stmt=$pdo->prepare('DELETE FROM tasks WHERE id=? AND group_id=?'); $stmt->execute([(int)$id,$gid]); if (!$stmt->rowCount()) fail(404,'Задача не найдена.'); respond(200,['ok'=>true]);
    }

    if ($action === 'task.restore') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $task=$input['task']??null;
        if (!is_array($task)) fail(422,'Не удалось восстановить задачу.'); $pdo=db(); requireMember($pdo,$gid,$userId);
        $title=cleanText($task['text']??null,160,'Некорректное название задачи.');
        $status=in_array($task['status']??null,['inbox','active','done'],true)?$task['status']:'inbox';
        $priority=in_array($task['priority']??null,['low','medium','high'],true)?$task['priority']:'low';
        $deadline=$task['deadline']??'';
        if ($deadline!=='' && (!is_string($deadline)||!preg_match('/^\d{4}-\d{2}-\d{2}$/',$deadline)||!DateTime::createFromFormat('!Y-m-d',$deadline)||DateTime::createFromFormat('!Y-m-d',$deadline)->format('Y-m-d')!==$deadline)) fail(422,'Некорректный дедлайн.');
        $assignee=$task['assigneeId']??$userId;
        if ($assignee!==null && $assignee!=='') { $assignee=filter_var($assignee,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]); if (!$assignee) $assignee=null; else requireMember($pdo,$gid,(int)$assignee); }
        $stmt=$pdo->prepare('INSERT INTO tasks (group_id,created_by,assignee_id,title,status,deadline,priority) VALUES (?,?,?,?,?,?,?)');
        $stmt->execute([$gid,$userId,$assignee?:null,$title,$status,$deadline?:null,$priority]); respond(201,['ok'=>true]);
    }

    if ($action === 'tasks.replace') {
        requireMethod('POST'); requireCsrf(); $input=requestBody(); $gid=groupId($input); $items=$input['tasks']??null;
        if (!is_array($items)||count($items)>500) fail(422,'Резервная копия содержит слишком много задач.'); $pdo=db(); requireMember($pdo,$gid,$userId);
        $normalized=[];
        foreach ($items as $task) {
            if (!is_array($task)) fail(422,'В резервной копии есть некорректная задача.');
            $title=cleanText($task['text']??null,160,'В резервной копии есть некорректное название задачи.');
            $status=in_array($task['status']??null,['inbox','active','done'],true)?$task['status']:'inbox';
            $priority=in_array($task['priority']??null,['low','medium','high'],true)?$task['priority']:'low';
            $deadline=$task['deadline']??'';
            if ($deadline!=='' && (!is_string($deadline)||!preg_match('/^\d{4}-\d{2}-\d{2}$/',$deadline)||!DateTime::createFromFormat('!Y-m-d',$deadline)||DateTime::createFromFormat('!Y-m-d',$deadline)->format('Y-m-d')!==$deadline)) fail(422,'В резервной копии есть некорректный дедлайн.');
            $assignee=$task['assigneeId']??$userId;
            if ($assignee!==null && $assignee!=='') { $assignee=filter_var($assignee,FILTER_VALIDATE_INT,['options'=>['min_range'=>1]]); if (!$assignee) $assignee=null; else requireMember($pdo,$gid,(int)$assignee); }
            $normalized[]=[$gid,$userId,$assignee?:null,$title,$status,$deadline?:null,$priority];
        }
        $pdo->beginTransaction();
        try {
            $stmt=$pdo->prepare('DELETE FROM tasks WHERE group_id=?'); $stmt->execute([$gid]);
            $stmt=$pdo->prepare('INSERT INTO tasks (group_id,created_by,assignee_id,title,status,deadline,priority) VALUES (?,?,?,?,?,?,?)');
            foreach ($normalized as $row) $stmt->execute($row);
            $pdo->commit();
        } catch (Throwable $e) { $pdo->rollBack(); throw $e; }
        respond(200,['ok'=>true,'count'=>count($normalized)]);
    }

    fail(404,'Команда не найдена.');
} catch (PDOException $e) {
    error_log('ToDo API database failure (' . (string)$e->getCode() . ')');
    if ($e->getCode() === '23000') {
        $driverCode = (int)($e->errorInfo[1] ?? 0);
        if ($driverCode === 1062) fail(409, 'Такой ник или почта уже зарегистрированы.');
        if ($driverCode === 1048) fail(422, 'Не заполнено обязательное поле.');
        if ($driverCode === 1452) fail(409, 'Связанная запись не найдена.');
        error_log('ToDo API integrity constraint (' . $driverCode . ')');
        fail(409, 'Не удалось сохранить данные из-за конфликта связей. Обнови страницу и попробуй снова.');
    }
    fail(503, 'Не удалось подключиться к базе данных. Проверь настройки хостинга.');
} catch (Throwable $e) {
    error_log('ToDo API internal failure (' . get_class($e) . ')');
    fail(500, 'Внутренняя ошибка сервера.');
}
