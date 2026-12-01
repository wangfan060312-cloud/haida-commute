import { createCampusMap } from './map.js';

const $ = (selector) => document.querySelector(selector);
const icon = (name) => `<i data-lucide="${name}" aria-hidden="true"></i>`;
const drawIcons = () => window.lucide?.createIcons();
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]));

let config;
let campusMap;
let results;
let selectedTrip;
let pending = false;
let querySource = 'timetable';
let pageApiKey = '';

async function request(url, options) {
  const response = await fetch(url, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败，请稍后再试。');
  return data;
}

function feedback(text = '') {
  $('#feedback').textContent = text;
  $('#feedback').hidden = !text;
}

function setBusy(busy) {
  pending = busy;
  $('#results').setAttribute('aria-busy', String(busy));
  $('#ai-submit').disabled = busy;
  $('#trip-form button[type="submit"]').disabled = busy;
  $('#ai-submit').innerHTML = busy ? '计算中…' : `${icon('sparkles')} 提问`;
  for (const button of document.querySelectorAll('#pagination button[data-page]')) {
    button.disabled = busy || button.hasAttribute('data-boundary');
  }
  drawIcons();
}

function displaySource() {
  const state = $('#ai-state');
  const enabled = Boolean(pageApiKey || config?.aiEnabled);
  state.classList.toggle('connected', enabled);
  state.innerHTML = enabled
    ? `${icon('circle-check')} DeepSeek 已配置`
    : `${icon('circle-dashed')} 本地查询模式`;
  drawIcons();
}

function showApiError(message = '') {
  const error = $('#api-key-error');
  error.textContent = message;
  error.hidden = !message;
}

function bindApiSettings() {
  const dialog = $('#api-settings');
  const input = $('#deepseek-key');
  $('#open-api-settings').addEventListener('click', () => {
    $('#remove-api-key').hidden = !pageApiKey;
    dialog.showModal();
    input.focus();
  });
  $('#close-api-settings').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    input.value = '';
    showApiError();
  });
  $('#api-key-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const key = input.value.trim();
    if (!window.isSecureContext) {
      showApiError('请通过本机预览地址或 HTTPS 页面使用 API Key。');
      return;
    }
    if (!/^[!-~]{1,512}$/.test(key)) {
      showApiError('请输入完整的一段 API Key，去掉空格和换行。');
      return;
    }
    pageApiKey = key;
    displaySource();
    feedback();
    dialog.close();
  });
  $('#remove-api-key').addEventListener('click', () => {
    pageApiKey = '';
    displaySource();
    feedback();
    dialog.close();
  });
  window.addEventListener('pagehide', () => {
    pageApiKey = '';
    input.value = '';
    displaySource();
  });
}

function switchTab(mode) {
  const ai = mode === 'ai';
  $('#ai-tab').setAttribute('aria-pressed', String(ai));
  $('#form-tab').setAttribute('aria-pressed', String(!ai));
  $('#ai-form').hidden = !ai;
  $('#trip-form').hidden = ai;
  feedback();
  if (!ai && results) {
    const form = $('#trip-form');
    for (const key of ['from', 'to', 'date', 'after', 'deadline', 'keyword']) {
      form.elements.namedItem(key).value = results.filters[key];
    }
  }
}

function matchText(trip) {
  if (trip.onTime === true) return '可按时到达';
  if (trip.onTime === false) return '超过时限';
  return '校区通勤车';
}

function renderTripCard(trip) {
  const waiting = results.filters.after === '00:00' ? '' : ` · 候车 ${trip.waiting} 分钟`;
  const walk = trip.walking ? ` · 步行约 ${trip.walking.minutes} 分钟` : '';
  return `<button class="trip-card" type="button" data-trip="${escape(trip.id)}" aria-pressed="${trip.id === selectedTrip?.id}">
    <span>
      <span class="trip-times">${escape(trip.leaveAt)}<span class="time-divider" aria-hidden="true"></span><span class="sr-only">至</span>${escape(trip.arrivalAt)}</span>
      <span class="trip-caption">${icon('bus-front')} 车程 ${trip.duration} 分钟${walk}${waiting}</span>
      ${trip.onTime === null ? '' : `<span class="trip-caption ${trip.onTime ? 'on-time' : 'late-time'}">${matchText(trip)}</span>`}
    </span>
    <span class="trip-side"><span class="pill vehicle-plate"><span class="sr-only">校车车牌 </span>${escape(trip.vehicle)}</span><span>开往${escape(trip.terminal)}</span>${trip.unusual ? '<span>建议核对原表</span>' : ''}</span>
  </button>`;
}

