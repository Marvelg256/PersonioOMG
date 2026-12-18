const STORAGE_KEY = 'personiomg.local.v1';
const typeNames = { action: 'Action', guardrail: 'Guardrail', remember: 'Keep in mind', practice: 'Practice' };
const dateKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const todayKey = () => dateKey(new Date());
const dateFromKey = (key) => { const [year, month, day] = key.split('-').map(Number); return new Date(year, month - 1, day); };
const addDays = (key, days) => { const date = dateFromKey(key); date.setDate(date.getDate() + days); return dateKey(date); };
const formatDateKey = (key, options) => dateFromKey(key).toLocaleDateString(undefined, options);
const makeId = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(16).slice(2)}`;
let data;
let selectedType = 'action';
let editingItemId = null;
let reviewPeriod = 'today';
let reviewCustomDate = todayKey();
let toastTimer;
let storageReady = false;
let saveRevision = 0;
let rescueSnapshot = null;
let reflectionSaveTimer;
let dueProcessing = false;
let lastCheckInAt = 0;
let pendingCheckIn = null;
const interfaceIcons = {
  today: '<path d="m3 10 9-7 9 7v10H3z"/><path d="M9 20v-7h6v7"/>',
  capture: '<path d="M12 5v14M5 12h14"/>',
  review: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8 15v-3m4 3V8m4 7v-5"/>',
  action: '<rect x="4" y="4" width="16" height="16" rx="5"/><path d="m8 12 3 3 5-6"/>',
  guardrail: '<path d="M12 3 4 6v6c0 5 5 8 8 9 3-1 8-4 8-9V6z"/><path d="m9 12 2 2 4-5"/>',
  remember: '<path d="M6 4h12v16l-6-4-6 4z"/>',
  practice: '<path d="M20 9a8 8 0 0 0-14-3L3 9m0-5v5h5m-4 6a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',
  settings: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-5 3-8 8-8s8 3 8 8"/>'
};
function interfaceIcon(name) {
  return `<svg class="ui-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${interfaceIcons[name] || ''}</svg>`;
}
function installInterfaceIcons() {
  document.querySelectorAll('.nav-item').forEach((button) => {
    button.querySelector('.nav-icon').innerHTML = interfaceIcon(button.dataset.view);
  });
  document.querySelectorAll('.type-card').forEach((button) => {
    button.querySelector('.type-icon').innerHTML = interfaceIcon(button.dataset.type);
  });
  document.querySelector('#profile-button').innerHTML = interfaceIcon('settings');
}
const PUSH_DEVICE_KEY = 'personiomg.push.device.v1';
function pushDevice() {
  try { return JSON.parse(localStorage.getItem(PUSH_DEVICE_KEY) || 'null'); } catch { return null; }
}
async function pushRequest(path, payload) {
  const response = await fetch('/api/push/' + path, payload ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
  } : {});
  if (!response.ok) throw new Error('Push service unavailable.');
  return response.json();
}
async function syncPushSchedule() {
  const device = pushDevice();
  if (!device) return;
  const jobs = data.items.filter((item) => !data.reminderPreferences?.paused && item.deviceNotification && item.remindAt &&
    !['done', 'cancelled', 'skipped', 'protected'].includes(item.state) && !item.promptedAt)
    .map((item) => {
      const due = new Date(item.remindAt);
      if (inQuietHours(due)) {
        const [hours, minutes] = (data.reminderPreferences.end || '07:00').split(':').map(Number);
        const end = new Date(due);
        end.setHours(hours, minutes, 0, 0);
        if (end <= due) end.setDate(end.getDate() + 1);
        return { id: item.id, at: end.toISOString() };
      }
      return { id: item.id, at: item.remindAt };
    });
  const status = document.querySelector('#push-status');
  try {
    await pushRequest('sync', { ...device, jobs });
    status.textContent = 'Push schedule synced. Delivery depends on the server and push service.';
  } catch {
    status.textContent = 'Push schedule could not sync. Reconnect and reopen the app.';
  }
}
async function enablePush() {
  const status = document.querySelector('#push-status');
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    status.textContent = 'Push requires HTTPS or localhost and a supported browser.'; return;
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { status.textContent = 'Notification permission was not granted.'; return; }
    if (pushDevice()) { await syncPushSchedule(); return; }
    const { publicKey } = await pushRequest('key');
    const bytes = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (char) => char.charCodeAt(0));
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
    const device = await pushRequest('register', { subscription: subscription.toJSON() });
    localStorage.setItem(PUSH_DEVICE_KEY, JSON.stringify(device));
    await syncPushSchedule();
  } catch { status.textContent = 'Push could not be enabled. Check browser support and server availability.'; }
}
async function disablePush() {
  const status = document.querySelector('#push-status');
  try {
    const device = pushDevice();
    if (device) await pushRequest('unregister', device);
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) await subscription.unsubscribe();
    localStorage.removeItem(PUSH_DEVICE_KEY);
    status.textContent = 'Push removed and scheduled server reminders cancelled.';
  } catch { status.textContent = 'Could not remove push on the server. Reconnect and try again.'; }
}
async function registerOfflineAccess() {
  const status = document.querySelector('#offline-status');
  if (!('serviceWorker' in navigator) || !window.isSecureContext) {
    status.textContent = 'Offline reopening requires a supported browser on HTTPS or localhost.';
    return;
  }
  try {
    const registration = await navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' });
    await registration.update().catch(() => {});
    await navigator.serviceWorker.ready;
    const installing = registration.installing || registration.waiting;
    if (installing && installing.state !== 'activated') {
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('App update is still pending.')), 15000);
        const check = () => {
          if (installing.state === 'activated') { clearTimeout(timeout); resolve(); }
          if (installing.state === 'redundant') { clearTimeout(timeout); reject(new Error('App update failed.')); }
        };
        installing.addEventListener('statechange', check);
        check();
      });
    }
    const files = ['./index.html', './styles.css?v=27', './storage.js?v=27', './app.js?v=27'];
    let present = [];
    for (let attempt = 0; attempt < 20; attempt++) {
      const cache = await caches.open('personiomg-shell-v27');
      present = await Promise.all(files.map((file) => cache.match(new URL(file, location.href).href)));
      if (present.every(Boolean)) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    status.textContent = present.every(Boolean) ? 'App cache is ready. Reopen this app offline in this browser.' : 'Some app files are missing. Reconnect and reload to prepare offline access.';
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'redundant') status.textContent = 'The update could not be cached. Reconnect and reload to try again.';
      });
    });
  } catch (error) {
    console.info('Offline caching unavailable:', error);
    status.textContent = 'Offline cache could not be prepared. Reconnect and reload to try again.';
  }
}
function inQuietHours(now = new Date()) {
  const prefs = data?.reminderPreferences;
  if (!prefs?.quietEnabled) return false;
  const minutes = (value) => {
    const [hours, mins] = String(value).split(':').map(Number);
    return hours * 60 + mins;
  };
  const start = minutes(prefs.start || '22:00');
  const end = minutes(prefs.end || '07:00');
  const current = now.getHours() * 60 + now.getMinutes();
  return start < end ? current >= start && current < end : current >= start || current < end;
}
function setupReminderPreferences() {
  const prefs = data.reminderPreferences || {};
  document.querySelector('#pause-reminders').checked = Boolean(prefs.paused);
  document.querySelector('#quiet-enabled').checked = Boolean(prefs.quietEnabled);
  document.querySelector('#quiet-start').value = prefs.start || '22:00';
  document.querySelector('#quiet-end').value = prefs.end || '07:00';
  document.querySelector('#reminder-settings').addEventListener('submit', async (event) => {
    event.preventDefault();
    const next = {
      paused: document.querySelector('#pause-reminders').checked,
      quietEnabled: document.querySelector('#quiet-enabled').checked,
      start: document.querySelector('#quiet-start').value,
      end: document.querySelector('#quiet-end').value
    };
    const status = document.querySelector('#reminder-settings-status');
    if (next.quietEnabled && next.start === next.end) { status.textContent = 'Choose different start and end times.'; return; }
    const previous = data.reminderPreferences;
    data.reminderPreferences = next;
    if (!await saveData()) { data.reminderPreferences = previous; status.textContent = 'Could not save preferences.'; return; }
    status.textContent = 'Preferences saved on this device.';
    void processDueItems();
  });
}
let reschedulingId = null;
const localDayOf = (value) => {
  if (typeof value !== 'string') return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : dateKey(date);
};
const plannedDay = (item) => item.date || (item.when === 'today' ? localDayOf(item.created) : '');
function stateAtPeriodEnd(item, end) {
  const history = (item.history || []).filter((entry) => localDayOf(entry.at)).slice().sort((a, b) => new Date(a.at) - new Date(b.at));
  const after = history.find((entry) => localDayOf(entry.at) > end);
  const before = history.filter((entry) => localDayOf(entry.at) <= end).pop();
  return after?.previousState || before?.state || item.state;
}
function recordEvent(item, kind, previousPlan, previousState) {
  item.updated = new Date().toISOString();
  if (!Array.isArray(item.history)) item.history = [];
  item.history.push({ state: item.state, at: item.updated, kind, ...(previousState ? { previousState } : {}), ...(previousPlan ? { previousPlan } : {}), plan: { when: item.when, date: plannedDay(item), remindAt: item.remindAt || null } });
}
function saveData() {
  if (!storageReady || !data) return Promise.resolve(false);
  const revision = ++saveRevision;
  const status = document.querySelector('#sync-state');
  status.querySelector('span').textContent = 'Saving…';
  status.title = 'Saving your data on this device…';
  let snapshot;
  try { snapshot = JSON.stringify(data); }
  catch (error) { console.error('PersonioOMG could not prepare a safe local snapshot.', error); showToast('This change could not be saved. Your previous saved copy is still safe.'); return Promise.resolve(false); }
  return PersonioStorage.save(snapshot).then((result) => {
    if (revision === saveRevision) {
      status.querySelector('span').textContent = 'Saved on this device';
      rescueSnapshot = null;
      document.querySelector('#save-warning').classList.add('hidden');
    }
    void syncPushSchedule();
    if (revision === saveRevision) {
      const size = (bytes) => bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
      status.title = result.compressed
        ? `Saved on this device · lossless compression reduced ${size(result.rawBytes)} to ${size(result.storedBytes)}`
        : `Saved on this device · ${size(result.storedBytes)} stored without losing any detail`;
    }
    return true;
  }).catch((error) => {
    if (revision === saveRevision) rescueSnapshot = snapshot;
    console.error('PersonioOMG could not save this change.', error);
    if (revision === saveRevision) status.title = 'Save failed. Your last confirmed copy is still on this device.';
    if (revision === saveRevision) status.querySelector('span').textContent = 'Save failed';
    const warning = document.querySelector('#save-warning');
    warning.querySelector('span').textContent = error.message || 'Your latest changes could not be saved.';
    warning.classList.remove('hidden');
    showToast('This change could not be saved. Your previous saved copy is still safe.');
    return false;
  });
}
function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function showToast(message) {
  const node = document.querySelector('#toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2300);
}
function exportLocalData(rescue = false) {
  const backup = { format: 'personiomg-backup', version: 1, exportedAt: new Date().toISOString(), data: rescue && rescueSnapshot ? JSON.parse(rescueSnapshot) : data };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `personiomg-backup-${todayKey()}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('Your backup file is ready. Choose a safe place to keep it.');
}
function validateBackup(backup) {
  if (!backup || backup.format !== 'personiomg-backup' || backup.version !== 1 || !backup.data || typeof backup.data !== 'object' || !Array.isArray(backup.data.items)) {
    throw new Error('This does not look like a supported PersonioOMG backup. Your current data is unchanged.');
  }
  const ids = new Set();
  for (const item of backup.data.items) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id || typeof item.title !== 'string' || !item.title.trim()) {
      throw new Error('A commitment in this backup is incomplete. Your current data is unchanged.');
    }
    if (!['action', 'guardrail', 'remember', 'practice'].includes(item.type) || !['open', 'started', 'done', 'partly', 'moved', 'protected', 'changed', 'blocked', 'skipped', 'cancelled'].includes(item.state)) {
      throw new Error('A commitment in this backup uses an unsupported type or status. Your current data is unchanged.');
    }
    if (ids.has(item.id)) throw new Error('This backup contains duplicate commitment IDs. Your current data is unchanged.');
    ids.add(item.id);
    if (item.history !== undefined && !Array.isArray(item.history)) throw new Error('A commitment history in this backup is invalid. Your current data is unchanged.');
  }
  return backup.data;
}
async function restoreLocalData(file) {
  try {
    const backup = JSON.parse(await file.text());
    const restored = validateBackup(backup);
    if (!window.confirm(`Restore ${restored.items.length} commitment${restored.items.length === 1 ? '' : 's'} from this backup? This replaces the data currently saved on this device.`)) return;
    const previous = data;
    data = restored;
    if (!await saveData()) {
      data = previous;
      renderToday(); renderReview();
      return;
    }
    renderToday(); renderReview();
    document.querySelector('#data-dialog').close();
    showToast('Backup restored. Your commitments and history are back.');
  } catch (error) {
    console.error('PersonioOMG could not restore this backup.', error);
    showToast(error instanceof SyntaxError ? 'This file is not valid JSON. Your current data is unchanged.' : error.message || 'The backup could not be restored. Your current data is unchanged.');
  }
}
async function recoverLocalCopy(source = 'previous') {
  if (typeof source !== 'string') source = 'previous';
  if (!window.confirm('Recover this local copy? This replaces the current saved copy. The replaced copy is retained for recovery.')) return;
  try {
    await PersonioStorage.recoverPrevious(source);
    location.reload();
  } catch (error) {
    const status = document.querySelector('#recovery-status');
    if (status) status.textContent = error.message;
    showToast(error.message);
  }
}
function showView(name) {
  if (name !== 'capture' && editingItemId) resetCaptureForm();
  document.querySelectorAll('.view').forEach((view) => view.classList.toggle('active', view.id === `view-${name}`));
  document.querySelectorAll('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === name));
  if (name === 'capture' && window.matchMedia('(pointer: fine)').matches) setTimeout(() => document.querySelector('#commitment-title').focus({ preventScroll: true }), 120);
  if (name === 'review') renderReview();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}
function itemMeta(item) {
  const day = plannedDay(item);
  const plannedDate = day && day !== todayKey() ? formatDateKey(day, { weekday: 'short', month: 'short', day: 'numeric' }) : item.when === 'week' && !day ? 'This week' : item.when === 'inbox' ? 'No fixed time' : item.time || 'Today';
  if (item.type === 'guardrail') return item.date ? `Boundary · ${plannedDate}` : 'A boundary you chose to protect';
  if (item.type === 'remember') return item.when === 'inbox' ? 'Keep visible · no fixed time' : item.date ? `Revisit · ${plannedDate}` : 'A thought to revisit';
  const when = item.date || (day && day !== todayKey()) ? plannedDate : item.time || (item.when === 'week' ? 'This week' : item.when === 'inbox' ? 'No fixed time' : 'Today');
  return `${typeNames[item.type]} · ${when}`;
}
function commitmentArt(item) {
  const title = item.title.toLowerCase();
  if (/wash|cloth|laundry/.test(title)) return ['laundry', '<path d="M8 12.5 12 10l4 2.5v7H8z"/><path d="M9.5 12.5h5M10 16h4"/><path d="M6.5 9.5c-.8-.8-.8-1.7 0-2.5M17.5 9.5c.8-.8.8-1.7 0-2.5M12 7V5"/><circle cx="12" cy="16" r="1.4"/>'];
  if (/reply|message|text|email|call|contact/.test(title)) return ['message', '<path d="M5.5 6.5h13v9h-7l-4 3v-3h-2z"/><path d="M8.5 10h7M8.5 12.5h4.5"/><circle cx="17.5" cy="17.5" r="2.5"/>'];
  if (/read|lecture|study|class|assignment|exam|revise|notes/.test(title)) return ['study', '<path d="M5.5 7.5c2.7-.8 4.8-.3 6.5 1.2v10c-1.7-1.5-3.8-2-6.5-1.2z"/><path d="M18.5 7.5c-2.7-.8-4.8-.3-6.5 1.2v10c1.7-1.5 3.8-2 6.5-1.2z"/><path d="M8 11h2M8 13.5h2M14 11h2M14 13.5h2"/>'];
  if (/guitar|practi[cs]e|rehears|workout|train|exercise/.test(title)) return ['practice', '<path d="M15.5 5.5 18.5 8.5M14 7l3 3M8.5 13.5l5-5 3 3-5 5"/><path d="M8 13c-2.5-.5-4.5 1-4.5 3.5S5 20 7 19s3-3 1-5.5z"/><path d="m16.5 7.5 2-2"/>'];
  if (/money|save|spend|transport|budget|pay|cash/.test(title) || item.type === 'guardrail') return ['money', '<rect x="5" y="8" width="14" height="10" rx="2"/><path d="M5 10h14M8 6.5l8-2"/><circle cx="14.5" cy="13.5" r="1.5"/><path d="M7.5 15h2"/>'];
  if (/pray|church|service|faith|bible|worship/.test(title)) return ['faith', '<path d="M12 4.5v15M8.5 8h7"/><path d="M6 19.5h12M7 16.5h10"/><path d="m6 19.5 2-3M18 19.5l-2-3"/>'];
  if (/buy|shop|market|grocer|food|cook/.test(title)) return ['errand', '<path d="M6.5 9h11l1 10h-13z"/><path d="m9 9 3-4 3 4M9.5 12v4M14.5 12v4"/>'];
  if (item.type === 'remember') return ['remember', '<path d="M8 17h8M9 20h6M8 14c-1.1-.9-1.8-2.2-1.8-3.8a5.8 5.8 0 1 1 11.6 0c0 1.6-.7 2.9-1.8 3.8-.7.6-1 1.2-1 2H9c0-.8-.3-1.4-1-2z"/><path d="M12 2.8v1.5M4.5 6l1.2.7M19.5 6l-1.2.7"/>'];
  return ['action', '<circle cx="12" cy="12" r="7.5"/><path d="m8.5 12 2.3 2.3 4.8-5"/>'];
}
function createCard(item, index = 0) {
  const card = document.createElement('button');
  card.type = 'button';
  const [artKind, art] = commitmentArt(item);
  card.className = `commitment-card type-${item.type} art-${artKind}`;
  card.style.animationDelay = `${Math.min(index * 45, 180)}ms`;
  const isDue = item.remindAt && !item.promptedAt && new Date(item.remindAt).getTime() <= Date.now() && !['done', 'cancelled', 'skipped'].includes(item.state);
  const statusInfo = isDue ? ['due', 'Ready for a check-in'] : item.state === 'open' && item.promptedAt ? ['due', 'Check-in sent · still open'] : ({ protected: ['protected', 'Protected'], started: ['started', 'Started'], done: ['done', 'Done'], partly: ['partly', 'Partly done'], moved: ['moved', 'Moved'], blocked: ['blocked', 'Blocked'], skipped: ['skipped', 'Skipped'], cancelled: ['cancelled', 'Cancelled'], changed: ['changed', 'Changed'], open: ['open', 'Still open'] }[item.state] || null);
  const status = statusInfo ? `<span class="status-tag status-${statusInfo[0]}">${statusInfo[1]}</span>` : '';
  card.innerHTML = `<span class="commit-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${art}</svg></span><span class="commit-copy"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(itemMeta(item))}</span>${status}</span><span class="commit-chevron" aria-hidden="true">›</span>`;
  card.addEventListener('click', () => openItem(item.id));
  return card;
}
function attentionReason(item, now = Date.now()) {
  if (['done', 'cancelled', 'skipped', 'protected'].includes(item.state) || item.type === 'guardrail') return '';
  const day = plannedDay(item);
  if (day && day < todayKey()) return 'Planned for an earlier day';
  const due = item.remindAt ? Date.parse(item.remindAt) : NaN;
  if (Number.isFinite(due) && due <= now) return 'Your planned start time has arrived';
  if (item.state === 'started' || item.state === 'partly') return 'You already made a start';
  if (item.state === 'blocked') return 'Your plan needs a next step';
  if (day === todayKey()) return 'Planned for today';
  return '';
}
function nextAttention(items) {
  const rank = (item) => {
    const reason = attentionReason(item);
    if (!reason) return Infinity;
    if (plannedDay(item) && plannedDay(item) < todayKey()) return 0;
    if (item.remindAt && Date.parse(item.remindAt) <= Date.now()) return 1;
    if (['started', 'partly'].includes(item.state)) return 2;
    if (item.state === 'blocked') return 3;
    return 4;
  };
  return items.filter((item) => attentionReason(item)).sort((a, b) => rank(a) - rank(b) ||
    (plannedDay(a) || '9999').localeCompare(plannedDay(b) || '9999') ||
    (a.remindAt || '9999').localeCompare(b.remindAt || '9999'))[0];
}
function renderToday() {
  document.querySelector('#today-review-link').firstChild.textContent = data.dayClosures?.[todayKey()] ? 'View today’s closed review ' : 'Review or close today ';
  document.querySelector('#first-steps').classList.toggle('hidden', data.welcomeSeen === true || data.items.length > 0);
  const now = new Date();
  const hour = now.getHours();
  document.querySelector('#today-heading').innerHTML = `${hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}<span class="sun-dot">.</span>`;
  document.querySelector('#today-date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase();
  const active = data.items.filter((item) => plannedDay(item) === todayKey() && !['cancelled', 'skipped'].includes(item.state));
  const actionable = nextAttention(data.items);
  const focusTitle = document.querySelector('#focus-title');
  const focusSubtitle = document.querySelector('#focus-subtitle');
  const focusAction = document.querySelector('#focus-action');
  if (actionable) {
    focusTitle.textContent = actionable.title;
    focusSubtitle.textContent = attentionReason(actionable);
    focusAction.disabled = false;
    focusAction.setAttribute('aria-label', 'Open next commitment');
    focusAction.onclick = () => openItem(actionable.id);
  } else {
    focusTitle.textContent = 'You have room to breathe';
    focusSubtitle.textContent = 'Add a commitment whenever you’re ready.';
    focusAction.disabled = false;
    focusAction.setAttribute('aria-label', 'Add a commitment');
    focusAction.onclick = () => showView('capture');
  }
  document.querySelector('#today-count').textContent = `${active.length}`;
  const list = document.querySelector('#today-list');
  list.replaceChildren(...active.filter((item) => item.type !== 'guardrail').map(createCard));
  document.querySelector('#today-empty').classList.toggle('hidden', active.some((item) => item.type !== 'guardrail'));
  const keep = data.items.filter((item) => (plannedDay(item) !== todayKey() || item.type === 'guardrail') && !['cancelled', 'skipped', 'done'].includes(item.state));
  const keepList = document.querySelector('#keep-visible-list');
  keepList.replaceChildren(...keep.map(createCard));
  document.querySelector('#keep-visible-wrap').classList.toggle('hidden', keep.length === 0);
}
function openItem(id, isDuePrompt = false) {
  const item = data.items.find((candidate) => candidate.id === id);
  if (!item) return;
  const dialog = document.querySelector('#commitment-dialog');
  const guardrail = item.type === 'guardrail';
  const [artKind, art] = commitmentArt(item);
  const dialogIcon = document.querySelector('#dialog-icon');
  dialogIcon.className = `dialog-icon art-${artKind}`;
  dialogIcon.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${art}</svg>`;
  document.querySelector('#dialog-type-label').textContent = typeNames[item.type].toUpperCase();
  document.querySelector('#dialog-title').textContent = item.title;
  document.querySelector('#dialog-note').textContent = isDuePrompt
    ? `You planned to start by ${formatTime(item.remindAt)}. Ready to begin, adjust the plan, or leave this visible for later?`
    : item.note || (guardrail ? 'A boundary you chose for yourself.' : itemMeta(item));
  const actions = document.querySelector('#dialog-actions');
  const standard = [['started', 'Start now'], ['done', 'Mark done'], ['partly', 'Partly done'], ['moved', 'Adjust the plan'], ['smaller', 'Make it smaller'], ['open', 'Keep visible'], ['blocked', 'Mark blocked'], ['skipped', 'Skip for now'], ['cancelled', 'Archive commitment']];
  let options = guardrail ? [['protected', item.state === 'protected' ? 'Still protected' : 'Mark as protected'], ['broken', 'This boundary changed'], ['cancelled', 'Archive commitment']] : standard;
  if (!guardrail && ['started', 'partly'].includes(item.state)) {
    options = [['done', 'Mark done'], ...(item.state === 'started' ? [['partly', 'Partly done']] : []), ['moved', 'Adjust the plan'],
      ...standard.filter(([state]) => !['done', 'partly', 'moved'].includes(state))];
  } else if (!guardrail && ['done', 'skipped', 'cancelled'].includes(item.state)) {
    options = [['open', 'Reopen commitment'], ['moved', 'Plan a new date'], ...standard.filter(([state]) => !['open', 'moved'].includes(state))];
  } else if (!guardrail && attentionReason(item) === 'Planned for an earlier day') {
    options = [['started', 'Start now'], ['moved', 'Choose a new date'], ['done', 'Mark done'], ...standard.filter(([state]) => !['started', 'moved', 'done'].includes(state))];
  }
  const primaryActions = document.createElement('div');
  primaryActions.className = 'primary-outcomes';
  const moreActions = document.createElement('details');
  moreActions.className = 'more-outcomes';
  const summary = document.createElement('summary');
  summary.textContent = 'More options';
  const moreList = document.createElement('div');
  moreActions.append(summary, moreList);
  options.forEach(([state, label], index) => {
    const button = document.createElement('button');
    button.type = 'button'; button.textContent = label; button.classList.add(`action-${state}`);
    button.addEventListener('click', async () => {
      if (state === 'moved') { dialog.close(); openReschedule(item.id); }
      else if (await resolveItem(item.id, state)) dialog.close();
    });
    (guardrail || index < 3 ? primaryActions : moreList).append(button);
  });
  actions.replaceChildren(primaryActions, ...(moreList.childElementCount ? [moreActions] : []));
  const editButton = document.createElement('button');
  editButton.type = 'button';
  editButton.className = 'dialog-edit-button';
  editButton.textContent = 'Edit commitment';
  editButton.addEventListener('click', () => { dialog.close(); editCommitment(item.id); });
  actions.prepend(editButton);
  const history = document.querySelector('#activity-history');
  const activity = document.querySelector('#activity-list');
  const events = (item.history || []).slice().reverse();
  history.hidden = !events.length;
  history.open = false;
  activity.replaceChildren(...events.map((entry) => {
    const row = document.createElement('li');
    const date = localDayOf(entry.at);
    const kind = entry.kind === 'rescheduled' && entry.plan?.date ? `Plan moved to ${formatDateKey(entry.plan.date, { month: 'short', day: 'numeric', year: 'numeric' })}` : entry.kind === 'archived' ? 'Archived' : entry.kind === 'created' ? 'Created' : entry.kind === 'edited' ? 'Edited' : `Status: ${entry.state}`;
    row.textContent = `${date ? formatDateKey(date, { month: 'short', day: 'numeric', year: 'numeric' }) : 'Earlier'} · ${kind}`;
    return row;
  }));
  dialog.showModal();
}
function editCommitment(id) {
  const item = data.items.find((candidate) => candidate.id === id);
  if (!item) return;
  editingItemId = item.id;
  document.querySelector('#capture-details').open = true;
  selectedType = item.type;
  document.querySelector('#commitment-title').value = item.title;
  document.querySelector('#commitment-note').value = item.note || '';
  document.querySelector('#commitment-when').value = item.date && item.when === 'date' ? 'date' : item.when || 'inbox';
  document.querySelector('#commitment-date').value = item.date || '';
  document.querySelector('#commitment-time').value = item.remindAt
    ? (() => { const date = new Date(item.remindAt); return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`; })()
    : '';
  document.querySelector('#device-notification').checked = Boolean(item.deviceNotification);
  document.querySelectorAll('.type-card').forEach((button) => {
    const selected = button.dataset.type === selectedType;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  document.querySelector('#capture-heading').textContent = 'Edit commitment';
  document.querySelector('#capture-kicker').textContent = 'UPDATE THE DETAILS';
  document.querySelector('#capture-intro').textContent = 'Change anything that needs updating, then save your commitment.';
  document.querySelector('#capture-submit-label').textContent = 'Save changes';
  updateScheduleFields();
  updateReminderPreview();
  showView('capture');
}
function resetCaptureForm() {
  document.querySelector('#capture-form').reset();
  document.querySelector('#capture-details').open = false;
  editingItemId = null;
  selectedType = 'action';
  document.querySelector('#capture-heading').innerHTML = 'What do you want<br>to keep close?';
  document.querySelector('#capture-kicker').textContent = 'QUICK CAPTURE';
  document.querySelector('#capture-intro').textContent = 'Write it in your own words. The details can wait.';
  document.querySelector('#capture-submit-label').textContent = 'Save commitment';
  document.querySelectorAll('.type-card').forEach((button) => {
    const selected = button.dataset.type === 'action';
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  updateScheduleFields();
  updateReminderPreview();
}
async function resolveItem(id, state) {
  const item = data.items.find((candidate) => candidate.id === id);
  if (!item) return;
  const itemIndex = data.items.indexOf(item);
  const previous = JSON.parse(JSON.stringify(item));
  if (state === 'smaller') { item.state = 'open'; item.note = item.note ? `${item.note} · Try a smaller first step.` : 'Try a smaller first step.'; }
  else if (state === 'broken') { item.state = 'changed'; }
  else { item.state = state; }
  recordEvent(item, state === 'cancelled' ? 'archived' : 'status', null, previous.state);
  const saved = await saveData();
  if (!saved) {
    data.items[itemIndex] = previous;
    renderToday(); renderReview();
    return false;
  }
  renderToday(); renderReview();
  const messages = { started: 'You’re underway. One step at a time.', done: 'Marked done. Glad that’s settled.', partly: 'Progress saved. You can return when ready.', moved: 'Moved to this week. It will stay visible.', smaller: 'A smaller first step is ready.', open: 'Kept in view for when you’re ready.', protected: 'Your boundary is marked protected.', broken: 'Boundary updated. You remain in control.', blocked: 'Marked blocked. You can choose a next step later.', skipped: 'Skipped for now. No judgement.', cancelled: 'Archived and removed from your active list.' };
  showToast(messages[state] || 'Saved.');
  return true;
}
function openReschedule(id) {
  const item = data.items.find((candidate) => candidate.id === id);
  if (!item) return;
  reschedulingId = id;
  const date = document.querySelector('#reschedule-date');
  date.min = todayKey();
  date.value = plannedDay(item) >= todayKey() ? plannedDay(item) : todayKey();
  document.querySelector('#reschedule-time').value = '';
  document.querySelector('#reschedule-description').textContent = `Choose when to return to “${item.title}”. Your previous plan stays in its history.`;
  document.querySelector('#reschedule-dialog').showModal();
}
async function saveReschedule(event) {
  event.preventDefault();
  const item = data.items.find((candidate) => candidate.id === reschedulingId);
  const date = document.querySelector('#reschedule-date').value;
  const time = document.querySelector('#reschedule-time').value;
  if (!item || !date || date < todayKey()) return;
  const previous = JSON.parse(JSON.stringify(item));
  const previousPlan = { when: item.when, date: plannedDay(item), remindAt: item.remindAt || null };
  item.when = date === todayKey() ? 'today' : 'date';
  item.date = date;
  item.state = 'moved';
  delete item.promptedAt; delete item.remindAt; delete item.time;
  if (time) { item.remindAt = new Date(`${date}T${time}:00`).toISOString(); item.time = formatTime(item.remindAt); }
  recordEvent(item, 'rescheduled', previousPlan, previous.state);
  if (!await saveData()) { Object.keys(item).forEach((key) => delete item[key]); Object.assign(item, previous); return; }
  document.querySelector('#reschedule-dialog').close();
  reschedulingId = null;
  renderToday(); renderReview();
  showToast('New plan saved. Your earlier plan is in the history.');
}
function showArchive() {
  const list = document.querySelector('#archive-list');
  const archived = data.items.filter((item) => item.state === 'cancelled');
  list.replaceChildren(...archived.map((item) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `Restore · ${item.title}`;
    button.addEventListener('click', async () => {
      const archivedEvent = [...(item.history || [])].reverse().find((entry) => entry.kind === 'archived');
      const state = archivedEvent?.previousState && archivedEvent.previousState !== 'cancelled' ? archivedEvent.previousState : item.type === 'guardrail' ? 'protected' : 'open';
      if (await resolveItem(item.id, state)) { showArchive(); showToast('Commitment restored from the archive.'); }
    });
    return button;
  }));
  if (!archived.length) { const note = document.createElement('p'); note.textContent = 'Your archive is empty.'; list.append(note); }
  const dialog = document.querySelector('#archive-dialog');
  if (!dialog.open) { document.querySelector('#data-dialog').close(); dialog.showModal(); }
}
function formatTime(value) {
  if (!value) return 'your chosen time';
  return new Date(value).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
async function sendDeviceNotification(item) {
  if (!item.deviceNotification || !('Notification' in window) || Notification.permission !== 'granted') return;
  try {
    const registration = await navigator.serviceWorker?.ready;
    if (registration) {
      await registration.showNotification(`Ready for ${item.title}?`, {
        body: `You planned to start by ${formatTime(item.remindAt)}. Open PersonioOMG to start, adjust, or keep it visible.`,
        icon: './icon.svg',
        tag: `personiomg-${item.id}`,
        actions: [{ action: 'start', title: 'Start now' }, { action: 'adjust', title: 'Adjust plan' }],
        data: { itemId: item.id }
      });
    }
  } catch (error) { console.info('System notification could not be shown.', error); }
}
async function processDueItems() {
  if (!data || dueProcessing || Date.now() - lastCheckInAt < 60000 || data.reminderPreferences?.paused || inQuietHours() || document.visibilityState !== 'visible' ||
      document.querySelector('dialog[open]') || document.querySelector('#view-capture').classList.contains('active')) return;
  dueProcessing = true;
  try {
  const now = Date.now();
  const dueItems = data.items.filter((item) => item.remindAt && !item.promptedAt && new Date(item.remindAt).getTime() <= now &&
    !['done', 'cancelled', 'skipped', 'protected', 'started', 'partly'].includes(item.state) &&
    now - Date.parse(item.remindAt) <= 15 * 60 * 1000)
    .sort((a, b) => Date.parse(a.remindAt) - Date.parse(b.remindAt)).slice(0, 1);
  if (!dueItems.length) return;
  const dueTimes = dueItems.map((item) => item.promptedAt);
  dueItems.forEach((item) => {
    item.promptedAt = new Date().toISOString();
  });
  if (!await saveData()) {
    dueItems.forEach((item, index) => {
      if (dueTimes[index] === undefined) delete item.promptedAt;
      else item.promptedAt = dueTimes[index];
    });
    return;
  }
  dueItems.forEach((item) => { void sendDeviceNotification(item); });
  lastCheckInAt = Date.now();
  renderToday(); renderReview();
  openItem(dueItems[0].id, true);
  } finally {
    dueProcessing = false;
  }
}
function getReviewBounds() {
  const today = todayKey();
  if (reviewPeriod === 'week') {
    const start = dateFromKey(today);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    const end = new Date(start);
    end.setDate(end.getDate() + 6);
    return { start: dateKey(start), end: dateKey(end), title: 'THIS WEEK', label: `${formatDateKey(dateKey(start), { month: 'short', day: 'numeric' })} – ${formatDateKey(dateKey(end), { month: 'short', day: 'numeric' })}` };
  }
  if (reviewPeriod === 'month') {
    const start = dateFromKey(today);
    start.setDate(1);
    const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
    return { start: dateKey(start), end: dateKey(end), title: 'THIS MONTH', label: formatDateKey(dateKey(start), { month: 'long', year: 'numeric' }) };
  }
  if (reviewPeriod === 'custom') {
    const selected = reviewCustomDate || today;
    return { start: selected, end: selected, title: 'SELECTED DATE', label: formatDateKey(selected, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) };
  }
  return { start: today, end: today, title: 'TODAY’S COMMITMENTS', label: formatDateKey(today, { weekday: 'short', month: 'short', day: 'numeric' }) };
}
function happenedInReviewPeriod(item, bounds) {
  const activityDays = [localDayOf(item.created), plannedDay(item), localDayOf(item.updated), ...(Array.isArray(item.history) ? item.history.flatMap((entry) => [localDayOf(entry.at), entry.plan?.date, entry.previousPlan?.date]) : [])].filter(Boolean);
  return activityDays.some((day) => day >= bounds.start && day <= bounds.end);
}
function renderReview() {
  const bounds = getReviewBounds();
  const closure = bounds.start === bounds.end ? data.dayClosures?.[bounds.start] : null;
  const outcomes = closure ? new Map(closure.outcomes.map((entry) => [entry.id, entry.state])) : null;
  const items = data.items.filter((item) => outcomes ? outcomes.has(item.id) : happenedInReviewPeriod(item, bounds));
  const reportItems = items.map((item) => ({ ...item, state: outcomes ? outcomes.get(item.id) : stateAtPeriodEnd(item, bounds.end) }));
  const counts = { done: 0, started: 0, partly: 0, moved: 0, protected: 0, blocked: 0, skipped: 0, cancelled: 0, changed: 0, open: 0 };
  reportItems.forEach((item) => {
    if (item.state === 'done') counts.done++;
    else if (item.state === 'started') counts.started++;
    else if (item.state === 'partly') counts.partly++;
    else if (item.state === 'moved') counts.moved++;
    else if (item.state === 'protected') counts.protected++;
    else if (item.state === 'blocked') counts.blocked++;
    else if (item.state === 'skipped') counts.skipped++;
    else if (item.state === 'cancelled') counts.cancelled++;
    else if (item.state === 'changed') counts.changed++;
    else counts.open++;
  });
  document.querySelector('#review-total').textContent = String(items.length);
  const progress = document.querySelector('#review-progress');
  progress.textContent = counts.done
    ? `${counts.done} finished · ${counts.started + counts.partly} started or partly done · ${counts.open + counts.blocked + counts.moved + counts.changed} still to consider`
    : `${counts.started + counts.partly} started or partly done · ${counts.open + counts.blocked + counts.moved + counts.changed} still to consider`;
  const reportHeading = reviewPeriod === 'week' ? 'Your week, gently<br>in review.' : reviewPeriod === 'month' ? 'Your month, gently<br>in review.' : reviewPeriod === 'custom' ? 'A date, gently<br>in review.' : 'Your day, gently<br>in review.';
  document.querySelector('#review-heading').innerHTML = reportHeading;
  document.querySelector('#review-intro').textContent = reviewPeriod === 'today' ? 'A clear picture of what happened. No score, no judgement.' : 'A clear picture of commitments in this period. No score, no judgement.';
  document.querySelector('#review-date').textContent = bounds.label;
  document.querySelector('#review-summary-heading').textContent = bounds.title;
  document.querySelector('#review-custom-date-wrap').classList.toggle('hidden', reviewPeriod !== 'custom');
  document.querySelector('#review-custom-date').value = reviewCustomDate;
  document.querySelectorAll('[data-period]').forEach((button) => {
    const selected = button.dataset.period === reviewPeriod;
    button.classList.toggle('selected', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
  document.querySelector('#reflection-box').classList.toggle('hidden', reviewPeriod !== 'today');
  const closed = data.dayClosures?.[todayKey()];
  document.querySelector('#reopen-day').classList.toggle('hidden', reviewPeriod !== 'today' || !closed);
  document.querySelector('#close-review').textContent = reviewPeriod === 'today' ? (closed ? 'Return to Today →' : 'Close the day →') : 'Back to Today →';
  const closeNote = document.querySelector('#day-close-note');
  closeNote.classList.toggle('hidden', reviewPeriod !== 'today');
  closeNote.textContent = closed
    ? `Day closed at ${formatTime(closed.closedAt)}. Your review is saved. Unfinished commitments remain available in Today or Keep close.`
    : 'Close the day to save a record of today’s outcomes. Unfinished commitments stay available for you to start, reschedule, or leave open.';
  const labels = [['done', 'Done', counts.done], ['started', 'Started', counts.started], ['partly', 'Partly done', counts.partly], ['moved', 'Moved', counts.moved], ['protected', 'Protected', counts.protected], ['blocked', 'Blocked', counts.blocked], ['skipped', 'Skipped', counts.skipped], ['cancelled', 'Archived', counts.cancelled], ['changed', 'Changed', counts.changed], ['open', 'Open', counts.open]];
  const breakdown = document.querySelector('#review-breakdown');
  const present = labels.filter(([, , count]) => count > 0);
  breakdown.replaceChildren(...present.map(([key, label, count]) => { const bar = document.createElement('span'); bar.className = `summary-segment status-${key}`; bar.title = `${label}: ${count}`; bar.setAttribute('aria-hidden', 'true'); bar.style.flex = String(count); return bar; }));
  const legend = document.querySelector('#review-legend');
  legend.replaceChildren(...present.map(([key, label, count]) => { const entry = document.createElement('span'); entry.className = 'legend-item'; entry.innerHTML = `<i class="legend-dot status-${key}"></i>${escapeHtml(label)} <b>${count}</b>`; return entry; }));
  const remaining = reportItems.filter((item) => !['done', 'cancelled', 'skipped', 'protected'].includes(item.state));
  const allList = document.querySelector('#review-all-list');
  allList.replaceChildren(...reportItems.map(createCard));
  if (!items.length) allList.textContent = 'No commitments recorded in this period.';
  const list = document.querySelector('#review-open-list');
  list.replaceChildren(...remaining.map(createCard));
  if (remaining.length === 0) list.innerHTML = '<p class="intro">Nothing needs carrying forward right now.</p>';
  const reflection = document.querySelector('#reflection-note');
  if (document.activeElement !== reflection) reflection.value = data.reflectionsByDate?.[todayKey()] || '';
}
async function closeReview() {
  if (reviewPeriod !== 'today') { showView('today'); return; }
  const day = todayKey();
  if (data.dayClosures?.[day]) { showView('today'); return; }
  const previous = JSON.parse(JSON.stringify(data));
  const items = data.items.filter((item) => happenedInReviewPeriod(item, { start: day, end: day }));
  data.dayClosures ||= {};
  data.dayClosures[day] = {
    closedAt: new Date().toISOString(),
    outcomes: items.map((item) => ({ id: item.id, state: stateAtPeriodEnd(item, day) }))
  };
  data.reflectionsByDate ||= {};
  data.reflectionsByDate[day] = document.querySelector('#reflection-note').value;
  if (!await saveData()) { data = previous; renderReview(); return; }
  renderToday();
  renderReview();
  showView('today');
  showToast('Day closed. Your review is saved and unfinished commitments remain visible.');
}
async function reopenDay() {
  const day = todayKey();
  const previous = data.dayClosures?.[day];
  if (!previous) return;
  delete data.dayClosures[day];
  if (!await saveData()) { data.dayClosures[day] = previous; return; }
  renderToday(); renderReview();
  showToast('Day reopened. You can update and close the review again.');
}
async function handleCapture(event) {
  event.preventDefault();
  const titleInput = document.querySelector('#commitment-title');
  const title = titleInput.value.trim();
  if (!title) { titleInput.focus(); return; }
  const when = document.querySelector('#commitment-when').value;
  const time = document.querySelector('#commitment-time').value;
  const plannedDate = document.querySelector('#commitment-date').value;
  if (['week', 'date'].includes(when) && !plannedDate) {
    showToast('Choose a date for this commitment.');
    document.querySelector('#commitment-date').focus();
    return;
  }
  const day = when === 'today' ? todayKey() : ['week', 'date'].includes(when) ? plannedDate : '';
  const remindAt = day && time ? new Date(`${day}T${time}:00`).toISOString() : undefined;
  const note = document.querySelector('#commitment-note').value.trim();
  const deviceNotification = document.querySelector('#device-notification').checked;
  const wasEditing = Boolean(editingItemId);
  const item = editingItemId ? data.items.find((candidate) => candidate.id === editingItemId) : null;
  const itemIndex = item ? data.items.indexOf(item) : -1;
  const previous = item ? JSON.parse(JSON.stringify(item)) : null;
  const wasGuardrail = item?.type === 'guardrail';
  const previousReminder = item?.remindAt;
  if (item) {
    const previousPlan = { when: item.when, date: plannedDay(item), remindAt: item.remindAt || null };
    Object.assign(item, { title, type: selectedType, when, note, updated: new Date().toISOString() });
    if (['today', 'week', 'date'].includes(when)) item.date = day;
    else delete item.date;
    if (selectedType === 'guardrail') item.state = 'protected';
    else if (wasGuardrail && item.state === 'protected') item.state = 'open';
    if (day && time) {
      item.time = formatTime(remindAt);
      item.remindAt = remindAt;
      if (previousReminder !== remindAt) delete item.promptedAt;
    } else {
      delete item.time;
      delete item.remindAt;
      delete item.promptedAt;
    }
    if (deviceNotification) item.deviceNotification = true;
    else delete item.deviceNotification;
    recordEvent(item, 'edited', previousPlan, previous.state);
  } else {
    const createdItem = { id: makeId(), title, type: selectedType, when, note, state: selectedType === 'guardrail' ? 'protected' : 'open', created: todayKey(), ...(day ? { date: day } : {}), ...(remindAt ? { time: formatTime(remindAt), remindAt } : {}), ...(deviceNotification ? { deviceNotification: true } : {}) };
    recordEvent(createdItem, 'created');
    data.items.unshift(createdItem);
  }
  const saved = await saveData();
  if (!saved) {
    if (item) data.items[itemIndex] = previous;
    else data.items.shift();
    renderToday();
    renderReview();
    return;
  }
  const savedType = selectedType;
  resetCaptureForm();
  renderToday(); showView('today');
  showToast(wasEditing ? 'Changes saved.' : savedType === 'guardrail' ? 'Saved as a boundary to protect.' : 'Saved. You can shape the details later.');
}
function setType(button) {
  selectedType = button.dataset.type;
  document.querySelectorAll('.type-card').forEach((candidate) => { const selected = candidate === button; candidate.classList.toggle('selected', selected); candidate.setAttribute('aria-pressed', String(selected)); });
}

async function initializeApp() {
  installInterfaceIcons();
  try {
    const loaded = await PersonioStorage.load({
      legacyKey: STORAGE_KEY,
      fallback: { items: [], reflection: '', reviewDate: todayKey(), welcomeSeen: false }
    });
    data = loaded.state;
    if (!Array.isArray(data.items)) data.items = [];
    if (data.reflection && !data.reflectionsByDate) {
      data.reflectionsByDate = { [data.reviewDate || todayKey()]: data.reflection };
    }
    storageReady = true;
    const welcome = document.querySelector('#first-steps');
    welcome.classList.toggle('hidden', data.welcomeSeen === true || data.items.length > 0);
    const dismissWelcome = () => {
      data.welcomeSeen = true;
      welcome.classList.add('hidden');
      void saveData();
    };
    document.querySelector('#dismiss-welcome').addEventListener('click', dismissWelcome);
    document.querySelector('#welcome-later').addEventListener('click', dismissWelcome);
    const reminderNote = document.querySelector('#reminder-availability');
    if (!window.isSecureContext || !('PushManager' in window)) {
      reminderNote.textContent = 'In-app check-ins work while open. Device push requires a supported secure browser.';
    } else if (pushDevice()) {
      reminderNote.textContent = 'Push is configured on this device. Keep online to sync changes. In-app check-ins also work while open.';
    } else {
      reminderNote.textContent = 'In-app check-ins work while open. For closed-app reminders, enable push in Settings on a connected pilot server.';
    }
    const syncState = document.querySelector('#sync-state');
    const bytes = (value) => value < 1024 ? `${value} B` : `${(value / 1024).toFixed(1)} KB`;
    syncState.title = loaded.compressed
      ? `Saved on this device · lossless compression reduced ${bytes(loaded.rawBytes)} to ${bytes(loaded.storedBytes)}`
      : `Saved on this device · ${bytes(loaded.storedBytes)} stored without losing any detail`;
    renderToday();
    renderReview();
    document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => showView(button.dataset.view)));
    document.querySelectorAll('.type-card').forEach((button) => button.addEventListener('click', () => setType(button)));
    document.querySelector('#capture-form').addEventListener('submit', handleCapture);
    document.querySelector('#commitment-when').addEventListener('change', () => { updateScheduleFields(); updateReminderPreview(); });
    document.querySelector('#commitment-date').addEventListener('change', updateReminderPreview);
    document.querySelector('#commitment-time').addEventListener('input', updateReminderPreview);
    document.querySelector('#commitment-title').addEventListener('input', updateReminderPreview);
    document.querySelectorAll('[data-period]').forEach((button) => button.addEventListener('click', () => {
      reviewPeriod = button.dataset.period;
      if (reviewPeriod === 'custom' && !reviewCustomDate) reviewCustomDate = todayKey();
      renderReview();
    }));
    document.querySelector('#review-custom-date').addEventListener('change', (event) => {
      if (event.target.value) reviewCustomDate = event.target.value;
      renderReview();
    });
    document.querySelector('#demo-wash').addEventListener('click', () => {
      document.querySelector('#commitment-title').value = 'Wash clothes';
      document.querySelector('#commitment-time').value = '14:00';
      document.querySelector('#commitment-when').value = 'today';
      updateScheduleFields();
      document.querySelector('#commitment-title').focus();
      updateReminderPreview();
    });
    document.querySelector('#device-notification').addEventListener('change', async (event) => {
      if (!event.target.checked) return;
      if (!('Notification' in window) || !window.isSecureContext) {
        event.target.checked = false;
        showToast('Device notifications need a supported secure browser.');
        return;
      }
      try {
        const permission = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
        if (permission !== 'granted') { event.target.checked = false; showToast('No problem. PersonioOMG can still check in while open.'); }
      } catch { event.target.checked = false; showToast('Device notifications are unavailable here.'); }
    });
    updateScheduleFields();
    updateReminderPreview();
    document.querySelector('#commitment-dialog .dialog-close-row').addEventListener('submit', (event) => { event.preventDefault(); document.querySelector('#commitment-dialog').close(); });
    document.querySelector('#reflection-note').addEventListener('input', () => {
      data.reflectionsByDate ||= {};
      data.reflectionsByDate[todayKey()] = document.querySelector('#reflection-note').value;
      clearTimeout(reflectionSaveTimer);
      reflectionSaveTimer = setTimeout(() => saveData(), 450);
    });
    document.querySelector('#reflection-note').addEventListener('change', () => {
      clearTimeout(reflectionSaveTimer);
      reflectionSaveTimer = null;
      void saveData();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && reflectionSaveTimer) {
        clearTimeout(reflectionSaveTimer);
        reflectionSaveTimer = null;
        void saveData();
      }
    });
    document.querySelector('#close-review').addEventListener('click', () => { void closeReview(); });
    document.querySelector('#reopen-day').addEventListener('click', () => { void reopenDay(); });
    document.querySelector('#today-review-link').addEventListener('click', () => { reviewPeriod = 'today'; showView('review'); });
    document.querySelector('#profile-button').addEventListener('click', () => document.querySelector('#data-dialog').showModal());
    setupReminderPreferences();
    document.querySelector('#enable-push').addEventListener('click', enablePush);
    document.querySelector('#disable-push').addEventListener('click', disablePush);
    if (pushDevice()) void syncPushSchedule();
    document.querySelector('#show-archive').addEventListener('click', showArchive);
    document.querySelector('#reschedule-form').addEventListener('submit', saveReschedule);
    document.querySelector('#export-data').addEventListener('click', () => exportLocalData());
    document.querySelector('#recover-previous').addEventListener('click', () => recoverLocalCopy());
    document.querySelector('#recover-before').addEventListener('click', () => recoverLocalCopy('before-recovery'));
    document.querySelector('#restore-data').addEventListener('click', () => document.querySelector('#restore-file').click());
    document.querySelector('#restore-file').addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (file) await restoreLocalData(file);
    });
    window.addEventListener('online', () => { document.querySelector('#sync-state').classList.remove('offline'); });
    window.addEventListener('offline', () => { document.querySelector('#sync-state').classList.add('offline'); });
    void registerOfflineAccess();
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', (event) => {
        const message = event.data;
        if (message?.type !== 'OPEN_COMMITMENT' || typeof message.id !== 'string') return;
        const item = data.items.find((candidate) => candidate.id === message.id);
        if (!item) { showToast('This commitment is no longer on this device.'); return; }
        if (document.querySelector('dialog[open]') || document.querySelector('#view-capture').classList.contains('active')) {
          pendingCheckIn = message;
          document.querySelector('#pending-checkin').classList.remove('hidden');
          showToast('A check-in is waiting. Open it when you are ready.');
          return;
        }
        if (message.action === 'start') void resolveItem(item.id, 'started');
        else openItem(item.id, Boolean(item.remindAt));
      });
    }
    document.querySelector('#pending-checkin').addEventListener('click', () => {
      if (document.querySelector('dialog[open]') || document.querySelector('#view-capture').classList.contains('active')) {
        showToast('Finish your current work before opening the check-in.');
        return;
      }
      const item = data.items.find((candidate) => candidate.id === pendingCheckIn?.id);
      const action = pendingCheckIn?.action;
      pendingCheckIn = null;
      document.querySelector('#pending-checkin').classList.add('hidden');
      if (!item) { showToast('This commitment is no longer on this device.'); return; }
      if (action === 'start') void resolveItem(item.id, 'started');
      else openItem(item.id, Boolean(item.remindAt));
    });
    const incomingFocus = new URLSearchParams(location.search);
    const incomingId = incomingFocus.get('focus');
    if (incomingId) {
      const incomingAction = incomingFocus.get('action');
      const incomingItem = data.items.find((item) => item.id === incomingId);
      if (incomingItem && incomingAction === 'start') await resolveItem(incomingId, 'started');
      else if (incomingItem) openItem(incomingId, Boolean(incomingItem.remindAt));
      history.replaceState({}, '', location.pathname);
    }
    processDueItems();
    setInterval(processDueItems, 12000);
    window.addEventListener('focus', processDueItems);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') processDueItems(); });
    if (loaded.migrated) showToast('Your saved commitments were moved safely to on-device storage.');
  } catch (error) {
    console.error('PersonioOMG could not safely open saved data.', error);
    const screen = document.querySelector('#storage-error');
    screen.querySelector('p').textContent = error.message || 'Your saved data could not be opened. It has not been replaced.';
    screen.classList.remove('hidden');
    document.querySelector('#app').inert = true;
  }
}
void initializeApp();
document.querySelector('#recover-on-error').addEventListener('click', recoverLocalCopy);
document.querySelector('#rescue-export').addEventListener('click', () => exportLocalData(true));
function updateScheduleFields() {
  const when = document.querySelector('#commitment-when').value;
  const todayFields = document.querySelector('#today-schedule-fields');
  const weekDateField = document.querySelector('#week-date-field');
  const dateInput = document.querySelector('#commitment-date');
  const timeInput = document.querySelector('#commitment-time');
  const today = todayKey();
  const weekdayOffset = (dateFromKey(today).getDay() + 6) % 7;
  const lastDay = addDays(today, 6 - weekdayOffset);
  const hasDay = ['today', 'week', 'date'].includes(when);
  todayFields.classList.toggle('hidden', !hasDay);
  weekDateField.classList.toggle('hidden', !['week', 'date'].includes(when));
  dateInput.min = today;
  if (when === 'week') dateInput.max = lastDay; else dateInput.removeAttribute('max');
  dateInput.required = ['week', 'date'].includes(when);
  dateInput.disabled = !['week', 'date'].includes(when);
  document.querySelector('#week-date-help').textContent = when === 'week' ? `Choose a day from today through ${formatDateKey(lastDay, { weekday: 'long' })}.` : 'Choose any date from today onward.';
  if (dateInput.value && (dateInput.value < today || (when === 'week' && dateInput.value > lastDay))) dateInput.value = '';
  timeInput.disabled = !hasDay;
}
function updateReminderPreview() {
  const time = document.querySelector('#commitment-time').value;
  const when = document.querySelector('#commitment-when').value;
  const title = document.querySelector('#commitment-title').value.trim();
  const preview = document.querySelector('#preview-title');
  const button = document.querySelector('#preview-reminder');
  const notify = document.querySelector('#device-notification');
  if (!['today', 'week', 'date'].includes(when)) { preview.textContent = 'Choose a date to set a start-by time.'; button.disabled = true; notify.disabled = true; notify.checked = false; return; }
  button.disabled = !time;
  notify.disabled = !time;
  if (!time) { preview.textContent = 'Choose a start-by time to preview your check-in.'; notify.checked = false; return; }
  const parts = time.split(':').map(Number);
  const label = new Date(2000, 0, 1, parts[0], parts[1]).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  preview.textContent = `At ${label}, PersonioOMG will check in${title ? ` about “${title}”` : ''}.`;
}
function previewReminder() {
  const title = document.querySelector('#commitment-title').value.trim() || 'your commitment';
  const time = document.querySelector('#commitment-time').value;
  if (!time || document.querySelector('#commitment-when').value === 'inbox') return;
  const parts = time.split(':').map(Number);
  const label = new Date(2000, 0, 1, parts[0], parts[1]).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const dialog = document.querySelector('#commitment-dialog');
  const dialogIcon = document.querySelector('#dialog-icon');
  dialogIcon.className = 'dialog-icon';
  dialogIcon.textContent = '✦';
  document.querySelector('#dialog-type-label').textContent = `${label.toUpperCase()} · A GENTLE CHECK-IN`;
  document.querySelector('#dialog-title').textContent = `Ready to start ${title}?`;
  document.querySelector('#dialog-note').textContent = `You planned to start by ${label}. What would help now? Your commitment will stay open until you choose what happens next.`;
  const choices = [['Start now', 'I’m ready to begin'], ['Adjust the plan', 'Choose a different time or make it smaller'], ['Keep it visible', 'I’ll decide when I’m ready']];
  const actions = document.querySelector('#dialog-actions');
  actions.replaceChildren(...choices.map(([labelText, detail], index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.classList.add(['action-started', 'action-moved', 'action-open'][index]);
    button.innerHTML = `<strong>${escapeHtml(labelText)}</strong><span class="preview-choice-detail">${escapeHtml(detail)}</span>`;
    button.addEventListener('click', () => { dialog.close(); showToast(index === 0 ? 'That’s what the check-in is for.' : index === 1 ? 'You stay in control of the plan.' : 'It stays here until you’re ready.'); });
    return button;
  }));
  dialog.showModal();
}
document.querySelector('#preview-reminder').addEventListener('click', previewReminder);
