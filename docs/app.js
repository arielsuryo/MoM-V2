'use strict';

const app = document.querySelector('#app');
const toastNode = document.querySelector('#toast');
const demo = typeof window.STAR_DEMO === 'function';
const tokenKey = 'star-creative-session-v1';
const statusOptions = ['Open', 'In progress', 'Done'];
const types = ['Internal', 'Client', 'Vendor'];
const state = {
  actor: null, token: '', screen: 'meetings', page: 1, filter: 'All', client: '', query: '',
  actionStatus: 'Active', actionQuery: '', id: '', meeting: null, clients: null, dirty: false,
  pending: false, epoch: 0
};
const operations = new Map();
let searchTimer;
let toastTimer;
let connection;

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, character =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function docLink(value, host) {
  try {
    const link = new URL(value);
    return link.protocol === 'https:' && link.hostname === host ? esc(link.href) : '';
  } catch { return ''; }
}

function currentDay() {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Jakarta', year: 'numeric',
    month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const part = type => parts.find(item => item.type === type).value;
  return [part('year'), part('month'), part('day')].join('-');
}

function formatDate(value, long = false) {
  if (!value) return '—';
  const date = new Date(value + 'T00:00:00+07:00');
  if (!Number.isFinite(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric',
    month: long ? 'long' : 'short', year: 'numeric', ...(long ? { weekday: 'long' } : {}) }).format(date);
}

function formatStamp(value) {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jakarta',
    dateStyle: 'medium', timeStyle: 'short' }).format(date) + ' WIB' : '—';
}

function badge(label) {
  return '<span class="badge ' + esc(label.toLowerCase().replaceAll(' ', '-')) + '">' + esc(label) + '</span>';
}

function options(values, selected, empty = '') {
  return (empty ? '<option value="">' + esc(empty) + '</option>' : '') + values.map(value =>
    '<option' + (value === selected ? ' selected' : '') + '>' + esc(value) + '</option>').join('');
}

function showToast(message) {
  clearTimeout(toastTimer);
  toastNode.textContent = message;
  toastNode.hidden = false;
  toastTimer = setTimeout(() => { toastNode.hidden = true; }, 4300);
}

function showError(error, target = document.querySelector('#feedback')) {
  if (!target) { showToast(error.message); return; }
  target.textContent = error.message;
  target.hidden = false;
  target.scrollIntoView({ block: 'nearest' });
}

function apiError(code, message) { return Object.assign(new Error(message), { code }); }

function bridge() {
  if (connection) return connection;
  let url;
  try { url = new URL(window.STAR_BACKEND_URL); } catch {
    return Promise.reject(apiError('SETUP', 'The app owner still needs to connect the Apps Script back end.'));
  }
  const deployment = url.pathname.match(/^\/(?:macros|a\/macros\/[a-z0-9.-]+)\/s\/([\w-]+)\/exec$/i);
  if (url.origin !== 'https://script.google.com' || !deployment) {
    return Promise.reject(apiError('SETUP', 'The Apps Script address in config.js must be the web app’s /exec address.'));
  }
  connection = new Promise((resolve, reject) => {
    const channel = crypto.randomUUID();
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.setAttribute('aria-hidden', 'true');
    frame.title = 'Google Apps Script connection';
    url.pathname = '/macros/s/' + deployment[1] + '/exec';
    url.search = '';
    url.hash = '';
    url.searchParams.set('channel', channel);
    frame.src = url.href;
    const inflight = new Map();
    let peer;
    let origin;
    const timeout = setTimeout(() => {
      window.removeEventListener('message', receive);
      frame.remove();
      connection = null;
      reject(apiError('CONNECTION', 'Could not open the Google connection. Check the deployment access and try again.'));
    }, 16000);
    function receive(event) {
      const message = event.data;
      if (!message || message.channel !== channel ||
          !/^https:\/\/(?:(?:[a-z0-9-]+-)?script\.)?googleusercontent\.com$/.test(event.origin)) return;
      if (!peer && message.type === 'star-ready') {
        clearTimeout(timeout);
        peer = event.source;
        origin = event.origin;
        resolve(request => new Promise((answer, fail) => {
          const id = crypto.randomUUID();
          const timer = setTimeout(() => {
            inflight.delete(id);
            fail(apiError('TIMEOUT', 'Google took too long to respond. Try again to check whether the change saved.'));
          }, 65000);
          inflight.set(id, { answer, timer });
          peer.postMessage({ type: 'star-request', channel, id, message: request }, origin);
        }));
      }
      if (event.source !== peer || event.origin !== origin || message.type !== 'star-response') return;
      const pending = inflight.get(message.id);
      if (pending) {
        clearTimeout(pending.timer);
        inflight.delete(message.id);
        pending.answer(message.result);
      }
    }
    window.addEventListener('message', receive);
    document.body.append(frame);
  });
  return connection;
}

async function api(method, payload = {}) {
  const request = { method, payload, token: state.token };
  const response = demo ? await window.STAR_DEMO(request) : await (await bridge())(request);
  if (response?.ok === true) return response.data;
  if (response?.code === 'AUTH' && method !== 'login') {
    clearSession();
    renderLogin(response.message);
  }
  throw apiError(response?.code || 'CONNECTION', response?.message || 'Google returned an incomplete response. Try again.');
}