function selectTrip(trip, refit) {
  selectedTrip = trip;
  for (const card of document.querySelectorAll('[data-trip]')) {
    card.setAttribute('aria-pressed', String(card.dataset.trip === trip?.id));
  }
  campusMap.show(trip?.calls ?? [], refit, trip?.walking);
  const detail = $('#map-trip');
  detail.hidden = !trip;
  if (!trip) return;
  const start = config.stops[results.filters.from];
  const end = config.stops[results.filters.to];
  const walkText = trip.walking ? ` · 步行约 ${trip.walking.distance} 米` : '';
  detail.innerHTML = `
    <p class="section-label">${icon('bus-front')} ${escape(trip.vehicle)} · 开往${escape(trip.terminal)}</p>
    <h2 id="map-trip-title">${escape(start.name)} → ${escape(end.name)}</h2>
    <p class="map-trip-meta">${escape(trip.leaveAt)} 出发 · ${escape(trip.arrivalAt)} ${trip.walking ? '预计' : '计划'}到达${walkText}</p>
    <ol class="timeline">${trip.calls.map(({ stop, time }) =>
      `<li>${escape(config.stops[stop].name)} <time>${escape(time)}</time></li>`).join('')}</ol>`;
  drawIcons();
}

function renderComparison(comparison) {
  const target = $('#comparison');
  target.hidden = !comparison;
  target.className = 'comparison';
  if (!comparison) return;
  const scenario = (label, trip) => `<div class="scenario"><span>${label}</span>
    <b>${trip ? `${escape(trip.leaveAt)} → ${escape(trip.arrivalAt)}` : '当日无后续班次'}</b>
    <span>${trip ? `${escape(trip.vehicle)} · ${trip.onTime === null ? '计划到达' : matchText(trip)}` : '请调整出行时间'}</span></div>`;
  target.innerHTML = `<strong>出发时间对比</strong><div class="scenarios">
    ${scenario('原计划', comparison.first)}${scenario(`晚到 ${comparison.delay} 分钟`, comparison.delayed)}
  </div>`;
}

function renderAnswer(answer, sourceLabel) {
  const target = $('#travel-answer');
  target.hidden = !answer;
  if (!answer) return;
  target.innerHTML = `<div class="answer-header">${icon('sparkles')}<span>行程答复</span><span class="answer-source">${escape(sourceLabel)}</span></div>
    <h2 id="answer-title">${escape(answer.title)}</h2>
    ${answer.details.map((detail) => `<p>${escape(detail)}</p>`).join('')}`;
}

function renderPagination({ page, pageSize, total, totalPages }) {
  const nav = $('#pagination');
  nav.hidden = total === 0;
  if (nav.hidden) return;
  const prev = page === 1 ? ' data-boundary disabled' : '';
  const next = page >= totalPages ? ' data-boundary disabled' : '';
  const first = (page - 1) * pageSize + 1;
  const last = Math.min(total, page * pageSize);
  const numbers = Array.from({ length: totalPages }, (_, index) => {
    const number = index + 1;
    return `<button type="button" data-page="${number}" aria-label="第 ${number} 页"${number === page ? ' aria-current="page"' : ''}>${number}</button>`;
  }).join('');
  nav.innerHTML = `<span class="page-range" aria-live="polite">${first}–${last} / ${total} 条</span>
    <div class="page-controls"><button type="button" data-page="${page - 1}" aria-label="上一页"${prev}>${icon('chevron-left')}</button>
    ${numbers}<button type="button" data-page="${page + 1}" aria-label="下一页"${next}>${icon('chevron-right')}</button></div>`;
}

