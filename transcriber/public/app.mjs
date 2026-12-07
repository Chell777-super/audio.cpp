import { icon, setIcon } from './icons.mjs';

const $ = id => document.getElementById(id);
const app = document.querySelector('.window');
if (new URLSearchParams(location.search).get('window') === 'mac') app.classList.add('mac-window');
const media = $('media');
const timeline = $('timeline-seek');
const preferences = {
  model: $('model'), vad: $('vad'), language: $('language')
};
let projects = [];
let item;
let activeRow = -1;
let inTrash = false;
let cardView = false;
let settingsOpen = false;
let busyImport = false;
let fallbackAudio = false;
let requestPatch = Promise.resolve();
let modelStates = {};
let jobId;
let jobTimer;
let jobState;
let editTarget;
let dragDepth = 0;
const languageLabels = {
  auto: 'Автоопределение', ru: 'Русский', en: 'Английский', de: 'Немецкий', fr: 'Французский',
  es: 'Испанский', it: 'Итальянский', pt: 'Португальский', uk: 'Украинский', be: 'Белорусский',
  kk: 'Казахский', pl: 'Польский', hy: 'Армянский', ar: 'Арабский', zh: 'Китайский',
  ja: 'Японский', ko: 'Корейский', tr: 'Турецкий', nl: 'Нидерландский', sv: 'Шведский',
  fi: 'Финский', cs: 'Чешский', id: 'Индонезийский', vi: 'Вьетнамский', he: 'Иврит',
  el: 'Греческий', ro: 'Румынский', hu: 'Венгерский', hi: 'Хинди'
};
const durationLabel = seconds => {
  const full = Math.floor(seconds || 0);
  const hour = Math.floor(full / 3600);
  const min = Math.floor(full / 60) % 60;
  const sec = full % 60;
  return [hour ? `${hour} ч` : '', min || hour ? `${min} мин` : '', `${sec} с`].filter(Boolean).join(' ');
};
const timecode = (seconds, short = false, fraction = true) => {
  const number = Math.max(0, Math.round(seconds * 1000));
  const pad = (n, size = 2) => String(n).padStart(size, '0');
  const hours = Math.floor(number / 3600000);
  const minutes = pad(Math.floor(number / 60000) % 60);
  const sec = pad(Math.floor(number / 1000) % 60);
  return ((short && hours === 0) ? '' : pad(hours) + ':') + minutes + ':' + sec +
    (fraction ? ',' + pad(number % 1000, 3) : '');
};
const formatBytes = bytes => bytes >= 1e9 ? `${(bytes / 1e9).toLocaleString('ru', { maximumFractionDigits: 2 })} ГБ`
  : `${(bytes / 1e6).toLocaleString('ru', { maximumFractionDigits: 1 })} МБ`;
const route = (id, suffix = '') => '/api/projects/' + id + suffix;

for (const el of document.querySelectorAll('[data-icon]')) setIcon(el, el.dataset.icon);