async function mutate(method, payload) {
  const key = JSON.stringify([method, payload]);
  const operation = operations.get(key) || crypto.randomUUID();
  operations.set(key, operation);
  if (operations.size > 40) operations.delete(operations.keys().next().value);
  const result = await api(method, { ...payload, operation });
  operations.delete(key);
  return result;
}

function persistedToken() {
  try { return localStorage.getItem(tokenKey) || sessionStorage.getItem(tokenKey) || ''; }
  catch { return ''; }
}

function clearSession() {
  state.actor = null;
  state.token = '';
  state.meeting = null;
  state.id = '';
  state.query = '';
  state.actionQuery = '';
  state.client = '';
  state.clients = null;
  state.filter = 'All';
  state.actionStatus = 'Active';
  state.page = 1;
  state.dirty = false;
  state.pending = false;
  ++state.epoch;
  operations.clear();
  try { localStorage.removeItem(tokenKey); sessionStorage.removeItem(tokenKey); } catch {}
}

function rememberToken(token, remember) {
  try {
    localStorage.removeItem(tokenKey);
    sessionStorage.removeItem(tokenKey);
    (remember ? localStorage : sessionStorage).setItem(tokenKey, token);
  } catch {}
}

function brand() {
  return '<div class="brand"><span class="mark" aria-hidden="true">✦</span><div>' +
    '<div class="wordmark">STAR CREATIVE</div><div class="brand-caption">Meeting workspace</div></div></div>';
}

function renderLogin(message = '') {
  app.innerHTML = '<main class="login"><section class="panel login-card">' + brand() +
    '<h1>Sign in</h1><p class="subtle">Minutes of Meeting</p>' +
    (demo ? '<p class="notice">Sample workspace. No company data is connected.</p>' : '') +
    '<form id="login-form"><div class="notice error" id="feedback" role="alert"' + (message ? '' : ' hidden') +
    '>' + esc(message) + '</div><label class="field">Username<input name="user" autocomplete="username" required maxlength="30"></label>' +
    '<label class="field">PIN<input name="pin" type="password" inputmode="numeric" autocomplete="current-password" ' +
    'pattern="[0-9]{5,12}" maxlength="12" required></label>' +
    '<label class="check"><input type="checkbox" name="remember" checked> Keep me signed in on this device</label>' +
    '<button class="button primary" type="submit">Sign in</button>' +
    (demo ? '<button class="button secondary" type="button" data-do="demo">Open sample workspace</button>' : '') +
    '</form></section></main>';
}

function navButton(screen, label, icon) {
  const active = screen === state.screen || (screen === 'meetings' && ['detail', 'editor'].includes(state.screen));
  return '<button data-do="nav" data-screen="' + screen + '"' + (active ? ' aria-current="page"' : '') +
    '><span aria-hidden="true" class="nav-icon">' + icon + '</span>' + label + '</button>';
}

function shell() {
  app.innerHTML = '<div class="shell"><aside class="side">' + brand() +
    '<nav class="nav" aria-label="Workspace"><div class="nav-label">WORKSPACE</div>' +
    navButton('meetings', 'Meeting minutes', '▤') + navButton('actions', 'Action tracker', '✓') +
    (state.actor.canManage ? navButton('activity', 'Activity log', '◷') + navButton('settings', 'Settings', '⚙︎') : '') +
    '</nav><div class="account"><span class="avatar" aria-hidden="true">' +
    esc(state.actor.user.split(' ').map(v => v[0]).join('').slice(0, 3).toUpperCase()) + '</span><div>' +
    '<div class="account-role">' + esc(state.actor.label) + '</div><button data-do="logout">Sign out</button>' +
    '</div></div></aside><div class="workspace"><header class="topbar"><form class="search" id="global-search" role="search">' +
    '<label class="sr-only" for="search">Search meeting minutes</label><span class="magnifier" aria-hidden="true"></span>' +
    '<input id="search" name="search" type="search" maxlength="120" placeholder="Search by title, client, date or keyword" value="' +
    esc(state.query) + '"' + (state.screen === 'editor' ? ' disabled' : '') + '></form>' +
    '<span class="timezone">WIB · UTC+7</span></header>' +
    (demo ? '<p class="demo-banner">Sample workspace. Edits are temporary.</p>' : '') +
    '<main id="content" class="content"></main></div></div>';
}

function content() { return document.querySelector('#content'); }

function feedback() { return '<div class="notice error" id="feedback" role="alert" hidden></div>'; }

function empty(title, detail, action = '') {
  return '<div class="empty"><h3>' + esc(title) + '</h3><p>' + esc(detail) + '</p>' + action + '</div>';
}

function loading() { return '<div class="empty" role="status" aria-busy="true">Loading…</div>'; }

function pager(data, label) {
  const { total, page, limit } = data;
  if (!total) return '';
  const first = (page - 1) * limit + 1;
  const last = Math.min(page * limit, total);
  return '<footer class="foot"><span class="subtle small">' + first + '–' + last + ' of ' + total + ' ' + label +
    '</span><div class="pagination">' +
    '<button class="button secondary" data-do="page" data-value="-1"' + (page === 1 ? ' disabled' : '') + '>Previous</button>' +
    '<button class="button secondary" data-do="page" data-value="1"' + (last === total ? ' disabled' : '') + '>Next</button>' +
    '</div></footer>';
}

