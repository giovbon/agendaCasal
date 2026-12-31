'use strict';

/* ============================================================
   utilidades
   ============================================================ */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

const pad = (n) => String(n).padStart(2, '0');
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const toMin = (t) => {
  if (!t) return 0;
  const parts = String(t).split(':');
  const h = Number(parts[0]) || 0;
  const m = Number(parts[1]) || 0;
  return h * 60 + m;
};
const fromMin = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const parseDate = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
};
const addDays = (s, n) => {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const fmtShort = (s) => {
  const d = parseDate(s);
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
};
const capitalize = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

const fmtDuration = (start, end) => {
  const diff = toMin(end) - toMin(start);
  if (diff <= 0) return '';
  const h = Math.floor(diff / 60);
  const m = diff % 60;
  if (h && m) return `${h}h${m}m`;
  if (h) return `${h}h`;
  return `${m}m`;
};

const fmtMin = (total) => {
  const m = Math.max(0, Math.round(total));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h && r) return `${h}h${r}m`;
  if (h) return `${h}h`;
  return `${r}m`;
};

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, opts = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), opts.timeout || 20000) : null;
  try {
    const res = await fetch(path, {
      credentials: 'same-origin',
      method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
      signal: controller ? controller.signal : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch (_) {
      /* resposta sem corpo */
    }
    if (!res.ok) throw new ApiError((data && data.error) || 'Erro inesperado', res.status);
    return data;
  } catch (err) {
    if (err && err.name === 'AbortError') throw new ApiError('Tempo esgotado. Tente novamente.', 0);
    if (err instanceof TypeError) throw new ApiError('Sem conexão com o servidor.', 0);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ============================================================
   estado
   ============================================================ */

const state = {
  me: null,
  users: [],
  date: todayStr(),
  events: [],
};

// Cada navegação de dia recebe uma sequência. Respostas antigas são descartadas
// para não sobrescrever o dia que o usuário está vendo agora.
let dayLoadSeq = 0;

/* ============================================================
   inicialização / autenticação
   ============================================================ */

async function init() {
  bindGlobal();
  try {
    const me = await api('/api/me', { timeout: 8000 });
    enterApp(me);
  } catch (err) {
    if (err.status !== 401) toast(err.message || 'Sem conexão com o servidor.');
    const st = await fetch('/api/status')
      .then((r) => r.json())
      .catch(() => ({ setupRequired: false, names: [] }));
    showAuth(st);
  }
}

function showAuth(st) {
  $('#app').classList.add('hidden');
  $('#auth').classList.remove('hidden');
  const setup = !!st.setupRequired;
  $('#login-form').classList.toggle('hidden', setup);
  $('#setup-form').classList.toggle('hidden', !setup);
  if (st.names && st.names.length) {
    $('#auth-sub').textContent = st.names.join(' & ');
  }
  setTimeout(() => {
    const first = setup ? $('#setup-form input[name=name]') : $('#li-user');
    if (first) first.focus();
  }, 60);
}

function enterApp(me) {
  state.me = me.user;
  state.users = me.users;
  $('#auth').classList.add('hidden');
  $('#app').classList.remove('hidden');
  const fromHash = location.hash.replace(/^#\/?/, '');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(fromHash) ? fromHash : todayStr();
  loadDay(date, { silent: true });
}

/* ============================================================
   carregar dia e renderizar
   ============================================================ */

async function loadDay(date, opts = {}) {
  state.date = date;
  const seq = ++dayLoadSeq;
  if (location.hash !== '#/' + date) history.replaceState(null, '', '#/' + date);
  try {
    const data = await api('/api/day?date=' + encodeURIComponent(date));
    if (seq !== dayLoadSeq) return; // uma navegação mais nova já está no ar
    state.events = data.events || [];
    state.users = data.users || state.users;
    render();
    if (data.copiedFrom && !opts.silent) {
      toast(`Rotina de ${fmtShort(data.copiedFrom)} copiada para este dia`);
    }
  } catch (err) {
    if (seq !== dayLoadSeq) return;
    if (err.status === 401) {
      const st = await fetch('/api/status').then((r) => r.json()).catch(() => ({ setupRequired: false, names: [] }));
      return showAuth(st);
    }
    toast(err.message);
  }
}

function render() {
  const d = parseDate(state.date);
  const long = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  $('#date-title').textContent = capitalize(long);
  const count = state.events.length;
  $('#date-sub').textContent = `${d.getFullYear()} · ${count} ${count === 1 ? 'evento' : 'eventos'}`;

  renderWho();
  renderBanner();
  renderGantt();
  renderDayLoad();
}

function renderWho() {
  $('#who').innerHTML = state.users
    .map((u) => `<span class="who-item"><span class="dot c${u.color}"></span>${esc(u.name)}</span>`)
    .join('<span class="amp">&amp;</span>');
}

function renderBanner() {
  const b = $('#banner');
  if (state.events.length > 0) {
    b.classList.add('hidden');
    b.innerHTML = '';
    return;
  }
  b.classList.remove('hidden');
  b.innerHTML = `
    <span>Nenhum evento neste dia.</span>
    <div class="banner-actions">
      <button class="btn" id="banner-copy">Copiar semana passada</button>
      <button class="btn btn-primary" id="banner-new">Criar evento</button>
    </div>`;
  $('#banner-copy').addEventListener('click', copyPrevious);
  $('#banner-new').addEventListener('click', () => openEventModal(null, {}));
}

async function copyPrevious() {
  try {
    const r = await api('/api/day/copy', { body: { date: state.date } });
    toast(`${r.count} ${r.count === 1 ? 'evento copiado' : 'eventos copiados'} de ${fmtShort(r.copiedFrom)}`);
    loadDay(state.date, { silent: true });
  } catch (err) {
    toast(err.message);
  }
}

/* ============================================================
   gantt
   ============================================================ */

function packLanes(events) {
  const lanes = [];
  const sorted = [...events].sort((a, b) => toMin(a.start) - toMin(b.start) || toMin(a.end) - toMin(b.end));
  for (const ev of sorted) {
    const s = toMin(ev.start);
    const e = toMin(ev.end);
    let lane = lanes.find((l) => l.every((o) => toMin(o.end) <= s || toMin(o.start) >= e));
    if (!lane) {
      lane = [];
      lanes.push(lane);
    }
    lane.push(ev);
  }
  return lanes;
}

function barHTML(ev, color, gapMin) {
  const s = toMin(ev.start);
  const e = toMin(ev.end);
  const left = (s / 1440) * 100;
  const width = Math.max((e - s) / 1440 * 100, 0.35);
  const outside = gapMin >= 6 ? `<span class="bar-outside">${esc(ev.name)}</span>` : '';
  const dur = fmtDuration(ev.start, ev.end);
  const title = dur ? `${esc(ev.name)} · ${esc(ev.start)}–${esc(ev.end)} (${dur})` : `${esc(ev.name)} · ${esc(ev.start)}–${esc(ev.end)}`;
  return `<button type="button" class="bar c${color}" data-id="${esc(ev.id)}" data-gap="${Math.round(gapMin)}" style="left:${left.toFixed(4)}%;width:${width.toFixed(4)}%" title="${title}">
    <span class="bar-name">${esc(ev.name)}</span>
    <span class="bar-time">${esc(ev.start)}–${esc(ev.end)}</span>${outside}
  </button>`;
}

// Mostra o nome fora da barra quando ele não couber dentro.
function fitOutsideLabels() {
  const g = $('#gantt');
  if (!g) return;
  $$('.lane', g).forEach((lane) => {
    const w = lane.clientWidth;
    if (!w) return;
    $$('.bar', lane).forEach((bar) => {
      const out = bar.querySelector('.bar-outside');
      if (!out) return;
      const nameEl = bar.querySelector('.bar-name');
      const hidden = getComputedStyle(nameEl).display === 'none';
      const truncated = hidden || nameEl.scrollWidth > nameEl.clientWidth + 1;
      // Só vale repetir o nome fora quando a barra é bem estreita.
      if (!truncated || bar.offsetWidth > 70) {
        out.style.display = 'none';
        return;
      }
      const gap = Number(bar.dataset.gap) || 0;
      const px = (gap / 1440) * w - 6;
      if (px < 34) {
        out.style.display = 'none';
      } else {
        out.style.display = 'block';
        out.style.maxWidth = Math.floor(px) + 'px';
      }
    });
  });
}

// Em telas estreitas, começa a rolagem perto do primeiro evento do dia.
function scrollToRelevant() {
  const g = $('#gantt');
  if (!g || g.scrollWidth <= g.clientWidth + 4) return;
  let target = 8 * 60;
  if (state.events.length) {
    target = Math.min(...state.events.map((e) => toMin(e.start)));
    if (state.date === todayStr()) {
      const n = new Date();
      target = Math.min(target, n.getHours() * 60 + n.getMinutes());
    }
  } else if (state.date === todayStr()) {
    const n = new Date();
    target = n.getHours() * 60 + n.getMinutes();
  }
  const pct = Math.max(0, (target - 45) / 1440);
  g.scrollLeft = pct * g.scrollWidth;
}

function renderGantt() {
  const sections = state.users.map((u) => ({
    key: 'u-' + u.id,
    title: u.name,
    color: u.color,
    cat: 'individual',
    events: state.events.filter((e) => e.category === 'individual' && e.userId === u.id),
  }));
  sections.push({
    key: 'casal',
    title: 'Casal',
    color: 2,
    cat: 'casal',
    events: state.events.filter((e) => e.category === 'casal'),
  });

  let html = '<div class="gantt-inner"><div class="ruler">';
  for (let h = 0; h < 24; h++) {
    html += `<span class="hour" style="left:${((h / 24) * 100).toFixed(4)}%">${pad(h)}</span>`;
  }
  html += '</div><div class="sections">';

  for (const sec of sections) {
    const isMe = sec.key === 'u-' + state.me.id;
    html += '<div class="sec">';
    html += `<div class="sec-head">
      <span class="dot c${sec.color}"></span>
      <span class="sec-name">${esc(sec.title)}</span>
      ${isMe ? '<span class="sec-you">você</span>' : ''}
      <span class="sec-count">${sec.events.length}</span>
    </div>`;

    const lanes = packLanes(sec.events);
    if (lanes.length === 0) lanes.push([]);
    html += '<div class="lanes">';
    for (const lane of lanes) {
      const create = sec.key === 'casal' || isMe ? '1' : '0';
      html += `<div class="lane" data-create="${create}" data-cat="${sec.cat}">`;
      for (let i = 0; i < lane.length; i++) {
        const ev = lane[i];
        const next = lane[i + 1];
        const gap = (next ? toMin(next.start) : 1440) - toMin(ev.end);
        html += barHTML(ev, sec.color, Math.max(0, gap));
      }
      html += '</div>';
    }
    html += '</div></div>';
  }

  if (state.date === todayStr()) {
    const now = new Date();
    const pct = ((now.getHours() * 60 + now.getMinutes()) / 1440) * 100;
    html += `<div class="now" style="left:${pct.toFixed(4)}%"></div>`;
  }

  html += '</div></div>';
  const g = $('#gantt');
  const prevScroll = g.scrollLeft;
  const sameDate = g.dataset.date === state.date;
  g.innerHTML = html;
  g.dataset.date = state.date;
  fitOutsideLabels();
  if (sameDate && prevScroll > 0) g.scrollLeft = prevScroll;
  else requestAnimationFrame(scrollToRelevant);
}

/* ============================================================
   resumo do dia — ocupado x livre
   ============================================================ */

function mergeIntervals(intervals) {
  const list = intervals
    .map(([s, e]) => [Math.max(0, Math.min(1440, s)), Math.max(0, Math.min(1440, e))])
    .filter(([s, e]) => e > s)
    .sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of list) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return merged;
}

// Considera só a rotina do usuário logado + os eventos do casal.
function renderDayLoad() {
  const el = $('#dayload');
  if (!el) return;

  const toIntervals = (events) => events.map((e) => [toMin(e.start), toMin(e.end)]);
  const personal = mergeIntervals(
    toIntervals(state.events.filter((e) => e.category === 'individual' && e.userId === state.me.id))
  );
  const couple = mergeIntervals(toIntervals(state.events.filter((e) => e.category === 'casal')));
  const busy = mergeIntervals([...personal, ...couple]);

  const sum = (list) => list.reduce((acc, [s, e]) => acc + (e - s), 0);
  const mineMin = sum(personal);
  const coupleMin = sum(couple);
  const busyMin = sum(busy);
  const freeMin = Math.max(0, 1440 - busyMin);

  const segments = (list, cls, label) =>
    list
      .map(([s, e]) => {
        const left = (s / 1440) * 100;
        const width = ((e - s) / 1440) * 100;
        const title = `${label} · ${fromMin(s)}–${fromMin(e)}`;
        return `<span class="load-seg ${cls}" style="left:${left.toFixed(4)}%;width:${width.toFixed(4)}%" title="${esc(title)}"></span>`;
      })
      .join('');

  const stats = [];
  if (mineMin > 0) {
    stats.push(
      `<span class="load-stat"><span class="load-swatch c${state.me.color}"></span>Você <b>${fmtMin(mineMin)}</b></span>`
    );
  }
  if (coupleMin > 0) {
    stats.push(`<span class="load-stat"><span class="load-swatch c2"></span>Casal <b>${fmtMin(coupleMin)}</b></span>`);
  }
  stats.push(`<span class="load-stat"><span class="load-swatch free"></span>Livre <b>${fmtMin(freeMin)}</b></span>`);

  let marker = '';
  if (state.date === todayStr()) {
    const now = new Date();
    const pct = ((now.getHours() * 60 + now.getMinutes()) / 1440) * 100;
    marker = `<span class="load-now" style="left:${pct.toFixed(4)}%"></span>`;
  }

  el.innerHTML = `
    <div class="load-head">
      <span class="load-title">Ocupado ${fmtMin(busyMin)}</span>
      <div class="load-stats">${stats.join('')}</div>
    </div>
    <div class="load-track" role="img" aria-label="Linha das 24 horas: ${fmtMin(busyMin)} ocupado e ${fmtMin(freeMin)} livre">
      ${segments(couple, 'c2 couple', 'Casal')}${segments(personal, `c${state.me.color} personal`, 'Você')}${marker}
    </div>
    <div class="load-scale"><span>00h</span><span>06h</span><span>12h</span><span>18h</span><span>24h</span></div>`;
}

/* ============================================================
   modais
   ============================================================ */

let closeCurrent = null;
const modalStack = [];

function openModal(inner, cls = '', opts = {}) {
  if (!opts.stack) closeModal();

  const overlay = document.createElement('div');
  overlay.className = 'overlay' + (opts.overlayClass ? ` ${opts.overlayClass}` : '');
  overlay.innerHTML = `<div class="modal ${cls}" role="dialog" aria-modal="true">${inner}</div>`;
  $('#modals').appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('in'));

  let closed = false;
  const close = (force = false) => {
    if (closed) return;
    if (!force && typeof opts.beforeClose === 'function' && opts.beforeClose() === false) return;
    closed = true;
    if (typeof opts.onClose === 'function') opts.onClose();
    overlay.classList.remove('in');
    setTimeout(() => overlay.remove(), 170);
    const i = modalStack.indexOf(close);
    if (i >= 0) modalStack.splice(i, 1);
    closeCurrent = modalStack.length ? modalStack[modalStack.length - 1] : null;
  };
  overlay.addEventListener('mousedown', (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => close()));
  modalStack.push(close);
  closeCurrent = close;
  return { overlay, modal: overlay.firstElementChild, close };
}

function closeModal() {
  while (modalStack.length) modalStack[modalStack.length - 1](true);
}

function defaultStart() {
  if (state.date !== todayStr()) return '08:00';
  const now = new Date();
  let m = Math.ceil((now.getHours() * 60 + now.getMinutes()) / 15) * 15;
  if (m >= 23 * 60 + 45) m = 23 * 60 + 45;
  return fromMin(m);
}

function openEventModal(ev, preset = {}) {
  const isNew = !ev;
  const e = ev || {
    name: '',
    start: preset.start || defaultStart(),
    end: preset.end || fromMin(Math.min(1440, toMin(preset.start || defaultStart()) + 60)),
    category: preset.category || 'individual',
    userId: preset.category === 'casal' ? null : state.me.id,
    date: state.date,
  };

  const canEdit = isNew || e.category === 'casal' || e.userId === state.me.id;
  const owner = state.users.find((u) => u.id === e.userId);
  const subtitle = e.category === 'casal' ? 'Evento do casal' : owner ? `Rotina de ${owner.name}` : 'Rotina individual';

  const inner = `
    <div class="modal-head">
      <div>
        <h2>${isNew ? 'Novo evento' : 'Evento'}</h2>
        <p class="modal-sub">${esc(subtitle)} · ${fmtShort(state.date)}</p>
      </div>
      <button type="button" class="btn-icon" data-close aria-label="Fechar">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"></path></svg>
      </button>
    </div>
    <form class="event-form">
      <div class="field">
        <label for="ev-name">Nome</label>
        <input id="ev-name" name="name" maxlength="80" placeholder="Ex.: Academia" value="${esc(e.name)}" ${canEdit ? '' : 'disabled'} required>
      </div>
      <div class="row2">
        <div class="field">
          <label for="ev-start">Início</label>
          <input id="ev-start" type="time" name="start" step="300" value="${e.start}" ${canEdit ? '' : 'disabled'} required>
        </div>
        <div class="field">
          <label for="ev-end">Fim</label>
          <input id="ev-end" type="time" name="end" step="300" value="${e.end}" ${canEdit ? '' : 'disabled'} required>
        </div>
      </div>
      ${canEdit ? '' : `<p class="notice">Este é um evento individual de ${esc(owner ? owner.name : 'outra pessoa')}. Você pode ver, mas não alterar.</p>`}
      <p class="form-error" hidden></p>
      <div class="modal-foot">
        ${!isNew && canEdit ? '<button type="button" class="btn btn-ghost-danger" data-del>Excluir</button>' : '<span></span>'}
        <div class="foot-right">
          <button type="button" class="btn" data-close>${canEdit ? 'Cancelar' : 'Fechar'}</button>
          ${canEdit ? '<button type="submit" class="btn btn-primary">Salvar</button>' : ''}
        </div>
      </div>
    </form>`;

  const { modal, close } = openModal(inner);
  const form = $('form', modal);
  const errEl = $('.form-error', modal);
  // category vem do preset (lane clicada) - não há mais seletor no modal

  const showError = (msg) => {
    errEl.textContent = msg;
    errEl.hidden = false;
  };

  form.addEventListener('submit', async (evt) => {
    evt.preventDefault();
    errEl.hidden = true;
    const fd = new FormData(form);
    const payload = {
      date: e.date || state.date,
      name: String(fd.get('name') || '').trim(),
      start: fd.get('start'),
      end: fd.get('end'),
      category: e.category,
    };
    if (!payload.name) return showError('Informe o nome do evento.');
    if (!payload.start || !payload.end) return showError('Informe o início e o fim.');
    if (toMin(payload.end) <= toMin(payload.start)) return showError('O fim deve ser depois do início.');

    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      if (isNew) {
        await api('/api/events', { body: payload });
      } else {
        await api('/api/events/' + encodeURIComponent(e.id), { method: 'PUT', body: payload });
      }
      close();
      toast(isNew ? 'Evento criado' : 'Evento atualizado');
      loadDay(state.date, { silent: true });
    } catch (err) {
      showError(err.message);
      btn.disabled = false;
    }
  });

  const del = $('[data-del]', modal);
  if (del) {
    let armed = false;
    let timer = null;
    del.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        del.textContent = 'Confirmar exclusão?';
        timer = setTimeout(() => {
          armed = false;
          del.textContent = 'Excluir';
        }, 3500);
        return;
      }
      clearTimeout(timer);
      del.disabled = true;
      try {
        await api('/api/events/' + encodeURIComponent(e.id), { method: 'DELETE' });
        close();
        toast('Evento excluído');
        loadDay(state.date, { silent: true });
      } catch (err) {
        del.disabled = false;
        showError(err.message);
      }
    });
  }

  if (canEdit && isNew) setTimeout(() => $('#ev-name', modal)?.focus(), 80);
}