async function api(url, method = 'GET', body) {
  const response = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function remember(project) {
  const index = projects.findIndex(row => row.id === project.id);
  if (index >= 0) projects[index] = project;
  else projects.unshift(project);
  if (item?.id === project.id) item = project;
}

function notify(message) {
  $('toast').querySelector('span').textContent = message;
  $('toast').hidden = false;
}
$('toast').querySelector('button').onclick = () => { $('toast').hidden = true; };

function hideMenus() {
  $('project-menu').hidden = $('export-menu').hidden = true;
  $('more').setAttribute('aria-expanded', 'false');
  $('export').setAttribute('aria-expanded', 'false');
}

function toggleMenu(name, button) {
  const menu = $(name);
  const open = menu.hidden;
  hideMenus();
  menu.hidden = !open;
  button.setAttribute('aria-expanded', String(open));
}
document.addEventListener('click', event => { if (!event.target.closest('.menu-anchor')) hideMenus(); });

function renderProjects() {
  $('trash').setAttribute('aria-pressed', String(inTrash));
  $('project-label').textContent = inTrash ? 'В корзине' : 'Проекты';
  const entries = projects.filter(project => Boolean(project.trashed) === inTrash);
  $('projects').replaceChildren();
  if (!entries.length) {
    const message = document.createElement('small');
    message.className = 'project-note';
    message.textContent = inTrash ? 'Корзина пуста' : 'Импортируйте запись';
    $('projects').append(message);
  }
  for (const project of entries) {
    const button = document.createElement('button');
    button.className = 'project';
    button.setAttribute('aria-current', String(item?.id === project.id));
    button.innerHTML = icon(project.video ? 'film' : 'audio') + '<span><strong></strong><small></small></span>';
    button.querySelector('strong').textContent = project.name;
    button.title = project.name;
    button.querySelector('small').textContent = jobId === project.id ? 'Распознавание…' : durationLabel(project.duration);
    button.onclick = () => selectProject(project.id);
    $('projects').append(button);
  }
}

function updateStatus() {
  $('file-name').textContent = item?.name || 'Транскрибатор';
  $('file-name').title = item?.name || '';
  const isJob = item && jobId === item.id;
  const status = busyImport ? 'Импорт записи…' : isJob ? 'Распознавание…' : item?.trashed ? 'В корзине'
    : item?.segments.length ? 'Готово' : item?.recognition ? 'Речь не найдена' : item ? 'Готов к распознаванию' : 'Импортируйте запись';
  $('status').querySelector('span').textContent = status;
  $('status').dataset.state = isJob || busyImport ? 'running' : item?.segments.length ? 'complete' : 'idle';
  $('export').disabled = !item?.segments.length;
  $('more').disabled = !item;
}

function renderDetails() {
  const lang = item ? (item.recognition?.language || item.settings.language) : 'auto';
  const created = date => date ? new Date(date).toLocaleString('ru-RU', {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  }).replace(/, (?=\d\d:)/, ' в ') : '—';
  const source = item ? [item.demo ? 'MP4' : item.name.split('.').at(-1)?.toUpperCase(),
    item.codecs?.map(codec => ({ H264: 'H.264', HEVC: 'H.265' }[codec] || codec)).join(', ')].filter(Boolean) : [];
  const details = [
    ['Язык распознавания', languageLabels[lang] || lang, () => { showSettings(true); preferences.language.focus(); }],
    ['Длительность', item ? durationLabel(item.duration) : '—'],
    ['Формат источника', source.length ? source[0] + (source[1] ? ` (${source[1]})` : '') : '—'],
    ['Создан', created(item?.created)], ['Изменён', created(item?.updated)]
  ];
  $('details').replaceChildren();
  for (const [label, value, click] of details) {
    const row = document.createElement('div');
    const key = document.createElement('dt');
    const data = document.createElement('dd');
    key.textContent = label;
    if (click && item) {
      const button = document.createElement('button');
      if (lang === 'ru') button.append('🇷🇺 ');
      button.append(value);
      button.insertAdjacentHTML('beforeend', icon('next'));
      button.onclick = click;
      data.append(button);
    } else data.textContent = value;
    row.append(key, data);
    $('details').append(row);
  }
}

function showSettings(show) {
  settingsOpen = show;
  $('info-tab').setAttribute('aria-pressed', String(!show));
  $('settings-tab').setAttribute('aria-pressed', String(show));
  $('details').hidden = show;
  $('settings').hidden = !show;
}

function renderLanguages(model, language) {
  const codes = model === 'gigaam' ? ['auto'] : Object.keys(languageLabels);
  preferences.language.replaceChildren(...codes.map(code => new Option(languageLabels[code], code)));
  preferences.language.value = codes.includes(language) ? language : 'auto';
}

function renderSettings() {
  const settings = item?.settings || { model: 'gigaam', vad: 'firered', language: 'auto' };
  preferences.model.value = settings.model;
  preferences.vad.value = settings.vad;
  renderLanguages(settings.model, settings.language);
  const chosen = modelStates[settings.model];
  $('model-info').textContent = [
    settings.model === 'gigaam' ? 'Русский и английский' : 'Многоязычная модель OpenAI',
    chosen ? (chosen.cached ? 'скачана' : `скачается при запуске · ${formatBytes(chosen.bytes)}`) : ''
  ].filter(Boolean).join(' · ');
  const vad = modelStates.firered;
  $('vad-info').textContent = settings.vad === 'off' ? 'Распознавание с паузами'
    : vad?.cached ? 'Пропускает длинные паузы · скачан'
      : 'Пропускает длинные паузы · 2,4 МБ';
  for (const select of Object.values(preferences)) select.disabled = !item || item.trashed || jobId === item.id;
  if (settings.model === 'gigaam') preferences.language.disabled = true;
  $('start').disabled = !item || item.trashed || Boolean(jobId) || busyImport;
  $('start').hidden = !item || item.trashed;
  $('start').lastChild.textContent = item?.segments.length ? 'Распознать заново' : 'Распознать';
  $('restore').hidden = !item?.trashed;
}

function renderRowText(container, text, query) {
  if (!query) { container.textContent = text; return; }
  const normalized = text.toLocaleLowerCase('ru-RU');
  let offset = 0;
  let index;
  while ((index = normalized.indexOf(query, offset)) !== -1) {
    container.append(text.slice(offset, index));
    const mark = document.createElement('mark');
    mark.textContent = text.slice(index, index + query.length);
    container.append(mark);
    offset = index + query.length;
  }
  container.append(text.slice(offset));
}

function renderTranscript() {
  const query = $('search').value.trim().toLocaleLowerCase('ru-RU');
  const segments = item?.segments || [];
  const matches = [];
  for (const [index, row] of segments.entries()) {
    if (!query || row.text.toLocaleLowerCase('ru-RU').includes(query)) matches.push([index, row]);
  }
  $('table').hidden = cardView || !matches.length;
  $('cards').hidden = !cardView || !matches.length;
  $('empty').hidden = Boolean(matches.length);
  $('search').disabled = !segments.length;
  $('list-view').setAttribute('aria-pressed', String(!cardView));
  $('card-view').setAttribute('aria-pressed', String(cardView));
  $('rows').replaceChildren();
  $('cards').replaceChildren();
  if (!matches.length) {
    $('empty-title').textContent = query ? 'Совпадений нет' : item?.recognition ? 'Речь не найдена'
      : item ? 'Расшифровка появится здесь' : inTrash ? 'Корзина пуста' : 'Импортируйте аудио или видео';
    $('empty-detail').textContent = query ? 'Попробуйте другой запрос.' : item?.recognition
      ? 'Проверьте запись или попробуйте распознавание всего файла.' : item
        ? 'Выберите модель в параметрах и запустите распознавание.' : '';
    $('empty-action').hidden = !item || Boolean(query) || item.trashed;
    $('empty-action').disabled = Boolean(jobId);
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const [index, row] of matches) {
    const el = document.createElement(cardView ? 'button' : 'tr');
    el.dataset.row = index;
    if (cardView) {
      el.className = 'card';
      el.setAttribute('aria-pressed', String(index === activeRow));
      const times = document.createElement('small');
      times.textContent = `${index + 1} · ${timecode(row.start)} — ${timecode(row.end)}`;
      const text = document.createElement('span');
      renderRowText(text, row.text, query);
      el.append(times, text);
    } else {
      el.tabIndex = 0;
      el.setAttribute('aria-selected', String(index === activeRow));
      for (const value of [index + 1, timecode(row.start), timecode(row.end)]) {
        const cell = document.createElement('td');
        cell.textContent = value;
        el.append(cell);
      }
      const text = document.createElement('td');
      renderRowText(text, row.text, query);
      el.append(text);
    }
    el.onclick = () => selectRow(index);
    el.ondblclick = () => editRow(index);
    el.onkeydown = event => {
      if (event.key === 'Enter' && !cardView) { event.preventDefault(); selectRow(index); }
      if (event.key === 'F2') { event.preventDefault(); editRow(index); }
    };
    fragment.append(el);
  }
  $(cardView ? 'cards' : 'rows').append(fragment);
}

function showRow(index, scroll = false) {
  if (activeRow === index) return;
  const prev = document.querySelector(`[data-row="${activeRow}"]`);
  const el = document.querySelector(`[data-row="${index}"]`);
  const attribute = cardView ? 'aria-pressed' : 'aria-selected';
  prev?.setAttribute(attribute, 'false');
  el?.setAttribute(attribute, 'true');
  if (scroll) el?.scrollIntoView({ block: 'nearest' });
  activeRow = index;
  drawWave();
}

function selectRow(index) {
  const row = item?.segments[index];
  if (!row) return;
  showRow(index);
  seekTo(row.start, false);
}

function rowAt(position) {
  const rows = item?.segments || [];
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (rows[mid].start <= position) lo = mid + 1;
    else hi = mid;
  }
  const index = lo - 1;
  return index >= 0 && rows[index].end >= position ? index : -1;
}