function navHeading(title, description) {
  return '<div class="page-heading"><div><h1>' + title + '</h1><p class="subtle">' + description + '</p></div></div>';
}

function meetingFrame() {
  content().innerHTML = '<section class="hero"><div><p class="date" id="today">' + formatDate(currentDay(), true) +
    '</p><h1>Meeting minutes</h1></div>' +
    (state.actor.canCreate ? '<button class="button primary" data-do="new"><span aria-hidden="true">＋</span> New meeting</button>' : '') +
    '</section><div class="stats" id="stats"></div><section id="results" class="panel" aria-label="Meeting results">' +
    loading() + '</section>';
}

function stat(key, count, icon, label) {
  return '<button class="stat" data-do="stat" data-value="' + key + '"><span class="stat-icon" aria-hidden="true">' +
    icon + '</span><span><span class="stat-label">' + label + '</span><strong>' + count + '</strong></span></button>';
}

function filterButtons(values, selected, verb) {
  return '<div class="tabs">' + values.map(([key, label]) => '<button data-do="' + verb +
    '" data-value="' + key + '" aria-pressed="' + (selected === key) + '">' + label + '</button>').join('') + '</div>';
}

function renderMeetingRows(rows) {
  return '<div class="table-wrap"><table><thead><tr><th scope="col">Meeting</th><th scope="col">Client / Project</th>' +
    '<th scope="col">Date (WIB)</th><th scope="col">Status</th><th scope="col">Actions</th><th scope="col">Created by</th>' +
    '</tr></thead><tbody>' + rows.map(m => '<tr><td class="table-title"><button data-do="open" data-id="' + esc(m.id) +
    '">' + esc(m.title) + '</button>' + (m.snippet ? '<span class="cell-note">' + esc(m.snippet) + '</span>' : '') +
    '</td><td>' + esc(m.client) + (m.type ? '<span class="cell-note">' + esc(m.type) + '</span>' : '') +
    '</td><td class="nowrap">' + formatDate(m.date) + (m.start ? '<span class="cell-note">' +
    esc([m.start, m.end].filter(Boolean).join('–')) + '</span>' : '') + '</td><td>' + badge(m.state) +
    '</td><td>' + m.actions + '</td><td>' + esc(m.creator) + '</td></tr>').join('') + '</tbody></table></div>';
}

function renderMeetings(data) {
  state.page = data.page;
  state.clients = data.clients;
  document.querySelector('#today').textContent = formatDate(data.today, true);
  document.querySelector('#stats').innerHTML = stat('All', data.stats.meetings, '▤', 'Active meetings') +
    (state.actor.canCreate ? stat('Draft', data.stats.drafts, '✎', 'Drafts') : '') +
    stat('Actions', data.stats.open, '✓', 'Open actions');
  const choices = state.actor.canCreate ? [['All', 'All minutes'], ['Draft', 'Drafts'], ['Final', 'Final'], ['Archived', 'Archived']] :
    [['All', 'All minutes']];
  const filter = '<div class="filters">' + filterButtons(choices, state.filter, 'meet-filter') +
    '<label class="sr-only" for="client-filter">Filter by client or project</label><select id="client-filter" class="filter-select">' +
    options(data.clients, state.client, 'All clients / projects') + '</select></div>';
  const markup = data.meetings.length ? renderMeetingRows(data.meetings) : empty(
    state.query || state.client ? 'No matching meetings' : 'No meetings here yet',
    state.query || state.client ? 'Try a shorter keyword or clear your filters.' : 'Minutes appear here after you save them.',
    state.query || state.client ? '<button class="button secondary" data-do="clear">Clear search and filters</button>' : '');
  document.querySelector('#results').innerHTML = '<div class="panel-head"><div><h2>' +
    (state.query ? 'Search results' : state.filter === 'Archived' ? 'Archived meetings' : 'Meeting library') + '</h2>' +
    (state.query ? '<p class="subtle small">Matches for “' + esc(state.query) + '”</p>' : '') +
    '</div></div>' + filter + markup + pager(data, 'meetings');
}

function actionsFrame() {
  content().innerHTML = navHeading('Action tracker', 'See who owns each task and when it’s due.') +
    '<section class="panel"><div class="panel-head"><h2>Action items</h2></div><div class="filters">' +
    filterButtons([['Active', 'Active'], ['Overdue', 'Overdue'], ['Open', 'Open'], ['In progress', 'In progress'],
      ['Done', 'Done']], state.actionStatus, 'action-filter') +
    '<label class="field"><span class="sr-only">Search tasks</span><input id="action-query" type="search" maxlength="120" ' +
    'placeholder="Search tasks or owners" value="' + esc(state.actionQuery) + '"></label></div>' +
    '<div id="results">' + loading() + '</div></section>';
}

function renderActions(data) {
  state.page = data.page;
  document.querySelector('#results').innerHTML = data.rows.length ?
    '<div class="table-wrap"><table><thead><tr><th scope="col">Task / Meeting</th><th scope="col">Owner</th>' +
    '<th scope="col">Deadline</th><th scope="col">Status</th></tr></thead><tbody>' + data.rows.map(a =>
      '<tr><td><div class="table-title">' + esc(a.task) + '</div><button class="text-button small" data-do="open" data-id="' +
      esc(a.meetingId) + '">' + esc(a.meeting) + '</button><span class="cell-note">' + esc(a.client) + '</span></td>' +
      '<td>' + esc(a.owner) + '</td><td><span class="inline-gap">' + formatDate(a.due) +
      (a.overdue ? badge('Overdue') : '') + '</span></td><td>' + (state.actor.canEdit ?
        '<select class="filter-select status-change" aria-label="Status for ' + esc(a.task) + '" data-id="' +
        esc(a.meetingId) + '" data-action="' + esc(a.id) + '" data-revision="' + a.revision + '">' +
        options(statusOptions, a.status) + '</select>' : badge(a.status)) + '</td></tr>').join('') +
    '</tbody></table></div>' + pager(data, 'actions') : empty('No action items', 'Try a different status or search.');
}