/* ---------- calendário ---------- */

function openCalendar() {
  let ym = state.date.slice(0, 7);
  let drawSeq = 0;
  const { modal, close } = openModal('', 'cal-modal');

  const draw = async () => {
    const seq = ++drawSeq;
    let counts = {};
    try {
      const r = await api('/api/month?ym=' + encodeURIComponent(ym));
      counts = r.counts || {};
    } catch (_) {
      /* segue sem pontos */
    }
    if (seq !== drawSeq) return; // o usuário já trocou de mês

    const [y, m] = ym.split('-').map(Number);
    const first = new Date(y, m - 1, 1);
    const offset = (first.getDay() + 6) % 7; // segunda = 0
    const daysInMonth = new Date(y, m, 0).getDate();
    const cells = Math.ceil((offset + daysInMonth) / 7) * 7;
    const title = new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(first);
    const today = todayStr();
    const dows = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

    let days = '';
    for (let i = 0; i < cells; i++) {
      const dayNum = i - offset + 1;
      const d = new Date(y, m - 1, dayNum);
      const ds = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const out = d.getMonth() !== m - 1;
      const cls = ['cal-day', out ? 'out' : '', ds === state.date ? 'sel' : '', ds === today ? 'today' : '']
        .filter(Boolean)
        .join(' ');
      days += `<button type="button" class="${cls}" data-date="${ds}">${d.getDate()}${counts[ds] ? '<i class="cal-dot"></i>' : ''}</button>`;
    }

    modal.innerHTML = `
      <div class="cal-head">
        <button type="button" class="btn-icon" data-nav="-1" aria-label="Mês anterior">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"></path></svg>
        </button>
        <div class="cal-title">${capitalize(title)}</div>
        <button type="button" class="btn-icon" data-nav="1" aria-label="Próximo mês">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"></path></svg>
        </button>
      </div>
      <div class="cal-dows">${dows.map((d) => `<span>${d}</span>`).join('')}</div>
      <div class="cal-days">${days}</div>
      <div class="cal-foot"><button type="button" class="btn" data-today>Ir para hoje</button></div>`;

    $$('[data-nav]', modal).forEach((b) =>
      b.addEventListener('click', () => {
        const [yy, mm] = ym.split('-').map(Number);
        const nd = new Date(yy, mm - 1 + Number(b.dataset.nav), 1);
        ym = `${nd.getFullYear()}-${pad(nd.getMonth() + 1)}`;
        draw();
      }),
    );
    $$('.cal-day', modal).forEach((b) =>
      b.addEventListener('click', () => {
        close();
        loadDay(b.dataset.date);
      }),
    );
    $('[data-today]', modal).addEventListener('click', () => {
      close();
      loadDay(todayStr());
    });
  };

  draw();
}