function seekTo(position, selectRowForTime = true) {
  if (!item) return;
  position = Math.max(0, Math.min(item.duration, position));
  try { media.currentTime = position; } catch { /* Wait for the loaded recording. */ }
  if (selectRowForTime) showRow(rowAt(position), true);
  updateClock(position);
}

function updateClock(position = media.currentTime || 0) {
  const duration = item?.duration || 0;
  const left = duration ? position / duration * 100 : 0;
  $('player-clock').textContent = `${timecode(position, true)} / ${timecode(duration, true)}`;
  $('seek').value = timeline.value = position;
  $('seek').style.setProperty('--played', left + '%');
  $('playhead').style.left = Math.min(100, Math.max(0, left)) + '%';
}

function renderRuler() {
  $('ruler').replaceChildren();
  if (!item) return;
  const intervals = Math.max(2, Math.floor($('track').clientWidth / 88));
  const raw = item.duration / intervals;
  const step = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200]
    .find(seconds => seconds >= raw) || 14400;
  for (let at = 0; at < item.duration; at += step) {
    if (at && item.duration - at < step * .26) break;
    const label = document.createElement('span');
    label.textContent = timecode(at, true, false);
    label.style.left = `${at / item.duration * 100}%`;
    $('ruler').append(label);
  }
}