function renderActivity(data) {
  state.page = data.page;
  const rows = data.rows.map(a => '<tr><td class="nowrap">' + formatStamp(a.at) + '</td><td>' + esc(a.user) +
    '<span class="cell-note">' + esc(a.username) + '</span></td><td>' + esc(a.event) + '</td><td class="table-title">' +
    '<button data-do="open" data-id="' + esc(a.meetingId) + '">' + esc(a.title) + '</button></td></tr>').join('');
  content().innerHTML = navHeading('Activity log', 'See who created, updated, exported or archived meeting minutes.') +
    '<section class="panel">' + (rows ?
      '<div class="table-wrap"><table><thead><tr><th scope="col">Time</th><th scope="col">Account</th>' +
      '<th scope="col">Activity</th><th scope="col">Meeting</th></tr></thead><tbody>' + rows +
      '</tbody></table></div>' + pager(data, 'events') : empty('No activity yet', 'New meeting activity will appear here.')) +
    '</section>';
}

function renderSettings(data) {
  const folder = docLink(data.folderUrl, 'drive.google.com');
  content().innerHTML = navHeading('Settings', 'Manage sign-in duration and find the folder for Google Docs exports.') +
    '<form class="panel settings-form" id="settings-form"><h2>Saved sign-ins</h2>' + feedback() +
    '<p class="subtle small">This applies the next time a team member signs in and selects “Keep me signed in”.</p>' +
    '<label class="field">Days to stay signed in<input type="number" name="days" min="1" max="30" required value="' +
    esc(data.sessionDays) + '"></label><button type="submit" class="button primary">Save settings</button></form>' +
    '<section class="panel settings-form notice"><h2>Google Docs folder</h2><p class="subtle small">Google Drive controls who can open the exports.</p>' +
    (folder ? '<a class="text-button" href="' + folder + '" target="_blank" rel="noopener noreferrer">Open folder ↗</a>' : '') + '</section>';
}

function detailSection(title, html) {
  return '<section class="panel detail-section"><h2>' + title + '</h2>' + html + '</section>';
}

function detailList(items) {
  return items.length ? '<ul class="clean-list">' + items.map(item => '<li class="pre-line">' + esc(item) + '</li>').join('') +
    '</ul>' : '<p class="subtle">None recorded.</p>';
}

function detailLink(location) {
  const safe = docLink(location, urlHost(location));
  return safe ? '<a href="' + safe + '" target="_blank" rel="noopener noreferrer">' + esc(location) + '</a>' : esc(location);
}

function urlHost(value) {
  try { return new URL(value).hostname; } catch { return ''; }
}

function renderDetail(m) {
  state.meeting = m;
  const doc = docLink(m.docUrl, 'docs.google.com');
  const buttons = [];
  if (state.actor.canEdit && !m.archived) buttons.push('<button class="button secondary" data-do="edit">Edit</button>');
  if (state.actor.canCreate && !m.archived && !m.docCurrent) buttons.push(
    '<button class="button primary" data-do="export">' + (doc ? 'Update Google Doc' : 'Export to Google Docs') + '</button>');
  if (doc) buttons.push('<a class="button secondary" href="' + doc + '" target="_blank" rel="noopener noreferrer">Open Google Doc ↗</a>');
  if (state.actor.canArchive && !m.archived) buttons.push('<button class="button secondary" data-do="archive">Archive</button>');
  if (state.actor.canManage && m.archived) buttons.push('<button class="button secondary" data-do="restore">Restore</button>');
  const details = [['Meeting type', esc(m.type)], ['Time', m.start ? esc([m.start, m.end].filter(Boolean).join('–')) + ' WIB' : ''],
    ['Location / link', detailLink(m.location)], ['Created by', esc(m.createdBy)],
    ['Created', formatStamp(m.createdAt)], ['Last updated', formatStamp(m.updatedAt)]];
  const overview = '<dl class="description-grid">' + details.map(([label, value]) =>
    '<div><dt>' + label + '</dt><dd>' + (value || '—') + '</dd></div>').join('') + '</dl>';
  const attendees = m.attendees.length ? '<ul class="clean-list">' + m.attendees.map(a =>
    '<li>' + esc([a.name, a.role, a.company].filter(Boolean).join(' · ')) + '</li>').join('') + '</ul>' :
    '<p class="subtle">No attendees recorded.</p>';
  const discussion = m.discussions.length ? m.discussions.map(d =>
    '<h3>' + esc(d.topic) + '</h3><p class="pre-line">' + esc(d.summary || '—') + '</p>').join('') :
    '<p class="subtle">No discussion recorded.</p>';
  const actions = m.actions.length ? m.actions.map(a => '<div class="detail-action"><div><p><strong>' + esc(a.task) +
    '</strong></p><p class="small subtle">' + esc(a.owner) + ' · ' + formatDate(a.due) + '</p></div>' + badge(a.status) +
    '</div>').join('') : '<p class="subtle">No action items recorded.</p>';
  content().innerHTML = '<button class="text-button back" data-do="back">← Back</button><div class="page-heading"><div><span class="inline-gap">' +
    badge(m.state) + (m.archived ? badge('Archived') : '') + '</span><h1>' + esc(m.title) + '</h1><p class="subtle">' +
    esc(m.client) + ' · ' + formatDate(m.date, true) + '</p></div></div><div class="action-buttons">' + buttons.join('') +
    '</div>' + feedback() + (doc && !m.docCurrent && state.actor.canCreate ?
      '<p class="notice">The exported tab is from an earlier revision. Update it to publish the saved changes.</p>' : '') +
    '<div class="detail-grid">' + detailSection('Meeting details', overview) + detailSection('Attendees', attendees) +
    (m.objective ? detailSection('Meeting objective', '<p class="pre-line">' + esc(m.objective) + '</p>') : '') +
    detailSection('Discussion', discussion) + detailSection('Decisions', detailList(m.decisions)) +
    detailSection('Action items', actions) + detailSection('To confirm', detailList(m.confirmations)) +
    (m.nextMeeting ? detailSection('Next meeting', '<p class="pre-line">' + esc(m.nextMeeting) + '</p>') : '') +
    (m.notes ? detailSection('Additional notes', '<p class="pre-line">' + esc(m.notes) + '</p>') : '') + '</div>';
}