/* ---------- conta ---------- */

function openAccount() {
  const me = state.me;
  const inner = `
    <div class="modal-head">
      <div>
        <h2>Ajustes da conta</h2>
        <p class="modal-sub">Seus dados de acesso</p>
      </div>
      <button type="button" class="btn-icon" data-close aria-label="Fechar">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"></path></svg>
      </button>
    </div>
    <form class="event-form">
      <div class="field">
        <label for="ac-name">Nome</label>
        <input id="ac-name" name="name" maxlength="40" value="${esc(me.name)}" required>
      </div>
      <div class="field">
        <label for="ac-user">Usuário</label>
        <input id="ac-user" name="username" maxlength="24" value="${esc(me.username || '')}" autocapitalize="none" spellcheck="false" required>
      </div>
      <div class="field">
        <label for="ac-pass">Nova senha <span class="muted">(opcional)</span></label>
        <input id="ac-pass" type="password" name="password" minlength="6" autocomplete="new-password" placeholder="deixe vazio para manter">
      </div>
      <p class="form-error" hidden></p>
      <div class="modal-foot">
        <span></span>
        <div class="foot-right">
          <button type="button" class="btn" data-close>Cancelar</button>
          <button type="submit" class="btn btn-primary">Salvar</button>
        </div>
      </div>
    </form>`;

  const { modal, close } = openModal(inner);
  const form = $('form', modal);
  const errEl = $('.form-error', modal);

  form.addEventListener('submit', async (evt) => {
    evt.preventDefault();
    errEl.hidden = true;
    const fd = new FormData(form);
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      const r = await api('/api/account', {
        body: {
          name: String(fd.get('name') || '').trim(),
          username: String(fd.get('username') || '').trim(),
          password: String(fd.get('password') || ''),
        },
      });
      state.me = r.user;
      state.users = r.users;
      close();
      renderWho();
      toast('Conta atualizada');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      btn.disabled = false;
    }
  });
}

/* ============================================================
   eventos globais
   ============================================================ */

function bindGlobal() {
  /* login */
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('#login-error');
    errEl.hidden = true;
    const fd = new FormData(e.target);
    const btn = $('button[type=submit]', e.target);
    btn.disabled = true;
    try {
      const me = await api('/api/login', {
        body: { username: fd.get('username'), password: fd.get('password') },
      });
      enterApp(me);
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      btn.disabled = false;
    }
  });

  /* setup */
  $('#setup-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errEl = $('#setup-error');
    errEl.hidden = true;
    const blocks = $$('.person-block', e.target);
    const users = blocks.map((b) => ({
      name: b.querySelector('[name=name]').value.trim(),
      username: b.querySelector('[name=username]').value.trim(),
      password: b.querySelector('[name=password]').value,
    }));
    const btn = $('button[type=submit]', e.target);
    btn.disabled = true;
    try {
      const me = await api('/api/setup', { body: { users } });
      enterApp(me);
      toast('Agenda criada. Bem-vindos!');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      btn.disabled = false;
    }
  });

  /* navegação */
  $('#btn-prev').addEventListener('click', () => loadDay(addDays(state.date, -1)));
  $('#btn-next').addEventListener('click', () => loadDay(addDays(state.date, 1)));
  $('#btn-today').addEventListener('click', () => loadDay(todayStr()));
  $('#btn-calendar').addEventListener('click', openCalendar);
  $('#btn-new').addEventListener('click', () => openEventModal(null, {}));
  $('#btn-fin').addEventListener('click', () => openFinModal());
  $('#btn-settings').addEventListener('click', openAccount);
  $('#btn-logout').addEventListener('click', async () => {
    try {
      await api('/api/logout', { method: 'POST' });
    } catch (_) {
      /* o cookie pode já ter expirado; recarrega de qualquer forma */
    } finally {
      location.hash = '';
      location.reload();
    }
  });

  /* gantt */
  $('#gantt').addEventListener('click', (e) => {
    const bar = e.target.closest('.bar');
    if (bar) {
      const ev = state.events.find((x) => x.id === bar.dataset.id);
      if (ev) openEventModal(ev);
      return;
    }
    const lane = e.target.closest('.lane');
    if (!lane || lane.dataset.create !== '1') return;
    const rect = lane.getBoundingClientRect();
    const gantt = $('#gantt');
    const clickX = e.clientX - rect.left + gantt.scrollLeft;
    const totalWidth = lane.scrollWidth || rect.width;
    const x = Math.min(totalWidth, Math.max(0, clickX));
    let mins = Math.round(((x / totalWidth) * 1440) / 15) * 15;
    mins = Math.min(mins, 23 * 60 + 45);
    openEventModal(null, {
      category: lane.dataset.cat === 'casal' ? 'casal' : 'individual',
      start: fromMin(mins),
      end: fromMin(Math.min(1440, mins + 60)),
    });
  });

  /* teclado */
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (closeCurrent) closeCurrent();
      return;
    }
    if (closeCurrent) return;
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowLeft') loadDay(addDays(state.date, -1));
    else if (e.key === 'ArrowRight') loadDay(addDays(state.date, 1));
    else if (e.key.toLowerCase() === 't') loadDay(todayStr());
    else if (e.key.toLowerCase() === 'n') openEventModal(null, {});
  });

  /* histórico */
  window.addEventListener('hashchange', () => {
    const d = location.hash.replace(/^#\/?/, '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d !== state.date) loadDay(d, { silent: true });
  });

  /* rótulos externos acompanham o tamanho da tela */
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(fitOutsideLabels, 120);
  });

  /* linha do "agora" */
  setInterval(() => {
    const nowEl = $('.now');
    if (!nowEl) return;
    const n = new Date();
    nowEl.style.left = `${(((n.getHours() * 60 + n.getMinutes()) / 1440) * 100).toFixed(4)}%`;
  }, 30000);
}

/* ============================================================
   MÓDULO FINANCEIRO (Tabulator)
   ============================================================ */

let finTable = null;
let finCurrentYM = null;
let finMonthsCache = [];
let finTotalsCache = [];
let finDirty = false;

// Sincronização incremental: guardamos o último estado conhecido do servidor
// para enviar apenas o que mudou. Assim ninguém sobrescreve o mês inteiro.
let finBaseRows = new Map();
let finBaseTotals = new Map();
let finUpdatedAt = '';
let finSaveTimer = null;
let finSaving = false;
let finSaveAgain = false;
// Cada gravação bem-sucedida avança esta sequência. O polling usa o valor para
// descartar respostas que começaram antes de um save e poderiam reverter a tela.
let finSaveSeq = 0;
let finPollTimer = null;
let finPolling = false;
let finGeneration = 0;
const FIN_SAVE_DELAY = 450;
const FIN_POLL_INTERVAL = 8000;

const FIN_KINDS = ['conta', 'cartão', 'entrada', 'investimento', 'outros'];

function fmtBRL(v) {
  const n = Number(v);
  if (Number.isNaN(n)) return '—';
  const neg = n < 0;
  const abs = Math.abs(n);
  const s = abs.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (neg ? '-' : '') + s.replace(',', 'X').replace('.', ',').replace('X', '.');
}

function parseYM(ym) {
  const [y, m] = String(ym).split('-').map(Number);
  return new Date(y, m - 1, 1);
}

function fmtYM(ym) {
  return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(parseYM(ym));
}

function fmtFinDate(dateStr) {
  if (!dateStr) return '—';
  const d = parseDate(dateStr);
  if (Number.isNaN(d.getTime())) return esc(dateStr);
  const dayNum = String(d.getDate()).padStart(2, '0');
  const weekdays = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
  const wd = weekdays[d.getDay()] || '';
  return `${dayNum} ${wd}`;
}

// Limites de data permitidos no consolidado de um mês (YYYY-MM).
function finMonthBounds(ym) {
  const d = parseYM(ym);
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  return { min: `${ym}-01`, max: `${ym}-${pad(last)}` };
}

function finDateInMonth(dateStr, ym) {
  return /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '') && dateStr.slice(0, 7) === ym;
}

// Traz uma data para dentro do mês, limitando ao primeiro/último dia.
function clampFinDate(dateStr, ym) {
  const { min, max } = finMonthBounds(ym);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr || '')) return min;
  if (dateStr < min) return min;
  if (dateStr > max) return max;
  return dateStr;
}

// Preserva o dia do mês ao levar uma data para outro consolidado (cópia).
function shiftFinDate(dateStr, ym) {
  const { max } = finMonthBounds(ym);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(dateStr || '') ? Number(dateStr.slice(8, 10)) : 1;
  const last = Number(max.slice(8, 10));
  return `${ym}-${pad(Math.min(Math.max(day, 1), last))}`;
}

