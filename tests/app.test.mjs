import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../app.js', import.meta.url), 'utf8');

class Element {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.dataset = {};
    this.style = {};
    this.className = '';
    this.value = '';
    this.textContent = '';
    this.hidden = false;
    this.files = [];
    this.download = '';
    this.classList = {
      add: name => this._classes().add(name),
      remove: name => this._classes().delete(name),
      contains: name => this._classes().has(name),
      toggle: (name, force) => {
        const classes = this._classes();
        const shouldAdd = force ?? !classes.has(name);
        if (shouldAdd) classes.add(name); else classes.delete(name);
        this.className = [...classes].join(' ');
        return shouldAdd;
      }
    };
  }
  _classes() { return new Set(this.className.split(/\s+/).filter(Boolean)); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = [...items]; }
  addEventListener(type, handler) { (this.listeners[type] ??= []).push(handler); }
  dispatch(type, event = {}) {
    event.target ??= this;
    event.preventDefault ??= () => {};
    for (const handler of this.listeners[type] ?? []) handler(event);
  }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  closest(selector) { return selector === '.column' ? this._column ?? null : null; }
  remove() { this.removed = true; }
  click() { this.dispatch('click'); }
  focus() { this.focused = true; }
  reset() { this.value = ''; }
}

function makeHarness(initialStorage = {}) {
  const elements = new Map();
  const storage = new Map(Object.entries(initialStorage));
  const counts = new Map();
  const lists = new Map();
  const columns = ['inbox', 'active', 'done'].map(status => {
    const column = new Element('section');
    column.dataset.status = status;
    const list = new Element('div');
    list.dataset.list = status;
    list._column = column;
    const count = new Element('span');
    count.dataset.count = status;
    const hint = new Element('p');
    column.children.push(list, count, hint);
    lists.set(status, list);
    counts.set(status, count);
    return column;
  });
  const ids = ['add-form','task-input','task-search','priority-filter','deadline-filter','progress-copy','progress-bar','progress-percent','filter-empty','toast','toast-message','undo-delete','import-file','today','board','export-data','import-trigger'];
  ids.forEach(id => elements.set(`#${id}`, new Element(id === 'add-form' ? 'form' : 'div')));
  elements.get('#priority-filter').value = 'all';
  elements.get('#deadline-filter').value = 'all';
  elements.set('.progress-track', new Element('div'));
  elements.get('#add-form').reset = () => { elements.get('#task-input').value = ''; };
  const document = {
    body: new Element('body'),
    querySelector(selector) {
      if (selector.startsWith('[data-list=')) return lists.get(selector.match(/"(.*?)"/)[1]);
      if (selector.startsWith('[data-count=')) return counts.get(selector.match(/"(.*?)"/)[1]);
      return elements.get(selector) ?? null;
    },
    querySelectorAll(selector) { return selector === '.column' ? columns : []; },
    createElement(tag) { return new Element(tag); },
    createTextNode(text) { return { textContent: String(text), nodeType: 3 }; }
  };
  const downloads = [];
  const context = {
    document,
    localStorage: {
      getItem: key => storage.has(key) ? storage.get(key) : null,
      setItem: (key, value) => storage.set(key, String(value))
    },
    crypto: { randomUUID: () => `test-${Math.random().toString(16).slice(2)}` },
    Intl, Date, JSON, Set, Blob,
    URL: {
      createObjectURL(blob) { downloads.push(blob); return 'blob:test'; },
      revokeObjectURL() {}
    },
    setTimeout: () => 1,
    clearTimeout() {},
    window: { confirm: () => true },
    console
  };
  vm.runInNewContext(source, context, { filename: 'app.js' });
  const taskList = status => lists.get(status);
  const card = (status, index = 0) => taskList(status).children[index];
  const taskText = (status, index = 0) => card(status, index)?.children[0]?.children[0]?.textContent;
  const menuPanel = item => item.children[1].children[1];
  return { elements, storage, downloads, taskList, card, taskText, menuPanel, document, columns, context };
}

function addTask(app, text) {
  app.elements.get('#task-input').value = text;
  app.elements.get('#add-form').dispatch('submit');
}

test('creates tasks in inbox and keeps them after a reload', () => {
  const app = makeHarness();
  addTask(app, '  Подготовить презентацию  ');
  assert.equal(app.taskText('inbox'), 'Подготовить презентацию');
  assert.equal(app.card('active'), undefined);
  assert.equal(JSON.parse(app.storage.get('list-dela.tasks.v2')).length, 1);

  const reloaded = makeHarness({ 'list-dela.tasks.v2': app.storage.get('list-dela.tasks.v2') });
  assert.equal(reloaded.taskText('inbox'), 'Подготовить презентацию');
});