function input(label, name, value = '', attrs = '') {
  return '<label class="field">' + label + '<input name="' + name + '" value="' + esc(value) + '" ' + attrs + '></label>';
}

function area(label, name, value = '', limit = 2400) {
  return '<label class="field">' + label + '<textarea name="' + name + '" maxlength="' + limit + '">' +
    esc(value) + '</textarea></label>';
}

function repeatRow(kind, data = {}) {
  let fields;
  let columns = 'three';
  if (kind === 'attendees') {
    fields = input('Name', 'name', data.name, 'maxlength="120"') + input('Role', 'role', data.role, 'maxlength="120"') +
      input('Company (optional)', 'company', data.company, 'maxlength="120"');
  } else if (kind === 'discussions') {
    columns = '';
    fields = '<div class="wide">' + input('Topic', 'topic', data.topic, 'maxlength="180"') + '</div>' +
      '<div class="wide">' + area('Summary', 'summary', data.summary, 6000) + '</div>';
  } else {
    columns = 'four';
    fields = input('Task', 'task', data.task, 'maxlength="500"') + input('Owner', 'owner', data.owner, 'maxlength="120"') +
      input('Deadline', 'due', data.due, 'type="date" min="1900-01-01" max="9999-12-31"') +
      '<label class="field">Status<select name="status">' + options(statusOptions, data.status || 'Open') + '</select></label>';
  }
  return '<div class="repeater" data-kind="' + kind + '" data-id="' + esc(data.id || '') + '"><div class="form-grid ' + columns + '">' +
    fields + '</div><div class="repeater-foot"><button type="button" data-do="remove" class="remove">Remove</button></div></div>';
}

function repeaterSection(kind, title, singular, rows, includeBlank) {
  return '<section class="panel form-section"><h2>' + title + '</h2><div id="repeat-' + kind + '">' +
    (rows.length ? rows : includeBlank ? [{}] : []).map(row => repeatRow(kind, row)).join('') + '</div>' +
    '<button class="text-button" type="button" data-do="add" data-value="' + kind + '">＋ Add ' + singular + '</button></section>';
}

function clientField(meeting) {
  const current = meeting?.client;
  if (meeting?.clientLocked) return input('Client / Project', 'client', current, 'readonly');
  const clients = current && !state.clients.includes(current) ? [current, ...state.clients] : state.clients;
  return '<div><label class="field">Client / Project<select id="client-select" name="client" required>' +
    options(clients, current, 'Choose a client / project') + '</select></label>' +
    '<div id="new-client-fields" hidden>' +
    input('New client / project name', 'newClient', '', 'id="new-client-name" maxlength="120" disabled aria-describedby="client-matches"') +
    '<div id="client-matches" hidden></div></div>' +
    '<button type="button" class="text-button small" data-do="toggle-client" aria-expanded="false" ' +
    'aria-controls="new-client-fields">＋ Add new client / project</button></div>';
}

function toggleClientField(adding) {
  const select = document.querySelector('#client-select');
  const name = document.querySelector('#new-client-name');
  const toggle = document.querySelector('[data-do="toggle-client"]');
  select.closest('label').hidden = adding;
  select.disabled = adding;
  document.querySelector('#new-client-fields').hidden = !adding;
  name.disabled = !adding;
  name.required = adding;
  toggle.setAttribute('aria-expanded', String(adding));
  toggle.textContent = adding ? 'Choose a saved client / project' : '＋ Add new client / project';
  if (adding) renderClientMatches(name);
  (adding ? name : select).focus();
}

function clientKey(name) {
  return name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim().replace(/\s+/g, ' ');
}

