(() => {
  const STORAGE_KEY = 'list-dela.tasks.v2';
  const statuses = ['inbox', 'active', 'done'];
  const statusNames = { inbox: 'Входящие', active: 'В процессе', done: 'Готово' };
  const priorityNames = { low: 'Не горит', medium: 'Средний', high: 'Супер срочно' };
  const form = document.querySelector('#add-form');
  const input = document.querySelector('#task-input');
  const search = document.querySelector('#task-search');
  const priorityFilter = document.querySelector('#priority-filter');
  const deadlineFilter = document.querySelector('#deadline-filter');
  const progressCopy = document.querySelector('#progress-copy');
  const progressBar = document.querySelector('#progress-bar');
  const progressTrack = document.querySelector('.progress-track');
  const progressPercent = document.querySelector('#progress-percent');
  const filterEmpty = document.querySelector('#filter-empty');
  const toast = document.querySelector('#toast');
  const toastMessage = document.querySelector('#toast-message');
  const undoButton = document.querySelector('#undo-delete');
  const importFile = document.querySelector('#import-file');

  document.querySelector('#today').textContent = new Intl.DateTimeFormat('ru-RU', {
    weekday: 'long', day: 'numeric', month: 'long'
  }).format(new Date());

  function isValidDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [year, month, day] = value.split('-').map(Number);
    const parsed = new Date(year, month - 1, day);
    return parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day;
  }

  function normalizeTask(task) {
    if (!task || typeof task.id !== 'string' || !task.id || typeof task.text !== 'string') return null;
    const text = task.text.trim();
    if (!text || text.length > 160) return null;
    return {
      id: task.id,
      text,
      status: statuses.includes(task.status) ? task.status : task.done ? 'done' : 'inbox',
      deadline: isValidDate(task.deadline) ? task.deadline : '',
      priority: ['low', 'medium', 'high'].includes(task.priority) ? task.priority : 'low'
    };
  }

  function loadTasks() {
    try {
      const current = localStorage.getItem(STORAGE_KEY);
      const saved = JSON.parse(current ?? localStorage.getItem('list-dela.tasks.v1') ?? '[]');
      return Array.isArray(saved) ? saved.map(normalizeTask).filter(Boolean) : [];
    } catch { return []; }
  }

  let tasks = loadTasks();
  let pendingDeleted = [];
  let toastTimer;

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
      return true;
    } catch {
      showToast('Не удалось сохранить данные в этом браузере.');
      return false;
    }
  }

  function showToast(message, canUndo = false) {
    clearTimeout(toastTimer);
    toastMessage.textContent = message;
    undoButton.hidden = !canUndo;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, canUndo ? 6000 : 3500);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    toast.hidden = true;
  }

  function pluralForm(number, one, few, many) {
    const n = Math.abs(number) % 100;
    const last = n % 10;
    if (n > 10 && n < 20) return many;
    if (last > 1 && last < 5) return few;
    if (last === 1) return one;
    return many;
  }

  function formatDeadline(value) {
    if (!value) return '';
    const [year, month, day] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' }).format(new Date(year, month - 1, day));
  }

  function isOverdue(value) {
    if (!isValidDate(value)) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day) < today;
  }

  function matchesFilters(task) {
    const query = search.value.trim().toLocaleLowerCase('ru');
    if (query && !task.text.toLocaleLowerCase('ru').includes(query)) return false;
    if (priorityFilter.value !== 'all' && task.priority !== priorityFilter.value) return false;
    if (deadlineFilter.value === 'none' && task.deadline) return false;
    if (deadlineFilter.value === 'overdue' && (task.status === 'done' || !isOverdue(task.deadline))) return false;
    if (deadlineFilter.value === 'today') {
      const today = new Date();
      const todayValue = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
      if (task.deadline !== todayValue || task.status === 'done') return false;
    }
    if (deadlineFilter.value === 'week') {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const [year, month, day] = (task.deadline || '').split('-').map(Number);
      const due = isValidDate(task.deadline) ? new Date(year, month - 1, day) : null;
      const end = new Date(today); end.setDate(end.getDate() + 7);
      if (!due || due < today || due > end || task.status === 'done') return false;
    }
    return true;
  }

  function makeLabel(text, className) {
    const label = document.createElement('label');
    label.className = className;
    label.textContent = text;
    return label;
  }

  function addSelectOptions(select, options, selected) {
    options.forEach(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      select.append(option);
    });
    select.value = selected;
  }

  function createCard(task) {
    const card = document.createElement('article');
    card.className = `task-card priority-${task.priority}`;
    card.draggable = true;
    card.dataset.id = task.id;
    card.addEventListener('dragstart', event => {
      card.classList.add('dragging');
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', task.id);
    });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));

    const main = document.createElement('div');
    main.className = 'task-main';
    const text = document.createElement('p');
    text.className = 'task-text';
    text.textContent = task.text;
    main.append(text);

    const controls = document.createElement('div');
    controls.className = 'task-controls';
    const badge = document.createElement('span');
    badge.className = `priority-badge ${task.priority}`;
    const indicator = document.createElement('span');
    indicator.className = 'priority-indicator';
    badge.append(indicator, document.createTextNode(priorityNames[task.priority]));
    controls.append(badge);
    if (task.deadline) {
      const due = document.createElement('span');
      due.className = `deadline${isOverdue(task.deadline) && task.status !== 'done' ? ' overdue' : ''}`;
      due.textContent = `◷ ${formatDeadline(task.deadline)}`;
      controls.append(due);
    }
    main.append(controls);

    const menu = document.createElement('details');
    menu.className = 'task-menu';
    const summary = document.createElement('summary');
    summary.setAttribute('aria-label', `Настройки задачи: ${task.text}`);
    summary.textContent = '···';
    menu.append(summary);
    const panel = document.createElement('div');
    panel.className = 'menu-panel';

    const edit = document.createElement('form');
    edit.className = 'task-edit';
    const editInput = document.createElement('input');
    editInput.type = 'text'; editInput.value = task.text; editInput.maxLength = 160;
    editInput.setAttribute('aria-label', 'Название задачи');
    const saveEdit = document.createElement('button');
    saveEdit.type = 'submit'; saveEdit.textContent = 'Сохранить название';
    edit.append(editInput, saveEdit);
    const feedback = document.createElement('p');
    feedback.className = 'menu-feedback';
    feedback.hidden = true;
    edit.addEventListener('submit', event => {
      event.preventDefault();
      const nextText = editInput.value.trim();
      if (!nextText) { feedback.textContent = 'Название не может быть пустым.'; feedback.hidden = false; return; }
      task.text = nextText;
      save(); render(); showToast('Название задачи обновлено.');
    });
    panel.append(edit, feedback);

    const statusLabel = makeLabel('Колонка', 'menu-label');
    const statusSelect = document.createElement('select');
    statusSelect.className = 'status-select'; statusSelect.setAttribute('aria-label', 'Колонка задачи');
    addSelectOptions(statusSelect, statuses.map(status => [status, statusNames[status]]), task.status);
    statusSelect.addEventListener('change', () => { task.status = statusSelect.value; save(); render(); });
    statusLabel.append(statusSelect);

    const deadlineLabel = makeLabel('Дедлайн', 'menu-label');
    const dateInput = document.createElement('input');
    dateInput.type = 'date'; dateInput.value = task.deadline; dateInput.setAttribute('aria-label', 'Дедлайн задачи');
    dateInput.addEventListener('change', () => { task.deadline = dateInput.value; save(); render(); });
    deadlineLabel.append(dateInput);

    const priorityLabel = makeLabel('Приоритет', 'menu-label');
    const prioritySelect = document.createElement('select');
    prioritySelect.setAttribute('aria-label', 'Приоритет задачи');
    addSelectOptions(prioritySelect, [['low', '🟢 Не горит'], ['medium', '🟡 Средний'], ['high', '🔴 Супер срочно']], task.priority);
    prioritySelect.addEventListener('change', () => { task.priority = prioritySelect.value; save(); render(); });
    priorityLabel.append(prioritySelect);

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button'; deleteButton.className = 'delete-button'; deleteButton.textContent = 'Удалить задачу';
    deleteButton.addEventListener('click', () => removeTask(task));
    panel.append(statusLabel, deadlineLabel, priorityLabel, deleteButton);
    menu.append(panel);

    card.append(main, menu);
    return card;
  }

  function render() {
    const grouped = { inbox: [], active: [], done: [] };
    tasks.filter(matchesFilters).forEach(task => grouped[task.status].push(task));
    let visibleCount = 0;
    statuses.forEach(status => {
      const target = document.querySelector(`[data-list="${status}"]`);
      target.replaceChildren(...grouped[status].map(createCard));
      target.closest('.column').classList.toggle('has-tasks', grouped[status].length > 0);
      document.querySelector(`[data-count="${status}"]`).textContent = grouped[status].length;
      visibleCount += grouped[status].length;
    });
    filterEmpty.hidden = tasks.length === 0 || visibleCount > 0;
    const total = tasks.length;
    const completed = tasks.filter(task => task.status === 'done').length;
    const active = tasks.filter(task => task.status === 'active').length;
    const inbox = tasks.filter(task => task.status === 'inbox').length;
    const percent = total ? Math.round(completed / total * 100) : 0;
    progressBar.style.width = `${percent}%`;
    progressPercent.textContent = `${percent}%`;
    progressTrack.setAttribute('aria-valuenow', String(percent));
    progressCopy.textContent = total ? completed === total ? 'Все задачи выполнены!' : `В работе: ${active} · Входящие: ${inbox}` : 'Ты справишься!';
  }

  function resetFilters() {
    search.value = '';
    priorityFilter.value = 'all';
    deadlineFilter.value = 'all';
  }

  function removeTask(task) {
    const index = tasks.findIndex(item => item.id === task.id);
    if (index < 0) return;
    pendingDeleted.push({ task, index });
    tasks.splice(index, 1);
    save(); render();
    const count = pendingDeleted.length;
    showToast(`${count} ${pluralForm(count, 'задача', 'задачи', 'задач')} ${pluralForm(count, 'удалена', 'удалены', 'удалено')}.`, true);
  }

  undoButton.addEventListener('click', () => {
    pendingDeleted.slice().reverse().forEach(({ task, index }) => {
      tasks.splice(Math.min(index, tasks.length), 0, task);
    });
    const restored = pendingDeleted.length;
    pendingDeleted = [];
    save(); render(); hideToast();
    if (restored) showToast(`${restored} ${pluralForm(restored, 'задача', 'задачи', 'задач')} ${pluralForm(restored, 'восстановлена', 'восстановлены', 'восстановлено')}.`);
  });

  document.querySelectorAll('.column').forEach(column => {
    column.addEventListener('dragover', event => { event.preventDefault(); column.classList.add('drag-over'); });
    column.addEventListener('dragleave', event => { if (!column.contains(event.relatedTarget)) column.classList.remove('drag-over'); });
    column.addEventListener('drop', event => {
      event.preventDefault();
      column.classList.remove('drag-over');
      const task = tasks.find(item => item.id === event.dataTransfer.getData('text/plain'));
      if (!task) return;
      task.status = column.dataset.status;
      save(); render();
    });
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    tasks.unshift({ id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`, text, status: 'inbox', deadline: '', priority: 'low' });
    save(); render(); form.reset(); input.focus();
  });

  [search, priorityFilter, deadlineFilter].forEach(control => control.addEventListener(control === search ? 'input' : 'change', render));

  document.querySelector('#export-data').addEventListener('click', () => {
    const backup = { format: 'list-dela-backup', version: 1, exportedAt: new Date().toISOString(), tasks };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `spisok-zadach-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('Резервная копия скачана.');
  });

  document.querySelector('#import-trigger').addEventListener('click', () => importFile.click());
  importFile.addEventListener('change', async () => {
    const file = importFile.files?.[0];
    importFile.value = '';
    if (!file) return;
    try {
      const backup = JSON.parse(await file.text());
      if (backup?.format !== 'list-dela-backup' || backup.version !== 1 || !Array.isArray(backup.tasks)) {
        throw new Error('Файл не похож на резервную копию этого списка.');
      }
      const restored = backup.tasks.map(normalizeTask);
      if (restored.some(task => !task) || new Set(restored.map(task => task.id)).size !== restored.length) {
        throw new Error('В копии есть некорректные или повторяющиеся задачи.');
      }
      if (!window.confirm(`Импорт заменит ${tasks.length} текущих задач на ${restored.length} из копии. Продолжить?`)) return;
      tasks = restored;
      pendingDeleted = [];
      resetFilters();
      save(); render();
      showToast('Резервная копия восстановлена.');
    } catch (error) {
      showToast(error instanceof SyntaxError ? 'Файл не удалось прочитать как JSON.' : error.message || 'Не удалось импортировать копию.');
    }
  });

  render();
})();