function render(data, { refit = true, focusPage = false } = {}) {
  results = data;
  const { filters, items, pagination } = data;
  const sourceLabel = { timetable: '班表', local: '本地解析', deepseek: 'DeepSeek' }[querySource];
  $('#result-count').textContent = `${pagination.total} 条班次`;
  const from = config.stops[filters.from].name;
  const to = config.stops[filters.to].name;
  const deadline = filters.deadline || filters.maxMinutes ? ` · ${data.onTimeCount} 条符合时限` : '';
  const keyword = filters.keyword ? ` · 关键词 ${filters.keyword}` : '';
  const time = filters.until ? ` · ${filters.after}–${filters.until}` : filters.after !== '00:00' ? ` · ${filters.after} 起` : '';
  $('#result-context').textContent = `${from} → ${to} · ${filters.date}${time} · ${sourceLabel}${deadline}${keyword}`;
  renderAnswer(querySource === 'timetable' ? null : data.answer, sourceLabel);
  renderComparison(data.comparison);
  selectedTrip = items[0];
  $('#trip-list').innerHTML = items.length
    ? items.map(renderTripCard).join('')
    : '<div class="empty">没有匹配班次。可尝试提前上车时间，或调整关键词。</div>';
  renderPagination(pagination);
  selectTrip(selectedTrip ?? (querySource !== 'timetable' ? data.answer?.trip : null), refit);
  if (focusPage) {
    $('.sidebar-content').scrollTop = $('#results').offsetTop - $('.query-section').offsetTop;
    $('#pagination [aria-current="page"]')?.focus();
  }
  drawIcons();
}

async function runQuery(run, options = {}) {
  if (pending) return;
  feedback();
  setBusy(true);
  try {
    const data = await run();
    querySource = data.source ?? options.source ?? querySource;
    render(data, options);
    if (data.warning) feedback(data.warning);
  } catch (error) {
    feedback(error.message.includes('fetch') ? '网络连接失败，请检查本地服务后重试。' : error.message);
    if (!results) $('#result-context').textContent = '班表暂未加载，请重新查询。';
  } finally {
    setBusy(false);
  }
}

function queryTrips(filters, options = {}) {
  return runQuery(() => request(`/api/trips?${new URLSearchParams(filters)}`), options);
}

function queryAi() {
  const question = $('#question').value.trim();
  if (!question) return feedback('请先输入乘车问题。');
  const headers = { 'Content-Type': 'application/json' };
  if (pageApiKey) headers.Authorization = `Bearer ${pageApiKey}`;
  return runQuery(() => request('/api/assistant', {
    method: 'POST',
    headers,
    body: JSON.stringify({ question }),
  }));
}

function bindControls() {
  $('#ai-tab').addEventListener('click', () => switchTab('ai'));
  $('#form-tab').addEventListener('click', () => switchTab('form'));
  $('#swap').addEventListener('click', () => {
    [$('#from').value, $('#to').value] = [$('#to').value, $('#from').value];
  });
  $('#ai-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void queryAi();
  });
  $('.examples').addEventListener('click', (event) => {
    const button = event.target.closest('[data-example]');
    if (!button || pending) return;
    $('#question').value = button.dataset.example;
    void queryAi();
  });
  $('#trip-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void queryTrips(new FormData(event.currentTarget), { source: 'timetable' });
  });
  $('#trip-list').addEventListener('click', (event) => {
    const card = event.target.closest('[data-trip]');
    if (!card) return;
    selectTrip(results.items.find((trip) => trip.id === card.dataset.trip), true);
  });
  $('#pagination').addEventListener('click', (event) => {
    const button = event.target.closest('[data-page]');
    if (!button || button.disabled || button.hasAttribute('aria-current')) return;
    void queryTrips({ ...results.filters, page: button.dataset.page }, { refit: false, focusPage: true });
  });
}

async function initialize() {
  drawIcons();
  bindApiSettings();
  try {
    const data = await Promise.all([request('/api/config'), request('/route-shape.json')]);
    config = data[0];
    campusMap = createCampusMap(config.stops, data[1], config.tianditu);
    for (const select of [$('#from'), $('#to')]) {
      for (const stop of Object.values(config.stops)) select.add(new Option(stop.name, stop.id));
    }
    $('#to').value = 'tg';
    const date = $('#date');
    date.min = config.notice.from;
    date.max = config.notice.through;
    date.value = config.date;
    displaySource();
    bindControls();
    await queryTrips({ from: 'cw1', to: 'tg', date: config.date, after: '12:00' });
  } catch (error) {
    feedback('界面初始化失败。请确认本地服务已启动，然后刷新页面。');
    $('#result-context').textContent = '班表未加载。';
    $('#results').setAttribute('aria-busy', 'false');
    console.error(error);
  }
}

void initialize();