function matchingClients(name) {
  const key = clientKey(name);
  const condensed = key.replace(/[^\p{L}\p{N}]/gu, '');
  return state.clients.filter(client => {
    const saved = clientKey(client);
    if (key && saved === key) return true;
    const words = saved.match(/[\p{L}\p{N}]+/gu) || [];
    const initials = words.map(word => Array.from(word)[0]).join('');
    const full = words.join('');
    return (condensed.length >= 2 && condensed === initials) ||
      (condensed.length >= 3 && full.length >= 3 && (full.startsWith(condensed) || condensed.startsWith(full)));
  });
}

function renderClientMatches(input) {
  const clients = matchingClients(input.value);
  const exact = clients.find(client => clientKey(client) === clientKey(input.value));
  input.setCustomValidity(exact ? 'This client already exists. Choose it below.' : '');
  const matches = document.querySelector('#client-matches');
  matches.hidden = clients.length === 0;
  matches.innerHTML = clients.length ?
    '<p class="small subtle" role="status">' + (exact ? 'This client already exists.' : 'Similar saved clients') + '</p>' +
    '<div class="action-buttons">' + (exact ? [exact] : clients.slice(0, 4)).map(client =>
      '<button type="button" class="text-button small" data-do="use-client" data-value="' + esc(client) + '">Use ' +
      esc(client) + '</button>').join('') + '</div>' : '';
}

function renderEditor(m) {
  const extra = m?.objective || m?.nextMeeting || m?.notes;
  content().innerHTML = '<button class="text-button back" data-do="cancel">← Back</button><div class="page-heading"><div><h1>' +
    (m ? 'Edit meeting' : 'New meeting') + '</h1><p class="subtle">Dates and times use WIB.</p></div></div>' +
    '<form id="meeting-form" class="form-stack">' + feedback() +
    '<section class="panel form-section"><h2>Meeting details</h2><div class="form-grid">' +
    '<div class="wide">' + input('Meeting title', 'title', m?.title, 'required maxlength="160"') + '</div>' +
    clientField(m) +
    '<label class="field">Meeting type<select name="type">' + options(types, m?.type, 'Choose a type') + '</select></label>' +
    '<div class="wide form-grid three">' +
    input('Date', 'date', m?.date || currentDay(), 'type="date" required min="1900-01-01" max="9999-12-31"') +
    input('Start time', 'start', m?.start, 'type="time"') + input('End time', 'end', m?.end, 'type="time"') + '</div>' +
    '<div class="wide">' + input('Location or meeting link', 'location', m?.location, 'maxlength="500"') + '</div>' +
    '</div></section>' + repeaterSection('attendees', 'Attendees', 'attendee', m?.attendees || [], true) +
    repeaterSection('discussions', 'Discussion points', 'discussion point', m?.discussions || [], true) +
    repeaterSection('actions', 'Action items', 'action item', m?.actions || [], false) +
    '<section class="panel form-section"><div class="form-grid">' +
    area('Decisions (one per line)', 'decisions', m?.decisions.join('\n'), 12000) +
    area('To confirm (one per line)', 'confirmations', m?.confirmations.join('\n'), 12000) + '</div></section>' +
    '<details class="panel form-section"' + (extra ? ' open' : '') + '><summary>Optional meeting notes</summary><div class="form-grid">' +
    area('Meeting objective', 'objective', m?.objective) + area('Next meeting', 'nextMeeting', m?.nextMeeting) +
    '<div class="wide">' + area('Additional notes', 'notes', m?.notes, 4000) + '</div></div></details>' +
    '<div class="panel form-footer"><button type="button" class="button secondary" data-do="cancel">Cancel</button>' +
    '<div class="action-buttons">' + (m?.state === 'Final' ? '' :
      '<button type="submit" class="button secondary" value="Draft">Save draft</button>') +
    '<button type="submit" class="button primary" value="Final">' + (m?.state === 'Final' ? 'Save changes' : 'Save final') +
    '</button></div></div></form>';
}

function meetingPayload(form, saveAs) {
  const fields = new FormData(form);
  const value = name => String(fields.get(name) || '').trim();
  const records = (kind, keys) => [...form.querySelectorAll('[data-kind="' + kind + '"]')].map(row => {
    const values = Object.fromEntries(keys.map(key => [key, row.querySelector('[name="' + key + '"]').value.trim()]));
    if (!Object.entries(values).some(([k, v]) => k !== 'status' && v)) return null;
    return kind === 'actions' && row.dataset.id ? { ...values, id: row.dataset.id } : values;
  }).filter(Boolean);
  const lines = name => value(name).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const m = state.meeting;
  return { ...(m ? { id: m.id, revision: m.revision } : {}),
    ...Object.fromEntries(['title', 'date', 'type', 'start', 'end', 'location', 'objective', 'nextMeeting',
      'notes'].map(key => [key, value(key)])), state: saveAs, client: value('client') || value('newClient'),
    attendees: records('attendees', ['name', 'role', 'company']), discussions: records('discussions', ['topic', 'summary']),
    actions: records('actions', ['task', 'owner', 'due', 'status']), decisions: lines('decisions'),
    confirmations: lines('confirmations') };
}

let backScreen = 'meetings';

function ask(title, message, label) {
  const modal = document.querySelector('#confirm-dialog');
  modal.querySelector('#confirm-title').textContent = title;
  modal.querySelector('#confirm-text').textContent = message;
  modal.querySelector('#confirm-button').textContent = label;
  modal.returnValue = 'cancel';
  return new Promise(resolve => {
    modal.addEventListener('close', () => resolve(modal.returnValue === 'confirm'), { once: true });
    modal.showModal();
  });
}