function drawWave() {
  const canvas = $('wave');
  const bounds = $('track').getBoundingClientRect();
  if (!bounds.width || !bounds.height) return;
  const pixelRatio = window.devicePixelRatio || 1;
  const { width, height } = bounds;
  canvas.width = Math.round(width * pixelRatio);
  canvas.height = Math.round(height * pixelRatio);
  const ctx = canvas.getContext('2d');
  ctx.scale(pixelRatio, pixelRatio);
  ctx.lineWidth = Math.max(1, width / 715);
  ctx.lineCap = 'round';
  const peaks = item?.peaks || [];
  const row = item?.segments[activeRow];
  const selectionStart = row ? row.start / item.duration : -1;
  const selectionEnd = row ? row.end / item.duration : -1;
  $('selection').hidden = !row;
  if (row) {
    $('selection').style.left = selectionStart * 100 + '%';
    $('selection').style.width = (selectionEnd - selectionStart) * 100 + '%';
  }
  const bars = Math.max(1, Math.floor(width / 4));
  for (let i = 0; i < bars; i++) {
    const fraction = (i + .5) / bars;
    const left = Math.floor(i * peaks.length / bars);
    const right = Math.max(left + 1, Math.floor((i + 1) * peaks.length / bars));
    let peak = 0;
    for (let j = left; j < right; j++) peak = Math.max(peak, peaks[j] || 0);
    const amplitude = Math.max(item ? 1 : .35, Math.sqrt(peak) * height * .38);
    ctx.strokeStyle = fraction >= selectionStart && fraction < selectionEnd ? '#176afc' : '#9d9faf';
    ctx.beginPath();
    ctx.moveTo(fraction * width, height / 2 - amplitude);
    ctx.lineTo(fraction * width, height / 2 + amplitude);
    ctx.stroke();
  }
}

