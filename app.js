(() => {
  const STORAGE_KEY = 'list-dela.tasks.v2';
  const form = document.querySelector('#add-form');
  const input = document.querySelector('#task-input');
  const progressCopy = document.querySelector('#progress-copy');
  const progressBar = document.querySelector('#progress-bar');
  const progressTrack = document.querySelector('.progress-track');
  const progressPercent = document.querySelector('#progress-percent');
  const dateLabel = document.querySelector('#today');
  const statuses = ['inbox', 'active', 'done'];
  const priorityNames = { low: 'Не горит', medium: 'Средний', high: 'Супер срочно' };

  dateLabel.textContent = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());

  function loadTasks() {
    try {
      const current = localStorage.getItem(STORAGE_KEY);
      const saved = JSON.parse(current ?? localStorage.getItem('list-dela.tasks.v1') ?? '[]');
      if (!Array.isArray(saved)) return [];
      return saved.filter(task => task && typeof task.id === 'string' && typeof task.text === 'string').map(task => ({
        id: task.id,
        text: task.text,
        status: statuses.includes(task.status) ? task.status : task.done ? 'done' : 'inbox',
        deadline: typeof task.deadline === 'string' ? task.deadline : '',
        priority: ['low', 'medium', 'high'].includes(task.priority) ? task.priority : 'low'
      }));
    } catch { return []; }
  }

  let tasks = loadTasks();
  function save() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks)); }
    catch { progressCopy.textContent = 'Не удалось сохранить задачи'; }
  }

  function formatDeadline(value) {
    if (!value) return '';
    const [year, month, day] = value.split('-').map(Number);
    return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' }).format(new Date(year, month - 1, day));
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
    badge.innerHTML = `<span class="priority-indicator"></span>${priorityNames[task.priority]}`;
    controls.append(badge);
    if (task.deadline) {
      const due = document.createElement('span');
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const [y, m, d] = task.deadline.split('-').map(Number);
      const dueDate = new Date(y, m - 1, d);
      due.className = `deadline${dueDate < today && task.status !== 'done' ? ' overdue' : ''}`;
      due.textContent = `◷ ${formatDeadline(task.deadline)}`;
      controls.append(due);
    }
    main.append(controls);

    const menu = document.createElement('details');
    menu.className = 'task-menu';
    const summary = document.createElement('summary');
    summary.setAttribute('aria-label', 'Настройки задачи');
    summary.textContent = '···';
    menu.append(summary);
    const panel = document.createElement('div');
    panel.className = 'menu-panel';
    const deadlineLabel = document.createElement('label');
    deadlineLabel.className = 'menu-label';
    deadlineLabel.textContent = 'Дедлайн';
    const dateInput = document.createElement('input');
    dateInput.type = 'date'; dateInput.value = task.deadline; dateInput.setAttribute('aria-label', 'Дедлайн задачи');
    dateInput.addEventListener('change', () => { task.deadline = dateInput.value; save(); render(); });
    deadlineLabel.append(dateInput);
    const priorityLabel = document.createElement('label');
    priorityLabel.className = 'menu-label'; priorityLabel.textContent = 'Приоритет';
    const select = document.createElement('select'); select.setAttribute('aria-label', 'Приоритет задачи');
    [['low', '🟢 Не горит'], ['medium', '🟡 Средний'], ['high', '🔴 Супер срочно']].forEach(([value, label]) => {
      const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option);
    });
    select.value = task.priority;
    select.addEventListener('change', () => { task.priority = select.value; save(); render(); });
    priorityLabel.append(select);
    const deleteButton = document.createElement('button');
    deleteButton.type = 'button'; deleteButton.className = 'delete-button'; deleteButton.textContent = 'Удалить задачу';
    deleteButton.addEventListener('click', () => { tasks = tasks.filter(item => item.id !== task.id); save(); render(); });
    panel.append(deadlineLabel, priorityLabel, deleteButton);
    menu.append(panel);

    card.append(main, menu);
    return card;
  }

  function render() {
    const grouped = { inbox: [], active: [], done: [] };
    tasks.forEach(task => grouped[task.status].push(task));
    statuses.forEach(status => {
      const target = document.querySelector(`[data-list="${status}"]`);
      target.replaceChildren(...grouped[status].map(createCard));
      target.closest('.column').classList.toggle('has-tasks', grouped[status].length > 0);
      document.querySelector(`[data-count="${status}"]`).textContent = grouped[status].length;
    });
    const total = tasks.length;
    const completed = grouped.done.length;
    const percent = total ? Math.round(completed / total * 100) : 0;
    progressBar.style.width = `${percent}%`;
    progressPercent.textContent = `${percent}%`;
    progressTrack.setAttribute('aria-valuenow', String(percent));
    progressCopy.textContent = total ? completed === total ? 'Все задачи выполнены!' : `В работе: ${grouped.active.length} · Входящие: ${grouped.inbox.length}` : 'Ты справишься!';
  }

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

  render();
})();