test('searches and filters by priority and deadline', () => {
  const app = makeHarness();
  addTask(app, 'Позвонить клиенту');
  addTask(app, 'Отправить смету');
  const first = app.card('inbox', 0);
  const prioritySelect = app.menuPanel(first).children[4].children[0];
  prioritySelect.value = 'high'; prioritySelect.dispatch('change');

  app.elements.get('#priority-filter').value = 'high';
  app.elements.get('#priority-filter').dispatch('change');
  assert.equal(app.taskList('inbox').children.length, 1);
  assert.equal(app.taskText('inbox'), 'Отправить смету');

  app.elements.get('#task-search').value = 'клиенту';
  app.elements.get('#task-search').dispatch('input');
  assert.equal(app.elements.get('#filter-empty').hidden, false);

  app.elements.get('#task-search').value = '';
  app.elements.get('#priority-filter').value = 'all';
  app.elements.get('#deadline-filter').value = 'none';
  app.elements.get('#deadline-filter').dispatch('change');
  assert.equal(app.taskList('inbox').children.length, 2);
});

test('edits task names and moves tasks using the status menu', () => {
  const app = makeHarness();
  addTask(app, 'Черновик');
  const panel = app.menuPanel(app.card('inbox'));
  const editForm = panel.children[0];
  editForm.children[0].value = 'Готовый текст';
  editForm.dispatch('submit');
  assert.equal(app.taskText('inbox'), 'Готовый текст');

  const statusSelect = app.menuPanel(app.card('inbox')).children[2].children[0];
  statusSelect.value = 'active'; statusSelect.dispatch('change');
  assert.equal(app.taskText('active'), 'Готовый текст');
  assert.equal(app.card('inbox'), undefined);
});

test('sets priority and deadline and moves cards by drag and drop', () => {
  const app = makeHarness();
  addTask(app, 'Задача со сроком');
  const firstCard = app.card('inbox');
  const panel = app.menuPanel(firstCard);
  const date = new Date();
  const today = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const dateInput = panel.children[3].children[0];
  dateInput.value = today; dateInput.dispatch('change');

  const prioritySelect = app.menuPanel(app.card('inbox')).children[4].children[0];
  prioritySelect.value = 'high'; prioritySelect.dispatch('change');
  assert.match(app.card('inbox').className, /priority-high/);

  app.elements.get('#deadline-filter').value = 'today';
  app.elements.get('#deadline-filter').dispatch('change');
  assert.equal(app.taskList('inbox').children.length, 1);

  const id = app.card('inbox').dataset.id;
  app.columns.find(column => column.dataset.status === 'active').dispatch('drop', {
    dataTransfer: { getData: () => id }, preventDefault() {}
  });
  assert.equal(app.taskText('active'), 'Задача со сроком');
  assert.equal(app.taskList('inbox').children.length, 0);
});

test('migrates the previous localStorage format', () => {
  const legacy = [{ id: 'legacy-1', text: 'Старая задача', done: true }];
  const app = makeHarness({ 'list-dela.tasks.v1': JSON.stringify(legacy) });
  assert.equal(app.taskText('done'), 'Старая задача');
  assert.equal(app.card('done').className.includes('priority-low'), true);
});

test('deletes a task and restores it with Undo', () => {
  const app = makeHarness();
  addTask(app, 'Не потерять задачу');
  const panel = app.menuPanel(app.card('inbox'));
  panel.children[5].click();
  assert.equal(app.card('inbox'), undefined);
  assert.equal(app.elements.get('#undo-delete').hidden, false);
  app.elements.get('#undo-delete').click();
  assert.equal(app.taskText('inbox'), 'Не потерять задачу');
});

test('exports a JSON backup and imports it with confirmation', async () => {
  const app = makeHarness();
  addTask(app, 'Резервная задача');
  app.elements.get('#export-data').click();
  assert.equal(app.downloads.length, 1);
  const backup = JSON.parse(await app.downloads[0].text());
  assert.equal(backup.format, 'list-dela-backup');
  assert.equal(backup.tasks[0].text, 'Резервная задача');

  app.elements.get('#task-input').value = 'Временная задача';
  app.elements.get('#add-form').dispatch('submit');
  const file = { text: async () => JSON.stringify(backup) };
  app.elements.get('#import-file').files = [file];
  app.elements.get('#import-file').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.taskList('inbox').children.length, 1);
  assert.equal(app.taskText('inbox'), 'Резервная задача');
});

test('rejects malformed or duplicate tasks in an imported backup', async () => {
  const app = makeHarness();
  const invalid = { format: 'list-dela-backup', version: 1, tasks: [{ id: 'same', text: 'Одна' }, { id: 'same', text: 'Другая' }] };
  app.elements.get('#import-file').files = [{ text: async () => JSON.stringify(invalid) }];
  app.elements.get('#import-file').dispatch('change');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(app.elements.get('#toast-message').textContent, 'В копии есть некорректные или повторяющиеся задачи.');
  assert.equal(app.taskList('inbox').children.length, 0);
});