// Monta uma cópia local de um mês, com ids novos e datas deslocadas. Só é usada
// como fallback quando o endpoint atômico não está disponível.
function buildFinMonthCopy(src, targetYM) {
  const idMap = new Map();
  const rows = (src.rows || []).map((r) => {
    const id = newID();
    idMap.set(r.id, id);
    return {
      id,
      date: shiftFinDate(r.date, targetYM),
      label: r.label,
      kind: r.kind,
      value: Number(r.value) || 0,
      provisional: !!r.provisional,
    };
  });
  const totals = (src.totals || []).map((t) => ({
    id: newID(),
    label: t.label,
    rowIds: (t.rowIds || []).map((id) => idMap.get(id)).filter(Boolean),
  }));
  return { rows, totals };
}

// editor de data inline: um clique na célula abre o seletor nativo
function dateCellEditor(cell, onRendered, success, cancel) {
  const input = document.createElement('input');
  input.type = 'date';
  input.className = 'tabulator-editor fin-date-editor';
  const current = cell.getValue() || '';
  input.value = finCurrentYM && current ? clampFinDate(current, finCurrentYM) : current;
  if (finCurrentYM) {
    const { min, max } = finMonthBounds(finCurrentYM);
    input.min = min;
    input.max = max;
  }
  let done = false;

  const commit = (value) => {
    if (done) return;
    if (value && finCurrentYM && !finDateInMonth(String(value), finCurrentYM)) {
      toast(`A data deve estar em ${capitalize(fmtYM(finCurrentYM))}`);
      done = true;
      cancel();
      return;
    }
    done = true;
    if (String(value || '') === String(cell.getValue() || '')) cancel();
    else success(value);
  };
  const abort = () => {
    if (done) return;
    done = true;
    cancel();
  };

  onRendered(() => {
    input.focus({ preventScroll: true });
    try { if (input.showPicker) input.showPicker(); } catch (err) { /* precisa de gesto do usuário */ }
  });

  input.addEventListener('change', () => commit(input.value));
  input.addEventListener('blur', () => commit(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commit(input.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      abort();
    }
  });

  return input;
}

function ymNow() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

// Meses exibidos no seletor além dos que já existem no banco.
const FIN_MONTH_WINDOW = 120; // 10 anos para trás e para frente

function shiftYM(ym, delta) {
  const d = parseYM(ym);
  return `${d.getFullYear() + Math.floor((d.getMonth() + delta) / 12)}-${pad(((d.getMonth() + delta) % 12 + 12) % 12 + 1)}`;
}