async function navigate(screen, id = '') {
  clearTimeout(searchTimer);
  ++state.epoch;
  state.screen = screen;
  state.id = id;
  state.dirty = false;
  if (screen !== 'detail' && screen !== 'editor') state.meeting = null;
  shell();
  window.scrollTo(0, 0);
  if (screen === 'meetings') meetingFrame();
  else if (screen === 'actions') actionsFrame();
  else content().innerHTML = loading();
  await refresh();
}

async function refresh() {
  const epoch = ++state.epoch;
  const { screen, id, page, query, filter, client, actionStatus, actionQuery } = state;
  try {
    if (screen === 'meetings') {
      const data = await api('meetings', { page, query, filter, client });
      if (epoch === state.epoch) renderMeetings(data);
    } else if (screen === 'actions') {
      const data = await api('actions', { page, status: actionStatus, query: actionQuery });
      if (epoch === state.epoch) renderActions(data);
    } else if (screen === 'detail') {
      const data = await api('meeting', { id });
      if (epoch === state.epoch) renderDetail(data);
    } else if (screen === 'editor') {
      const clients = state.clients ?? (await api('meetings')).clients;
      if (epoch === state.epoch) {
        state.clients = clients;
        renderEditor(state.meeting);
        content().querySelector('[name="title"]').focus();
      }
    } else if (screen === 'activity') {
      const data = await api('activity', { page });
      if (epoch === state.epoch) renderActivity(data);
    } else if (screen === 'settings') {
      const data = await api('settings');
      if (epoch === state.epoch) renderSettings(data);
    }
  } catch (error) {
    if (epoch !== state.epoch || error.code === 'AUTH') return;
    const container = document.querySelector('#results') || content();
    if (container) container.innerHTML = empty('Could not load this page', error.message,
      '<button class="button secondary" data-do="retry">Try again</button>' +
      (screen === 'detail' ? ' <button class="button secondary" data-do="back">Back</button>' :
        screen === 'editor' ? ' <button class="button secondary" data-do="cancel">Cancel</button>' : ''));
  }
}

function resetFilters() {
  state.page = 1;
  state.query = '';
  state.filter = 'All';
  state.client = '';
}

function updateFilter(value) {
  state.filter = value;
  state.page = 1;
  return refresh();
}

async function signIn(credentials, button) {
  button.disabled = true;
  button.textContent = 'Signing in…';
  try {
    const { token, actor } = await api('login', credentials);
    state.token = token;
    state.actor = actor;
    rememberToken(token, credentials.remember);
    resetFilters();
    await navigate('meetings');
  } catch (error) {
    showError(error);
    button.disabled = false;
    button.textContent = 'Sign in';
  }
}

async function onClick(event) {
  const button = event.target.closest('[data-do]');
  if (!button || button.disabled || state.pending) return;
  const { do: verb, value, screen, id } = button.dataset;
  if (verb === 'demo') {
    await signIn({ user: 'hop', pin: '', remember: true }, document.querySelector('#login-form button[type="submit"]'));
  } else if (verb === 'nav') {
    if (state.dirty && !await ask('Discard changes?', 'Your unsaved changes will be lost.', 'Discard')) return;
    state.page = 1;
    if (screen === 'meetings') resetFilters();
    await navigate(screen);
  } else if (verb === 'new' || verb === 'edit') {
    if (verb === 'new') { state.meeting = null; backScreen = 'meetings'; }
    await navigate('editor');
  } else if (verb === 'toggle-client') {
    toggleClientField(button.getAttribute('aria-expanded') === 'false');
  } else if (verb === 'use-client') {
    document.querySelector('#client-select').value = value;
    toggleClientField(false);
    state.dirty = true;
  } else if (verb === 'open') {
    backScreen = state.screen;
    await navigate('detail', id);
  } else if (verb === 'back') {
    await navigate(backScreen);
  } else if (verb === 'cancel') {
    state.dirty = false;
    await navigate(state.meeting ? 'detail' : 'meetings', state.meeting?.id);
  } else if (verb === 'retry') {
    await navigate(state.screen, state.id);
  } else if (verb === 'add') {
    const container = document.querySelector('#repeat-' + value);
    container.insertAdjacentHTML('beforeend', repeatRow(value));
    container.lastElementChild.querySelector('input').focus();
    state.dirty = true;
  } else if (verb === 'remove') {
    const row = button.closest('.repeater');
    const section = row.closest('section');
    row.remove();
    section.querySelector('[data-do="add"]').focus();
    state.dirty = true;
  } else if (verb === 'meet-filter') {
    await updateFilter(value);
  } else if (verb === 'action-filter') {
    state.actionStatus = value;
    state.page = 1;
    actionsFrame();
    await refresh();
  } else if (verb === 'stat') {
    resetFilters();
    if (value === 'Actions') { state.actionStatus = 'Active'; state.actionQuery = ''; await navigate('actions'); }
    else { state.filter = value; await navigate('meetings'); }
  } else if (verb === 'clear') {
    resetFilters();
    await navigate('meetings');
  } else if (verb === 'page') {
    state.page += Number(value);
    await refresh();
  } else if (verb === 'export' || verb === 'archive' || verb === 'restore') {
    const m = state.meeting;
    if (verb === 'archive' && !await ask('Archive this meeting?', 'It will move to the Archived filter.', 'Archive')) return;
    state.pending = true;
    button.disabled = true;
    const oldLabel = button.textContent;
    button.textContent = verb === 'export' ? 'Exporting…' : 'Saving…';
    try {
      const payload = { id: m.id, revision: m.revision };
      const data = verb === 'export' ? await mutate('export', payload) :
        await mutate('archive', { ...payload, archived: verb === 'archive' });
      renderDetail(data);
      showToast(verb === 'export' ? 'Google Docs tab is ready.' : verb === 'archive' ? 'Meeting archived.' : 'Meeting restored.');
    } catch (error) {
      if (error.code !== 'AUTH') showError(error);
    } finally {
      button.disabled = false;
      button.textContent = oldLabel;
      state.pending = false;
    }
  } else if (verb === 'logout') {
    if (state.dirty && !await ask('Sign out?', 'Your unsaved changes will be lost.', 'Sign out')) return;
    state.pending = true;
    try { await api('logout'); }
    catch (error) {
      if (error.code !== 'AUTH') showToast('Signed out here. Google could not revoke the session.');
    } finally { clearSession(); renderLogin(); }
  }
}

