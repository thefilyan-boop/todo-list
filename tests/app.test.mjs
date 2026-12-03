import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [api, schema, app, html, config, htaccess, installer] = await Promise.all([
  readFile(new URL('../api.php', import.meta.url), 'utf8'),
  readFile(new URL('../schema.sql', import.meta.url), 'utf8'),
  readFile(new URL('../app.js', import.meta.url), 'utf8'),
  readFile(new URL('../index.html', import.meta.url), 'utf8'),
  readFile(new URL('../todo-db-config.example.php', import.meta.url), 'utf8'),
  readFile(new URL('../.htaccess', import.meta.url), 'utf8'),
  readFile(new URL('../install.php', import.meta.url), 'utf8'),
]);

function actionBlock(name) {
  const start = api.indexOf(`if ($action === '${name}') {`);
  assert.notEqual(start, -1, `Missing API action ${name}`);
  const end = api.indexOf('\n    if ($action ===', start + 1);
  return api.slice(start, end === -1 ? api.length : end);
}

test('registration stores adaptive password hashes and login verifies them', () => {
  assert.match(api, /password_hash\(\$password, passwordAlgorithm\(\)\)/);
  assert.match(api, /password_verify\(\$password, \(string\)\$record\['password_hash'\]\)/);
  assert.match(api, /password_needs_rehash/);
  assert.match(schema, /password_hash VARCHAR\(255\) NOT NULL/);
  assert.doesNotMatch(schema, /password\s+VARCHAR/i);
});

test('database values use native PDO prepared statements', () => {
  assert.match(api, /PDO::ATTR_EMULATE_PREPARES\s*=>\s*false/);
  assert.match(api, /\$pdo->prepare\(/);
  assert.doesNotMatch(api, /\$pdo->query\([^\n]*\$_(GET|POST|REQUEST)/);
});

test('every mutating API route requires CSRF verification', () => {
  for (const name of ['register','login','logout','group.create','invite.create','invite.accept','task.create','task.update','task.delete','task.restore','tasks.replace','comment.create','subtask.create','subtask.update','subtask.delete']) {
    assert.match(actionBlock(name), /requireCsrf\(\)/, `${name} must verify CSRF`);
  }
});

test('group and task operations check membership on the server', () => {
  for (const name of ['group.members','invite.create','tasks','task.details','comment.create','subtask.create','subtask.update','subtask.delete','task.create','task.update','task.delete','task.restore','tasks.replace']) {
    assert.match(actionBlock(name), /requireMember\(/, `${name} must enforce group membership`);
  }
  assert.match(schema, /PRIMARY KEY \(group_id, user_id\)/);
  assert.match(schema, /FOREIGN KEY \(group_id\) REFERENCES task_groups\(id\) ON DELETE CASCADE/);
});

test('task comments and subtasks are stored with cascading task relations', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS task_comments/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS task_subtasks/);
  assert.match(schema, /fk_comments_task FOREIGN KEY \(task_id\) REFERENCES tasks\(id\) ON DELETE CASCADE/);
  assert.match(schema, /fk_subtasks_task FOREIGN KEY \(task_id\) REFERENCES tasks\(id\) ON DELETE CASCADE/);
  assert.match(actionBlock('comment.create'), /cleanText\(.*2000/s);
  assert.match(actionBlock('subtask.create'), /cleanText\(.*160/s);
  assert.match(actionBlock('subtask.create'), />=100/);
  assert.match(app, /task\.details/);
  assert.match(app, /comment\.create/);
  assert.match(app, /subtask\.create/);
  assert.match(app, /subtask\.update/);
  assert.match(app, /subtask\.delete/);
  assert.match(html, /id="task-dialog"/);
  assert.match(html, /id="comment-form"/);
  assert.match(html, /id="subtask-form"/);
});

test('invite tokens are random, hashed at rest, expiring, and usage limited', () => {
  const create = actionBlock('invite.create');
  const accept = actionBlock('invite.accept');
  assert.match(create, /random_bytes\(32\)/);
  assert.match(create, /hash\('sha256',\$token\)/);
  assert.match(create, /INTERVAL 7 DAY/);
  assert.match(accept, /hash\('sha256',\$token\)/);
  assert.match(accept, /used_count/);
  assert.match(accept, />= 8/);
});

test('database configuration is blocked from direct HTTP access', () => {
  assert.match(api, /__DIR__\s*\.\s*'\/todo-db-config\.php'/);
  assert.match(htaccess, /todo-db-config\\\.php/);
  assert.match(installer, /__DIR__\s*\.\s*'\/todo-db-config\.php'/);
  assert.match(config, /SET_THIS_IN_THE_HOSTING_FILE_MANAGER/);
  assert.match(config, /REPLACE_WITH_A_RANDOM_SECRET/);
  assert.match(config, /YOUR_DATABASE_NAME/);
  assert.match(config, /YOUR_DATABASE_USERNAME/);
  assert.doesNotMatch(config, /'password'\s*=>\s*'(?!SET_THIS)/i);
});

test('client uses the authenticated API and renders untrusted values as text', () => {
  assert.match(app, /fetch\(url, options\)/);
  assert.match(app, /X-CSRF-Token/);
  assert.match(app, /\.textContent\s*=/);
  assert.doesNotMatch(app, /innerHTML\s*=/);
  assert.match(app, /localStorage\.getItem\(`todo-list\.group\.\$\{currentUser\.id\}`\)/);
  assert.match(app, /localStorage\.setItem\(`todo-list\.group\.\$\{currentUser\.id\}`/);
  assert.match(html, /name="nickname"/);
  assert.match(html, /name="email"/);
  assert.match(html, /name="password"/);
});

test('shared group stays selected and visible pages refresh tasks and members', () => {
  assert.match(app, /const wanted = preferredId \?\? currentGroupId \?\? savedGroupId\(\) \?\? groups\[0\]\.id/);
  assert.match(app, /setInterval\(\(\) => \{\s*if \(!shouldPauseSync\(\)\) loadGroup\(\{ quiet: true \}\);\s*\}, 2500\)/);
  assert.match(app, /document\.visibilityState !== 'visible'/);
  assert.match(app, /api\('group\.members'/);
  assert.match(app, /requestVersion !== groupLoadVersion \|\| Number\(currentGroupId\) !== requestedGroupId/);
  assert.match(html, /id="group-share-hint"/);
});

test('login attempts are limited and stored as keyed hashes', () => {
  assert.match(api, /hash_hmac\('sha256', strtolower\(\$email\), \$key\)/);
  assert.match(api, /hash_hmac\('sha256', \$ip, \$key\)/);
  assert.match(api, /byEmail >= 8 \|\| \$byIp >= 20/);
});