function monthOptions(selected) {
  const now = new Date();
  const months = new Set();
  for (let i = -FIN_MONTH_WINDOW; i <= FIN_MONTH_WINDOW; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
    months.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  // inclui meses já criados (passados, futuros ou fora da janela)
  finMonthsCache.forEach(m => { if (m && m.ym) months.add(m.ym); });
  if (selected) months.add(selected);
  return Array.from(months)
    .sort((a, b) => b.localeCompare(a))
    .map(ym => `<option value="${ym}" ${ym === selected ? 'selected' : ''}>${capitalize(fmtYM(ym))}</option>`)
    .join('');
}

async function loadFinMonths() {
  try {
    const data = await api('/api/fin');
    finMonthsCache = data.months || [];
  } catch (err) {
    toast(err.message);
    finMonthsCache = [];
  }
}

function populateMonthSelect(selected) {
  const sel = $('#fin-month-select');
  sel.innerHTML = monthOptions(selected);
}

function setFinDirty(v) {
  finDirty = !!v;
  const el = $('#fin-dirty');
  if (el) el.hidden = !finDirty;
}

const markFinDirty = () => setFinDirty(true);

function confirmDiscardFin() {
  if (!finDirty) return true;
  return confirm('Há alterações não salvas neste mês. Descartar?');
}

async function openFinModal(ym = null) {
  // protege contra receber um MouseEvent (ex.: listener passando o evento como 1º argumento)
  if (typeof ym !== 'string') ym = null;
  await loadFinMonths();

  if (!ym) {
    // usa o mês atual se existir, senão o mais recente
    const cur = ymNow();
    ym = finMonthsCache.some(m => m.ym === cur) ? cur : (finMonthsCache[0]?.ym || cur);
  }

  finCurrentYM = ym;
  finTotalsCache = [];
  finBaseRows = new Map();
  finBaseTotals = new Map();
  finUpdatedAt = '';
  cancelFinTimers();

  let disposed = false;
  const { modal } = openModal($('#fin-modal-template').innerHTML, 'fin-modal', {
    overlayClass: 'fin-overlay',
    onClose: () => {
      disposed = true;
      finGeneration++; // invalida cargas/salvamentos que ainda estão no ar
      document.removeEventListener('keydown', onFinKeydown);
      cancelFinTimers();
      if (finTable) {
        try { finTable.destroy(); } catch (err) { /* tabela já destruída */ }
        finTable = null;
      }
      finDirty = false;
    },
    beforeClose: () => !finDirty || confirm('Há alterações não salvas neste mês. Descartar?'),
  });

  $('#fin-modal-sub', modal).textContent = capitalize(fmtYM(finCurrentYM));
  populateMonthSelect(finCurrentYM);

  finTable = new Tabulator($('#fin-table', modal), {
    height: '100%',
    layout: 'fitColumns',
    index: 'id',
    movableColumns: true,
    selectableRows: true,
    responsiveLayout: 'hide',
    addRowPos: 'bottom',
    placeholder: `<div class="fin-empty">
        <strong>Nenhum lançamento neste mês</strong>
        <span>Clique em <em>Nova linha</em> ou dê um duplo-clique na tabela para começar.</span>
      </div>`,
    columns: [
      {
        title: 'Data',
        field: 'date',
        width: 100,
        formatter: (cell) => fmtFinDate(cell.getValue()),
        editor: dateCellEditor,
        sorter: 'string',
        headerFilter: false,
        cellEdited: onCellEdited,
      },
      {
        title: 'Descrição',
        field: 'label',
        editor: 'input',
        minWidth: 120,
        widthGrow: 4,
        formatter: labelFormatter,
        cellEdited: onCellEdited,
      },
      {
        title: 'Valor',
        field: 'value',
        hozAlign: 'right',
        formatter: valueFormatter,
        editor: 'number',
        editorParams: { step: 0.01 },
        width: 132,
        cellEdited: onCellEdited,
        bottomCalc: confirmedSumCalc,
        bottomCalcFormatter: sumFormatter,
      },
      {
        title: '',
        field: 'actions',
        headerSort: false,
        headerFilter: false,
        hozAlign: 'center',
        width: 118,
        resizable: false,
        formatter: actionsFormatter,
        cellClick: onFinRowAction,
      },
    ],
    rowDblClick: (e, row) => openFinRowModal(row.getData(), true),
    dataLoaded: () => updateFinTotals(),
  });

  // carrega dados do mês
  await loadFinData(finCurrentYM);
  // O modal pode ter sido fechado durante a carga: nesse caso não deixa um
  // intervalo de polling órfão rodando para sempre.
  if (disposed) return;
  finPollTimer = setInterval(pollFinMonth, FIN_POLL_INTERVAL);

  // --- Eventos da toolbar ---
  $$('[data-nav]', modal).forEach(b => {
    b.addEventListener('click', () => navigateFinMonth(Number(b.dataset.nav)));
  });

  $('#fin-month-select', modal).addEventListener('change', (e) => {
    const next = e.target.value;
    if (!confirmDiscardFin()) {
      e.target.value = finCurrentYM;
      return;
    }
    loadFinData(next);
  });

  $('#fin-add-row', modal).addEventListener('click', () => openFinRowModal(null));
  $('#fin-year-view', modal).addEventListener('click', () => openFinYearModal(finCurrentYM));
  $('#fin-new-month', modal).addEventListener('click', createNewFinMonth);
  $('#fin-copy-month', modal).addEventListener('click', copyFinMonth);
  $('#fin-delete-month', modal).addEventListener('click', deleteFinMonth);
  $('#fin-add-total', modal).addEventListener('click', () => openFinTotalModal(null));

  document.addEventListener('keydown', onFinKeydown);
}

function onFinKeydown(e) {
  if (!finTable) return;
  if (e.key !== 'Delete' && e.key !== 'Backspace') return;
  const tag = (e.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;
  const selected = finTable.getSelectedRows();
  if (!selected.length) return;
  e.preventDefault();
  if (!confirm(`Excluir ${selected.length} linha(s) selecionada(s)?`)) return;
  const ids = selected.map(r => r.getData().id);
  Promise.all(selected.map(r => r.delete())).then(() => {
    dropFinRowsFromTotals(ids);
    markFinDirty();
    updateFinTotals();
    if (!finIgnoreEdits) saveFinMonth(); // Auto-save
  }).catch((err) => toast(err.message || 'Não foi possível excluir as linhas'));
}

function kindFormatter(cell) {
  const v = cell.getValue();
  if (!v) return '<span class="fin-kind fin-kind-empty">—</span>';
  return `<span class="fin-kind">${esc(v)}</span>`;
}

function labelFormatter(cell) {
  const data = cell.getRow().getData();
  const badge = data.provisional ? '<span class="fin-prov-badge">previsto</span>' : '';
  return `<span class="fin-row-cell"><span class="fin-row-label">${esc(data.label || '')}</span>${badge}</span>`;
}

// Soma apenas os lançamentos confirmados: o rodapé da coluna é o "realizado".
function confirmedSumCalc(values, data) {
  return (data || []).reduce((acc, r) => (r.provisional ? acc : acc + (Number(r.value) || 0)), 0);
}

function actionsFormatter(cell) {
  const provisional = !!cell.getRow().getData().provisional;
  const confirmBtn = provisional
    ? `<button type="button" class="btn-icon" data-fin-act="confirm" title="Confirmar lançamento" aria-label="Confirmar lançamento">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"></path></svg>
      </button>`
    : '';
  return `<div class="fin-row-actions">
      ${confirmBtn}
      <button type="button" class="btn-icon" data-fin-act="edit" title="Editar" aria-label="Editar">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
      </button>
      <button type="button" class="btn-icon" data-fin-act="dup" title="Duplicar" aria-label="Duplicar">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg>
      </button>
      <button type="button" class="btn-icon" data-fin-act="del" title="Excluir" aria-label="Excluir">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
      </button>
    </div>`;
}

function onFinRowAction(e, cell) {
  const btn = e.target.closest('[data-fin-act]');
  if (!btn) return;
  const row = cell.getRow();
  const act = btn.dataset.finAct;

  if (act === 'confirm') {
    const d = row.getData();
    (async () => {
      await row.update({ ...d, provisional: false });
      // `provisional` não é uma coluna: o Tabulator não redesenha as células
      // sozinho. Usa redraw forçado para garantir que selo, ≈ e botão sumam.
      if (finTable && typeof finTable.redraw === 'function') {
        finTable.redraw(true);
      }
      markFinDirty();
      updateFinTotals();
      if (!finIgnoreEdits) saveFinMonth(true); // Confirmação grava na hora
      toast('Lançamento confirmado');
    })().catch((err) => toast(err.message || 'Não foi possível confirmar o lançamento'));
    return;
  }
  if (act === 'edit') {
    openFinRowModal(row.getData(), true);
    return;
  }
  if (act === 'dup') {
    const d = row.getData();
    finTable.addRow({ ...d, id: newID() });
    markFinDirty();
    updateFinTotals();
    if (!finIgnoreEdits) saveFinMonth(); // Auto-save
    return;
  }
  if (act === 'del') {
    const data = row.getData();
    if (!confirm(`Excluir "${data.label || 'esta linha'}"?`)) return;
    row.delete().then(() => {
      dropFinRowsFromTotals([data.id]);
      markFinDirty();
      updateFinTotals();
      if (!finIgnoreEdits) saveFinMonth(); // Auto-save
    }).catch((err) => toast(err.message || 'Não foi possível excluir a linha'));
  }
}

async function navigateFinMonth(dir) {
  if (!finCurrentYM) return;
  const next = shiftYM(finCurrentYM, dir);
  if (next === finCurrentYM) return;
  if (!confirmDiscardFin()) return;
  await loadFinData(next);
}

async function loadFinData(ym) {
  const gen = ++finGeneration;
  finCurrentYM = ym;
  const sub = $('#fin-modal-sub');
  if (sub) sub.textContent = capitalize(fmtYM(ym));
  populateMonthSelect(ym);
  cancelFinSave();

  try {
    const m = await api('/api/fin/' + encodeURIComponent(ym));
    if (gen !== finGeneration || ym !== finCurrentYM) return;
    applyFinData(m);
  } catch (err) {
    if (gen !== finGeneration || ym !== finCurrentYM) return;
    if (err.status !== 404) {
      toast(err.message);
      return;
    }
    applyFinData({ ym, rows: [], totals: [], updatedAt: '' });
  }
}

// Aplica um consolidado vindo do servidor (carregamento inicial ou polling).
function applyFinData(m) {
  finIgnoreEdits = true;
  try {
    finTotalsCache = Array.isArray(m.totals) ? m.totals : [];
    if (finTable) finTable.setData(m.rows || []);
  } finally {
    finIgnoreEdits = false;
  }
  finBaseRows = new Map(
    (m.rows || []).map(r => [r.id, {
      date: r.date || '',
      label: r.label || '',
      kind: r.kind || '',
      value: Number(r.value) || 0,
      provisional: !!r.provisional,
    }]),
  );
  finBaseTotals = new Map(
    (m.totals || []).map(t => [t.id, { label: t.label || '', rowIds: [...(t.rowIds || [])] }]),
  );
  finUpdatedAt = m.updatedAt || '';
  updateFinTotals();
  setFinDirty(false);
}

function cancelFinSave() {
  clearTimeout(finSaveTimer);
  finSaveTimer = null;
  finSaveAgain = false;
}

function cancelFinTimers() {
  cancelFinSave();
  clearInterval(finPollTimer);
  finPollTimer = null;
}

// Busca mudanças feitas pela outra pessoa sem atrapalhar quem está editando.
async function pollFinMonth() {
  if (finPolling || !finTable || !finCurrentYM || finDirty || finSaving || finSaveTimer) return;
  if (typeof finTable.getEditedCells === 'function' && finTable.getEditedCells().length) return;
  const ym = finCurrentYM;
  const seq = finSaveSeq;
  const gen = finGeneration;
  finPolling = true;
  try {
    const m = await api('/api/fin/' + encodeURIComponent(ym));
    if (gen !== finGeneration || !finTable) return;
    if (ym !== finCurrentYM || finDirty || finSaving) return;
    // Se uma gravação aconteceu enquanto este GET estava no ar, a resposta pode
    // ser anterior à confirmação e reverter o saldo na tela. Descarta.
    if (seq !== finSaveSeq) return;
    if ((m.updatedAt || '') === finUpdatedAt) return;
    applyFinData(m);
    toast('Finanças atualizadas com as mudanças da outra pessoa');
  } catch (_) {
    /* tenta de novo no próximo ciclo */
  } finally {
    finPolling = false;
  }
}

function valueFormatter(cell) {
  const v = Number(cell.getValue());
  if (Number.isNaN(v)) return '—';
  const prov = !!cell.getRow().getData().provisional;
  const cls = v > 0 ? 'fin-value-positive' : (v < 0 ? 'fin-value-negative' : 'fin-value-zero');
  return `<span class="${cls}${prov ? ' fin-value-provisional' : ''}">${prov ? '≈ ' : ''}${fmtBRL(v)}</span>`;
}

function sumFormatter(cell) {
  const v = Number(cell.getValue());
  if (Number.isNaN(v)) return '—';
  const cls = v > 0 ? 'fin-value-positive' : (v < 0 ? 'fin-value-negative' : 'fin-value-zero');
  return `<strong class="${cls}">${fmtBRL(v)}</strong>`;
}

let finIgnoreEdits = false;

function onCellEdited(cell) {
  if (finIgnoreEdits) return;
  markFinDirty();
  updateFinTotals();
  saveFinMonth(); // Auto-save
}

function updateFinTotals(customTotals = finTotalsCache) {
  const wrap = $('#fin-totals');
  if (!wrap) return;
  const data = finTable ? finTable.getData() : [];
  const byId = new Map(data.map(r => [r.id, r]));

  // Totais confirmados (sem provisões) e o impacto das provisões à parte.
  let sumPos = 0, sumNeg = 0, provPos = 0, provNeg = 0, provCount = 0;
  data.forEach(r => {
    const v = Number(r.value);
    if (r.provisional) {
      provCount++;
      if (v > 0) provPos += v;
      else if (v < 0) provNeg += v;
    } else if (v > 0) {
      sumPos += v;
    } else if (v < 0) {
      sumNeg += v;
    }
  });
  const provNet = provPos + provNeg;
  const projected = sumPos + sumNeg + provNet;

  // Chips das somas personalizadas
  const chips = (customTotals || []).map(t => {
    const selected = (t.rowIds || []).map(rid => byId.get(rid)).filter(Boolean);
    const sum = selected.reduce((acc, r) => acc + (Number(r.value) || 0), 0);
    const hasProv = selected.some(r => r.provisional);
    const cls = sum > 0 ? 'positive' : (sum < 0 ? 'negative' : '');
    const title = hasProv ? ' title="Inclui valores previstos"' : '';
    return `
      <div class="fin-total-chip" data-total-id="${esc(t.id)}"${title}>
        <span class="fin-total-label">${esc(t.label)}</span>
        <span class="fin-total-value ${cls}">${hasProv ? '≈ ' : ''}${fmtBRL(sum)}</span>
        <div class="fin-total-actions">
          <button type="button" class="btn-icon" data-edit-total title="Editar" aria-label="Editar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>
          <button type="button" class="btn-icon" data-del-total title="Excluir" aria-label="Excluir"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></button>
        </div>
      </div>`;
  }).join('');

  const provisionChips = provCount ? `
      <div class="fin-total-chip fin-total-main-chip fin-total-provisional"
           title="Entradas previstas: ${fmtBRL(provPos)} · Saídas previstas: ${fmtBRL(provNeg)}">
        <span class="fin-total-label">Confirmar</span>
        <span class="fin-total-value ${provNet > 0 ? 'positive' : provNet < 0 ? 'negative' : ''}">≈ ${fmtBRL(provNet)}</span>
      </div>
      <div class="fin-total-chip fin-total-main-chip fin-total-projected"
           title="Confirmado + provisões">
        <span class="fin-total-label">Saldo previsto</span>
        <span class="fin-total-value ${projected > 0 ? 'positive' : projected < 0 ? 'negative' : ''}">${fmtBRL(projected)}</span>
      </div>` : '';

  wrap.innerHTML = `
    <div class="fin-totals-main${provCount ? ' has-provisions' : ''}">
      <div class="fin-total-chip fin-total-main-chip">
        <span class="fin-total-label">Entradas</span>
        <span class="fin-total-value positive">${fmtBRL(sumPos)}</span>
      </div>
      <div class="fin-total-chip fin-total-main-chip">
        <span class="fin-total-label">Saídas</span>
        <span class="fin-total-value negative">${fmtBRL(sumNeg)}</span>
      </div>
      ${provisionChips}
    </div>
    ${chips ? `<div class="fin-totals-custom">${chips}</div>` : ''}`;

  // ações dos chips personalizados
  $$('[data-edit-total]', wrap).forEach(b => {
    b.addEventListener('click', (e) => {
      const id = e.target.closest('.fin-total-chip').dataset.totalId;
      const t = finTotalsCache.find(x => x.id === id);
      if (t) openFinTotalModal(t);
    });
  });
  $$('[data-del-total]', wrap).forEach(b => {
    b.addEventListener('click', (e) => {
      const id = e.target.closest('.fin-total-chip').dataset.totalId;
      const t = finTotalsCache.find(x => x.id === id);
      if (!t) return;
      if (!confirm(`Excluir a soma "${t.label}"?`)) return;
      finTotalsCache = finTotalsCache.filter(x => x.id !== id);
      updateFinTotals();
      markFinDirty();
      saveFinMonth(); // Auto-save
    });
  });
}

function finRowData() {
  if (!finTable) return [];
  return finTable.getData().map(r => ({
    id: r.id,
    date: finCurrentYM ? clampFinDate(r.date || '', finCurrentYM) : (r.date || ''),
    label: r.label || '',
    kind: r.kind || '',
    value: Number(r.value) || 0,
    provisional: !!r.provisional,
  }));
}

function sameFinRow(a, b) {
  return !!a && !!b && a.date === b.date && a.label === b.label &&
    a.kind === b.kind && Number(a.value) === Number(b.value) &&
    !!a.provisional === !!b.provisional;
}

function sameFinTotal(a, b) {
  if (!a || !b) return false;
  const ra = a.rowIds || [];
  const rb = b.rowIds || [];
  return a.label === b.label && ra.length === rb.length && ra.every((id, i) => id === rb[i]);
}

// Compara a tabela com o último estado conhecido do servidor e devolve só as
// diferenças. Linhas que nunca vimos (criadas pela outra pessoa) não entram
// como exclusão, então nunca apagamos o trabalho de ninguém.
function buildFinChanges() {
  const rows = finRowData();
  const current = new Map(rows.map(r => [r.id, r]));
  const upsertRows = rows.filter(r => !sameFinRow(finBaseRows.get(r.id), r));
  const deleteRows = [...finBaseRows.keys()].filter(id => !current.has(id));

  const totals = (finTotalsCache || []).map(t => ({
    id: t.id,
    label: t.label || '',
    rowIds: [...(t.rowIds || [])],
  }));
  const currentTotals = new Map(totals.map(t => [t.id, t]));
  const upsertTotals = totals.filter(t => !sameFinTotal(finBaseTotals.get(t.id), t));
  const deleteTotals = [...finBaseTotals.keys()].filter(id => !currentTotals.has(id));

  return { rows: upsertRows, deleteRows, totals: upsertTotals, deleteTotals };
}

function hasFinChanges() {
  const ch = buildFinChanges();
  return ch.rows.length > 0 || ch.deleteRows.length > 0 || ch.totals.length > 0 || ch.deleteTotals.length > 0;
}

function setFinSavingLabel(text) {
  const el = $('#fin-dirty');
  if (el) el.textContent = text;
}

function saveFinMonth(immediate = false) {
  if (!finTable) return;
  setFinDirty(true);
  setFinSavingLabel('Alterações não salvas');
  clearTimeout(finSaveTimer);
  if (immediate) {
    finSaveTimer = null;
    flushFinSave();
    return;
  }
  finSaveTimer = setTimeout(flushFinSave, FIN_SAVE_DELAY);
}

async function flushFinSave() {
  finSaveTimer = null;
  if (!finTable || !finCurrentYM) return;
  if (finSaving) {
    finSaveAgain = true;
    return;
  }

  const ch = buildFinChanges();
  if (!ch.rows.length && !ch.deleteRows.length && !ch.totals.length && !ch.deleteTotals.length) {
    setFinDirty(false);
    return;
  }

  const ym = finCurrentYM;
  const gen = finGeneration;
  finSaving = true;
  setFinSavingLabel('Salvando…');
  try {
    const saved = await api('/api/fin/' + encodeURIComponent(ym) + '/sync', {
      method: 'POST',
      body: ch,
    });
    if (gen !== finGeneration || ym !== finCurrentYM) return;

    finUpdatedAt = saved.updatedAt || finUpdatedAt;
    finSaveSeq++;

    // A base avança só com o que foi enviado; edições feitas enquanto o
    // pedido estava no ar continuam pendentes.
    ch.rows.forEach(r => finBaseRows.set(r.id, {
      date: r.date,
      label: r.label,
      kind: r.kind,
      value: r.value,
      provisional: !!r.provisional,
    }));
    ch.deleteRows.forEach(id => finBaseRows.delete(id));
    ch.totals.forEach(t => finBaseTotals.set(t.id, { label: t.label, rowIds: [...t.rowIds] }));
    ch.deleteTotals.forEach(id => finBaseTotals.delete(id));
    updateFinTotals();

    if (hasFinChanges()) {
      setFinDirty(true);
      setFinSavingLabel('Alterações não salvas');
      finSaveAgain = true;
    } else {
      finTotalsCache = Array.isArray(saved.totals) ? saved.totals : finTotalsCache;
      finBaseTotals = new Map(
        (saved.totals || []).map(t => [t.id, { label: t.label || '', rowIds: [...(t.rowIds || [])] }]),
      );
      updateFinTotals();
      setFinDirty(false);
    }
  } catch (err) {
    if (gen !== finGeneration) return;
    setFinDirty(true);
    setFinSavingLabel('Não foi possível salvar');
    toast(err.message || 'Não foi possível salvar o consolidado');
  } finally {
    finSaving = false;
    if (finSaveAgain) {
      finSaveAgain = false;
      setTimeout(flushFinSave, 300);
    }
  }
}

async function waitForFinSave(maxMs = 5000) {
  const start = Date.now();
  while (finSaving && Date.now() - start < maxMs) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

// Ao excluir uma linha, ela deixa de fazer parte das somas personalizadas.
function dropFinRowsFromTotals(ids) {
  const set = new Set(ids);
  let changed = false;
  finTotalsCache = finTotalsCache.map(t => {
    const rowIds = (t.rowIds || []).filter(id => !set.has(id));
    if (rowIds.length === (t.rowIds || []).length) return t;
    changed = true;
    return { ...t, rowIds };
  });
  return changed;
}

async function createNewFinMonth() {
  if (!confirmDiscardFin()) return;
  cancelFinSave();

  const base = finCurrentYM ? parseYM(finCurrentYM) : new Date();
  const next = new Date(base.getFullYear(), base.getMonth() + 1, 1);
  const def = `${next.getFullYear()}-${pad(next.getMonth() + 1)}`;
  const options = finMonthsCache
    .map(m => `<option value="${m.ym}">${esc(capitalize(fmtYM(m.ym)))}</option>`)
    .join('');

  const html = `
    <div class="modal-head">
      <div>
        <h2>Novo mês</h2>
        <p class="modal-sub">Crie um consolidado em branco ou copie os lançamentos de outro mês.</p>
      </div>
      <button type="button" class="btn-icon" data-close aria-label="Fechar">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"></path></svg>
      </button>
    </div>
    <form class="event-form">
      <div class="field">
        <label for="fin-new-ym">Mês</label>
        <input id="fin-new-ym" name="ym" type="month" value="${def}" required>
      </div>
      <div class="field">
        <label for="fin-new-copy">Copiar lançamentos de (opcional)</label>
        <select id="fin-new-copy" name="copyFrom">
          <option value="">Começar em branco</option>
          ${options}
        </select>
      </div>
      <p class="form-error" hidden></p>
      <div class="modal-foot">
        <span></span>
        <div class="foot-right">
          <button type="button" class="btn" data-close>Cancelar</button>
          <button type="submit" class="btn btn-primary">Criar mês</button>
        </div>
      </div>
    </form>`;

  const { modal, close } = openModal(html, '', { stack: true });
  const form = $('form', modal);
  const errEl = $('.form-error', modal);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const fd = new FormData(form);
    const ym = String(fd.get('ym') || '');
    const copyFrom = String(fd.get('copyFrom') || '');
    if (!/^\d{4}-\d{2}$/.test(ym)) {
      errEl.textContent = 'Escolha um mês válido.';
      errEl.hidden = false;
      return;
    }
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      await api('/api/fin', { method: 'POST', body: copyFrom ? { ym, copyFrom } : { ym } });
      close();
      await loadFinMonths();
      await loadFinData(ym);
      toast('Mês criado');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      btn.disabled = false;
    }
  });
}

