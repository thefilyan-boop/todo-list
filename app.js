(() => {
  'use strict';

  const statuses = ['inbox', 'active', 'done'];
  const statusNames = { inbox: 'Входящие', active: 'В процессе', done: 'Готово' };
  const priorityNames = { low: 'Не горит', medium: 'Средний', high: 'Супер срочно' };
  const $ = (selector) => document.querySelector(selector);
  const form = $('#add-form');
  const input = $('#task-input');
  const search = $('#task-search');
  const priorityFilter = $('#priority-filter');
  const deadlineFilter = $('#deadline-filter');
  const progressCopy = $('#progress-copy');
  const progressBar = $('#progress-bar');
  const progressTrack = $('.progress-track');
  const progressPercent = $('#progress-percent');
  const filterEmpty = $('#filter-empty');
  const toast = $('#toast');
  const toastMessage = $('#toast-message');
  const undoButton = $('#undo-delete');
  const importFile = $('#import-file');
  const authPanel = $('#auth-panel');
  const workspace = $('#workspace');
  const todoCard = $('#todo-card');
  const storageNote = $('#storage-note');
  const authMessage = $('#auth-message');
  const groupPicker = $('#group-picker');
  const assigneePicker = $('#assignee-picker');
  const groupMembers = $('#group-members');
  const groupShareHint = $('#group-share-hint');
  const groupDialog = $('#group-dialog');
  const taskDialog = $('#task-dialog');
  const groupForm = $('#group-form');
  const groupName = $('#group-name');
  const inviteResult = $('#invite-result');

  let csrf = '';
  let currentUser = null;
  let groups = [];
  let members = [];
  let tasks = [];
  let currentGroupId = null;
  let pendingDeleted = null;
  let toastTimer;
  let groupDialogMode = 'create';
  let groupLoadVersion = 0;
  let selectedTaskId = null;
  let taskDetailVersion = 0;

  function savedGroupId() {
    if (!currentUser) return null;
    try { return localStorage.getItem(`todo-list.group.${currentUser.id}`); }
    catch { return null; }
  }

  function rememberGroupId() {
    if (!currentUser || !currentGroupId) return;
    try { localStorage.setItem(`todo-list.group.${currentUser.id}`, String(currentGroupId)); }
    catch { /* The server remains the source of truth when storage is unavailable. */ }
  }

  $('#today').textContent = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }).format(new Date());

  async function api(action, { method = 'GET', data = null } = {}) {
    const url = new URL('api.php', window.location.href);
    url.searchParams.set('action', action);
    if (method === 'GET' && data) Object.entries(data).forEach(([key, value]) => url.searchParams.set(key, String(value)));
    const headers = { Accept: 'application/json' };
    const options = { method, credentials: 'same-origin', cache: 'no-store', headers };
    if (method !== 'GET') {
      headers['Content-Type'] = 'application/json';
      headers['X-CSRF-Token'] = csrf;
      options.body = JSON.stringify(data ?? {});
    }
    const response = await fetch(url, options);
    let result;
    try { result = await response.json(); } catch { throw new Error('Сервер вернул некорректный ответ.'); }
    if (!response.ok) {
      if (response.status === 401 && currentUser) showAuth();
      throw new Error(result.error || 'Запрос не выполнен.');
    }
    if (result.csrf) csrf = result.csrf;
    return result;
  }

  function showToast(message, canUndo = false) {
    clearTimeout(toastTimer);
    toastMessage.textContent = message;
    undoButton.hidden = !canUndo;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; pendingDeleted = null; }, canUndo ? 6000 : 3500);
  }

  function hideToast() { clearTimeout(toastTimer); toast.hidden = true; }

  function showAuth(message = '') {
    currentUser = null; groups = []; members = []; tasks = []; currentGroupId = null;
    authPanel.hidden = false; workspace.hidden = true; todoCard.hidden = true; storageNote.hidden = true;
    authMessage.textContent = message;
  }

  async function showWorkspace(user) {
    currentUser = user;
    authPanel.hidden = true; workspace.hidden = false; todoCard.hidden = false; storageNote.hidden = false;
    $('#signed-in-as').textContent = `${user.nickname} · ${user.email}`;
    try {
      await loadGroups();
      await acceptInviteFromHash();
    } catch (error) { showToast(error.message); }
  }

  async function acceptInviteFromHash() {
    if (!currentUser) return;
    const token = new URLSearchParams(window.location.hash.slice(1)).get('invite');
    if (!token) return;
    const joined = await api('invite.accept', { method: 'POST', data: { token } });
    history.replaceState(null, '', window.location.pathname + window.location.search);
    showToast(`Ты присоединился к группе «${joined.group.name}».`);
    await loadGroups(joined.group.id);
  }

  async function loadGroups(preferredId = null) {
    const result = await api('groups');
    groups = result.groups;
    groupPicker.replaceChildren();
    groups.forEach(group => {
      const option = document.createElement('option'); option.value = group.id;
      option.textContent = `${group.name} (${group.member_count})`; groupPicker.append(option);
    });
    if (!groups.length) { currentGroupId = null; tasks = []; members = []; groupShareHint.hidden = true; render(); return; }
    const wanted = preferredId ?? currentGroupId ?? savedGroupId() ?? groups[0].id;
    currentGroupId = groups.some(group => String(group.id) === String(wanted)) ? Number(wanted) : groups[0].id;
    groupPicker.value = String(currentGroupId);
    rememberGroupId();
    await loadGroup();
  }

  async function loadGroup({ quiet = false } = {}) {
    const requestedGroupId = Number(currentGroupId);
    if (!requestedGroupId) return;
    const requestVersion = ++groupLoadVersion;
    try {
      const [taskData, memberData] = await Promise.all([
        api('tasks', { data: { group_id: requestedGroupId } }),
        api('group.members', { data: { group_id: requestedGroupId } }),
      ]);
      if (requestVersion !== groupLoadVersion || Number(currentGroupId) !== requestedGroupId) return;
      tasks = taskData.tasks; members = memberData.members;
      const group = groups.find(item => Number(item.id) === requestedGroupId);
      if (group) {
        group.member_count = members.length;
        const option = [...groupPicker.options].find(item => Number(item.value) === requestedGroupId);
        if (option) option.textContent = `${group.name} (${members.length})`;
      }
      groupMembers.textContent = members.map(member => member.role === 'owner' ? `${member.nickname} (владелец)` : member.nickname).join(' · ');
      groupShareHint.hidden = group?.role !== 'owner' || members.length > 1;
      $('#invite-member').disabled = group?.role !== 'owner' || Number(group?.member_count) >= 8;
      updateAssigneePicker(); render();
      if (taskDialog.open && selectedTaskId) loadTaskDetails(selectedTaskId, { quiet: true });
    } catch (error) { if (!quiet && requestVersion === groupLoadVersion) showToast(error.message); }
  }

  function shouldPauseSync() {
    if (!currentUser || document.visibilityState !== 'visible' || groupDialog.open || $('#todo-card details[open]')) return true;
    const focused = document.activeElement;
    return todoCard.contains(focused) && /^(INPUT|SELECT|TEXTAREA)$/.test(focused.tagName);
  }

  setInterval(() => {
    if (!shouldPauseSync()) loadGroup({ quiet: true });
  }, 2500);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !shouldPauseSync()) loadGroup({ quiet: true });
  });

  function updateAssigneePicker(selected = 'self') {
    assigneePicker.replaceChildren();
    const self = document.createElement('option'); self.value = 'self'; self.textContent = 'На себя'; assigneePicker.append(self);
    members.filter(member => Number(member.id) !== Number(currentUser?.id)).forEach(member => {
      const option = document.createElement('option'); option.value = member.id; option.textContent = `→ ${member.nickname}`; assigneePicker.append(option);
    });
    assigneePicker.value = String(selected);
  }

  function validDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const [y, m, d] = value.split('-').map(Number); const date = new Date(y, m - 1, d);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d;
  }

  function isOverdue(value) {
    if (!validDate(value)) return false;
    const now = new Date(); now.setHours(0, 0, 0, 0);
    const [y, m, d] = value.split('-').map(Number); return new Date(y, m - 1, d) < now;
  }

  function matchesFilters(task) {
    const query = search.value.trim().toLocaleLowerCase('ru');
    if (query && !`${task.text} ${task.assignee || ''}`.toLocaleLowerCase('ru').includes(query)) return false;
    if (priorityFilter.value !== 'all' && task.priority !== priorityFilter.value) return false;
    if (deadlineFilter.value === 'none' && task.deadline) return false;
    if (deadlineFilter.value === 'overdue' && (task.status === 'done' || !isOverdue(task.deadline))) return false;
    if (deadlineFilter.value === 'today') {
      const now = new Date(); const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      if (task.deadline !== today || task.status === 'done') return false;
    }
    if (deadlineFilter.value === 'week') {
      const now = new Date(); now.setHours(0, 0, 0, 0); const dueParts = (task.deadline || '').split('-').map(Number);
      const due = validDate(task.deadline) ? new Date(dueParts[0], dueParts[1] - 1, dueParts[2]) : null;
      const end = new Date(now); end.setDate(end.getDate() + 7);
      if (!due || due < now || due > end || task.status === 'done') return false;
    }
    return true;
  }

  function makeLabel(text, className) { const label = document.createElement('label'); label.className = className; label.textContent = text; return label; }
  function options(select, values, selected) {
    values.forEach(([value, label]) => { const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option); });
    select.value = String(selected);
  }

  function updateTask(task, patch) {
    api('task.update', { method: 'POST', data: { id: task.id, group_id: currentGroupId, ...patch } })
      .then(loadGroup).catch(error => showToast(error.message));
  }

  function createCard(task) {
    const card = document.createElement('article'); card.className = `task-card priority-${task.priority}`; card.draggable = true; card.dataset.id = task.id;
    card.addEventListener('dragstart', event => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', task.id); card.classList.add('dragging'); });
    card.addEventListener('dragend', () => card.classList.remove('dragging'));
    const main = document.createElement('div'); main.className = 'task-main';
    const title = document.createElement('button'); title.type = 'button'; title.className = 'task-open task-text'; title.textContent = task.text;
    title.setAttribute('aria-label', `Открыть задачу: ${task.text}`); title.addEventListener('click', () => openTask(task)); main.append(title);
    const controls = document.createElement('div'); controls.className = 'task-controls';
    const badge = document.createElement('span'); badge.className = `priority-badge ${task.priority}`;
    const dot = document.createElement('span'); dot.className = 'priority-indicator'; badge.append(dot, document.createTextNode(priorityNames[task.priority])); controls.append(badge);
    if (task.deadline) { const deadline = document.createElement('span'); deadline.className = `deadline${isOverdue(task.deadline) && task.status !== 'done' ? ' overdue' : ''}`; const [y,m,d]=task.deadline.split('-').map(Number); deadline.textContent = `◷ ${new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short'}).format(new Date(y,m-1,d))}`; controls.append(deadline); }
    if (task.assignee) { const assigned = document.createElement('span'); assigned.className = 'assignee-tag'; assigned.textContent = `→ ${task.assignee}`; controls.append(assigned); }
    if (task.commentsCount) { const count = document.createElement('span'); count.className = 'task-detail-count'; count.textContent = `▤ ${task.commentsCount}`; controls.append(count); }
    if (task.subtasksTotal) { const count = document.createElement('span'); count.className = 'task-detail-count'; count.textContent = `☑ ${task.subtasksDone}/${task.subtasksTotal}`; controls.append(count); }
    main.append(controls);

    const menu = document.createElement('details'); menu.className = 'task-menu';
    const summary = document.createElement('summary'); summary.setAttribute('aria-label', `Настройки задачи: ${task.text}`); summary.textContent = '···'; menu.append(summary);
    const panel = document.createElement('div'); panel.className = 'menu-panel';
    const edit = document.createElement('form'); edit.className = 'task-edit';
    const editInput = document.createElement('input'); editInput.type = 'text'; editInput.value = task.text; editInput.maxLength = 160; editInput.setAttribute('aria-label','Название задачи');
    const editButton = document.createElement('button'); editButton.type = 'submit'; editButton.textContent = 'Сохранить название'; edit.append(editInput,editButton);
    edit.addEventListener('submit', event => { event.preventDefault(); updateTask(task,{text:editInput.value.trim()}); }); panel.append(edit);
    const statusLabel=makeLabel('Колонка','menu-label');const status=document.createElement('select');status.className='status-select';status.setAttribute('aria-label','Колонка задачи');options(status,statuses.map(value=>[value,statusNames[value]]),task.status);status.addEventListener('change',()=>updateTask(task,{status:status.value}));statusLabel.append(status);
    const deadlineLabel=makeLabel('Дедлайн','menu-label');const deadline=document.createElement('input');deadline.type='date';deadline.value=task.deadline||'';deadline.setAttribute('aria-label','Дедлайн задачи');deadline.addEventListener('change',()=>updateTask(task,{deadline:deadline.value}));deadlineLabel.append(deadline);
    const priorityLabel=makeLabel('Приоритет','menu-label');const priority=document.createElement('select');priority.setAttribute('aria-label','Приоритет задачи');options(priority,[['low','🟢 Не горит'],['medium','🟡 Средний'],['high','🔴 Супер срочно']],task.priority);priority.addEventListener('change',()=>updateTask(task,{priority:priority.value}));priorityLabel.append(priority);
    const assignedLabel=makeLabel('Исполнитель','menu-label');const assigned=document.createElement('select');assigned.setAttribute('aria-label','Исполнитель задачи');options(assigned,[['','Не назначен'],...members.map(member=>[String(member.id),member.nickname])],task.assigneeId??'');assigned.addEventListener('change',()=>updateTask(task,{assignee_id:assigned.value||null}));assignedLabel.append(assigned);
    const remove=document.createElement('button');remove.type='button';remove.className='delete-button';remove.textContent='Удалить задачу';remove.addEventListener('click',()=>removeTask(task));
    panel.append(statusLabel,deadlineLabel,priorityLabel,assignedLabel,remove);menu.append(panel);card.append(main,menu);return card;
  }

  function render() {
    const grouped = { inbox: [], active: [], done: [] };
    tasks.filter(matchesFilters).forEach(task => grouped[task.status].push(task)); let visible = 0;
    statuses.forEach(status => {
      const target = document.querySelector(`[data-list="${status}"]`);
      target.replaceChildren(...grouped[status].map(createCard)); target.closest('.column').classList.toggle('has-tasks', grouped[status].length > 0);
      document.querySelector(`[data-count="${status}"]`).textContent = grouped[status].length; visible += grouped[status].length;
    });
    filterEmpty.hidden = tasks.length === 0 || visible > 0;
    const total = tasks.length, completed = tasks.filter(task=>task.status==='done').length;
    const active = tasks.filter(task=>task.status==='active').length, inbox = tasks.filter(task=>task.status==='inbox').length;
    const percent = total ? Math.round(completed / total * 100) : 0;
    progressBar.style.width=`${percent}%`; progressPercent.textContent=`${percent}%`; progressTrack.setAttribute('aria-valuenow',String(percent));
    progressCopy.textContent=total?(completed===total?'Все задачи выполнены!':`В работе: ${active} · Входящие: ${inbox}`):'Ты справишься!';
  }

  function renderTaskDetails(data) {
    const comments = $('#comment-list');
    comments.replaceChildren(...data.comments.map(comment => {
      const item = document.createElement('li'); item.className = 'comment-item';
      const meta = document.createElement('div'); meta.className = 'comment-meta';
      const author = document.createElement('span'); author.textContent = comment.nickname;
      const time = document.createElement('time');
      const date = new Date(String(comment.createdAt).replace(' ', 'T') + 'Z');
      time.dateTime = Number.isNaN(date.getTime()) ? '' : date.toISOString();
      time.textContent = Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(date);
      meta.append(author, time);
      const body = document.createElement('p'); body.textContent = comment.text;
      item.append(meta, body); return item;
    }));
    $('#comment-empty').hidden = data.comments.length > 0;

    const subtasks = $('#subtask-list');
    subtasks.replaceChildren(...data.subtasks.map(subtask => {
      const item = document.createElement('li'); item.className = `subtask-item${subtask.done ? ' is-done' : ''}`;
      const checkbox = document.createElement('input'); checkbox.type = 'checkbox'; checkbox.checked = subtask.done; checkbox.setAttribute('aria-label', `Выполнена: ${subtask.text}`);
      checkbox.addEventListener('change', async () => {
        try { await api('subtask.update', { method: 'POST', data: { group_id: currentGroupId, subtask_id: subtask.id, done: checkbox.checked } }); await loadGroup(); }
        catch (error) { showToast(error.message); }
      });
      const text = document.createElement('span'); text.textContent = subtask.text;
      const remove = document.createElement('button'); remove.type = 'button'; remove.className = 'subtask-remove'; remove.textContent = '×'; remove.setAttribute('aria-label', `Удалить подзадачу: ${subtask.text}`);
      remove.addEventListener('click', async () => {
        try { await api('subtask.delete', { method: 'POST', data: { group_id: currentGroupId, subtask_id: subtask.id } }); await loadGroup(); }
        catch (error) { showToast(error.message); }
      });
      item.append(checkbox, text, remove); return item;
    }));
    $('#subtask-empty').hidden = data.subtasks.length > 0;
    const done = data.subtasks.filter(item => item.done).length;
    $('#subtask-progress').textContent = `${done} / ${data.subtasks.length}`;
  }

  async function loadTaskDetails(taskId, { quiet = false } = {}) {
    const version = ++taskDetailVersion;
    try {
      const data = await api('task.details', { data: { group_id: currentGroupId, task_id: taskId } });
      if (version !== taskDetailVersion || !taskDialog.open || String(selectedTaskId) !== String(taskId)) return;
      const task = tasks.find(item => String(item.id) === String(taskId));
      if (!task) { taskDialog.close(); selectedTaskId = null; return; }
      $('#task-dialog-title').textContent = task.text;
      renderTaskDetails(data);
    } catch (error) { if (!quiet && version === taskDetailVersion) showToast(error.message); }
  }

  function openTask(task) {
    selectedTaskId = task.id;
    $('#task-dialog-title').textContent = task.text;
    $('#comment-list').replaceChildren(); $('#subtask-list').replaceChildren();
    $('#comment-empty').hidden = true; $('#subtask-empty').hidden = true;
    taskDialog.showModal(); loadTaskDetails(task.id);
  }

  taskDialog.addEventListener('close', () => { selectedTaskId = null; taskDetailVersion += 1; });
  $('#subtask-form').addEventListener('submit', async event => {
    event.preventDefault(); const formElement = event.currentTarget; const text = $('#subtask-input').value.trim();
    if (!text || !currentGroupId || !selectedTaskId) return;
    try {
      await api('subtask.create', { method: 'POST', data: { group_id: currentGroupId, task_id: selectedTaskId, text } });
      formElement.reset(); await loadGroup(); $('#subtask-input').focus();
    } catch (error) { showToast(error.message); }
  });
  $('#comment-form').addEventListener('submit', async event => {
    event.preventDefault(); const formElement = event.currentTarget; const text = $('#comment-input').value.trim();
    if (!text || !currentGroupId || !selectedTaskId) return;
    try {
      await api('comment.create', { method: 'POST', data: { group_id: currentGroupId, task_id: selectedTaskId, text } });
      formElement.reset(); await loadGroup(); $('#comment-input').focus();
    } catch (error) { showToast(error.message); }
  });

  async function removeTask(task) {
    try {
      await api('task.delete',{method:'POST',data:{id:task.id,group_id:currentGroupId}});
      pendingDeleted=task; await loadGroup(); showToast('Задача удалена.',true);
    } catch(error) { showToast(error.message); }
  }

  undoButton.addEventListener('click', async () => {
    if (!pendingDeleted) return;
    const task=pendingDeleted; pendingDeleted=null;
    try { await api('task.restore',{method:'POST',data:{group_id:currentGroupId,task}}); await loadGroup(); hideToast(); showToast('Задача восстановлена.'); }
    catch(error) { showToast(error.message); }
  });

  document.querySelectorAll('.column').forEach(column => {
    column.addEventListener('dragover',event=>{event.preventDefault();column.classList.add('drag-over');});
    column.addEventListener('dragleave',event=>{if(!column.contains(event.relatedTarget))column.classList.remove('drag-over');});
    column.addEventListener('drop',event=>{event.preventDefault();column.classList.remove('drag-over');const task=tasks.find(item=>item.id===event.dataTransfer.getData('text/plain'));if(task&&task.status!==column.dataset.status)updateTask(task,{status:column.dataset.status});});
  });

  form.addEventListener('submit',async event=>{
    event.preventDefault();const text=input.value.trim();if(!text||!currentGroupId)return;
    const assignee=assigneePicker.value==='self'?currentUser.id:Number(assigneePicker.value);
    try { await api('task.create',{method:'POST',data:{group_id:currentGroupId,text,assignee_id:assignee}});form.reset();await loadGroup();input.focus(); }
    catch(error){showToast(error.message);}
  });
  [search,priorityFilter,deadlineFilter].forEach(control=>control.addEventListener(control===search?'input':'change',render));

  $('#export-data').addEventListener('click',()=>{
    const backup={format:'list-dela-backup',version:2,exportedAt:new Date().toISOString(),groupId:currentGroupId,tasks};
    const blob=new Blob([JSON.stringify(backup,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const link=document.createElement('a');
    link.href=url;link.download=`spisok-zadach-${new Date().toISOString().slice(0,10)}.json`;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);showToast('Резервная копия скачана.');
  });
  $('#import-trigger').addEventListener('click',()=>importFile.click());
  importFile.addEventListener('change',async()=>{
    const file=importFile.files?.[0];importFile.value='';if(!file)return;
    try{
      const backup=JSON.parse(await file.text());
      if(backup?.format!=='list-dela-backup'||![1,2].includes(backup.version)||!Array.isArray(backup.tasks)||backup.tasks.length>500)throw new Error('Файл не похож на резервную копию этого списка.');
      const valid=backup.tasks.every(task=>task&&typeof task.text==='string'&&task.text.trim()&&task.text.length<=160&&statuses.includes(task.status)&&['low','medium','high'].includes(task.priority)&&(!task.deadline||validDate(task.deadline)));
      if(!valid)throw new Error('В копии есть некорректные задачи.');
      if(!window.confirm(`Импорт заменит ${tasks.length} текущих задач на ${backup.tasks.length} из копии. Продолжить?`))return;
      await api('tasks.replace',{method:'POST',data:{group_id:currentGroupId,tasks:backup.tasks}});await loadGroup();showToast('Резервная копия восстановлена.');
    }catch(error){showToast(error instanceof SyntaxError?'Файл не удалось прочитать как JSON.':error.message||'Не удалось импортировать копию.');}
  });

  function chooseAuth(mode) {
    const login=mode==='login';$('#login-form').hidden=!login;$('#register-form').hidden=login;
    $('#show-login').classList.toggle('is-active',login);$('#show-register').classList.toggle('is-active',!login);
    $('#show-login').setAttribute('aria-selected',String(login));$('#show-register').setAttribute('aria-selected',String(!login));authMessage.textContent='';
  }
  $('#show-login').addEventListener('click',()=>chooseAuth('login'));
  $('#show-register').addEventListener('click',()=>chooseAuth('register'));
  function formValues(formElement){return Object.fromEntries(new FormData(formElement).entries());}
  $('#login-form').addEventListener('submit',async event=>{
    event.preventDefault();authMessage.textContent='';const loginForm=event.currentTarget;
    try{const result=await api('login',{method:'POST',data:formValues(loginForm)});loginForm.reset();await showWorkspace(result.user);}
    catch(error){authMessage.textContent=error.message;}
  });
  $('#register-form').addEventListener('submit',async event=>{
    event.preventDefault();authMessage.textContent='';const registerForm=event.currentTarget;
    try{const result=await api('register',{method:'POST',data:formValues(registerForm)});registerForm.reset();await showWorkspace(result.user);}
    catch(error){authMessage.textContent=error.message;}
  });
  $('#logout').addEventListener('click',async()=>{try{await api('logout',{method:'POST',data:{}});csrf='';showAuth();}catch(error){showToast(error.message);}});
  groupPicker.addEventListener('change',async()=>{pendingDeleted=null;hideToast();if(taskDialog.open)taskDialog.close();currentGroupId=Number(groupPicker.value);rememberGroupId();resetFilters();await loadGroup();});
  window.addEventListener('hashchange',()=>acceptInviteFromHash().catch(error=>showToast(error.message)));

  function resetFilters(){search.value='';priorityFilter.value='all';deadlineFilter.value='all';}
  function openGroupDialog(mode){
    groupDialogMode=mode;inviteResult.hidden=true;$('#group-dialog-title').textContent=mode==='create'?'Новая группа':'Пригласить участника';
    $('#group-name-label').hidden=mode!=='create';$('#group-name').required=mode==='create';$('#group-submit').hidden=mode!=='create';
    if(mode==='create')groupName.value='';groupDialog.showModal();
  }
  $('#create-group').addEventListener('click',()=>openGroupDialog('create'));
  $('#invite-member').addEventListener('click',async()=>{
    if(!currentGroupId)return;openGroupDialog('invite');
    try{
      const result=await api('invite.create',{method:'POST',data:{group_id:currentGroupId}});
      const text=document.createTextNode(`Ссылка действует ${result.expires_in_days} дней, число новых участников ограничено (${result.max_uses}).`);
      const link=document.createElement('a');link.href=result.invite_url;link.textContent=result.invite_url;
      const copy=document.createElement('button');copy.type='button';copy.className='utility-button';copy.textContent='Скопировать ссылку';copy.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(result.invite_url);showToast('Ссылка скопирована.');}catch{showToast('Выдели ссылку и скопируй её вручную.');}});
      inviteResult.replaceChildren(text,link,copy);inviteResult.hidden=false;
    }catch(error){groupDialog.close();showToast(error.message);}
  });
  groupForm.addEventListener('submit',async event=>{
    event.preventDefault();if(groupDialogMode!=='create')return;
    try{const result=await api('group.create',{method:'POST',data:{name:groupName.value.trim()}});groupDialog.close();await loadGroups(result.group.id);showToast(`Группа «${result.group.name}» создана.`);}
    catch(error){showToast(error.message);}
  });

  async function boot(){
    try{const result=await api('bootstrap');csrf=result.csrf;if(result.user)await showWorkspace(result.user);else showAuth();}
    catch(error){showAuth(error.message);}
  }
  boot();
})();