function renderMedia() {
  media.pause();
  fallbackAudio = Boolean(item && !item.video);
  if (item) media.src = route(item.id, fallbackAudio ? '/audio' : '/media');
  else { media.removeAttribute('src'); media.load(); }
  if (item?.demo) media.poster = '/figure.jpg';
  else media.removeAttribute('poster');
  $('audio-cover').hidden = Boolean(item?.video);
  $('audio-cover').querySelector('strong').textContent = item?.name || 'Запись';
  $('fullscreen').disabled = !item?.video;
  $('play-video').disabled = $('play-track').disabled = $('seek').disabled = timeline.disabled = !item;
  $('seek').max = timeline.max = item?.duration || 1;
  updateClock(item?.initialPosition || 0);
  renderRuler();
  drawWave();
}

function renderProject() {
  renderProjects();
  updateStatus();
  renderDetails();
  renderSettings();
  renderTranscript();
}

function selectProject(id, initial = false) {
  item = projects.find(project => project.id === id);
  activeRow = item?.initialPosition ? rowAt(item.initialPosition) : -1;
  $('search').value = '';
  $('transcript').scrollTop = 0;
  app.classList.remove('mobile-projects');
  if (item && !item.trashed) localStorage.setItem('transcriber.project', id);
  if (!initial) showSettings(Boolean(item && !item.segments.length && !item.recognition));
  renderProject();
  renderMedia();
}

async function refreshModels() {
  try {
    modelStates = await api('/api/models');
    renderSettings();
  } catch (error) { notify(error.message); }
}

async function importFiles(files) {
  if (busyImport || !files.length) return;
  busyImport = true;
  $('import').disabled = true;
  updateStatus();
  renderSettings();
  for (const source of files) {
    try {
      const response = await fetch('/api/projects', {
        method: 'POST', headers: { 'X-File-Name': encodeURIComponent(source.name), 'Content-Type': 'application/octet-stream' }, body: source
      });
      const project = await response.json();
      if (!response.ok) throw new Error(project.error);
      remember(project);
      inTrash = false;
      selectProject(project.id);
    } catch (error) { notify(`${source.name} — ${error.message}`); }
  }
  $('import').disabled = false;
  busyImport = false;
  $('file-input').value = '';
  updateStatus();
  renderSettings();
}

function persist(change) {
  const id = item?.id;
  if (!id) return requestPatch;
  requestPatch = requestPatch.catch(() => {}).then(async () => {
    const result = await api(route(id), 'PATCH', change);
    remember(result);
    renderProject();
    drawWave();
    return result;
  });
  requestPatch.catch(error => notify(error.message));
  return requestPatch;
}

function updatePreferences() {
  if (!item) return;
  const model = preferences.model.value;
  renderLanguages(model, preferences.language.value);
  const settings = { model, vad: preferences.vad.value, language: preferences.language.value };
  item.settings = settings;
  renderSettings();
  persist({ settings });
}

function updateJob(job) {
  jobState = job;
  const done = job.total ? Math.min(100, (job.done || 0) * 100 / job.total) : undefined;
  $('job').hidden = false;
  $('job-title').textContent = ({
    download: `Скачивание ${job.label || 'модели'}`, vad: 'Поиск речи · FireRedVAD',
    recognize: 'Распознавание речи', prepare: 'Подготовка записи'
  })[job.stage] || 'Обработка записи';
  $('job-message').textContent = job.stage === 'download' && job.total
    ? `${formatBytes(job.done)} из ${formatBytes(job.total)}` : projects.find(project => project.id === jobId)?.name || '';
  if (done === undefined) $('job-progress').removeAttribute('value');
  else $('job-progress').value = done;
}