async function copyFinMonth() {
  if (!confirmDiscardFin()) return;
  cancelFinSave();
  const months = finMonthsCache.map(m => m.ym).filter(m => m !== finCurrentYM);
  if (!months.length) { toast('Não há outro mês para copiar'); return; }

  const options = months.map(m => `<option value="${m}">${esc(capitalize(fmtYM(m)))}</option>`).join('');
  const html = `
    <div class="modal-head">
      <div>
        <h2>Copiar de outro mês</h2>
        <p class="modal-sub">Os lançamentos de ${esc(capitalize(fmtYM(finCurrentYM)))} serão substituídos.</p>
      </div>
      <button type="button" class="btn-icon" data-close aria-label="Fechar">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"></path></svg>
      </button>
    </div>
    <form class="event-form">
      <div class="field">
        <label for="fin-copy-from">Mês de origem</label>
        <select id="fin-copy-from" name="from">${options}</select>
      </div>
      <p class="form-error" hidden></p>
      <div class="modal-foot">
        <span></span>
        <div class="foot-right">
          <button type="button" class="btn" data-close>Cancelar</button>
          <button type="submit" class="btn btn-primary">Copiar lançamentos</button>
        </div>
      </div>
    </form>`;

  const { modal, close } = openModal(html, '', { stack: true });
  const form = $('form', modal);
  const errEl = $('.form-error', modal);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const from = String(new FormData(form).get('from') || '');
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      // Espera o auto-save pendente terminar antes de substituir o mês.
      cancelFinSave();
      await waitForFinSave();
      const targetYM = finCurrentYM;
      try {
        // O servidor copia em uma única transação: não há janela em que o mês
        // fique vazio, nem risco de perder um save concorrente no reenvio.
        await api('/api/fin/' + encodeURIComponent(targetYM) + '/copy', {
          method: 'POST',
          body: { from },
        });
      } catch (err) {
        // Servidor antigo (sem o endpoint) ou proxy que não repassa a rota:
        // mantém o caminho anterior como fallback.
        if (!(err instanceof ApiError) || (err.status !== 404 && err.status !== 405)) throw err;
        const src = await api('/api/fin/' + encodeURIComponent(from));
        const copy = buildFinMonthCopy(src, targetYM);
        await api('/api/fin/' + encodeURIComponent(targetYM), {
          method: 'PUT',
          body: copy,
        });
      }
      close();
      await loadFinData(targetYM);
      toast('Lançamentos copiados');
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
      btn.disabled = false;
    }
  });
}

async function deleteFinMonth() {
  if (!confirm(`Excluir o consolidado de ${fmtYM(finCurrentYM)}? Esta ação não pode ser desfeita.`)) return;
  try {
    // Evita que um auto-save em andamento recrie o mês logo após a exclusão.
    cancelFinSave();
    await waitForFinSave();
    await api('/api/fin/' + encodeURIComponent(finCurrentYM), { method: 'DELETE' });
    toast('Mês excluído');
    await loadFinMonths();
    // abre o mês mais recente
    if (finMonthsCache.length) {
      await loadFinData(finMonthsCache[0].ym);
    } else {
      closeModal();
    }
  } catch (err) {
    toast(err.message);
  }
}

/* ---------- Modal para adicionar/editar linha ---------- */