app.addEventListener('click', onClick);

app.addEventListener('input', event => {
  if (event.target.closest('#meeting-form')) state.dirty = true;
  if (event.target.id === 'new-client-name') renderClientMatches(event.target);
  if (event.target.id === 'search') {
    clearTimeout(searchTimer);
    state.query = event.target.value.trim();
    state.page = 1;
    ++state.epoch;
    searchTimer = setTimeout(() => {
      if (state.screen === 'meetings') refresh();
      else { resetFilters(); state.query = event.target.value.trim(); navigate('meetings'); document.querySelector('#search').focus(); }
    }, 280);
  }
  if (event.target.id === 'action-query') {
    clearTimeout(searchTimer);
    state.actionQuery = event.target.value.trim();
    state.page = 1;
    ++state.epoch;
    searchTimer = setTimeout(refresh, 280);
  }
});

app.addEventListener('change', async event => {
  const control = event.target;
  if (control.id === 'client-filter') {
    state.client = control.value;
    state.page = 1;
    await refresh();
  }
  if (control.classList.contains('status-change') && !state.pending) {
    state.pending = true;
    document.querySelectorAll('.status-change').forEach(select => { select.disabled = true; });
    try {
      await mutate('action', { id: control.dataset.id, actionId: control.dataset.action,
        revision: Number(control.dataset.revision), status: control.value });
      showToast('Action status saved.');
    } catch (error) {
      if (error.code !== 'AUTH') showToast(error.message);
    } finally {
      state.pending = false;
      if (state.actor) await refresh();
    }
  }
});

app.addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.target;
  if (form.id === 'global-search') {
    clearTimeout(searchTimer);
    state.query = new FormData(form).get('search').trim();
    state.page = 1;
    if (state.screen !== 'meetings') { state.filter = 'All'; state.client = ''; await navigate('meetings'); }
    else await refresh();
    return;
  }
  if (state.pending) return;
  if (form.id === 'login-form') {
    const fields = new FormData(form);
    await signIn({ user: fields.get('user'), pin: fields.get('pin'), remember: fields.has('remember') },
      form.querySelector('[type="submit"]'));
    return;
  }
  const saveAs = event.submitter?.value || 'Draft';
  if (form.id === 'meeting-form') {
    const newClient = new FormData(form).get('newClient')?.trim();
    if (newClient && matchingClients(newClient).length && !await ask('Add a separate client / project?',
      'A similar name already exists. Save “' + newClient + '” as a separate client / project?', 'Keep separate')) return;
    if (saveAs === 'Final' && state.meeting?.state !== 'Final' &&
        !await ask('Save as final?', 'After this, only Head of Production can edit the meeting.', 'Save final')) return;
  }
  state.pending = true;
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach(button => { button.disabled = true; });
  const errorBox = form.querySelector('#feedback');
  if (errorBox) errorBox.hidden = true;
  try {
    if (form.id === 'meeting-form') {
      const data = await mutate('save', meetingPayload(form, saveAs));
      if (!state.clients.includes(data.client)) {
        state.clients = [...state.clients, data.client].sort((a, b) => a.localeCompare(b));
      }
      state.dirty = false;
      state.screen = 'detail';
      state.id = data.id;
      shell();
      renderDetail(data);
      window.scrollTo(0, 0);
      showToast(data.state === 'Final' ? 'Final meeting saved.' : 'Draft saved.');
    } else if (form.id === 'settings-form') {
      const data = await api('saveSettings', { sessionDays: Number(new FormData(form).get('days')) });
      renderSettings(data);
      showToast('Settings saved.');
    }
  } catch (error) {
    if (error.code !== 'AUTH') showError(error);
  } finally {
    state.pending = false;
    buttons.forEach(button => { button.disabled = false; });
  }
});

window.addEventListener('beforeunload', event => {
  if (!state.dirty) return;
  event.preventDefault();
  event.returnValue = '';
});

(async function start() {
  state.token = persistedToken();
  if (!state.token) { renderLogin(); return; }
  try {
    state.actor = await api('session');
    await navigate('meetings');
  } catch (error) {
    if (error.code !== 'AUTH') renderLogin(error.message);
  }
})();