async function pollJob() {
  const id = jobId;
  if (!id) return;
  try {
    const job = await api(route(id, '/job'));
    if (jobId !== id) return;
    if (job.status === 'running') {
      updateJob(job);
      jobTimer = setTimeout(pollJob, 480);
      return;
    }
    if (job.project) {
      remember(job.project);
      if (item?.id === id) { showRow(-1); $('transcript').scrollTop = 0; }
    }
    if (job.status === 'error') notify(job.error || 'Распознавание завершилось ошибкой.');
    else if (job.status === 'cancelled') notify('Распознавание отменено.');
  } catch (error) { notify(error.message); }
  jobId = undefined;
  jobState = undefined;
  $('job').hidden = true;
  $('cancel').disabled = false;
  renderProject();
  drawWave();
  await refreshModels();
}

async function startRecognition() {
  if (!item || jobId || item.trashed) return;
  const id = item.id;
  jobId = id;
  try {
    const settings = { ...item.settings };
    updateJob({ status: 'running', stage: 'prepare' });
    renderProject();
    await requestPatch.catch(() => {});
    await api(route(id, '/job'), 'POST', settings);
    pollJob();
  } catch (error) {
    notify(error.message);
    jobId = undefined;
    jobState = undefined;
    $('job').hidden = true;
    renderProject();
  }
}

function editRow(index) {
  const row = item?.segments[index];
  if (!row || item.trashed || jobId === item.id) return;
  editTarget = { index, id: item.id };
  $('edit-time').textContent = `${timecode(row.start)} — ${timecode(row.end)}`;
  $('edit-text').value = row.text;
  $('edit-dialog').returnValue = '';
  $('edit-dialog').showModal();
  $('edit-text').focus();
}

async function trashProject(trashed) {
  const id = item.id;
  try {
    await persist({ trashed });
    inTrash = trashed ? inTrash : false;
    selectProject(trashed ? projects.find(project => !project.trashed)?.id : id);
  } catch { /* persist reports the error. */ }
}

function projectMenu() {
  const menu = $('project-menu');
  menu.replaceChildren();
  const action = (name, glyph, click, disabled = false) => {
    const button = document.createElement('button');
    button.innerHTML = icon(glyph);
    button.append(name);
    button.disabled = disabled;
    button.onclick = () => { hideMenus(); click(); };
    menu.append(button);
  };
  if (item.trashed) action('Восстановить', 'restore', () => trashProject(false));
  else {
    action('Править сегмент', 'edit', () => editRow(activeRow), activeRow < 0 || jobId === item.id);
    action(item.segments.length ? 'Распознать заново' : 'Распознать', 'play', startRecognition, Boolean(jobId));
    action('В корзину', 'trash', () => trashProject(true), jobId === item.id);
  }
  toggleMenu('project-menu', $('more'));
}

const playPause = () => {
  if (!item) return;
  if (media.paused) media.play().catch(error => notify(error.message));
  else media.pause();
};
media.onloadedmetadata = () => seekTo(item?.initialPosition || 0);
media.ontimeupdate = () => {
  updateClock();
  if (!media.paused) showRow(rowAt(media.currentTime), true);
};
media.onplay = media.onpause = media.onended = () => {
  for (const id of ['play-video', 'play-track']) {
    setIcon($(id), media.paused ? 'play' : 'pause');
    $(id).setAttribute('aria-label', media.paused ? 'Воспроизвести' : 'Пауза');
  }
};
media.onerror = () => {
  if (!item || fallbackAudio) return;
  const position = media.currentTime;
  fallbackAudio = true;
  media.removeAttribute('poster');
  media.src = route(item.id, '/audio');
  media.addEventListener('loadedmetadata', () => seekTo(position), { once: true });
  $('audio-cover').hidden = false;
  $('fullscreen').disabled = true;
};