function openFinRowModal(rowData = null, isEdit = false) {
  const template = $('#fin-row-template');
  const inner = template.innerHTML;
  const { modal, close } = openModal(inner, '', { stack: true });
  const title = $('#fin-row-title', modal);
  title.textContent = isEdit ? 'Editar linha' : 'Nova linha';
  const form = $('#fin-row-form', modal);
  const errEl = $('.form-error', modal);

  const defaultRowDate = () => {
    const cur = ymNow();
    if (finCurrentYM === cur) return todayStr();
    return finCurrentYM + '-01';
  };

  const dateInput = $('#fin-row-date', modal);
  const provisionalInput = $('#fin-row-provisional', modal);
  if (finCurrentYM) {
    const { min, max } = finMonthBounds(finCurrentYM);
    dateInput.min = min;
    dateInput.max = max;
  }

  if (rowData) {
    dateInput.value = finCurrentYM ? clampFinDate(rowData.date || '', finCurrentYM) : (rowData.date || defaultRowDate());
    $('#fin-row-label', modal).value = rowData.label || '';
    $('#fin-row-value', modal).value = rowData.value !== undefined ? rowData.value : '';
    provisionalInput.checked = !!rowData.provisional;
    form.dataset.id = rowData.id || '';
  } else {
    dateInput.value = defaultRowDate();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const fd = new FormData(form);
    const date = String(fd.get('date') || '').trim();
    const label = fd.get('label').trim();
    const value = Number(fd.get('value'));
    const provisional = !!fd.get('provisional');
    if (!date) return showErr('Informe a data.');
    if (finCurrentYM && !finDateInMonth(date, finCurrentYM))
      return showErr(`A data deve estar em ${capitalize(fmtYM(finCurrentYM))}.`);
    if (!label) return showErr('Informe a descrição.');
    if (Number.isNaN(value)) return showErr('Informe um valor válido.');

    const btn = $('button[type=submit]', form);
    btn.disabled = true;

    try {
      // adiciona/atualiza na tabela local
      const row = {
        id: form.dataset.id || newID(),
        date,
        label,
        kind: (rowData && rowData.kind) || '',
        value,
        provisional,
      };
      if (finTable) {
        if (isEdit && form.dataset.id) {
          await finTable.updateData([{ id: form.dataset.id, ...row }]);
          // `provisional` não é uma coluna: o Tabulator atualiza o dado mas não
          // redesenha o selo, o ≈ nem o botão de confirmar. Usa redraw forçado.
          if (typeof finTable.redraw === 'function') {
            finTable.redraw(true);
          }
        } else {
          finTable.addRow(row);
        }
      }
      close();
      markFinDirty();
      updateFinTotals();
      if (!finIgnoreEdits) saveFinMonth(); // Auto-save
      toast(isEdit ? 'Linha atualizada' : 'Linha adicionada');
    } catch (err) {
      showErr(err.message);
      btn.disabled = false;
    }
  });

  function showErr(msg) {
    errEl.textContent = msg;
    errEl.hidden = false;
  }
}

/* ---------- Modal para adicionar/editar soma personalizada ---------- */

function openFinTotalModal(totalData = null) {
  const template = $('#fin-total-template');
  const inner = template.innerHTML;
  const { modal, close } = openModal(inner, '', { stack: true });
  const title = $('#fin-total-title', modal);
  const isEdit = !!totalData;
  title.textContent = isEdit ? 'Editar soma personalizada' : 'Nova soma personalizada';

  const form = $('#fin-total-form', modal);
  const errEl = $('.form-error', modal);
  const select = $('#fin-total-rows', modal);

  // preenche opções com as linhas da tabela atual
  const rows = finTable ? finTable.getData() : [];
  select.innerHTML = rows.map(r => `<option value="${esc(r.id)}">${r.provisional ? '≈ ' : ''}${esc(r.label)} (${fmtBRL(r.value)})</option>`).join('');

  if (totalData) {
    $('#fin-total-label', modal).value = totalData.label || '';
    form.dataset.id = totalData.id || '';
    // pré-seleciona as linhas
    Array.from(select.options).forEach(opt => {
      if ((totalData.rowIds || []).includes(opt.value)) opt.selected = true;
    });
  }

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const fd = new FormData(form);
    const label = String(fd.get('label') || '').trim();
    const rowIds = Array.from(select.selectedOptions).map(o => o.value);
    if (!label) return showErr('Informe o nome da soma.');
    if (!rowIds.length) return showErr('Selecione pelo menos uma linha.');

    const id = form.dataset.id || newID();
    if (isEdit) {
      const idx = finTotalsCache.findIndex(t => t.id === id);
      if (idx >= 0) finTotalsCache[idx] = { id, label, rowIds };
      else finTotalsCache.push({ id, label, rowIds });
    } else {
      finTotalsCache.push({ id, label, rowIds });
    }

    close();
    updateFinTotals();
    markFinDirty();
    if (!finIgnoreEdits) saveFinMonth(); // Auto-save
    toast(isEdit ? 'Soma atualizada' : 'Soma criada');
  });

  function showErr(msg) {
    errEl.textContent = msg;
    errEl.hidden = false;
  }
}

/* ============================================================
   VISÃO ANUAL — derivada dos consolidados mensais
   ============================================================ */

const FIN_MONTHS_SHORT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const FIN_MONTHS_LONG = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

// Junta todos os consolidados de um ano em totais mensais e diários.
function finYearData(year) {
  const months = Array.from({ length: 12 }, (_, i) => ({
    month: i + 1,
    entradas: 0,
    saidas: 0,
    saldo: 0,
  }));
  const days = new Map();
  let monthsWithData = 0;
  const provisions = { count: 0, net: 0 };

  for (const m of finMonthsCache) {
    if (!m || !m.ym || Number(String(m.ym).slice(0, 4)) !== year) continue;
    const fallbackDate = `${m.ym}-01`;
    let hasData = false;

    for (const row of m.rows || []) {
      const value = Number(row.value);
      if (!Number.isFinite(value) || value === 0) continue;
      // Provisões ficam fora do anual: são expectativas, não valores realizados.
      if (row.provisional) {
        provisions.count++;
        provisions.net += value;
        continue;
      }
      hasData = true;

      const date = /^\d{4}-\d{2}-\d{2}$/.test(row.date || '') ? row.date : fallbackDate;
      const monthIdx = Number(date.slice(5, 7)) - 1;
      const bucket = months[monthIdx];
      if (!bucket) continue;

      if (value > 0) bucket.entradas += value;
      else bucket.saidas += -value;
      bucket.saldo += value;

      const dayDate = date.slice(0, 4) === String(year) ? date : fallbackDate;
      let day = days.get(dayDate);
      if (!day) {
        day = { entradas: 0, saidas: 0 };
        days.set(dayDate, day);
      }
      if (value > 0) day.entradas += value;
      else day.saidas += -value;
    }
    if (hasData) monthsWithData++;
  }

  const totals = months.reduce(
    (acc, m) => {
      acc.entradas += m.entradas;
      acc.saidas += m.saidas;
      acc.saldo += m.saldo;
      return acc;
    },
    { entradas: 0, saidas: 0, saldo: 0 },
  );

  return { year, months, days, totals, monthsWithData, provisions };
}

function fmtAxisBRL(value) {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 1e6) return `${sign}${(abs / 1e6).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mi`;
  if (abs >= 1e3) return `${sign}${(abs / 1e3).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} mil`;
  if (abs > 0 && abs < 10) return `${sign}${abs.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return `${sign}${abs.toLocaleString('pt-BR', { maximumFractionDigits: 0 })}`;
}

function renderFinYearKpis(el, data) {
  if (!el) return;
  const t = data.totals;
  const pct = t.entradas > 0 ? Math.round((t.saidas / t.entradas) * 100) : null;
  const avg = data.monthsWithData ? t.saldo / data.monthsWithData : 0;
  const netCls = t.saldo > 0 ? 'positive' : t.saldo < 0 ? 'negative' : 'zero';

  el.innerHTML = `
    <div class="year-kpi in">
      <span class="year-kpi-label">Entradas no ano</span>
      <strong>${fmtBRL(t.entradas)}</strong>
      <span class="year-kpi-sub">${data.monthsWithData} ${data.monthsWithData === 1 ? 'mês lançado' : 'meses lançados'}</span>
    </div>
    <div class="year-kpi out">
      <span class="year-kpi-label">Saídas no ano</span>
      <strong>${fmtBRL(-t.saidas)}</strong>
      <span class="year-kpi-sub">${pct === null ? 'sem entradas registradas' : `${pct}% das entradas`}</span>
    </div>
    <div class="year-kpi net ${netCls}">
      <span class="year-kpi-label">Saldo do ano</span>
      <strong>${fmtBRL(t.saldo)}</strong>
      <span class="year-kpi-sub">${data.monthsWithData ? `média de ${fmtBRL(avg)} por mês lançado` : 'nenhum lançamento'}</span>
    </div>`;
}

function renderFinYearChart(el, data) {
  if (!el) return;
  const { year } = data;
  // A largura acompanha o container: assim os textos não ficam minúsculos
  // em telas estreitas nem gigantes em telas largas.
  const wrapW = Math.round(el.clientWidth || 0);
  const W = Math.max(300, Math.min(1200, wrapW || 960));
  const compact = W < 700;
  const H = compact ? 188 : 210;
  const L = compact ? 46 : 62;
  const R = compact ? 10 : 16;
  const T = compact ? 10 : 12;
  const B = compact ? 28 : 30;
  const plotW = W - L - R;
  const plotH = H - T - B;
  const zeroY = T + plotH / 2;
  const empty = data.totals.entradas === 0 && data.totals.saidas === 0;
  const maxAbs = empty ? 1 : Math.max(...data.months.map((m) => Math.max(m.entradas, m.saidas))) * 1.16;
  const slot = plotW / 12;
  const barW = Math.max(compact ? 5 : 8, Math.min(compact ? 12 : 22, slot * 0.27));
  const y = (value) => zeroY - (value / maxAbs) * (plotH / 2);

  let grid = '';
  const axisValues = empty ? [0] : [maxAbs, maxAbs / 2, 0, -maxAbs / 2, -maxAbs];
  for (const value of axisValues) {
    const yy = y(value).toFixed(2);
    grid += `<line class="${value === 0 ? 'yc-zero' : 'yc-gridline'}" x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}"></line>`;
    if (!empty) {
      grid += `<text class="yc-axis" x="${L - 8}" y="${yy}" text-anchor="end" dominant-baseline="middle">${esc(fmtAxisBRL(value))}</text>`;
    }
  }

  let bars = '';
  let labels = '';
  const netPoints = [];
  data.months.forEach((m, i) => {
    const cx = L + slot * i + slot / 2;
    const hIn = (m.entradas / maxAbs) * (plotH / 2);
    const hOut = (m.saidas / maxAbs) * (plotH / 2);
    const xIn = cx - barW - 1.5;
    const xOut = cx + 1.5;
    const tip = `${FIN_MONTHS_LONG[i]} de ${year}\nEntradas: ${fmtBRL(m.entradas)}\nSaídas: ${fmtBRL(-m.saidas)}\nSaldo: ${fmtBRL(m.saldo)}`;

    if (hIn > 0.4) {
      bars += `<rect class="yc-bar-in" x="${xIn.toFixed(2)}" y="${(zeroY - hIn).toFixed(2)}" width="${barW.toFixed(2)}" height="${hIn.toFixed(2)}" rx="2" fill="url(#finYearIn)"><title>${esc(tip)}</title></rect>`;
    }
    if (hOut > 0.4) {
      bars += `<rect class="yc-bar-out" x="${xOut.toFixed(2)}" y="${zeroY.toFixed(2)}" width="${barW.toFixed(2)}" height="${hOut.toFixed(2)}" rx="2" fill="url(#finYearOut)"><title>${esc(tip)}</title></rect>`;
    }

    labels += `<text class="yc-month" x="${cx.toFixed(2)}" y="${H - 16}" text-anchor="middle">${FIN_MONTHS_SHORT[i]}</text>`;
    if (m.entradas || m.saidas) netPoints.push([i, cx, y(m.saldo)]);
  });

  // A linha de saldo só conecta os meses que têm lançamentos: meses vazios
  // não viram "saldo zero" no gráfico.
  const netLine = netPoints.length
    ? `${netPoints.length > 1
        ? `<polyline class="yc-net-line" points="${netPoints.map(([, x, yy]) => `${x.toFixed(2)},${yy.toFixed(2)}`).join(' ')}"></polyline>`
        : ''}
       ${netPoints
         .map(([i, x, yy]) => `<circle class="yc-net-dot" cx="${x.toFixed(2)}" cy="${yy.toFixed(2)}" r="3"><title>${esc(`${FIN_MONTHS_LONG[i]}: saldo ${fmtBRL(data.months[i].saldo)}`)}</title></circle>`)
         .join('')}`
    : '';

  const emptyMsg = empty
    ? `<text class="yc-empty" x="${W / 2}" y="${T + plotH / 3}" text-anchor="middle">${data.provisions && data.provisions.count ? `Nenhum lançamento confirmado em ${year}` : `Nenhum lançamento em ${year}`}</text>`
    : '';

  el.innerHTML = `<svg class="year-chart${compact ? ' compact' : ''}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(`Entradas e saídas por mês em ${year}`)}">
    <defs>
      <linearGradient id="finYearIn" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#6ee7a0"></stop>
        <stop offset="1" stop-color="#1f9a53"></stop>
      </linearGradient>
      <linearGradient id="finYearOut" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#ff9388"></stop>
        <stop offset="1" stop-color="#b83e36"></stop>
      </linearGradient>
    </defs>
    ${grid}
    ${bars}
    ${netLine}
    ${labels}
    ${emptyMsg}
  </svg>`;
}

function finDayTitle(dateStr) {
  const d = parseDate(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return new Intl.DateTimeFormat('pt-BR', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

function heatLevel(value, max) {
  const abs = Math.abs(value);
  if (!abs) return 0;
  const ratio = abs / max;
  if (ratio >= 0.8) return 4;
  if (ratio >= 0.55) return 3;
  if (ratio >= 0.3) return 2;
  return 1;
}

function renderFinYearHeatLegend(el, mode) {
  if (!el) return;
  const sw = (cls) => `<i class="heat-cell ${cls}"></i>`;
  if (mode === 'net') {
    el.innerHTML = `
      <span class="heat-legend-label">Mais saídas</span>
      ${sw('heat-neg lv4')}${sw('heat-neg lv2')}${sw('heat-zero')}${sw('heat-pos lv2')}${sw('heat-pos lv4')}
      <span class="heat-legend-label">Mais entradas</span>
      <span class="heat-legend-sep"></span>
      ${sw('heat-zero')}<span class="heat-legend-label">Sem lançamento</span>`;
    return;
  }
  const base = mode === 'in' ? 'heat-pos' : 'heat-neg';
  el.innerHTML = `
    <span class="heat-legend-label">Menos</span>
    ${sw(`${base} lv1`)}${sw(`${base} lv2`)}${sw(`${base} lv3`)}${sw(`${base} lv4`)}
    <span class="heat-legend-label">Mais</span>
    <span class="heat-legend-sep"></span>
    ${sw('heat-zero')}<span class="heat-legend-label">Sem lançamento</span>`;
}

// Calendário do ano: colunas = semanas, linhas = dias da semana.
function renderFinYearHeat(el, legendEl, data, mode) {
  if (!el) return;
  const DAY = 86400000;
  const year = data.year;
  const startUTC = Date.UTC(year, 0, 1);
  const endUTC = Date.UTC(year, 11, 31);
  const offset = (new Date(startUTC).getUTCDay() + 6) % 7; // segunda = 0
  const gridStart = startUTC - offset * DAY;
  const slots = Math.round((endUTC - gridStart) / DAY) + 1;
  const weeks = Math.ceil(slots / 7);

  let max = 1;
  for (const [ds, d] of data.days) {
    if (ds.slice(0, 4) !== String(year)) continue;
    const value = mode === 'in' ? d.entradas : mode === 'out' ? d.saidas : Math.abs(d.entradas - d.saidas);
    if (value > max) max = value;
  }

  const isoAt = (i) => {
    const d = new Date(gridStart + i * DAY);
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  };

  let lastMonth = -1;
  let monthLabels = '';
  for (let w = 0; w < weeks; w++) {
    const d = new Date(gridStart + w * 7 * DAY);
    if (d.getUTCFullYear() !== year) continue;
    const mo = d.getUTCMonth();
    if (mo === lastMonth) continue;
    lastMonth = mo;
    monthLabels += `<span class="heat-month" style="grid-column:${w + 1}">${FIN_MONTHS_SHORT[mo]}</span>`;
  }

  const dows = ['Seg', '', 'Qua', '', 'Sex', '', 'Dom'];
  let cells = '';
  for (let w = 0; w < weeks; w++) {
    for (let dow = 0; dow < 7; dow++) {
      const ds = isoAt(w * 7 + dow);
      if (ds.slice(0, 4) !== String(year)) {
        cells += '<span class="heat-cell out" aria-hidden="true"></span>';
        continue;
      }
      const d = data.days.get(ds);
      let value = 0;
      if (d) value = mode === 'in' ? d.entradas : mode === 'out' ? d.saidas : d.entradas - d.saidas;
      const lv = heatLevel(value, max);
      const kind = mode === 'net' ? (value > 0 ? 'pos' : value < 0 ? 'neg' : 'zero') : (mode === 'in' ? 'pos' : 'neg');
      const cls = lv === 0 ? 'heat-cell heat-zero' : `heat-cell heat-${kind} lv${lv}`;
      const title = d
        ? `${finDayTitle(ds)}\nEntradas: ${fmtBRL(d.entradas)}\nSaídas: ${fmtBRL(-d.saidas)}\nSaldo: ${fmtBRL(d.entradas - d.saidas)}`
        : `${finDayTitle(ds)}\nSem lançamentos`;
      cells += `<span class="${cls}"${d ? ' data-active="1"' : ''} title="${esc(title)}"></span>`;
    }
  }

  const cols = `grid-template-columns:repeat(${weeks}, var(--hcell))`;
  el.innerHTML = `
    <div class="heat-inner">
      <div class="heat-dows">${dows.map((d) => `<span>${d}</span>`).join('')}</div>
      <div class="heat-months" style="${cols}">${monthLabels}</div>
      <div class="heat-cells" style="${cols}">${cells}</div>
    </div>`;

  // Em telas estreitas o ano não cabe inteiro: começa mostrando os dias mais
  // recentes que têm lançamentos (o usuário pode arrastar para trás).
  if (el.scrollWidth > el.clientWidth + 4 && el.scrollLeft <= 0) {
    const active = el.querySelectorAll('.heat-cell[data-active]');
    if (active.length) {
      const last = active[active.length - 1];
      const wrapRect = el.getBoundingClientRect();
      const cellRect = last.getBoundingClientRect();
      if (cellRect.right > wrapRect.right - 8) {
        el.scrollLeft += cellRect.right - wrapRect.right + 28;
      }
    }
  }

  renderFinYearHeatLegend(legendEl, mode);
}

function finYearOptions(selected) {
  const years = new Set([new Date().getFullYear(), Number(selected)]);
  finMonthsCache.forEach((m) => {
    const y = Number(String(m && m.ym ? m.ym : '').slice(0, 4));
    if (y) years.add(y);
  });
  return [...years]
    .filter((y) => Number.isFinite(y) && y > 0)
    .sort((a, b) => b - a)
    .map((y) => `<option value="${y}" ${y === Number(selected) ? 'selected' : ''}>${y}</option>`)
    .join('');
}

async function openFinYearModal(ym = null) {
  await loadFinMonths();
  // Evita empilhar duas visões anuais se o botão for clicado duas vezes
  // enquanto a lista de meses ainda está carregando.
  if (document.querySelector('.modal.year-modal')) return;

  const initial = Number(String(ym || finCurrentYM || ymNow()).slice(0, 4));
  let year = Number.isFinite(initial) && initial > 0 ? initial : new Date().getFullYear();
  let heatMode = 'net';

  let resizeRaf = 0;
  const onResize = () => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      if (!modal.isConnected) return;
      renderFinYearChart($('#fin-year-chart', modal), finYearData(year));
    });
  };

  const { modal } = openModal($('#fin-year-template').innerHTML, 'fin-modal year-modal', {
    overlayClass: 'fin-overlay',
    stack: true,
    onClose: () => {
      cancelAnimationFrame(resizeRaf);
      window.removeEventListener('resize', onResize);
    },
  });
  window.addEventListener('resize', onResize);

  const drawHeat = (data) => {
    renderFinYearHeat($('#fin-year-heat', modal), $('#fin-year-heat-legend', modal), data, heatMode);
    $$('[data-heat]', modal).forEach((b) => b.classList.toggle('active', b.dataset.heat === heatMode));
  };

  const draw = () => {
    const data = finYearData(year);
    const prov = data.provisions;
    $('#fin-year-sub', modal).textContent = `Entradas, saídas e mapa de calor de ${year}`;
    const chartSub = $('.year-card-sub', modal);
    if (chartSub) {
      chartSub.textContent = prov.count
        ? `Cada barra soma os lançamentos confirmados. ${prov.count} ${prov.count === 1 ? 'provisão fica' : 'provisões ficam'} fora do anual (${fmtBRL(prov.net)}).`
        : 'Cada barra soma os lançamentos do consolidado mensal.';
    }
    $('#fin-year-select', modal).innerHTML = finYearOptions(year);
    renderFinYearKpis($('#fin-year-kpis', modal), data);
    renderFinYearChart($('#fin-year-chart', modal), data);
    drawHeat(data);
  };

  $$('[data-year-nav]', modal).forEach((b) => {
    b.addEventListener('click', () => {
      year += Number(b.dataset.yearNav);
      draw();
    });
  });

  $('#fin-year-select', modal).addEventListener('change', (e) => {
    year = Number(e.target.value) || year;
    draw();
  });

  $$('[data-heat]', modal).forEach((b) => {
    b.addEventListener('click', () => {
      heatMode = b.dataset.heat || 'net';
      drawHeat(finYearData(year));
    });
  });

  draw();
}

/* ---------- utilidades ---------- */

function newID() {
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    const b = new Uint8Array(8);
    globalThis.crypto.getRandomValues(b);
    return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  }
  return Math.random().toString(36).slice(2, 10);
}

init();