$('import').onclick = () => $('file-input').click();
$('file-input').onchange = () => importFiles([...$('file-input').files]);
$('trash').onclick = () => {
  inTrash = !inTrash;
  if (!inTrash) selectProject(projects.find(project => project.id === localStorage.getItem('transcriber.project') && !project.trashed)?.id ||
    projects.find(project => !project.trashed)?.id);
  else selectProject(projects.find(project => project.trashed)?.id);
};
$('search').oninput = renderTranscript;
$('list-view').onclick = () => { cardView = false; renderTranscript(); };
$('card-view').onclick = () => { cardView = true; renderTranscript(); };
$('info-tab').onclick = () => showSettings(false);
$('settings-tab').onclick = () => showSettings(true);
$('start').onclick = startRecognition;
$('empty-action').onclick = startRecognition;
$('cancel').onclick = async () => {
  if (!jobId || !jobState) return;
  $('cancel').disabled = true;
  try { await api(route(jobId, '/job'), 'DELETE'); }
  catch (error) { $('cancel').disabled = false; notify(error.message); }
};
$('restore').onclick = () => trashProject(false);
for (const select of Object.values(preferences)) select.onchange = updatePreferences;
$('more').onclick = projectMenu;
$('export').onclick = () => {
  for (const link of $('export-menu').querySelectorAll('a')) {
    link.href = route(item.id, '/export/' + link.dataset.format);
    link.download = '';
    link.onclick = hideMenus;
  }
  toggleMenu('export-menu', $('export'));
};
$('edit-dialog').onclose = () => {
  if ($('edit-dialog').returnValue === 'save' && item?.id === editTarget?.id) {
    persist({ edit: { index: editTarget.index, text: $('edit-text').value } });
  }
};
$('play-video').onclick = $('play-track').onclick = playPause;
$('seek').oninput = timeline.oninput = event => seekTo(Number(event.currentTarget.value));
$('mute').onclick = () => {
  media.muted = !media.muted;
  setIcon($('mute'), media.muted ? 'muted' : 'volume');
  $('mute').setAttribute('aria-label', media.muted ? 'Включить звук' : 'Выключить звук');
};
$('fullscreen').onclick = () => document.fullscreenElement ? document.exitFullscreen() : $('player').requestFullscreen();
$('open-sidebar').onclick = () => {
  app.classList.remove('sidebar-closed');
  app.classList.toggle('mobile-projects');
};
$('close-sidebar').onclick = () => {
  if (matchMedia('(max-width: 800px)').matches) app.classList.remove('mobile-projects');
  else app.classList.add('sidebar-closed');
};
document.addEventListener('dragenter', event => {
  if (!event.dataTransfer?.types.includes('Files')) return;
  dragDepth++;
  $('drop').hidden = false;
});
document.addEventListener('dragover', event => event.preventDefault());
document.addEventListener('dragleave', () => {
  if (dragDepth > 0) dragDepth--;
  if (!dragDepth) $('drop').hidden = true;
});
document.addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  $('drop').hidden = true;
  importFiles([...event.dataTransfer.files]);
});
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') { event.preventDefault(); $('search').focus(); }
  if (event.key === 'Escape') hideMenus();
  if (event.code === 'Space' && !event.target.closest('button,input,textarea,select,dialog,td')) {
    event.preventDefault(); playPause();
  }
});
new ResizeObserver(() => { renderRuler(); drawWave(); }).observe($('track'));
window.addEventListener('pagehide', () => clearTimeout(jobTimer));

try {
  projects = await api('/api/projects');
  const saved = projects.find(project => project.id === localStorage.getItem('transcriber.project') && !project.trashed);
  selectProject(saved?.id || projects.find(project => !project.trashed)?.id, true);
  refreshModels();
  const running = await Promise.all(projects.map(async project => {
    try { return (await api(route(project.id, '/job'))).status === 'running' ? project.id : undefined; }
    catch { return undefined; }
  }));
  if ((jobId = running.find(Boolean))) pollJob();
} catch (error) {
  selectProject(undefined, true);
  notify(error.message);
}
