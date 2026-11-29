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

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    /* resposta sem corpo */
  }
  if (!res.ok) throw new ApiError((data && data.error) || 'Erro inesperado', res.status);
  return data;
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

/* ============================================================
   inicialização / autenticação
   ============================================================ */

async function init() {
  bindGlobal();
  try {
    const me = await api('/api/me');
    enterApp(me);
  } catch (err) {
    const st = await fetch('/api/status')
      .then((r) => r.json())
      .catch(() => ({ setupRequired: true, names: [] }));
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
  if (location.hash !== '#/' + date) history.replaceState(null, '', '#/' + date);
  try {
    const data = await api('/api/day?date=' + encodeURIComponent(date));
    state.events = data.events || [];
    state.users = data.users || state.users;
    render();
    if (data.copiedFrom && !opts.silent) {
      toast(`Rotina de ${fmtShort(data.copiedFrom)} copiada para este dia`);
    }
  } catch (err) {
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
  const title = dur ? `${esc(ev.name)} · ${ev.start}–${ev.end} (${dur})` : `${esc(ev.name)} · ${ev.start}–${ev.end}`;
  return `<button type="button" class="bar c${color}" data-id="${ev.id}" data-gap="${Math.round(gapMin)}" style="left:${left.toFixed(4)}%;width:${width.toFixed(4)}%" title="${title}">
    <span class="bar-name">${esc(ev.name)}</span>
    <span class="bar-time">${ev.start}–${ev.end}</span>${outside}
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
    console.log("DEBUG renderGantt now pct:", pct, "time:", now.getHours() * 60 + now.getMinutes());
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
      <div class="field">
        <label>Categoria</label>
        <div class="seg" role="group" aria-label="Categoria">
          <button type="button" class="seg-btn ${e.category === 'individual' ? 'on' : ''}" data-cat="individual" ${canEdit ? '' : 'disabled'}>${e.category === 'individual' && e.userId !== state.me.id ? 'Individual' : 'Meu'}</button>
          <button type="button" class="seg-btn ${e.category === 'casal' ? 'on' : ''}" data-cat="casal" ${canEdit ? '' : 'disabled'}>Casal</button>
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
  let category = e.category;

  $$('.seg-btn', modal).forEach((b) => {
    b.addEventListener('click', () => {
      category = b.dataset.cat;
      $$('.seg-btn', modal).forEach((x) => x.classList.toggle('on', x === b));
    });
  });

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
      category,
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
  const { modal, close } = openModal('', 'cal-modal');

  const draw = async () => {
    let counts = {};
    try {
      const r = await api('/api/month?ym=' + encodeURIComponent(ym));
      counts = r.counts || {};
    } catch (_) {
      /* segue sem pontos */
    }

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
    await api('/api/logout', { method: 'POST' });
    location.hash = '';
    location.reload();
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

function ymNow() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function monthOptions(selected) {
  const now = new Date();
  const months = new Set();
  for (let i = 0; i < 24; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    months.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
  }
  // inclui meses já criados (passados, futuros ou fora da janela de 24 meses)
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

  const { modal } = openModal($('#fin-modal-template').innerHTML, 'fin-modal', {
    overlayClass: 'fin-overlay',
    onClose: () => {
      document.removeEventListener('keydown', onFinKeydown);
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
        width: 80,
        formatter: (cell) => fmtFinDate(cell.getValue()),
        sorter: 'string',
        headerFilter: false,
        cellEdited: onCellEdited,
      },
      {
        title: 'Descrição',
        field: 'label',
        editor: 'input',
        headerFilter: 'input',
        headerFilterPlaceholder: 'Filtrar descrição…',
        minWidth: 120,
        widthGrow: 4,
        cellEdited: onCellEdited,
      },
      {
        title: 'Categoria',
        field: 'kind',
        editor: 'list',
        editorParams: { values: FIN_KINDS, autocomplete: true, freetext: true, clearable: true },
        headerFilter: 'input',
        headerFilterPlaceholder: 'Filtrar categoria…',
        width: 150,
        responsive: 2,
        formatter: kindFormatter,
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
        bottomCalc: 'sum',
        bottomCalcFormatter: sumFormatter,
      },
      {
        title: '',
        field: 'actions',
        headerSort: false,
        headerFilter: false,
        hozAlign: 'center',
        width: 92,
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
  $('#fin-new-month', modal).addEventListener('click', createNewFinMonth);
  $('#fin-copy-month', modal).addEventListener('click', copyFinMonth);
  $('#fin-delete-month', modal).addEventListener('click', deleteFinMonth);
  $('#fin-add-total', modal).addEventListener('click', () => openFinTotalModal(null));
  $('#fin-save', modal).addEventListener('click', saveFinMonth);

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
  Promise.all(selected.map(r => r.delete())).then(() => {
    markFinDirty();
    updateFinTotals();
  });
}

function kindFormatter(cell) {
  const v = cell.getValue();
  if (!v) return '<span class="fin-kind fin-kind-empty">—</span>';
  return `<span class="fin-kind">${esc(v)}</span>`;
}

function actionsFormatter() {
  return `<div class="fin-row-actions">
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

  if (act === 'edit') {
    openFinRowModal(row.getData(), true);
    return;
  }
  if (act === 'dup') {
    const d = row.getData();
    finTable.addRow({ ...d, id: newID() });
    markFinDirty();
    updateFinTotals();
    return;
  }
  if (act === 'del') {
    if (!confirm(`Excluir "${row.getData().label || 'esta linha'}"?`)) return;
    row.delete().then(() => {
      markFinDirty();
      updateFinTotals();
    });
  }
}

async function navigateFinMonth(dir) {
  const months = finMonthsCache.map(m => m.ym).sort((a, b) => b.localeCompare(a));
  if (!months.length) return;
  const idx = months.indexOf(finCurrentYM);
  const nextIdx = idx < 0 ? 0 : (idx + dir + months.length) % months.length;
  if (months[nextIdx] === finCurrentYM) return;
  if (!confirmDiscardFin()) return;
  await loadFinData(months[nextIdx]);
}

async function loadFinData(ym) {
  finCurrentYM = ym;
  const sub = $('#fin-modal-sub');
  if (sub) sub.textContent = capitalize(fmtYM(ym));
  populateMonthSelect(ym);

  try {
    const m = await api('/api/fin/' + encodeURIComponent(ym));
    finTotalsCache = Array.isArray(m.totals) ? m.totals : [];
    if (finTable) finTable.setData(m.rows || []);
  } catch (err) {
    if (err.status !== 404) {
      toast(err.message);
      return;
    }
    finTotalsCache = [];
    if (finTable) finTable.setData([]);
  }
  updateFinTotals(finTotalsCache);
  setFinDirty(false);
}

function valueFormatter(cell) {
  const v = Number(cell.getValue());
  if (Number.isNaN(v)) return '—';
  const cls = v > 0 ? 'fin-value-positive' : (v < 0 ? 'fin-value-negative' : 'fin-value-zero');
  return `<span class="${cls}">${fmtBRL(v)}</span>`;
}

function sumFormatter(cell) {
  const v = Number(cell.getValue());
  if (Number.isNaN(v)) return '—';
  const cls = v > 0 ? 'fin-value-positive' : (v < 0 ? 'fin-value-negative' : 'fin-value-zero');
  return `<strong class="${cls}">${fmtBRL(v)}</strong>`;
}

function onCellEdited(cell) {
  markFinDirty();
  updateFinTotals();
}

function updateFinTotals(customTotals = finTotalsCache) {
  const wrap = $('#fin-totals');
  if (!wrap) return;
  const data = finTable ? finTable.getData() : [];
  const byId = new Map(data.map(r => [r.id, r]));

  // Totais automáticos (soma de todas as linhas por sinal)
  let sumPos = 0, sumNeg = 0;
  data.forEach(r => {
    const v = Number(r.value);
    if (v > 0) sumPos += v;
    else if (v < 0) sumNeg += v;
  });

  // Chips das somas personalizadas
  const chips = (customTotals || []).map(t => {
    const sum = (t.rowIds || []).reduce((acc, rid) => acc + (Number(byId.get(rid)?.value) || 0), 0);
    const cls = sum > 0 ? 'positive' : (sum < 0 ? 'negative' : '');
    return `
      <div class="fin-total-chip" data-total-id="${esc(t.id)}">
        <span class="fin-total-label">${esc(t.label)}</span>
        <span class="fin-total-value ${cls}">${fmtBRL(sum)}</span>
        <div class="fin-total-actions">
          <button type="button" class="btn-icon" data-edit-total title="Editar" aria-label="Editar"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg></button>
          <button type="button" class="btn-icon" data-del-total title="Excluir" aria-label="Excluir"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"></path><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"></path><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg></button>
        </div>
      </div>`;
  }).join('');

  wrap.innerHTML = `
    <div class="fin-totals-main">
      <div class="fin-total-chip fin-total-main-chip">
        <span class="fin-total-label">Entradas</span>
        <span class="fin-total-value positive">${fmtBRL(sumPos)}</span>
      </div>
      <div class="fin-total-chip fin-total-main-chip">
        <span class="fin-total-label">Saídas</span>
        <span class="fin-total-value negative">${fmtBRL(sumNeg)}</span>
      </div>
      <div class="fin-total-chip fin-total-main-chip">
        <span class="fin-total-label">Saldo líquido</span>
        <span class="fin-total-value ${(sumPos + sumNeg) >= 0 ? 'positive' : 'negative'}">${fmtBRL(sumPos + sumNeg)}</span>
      </div>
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
    });
  });
}

async function saveFinMonth() {
  if (!finTable) return;
  const btn = $('#fin-save');
  btn.disabled = true;
  try {
    const rows = finTable.getData().map(r => ({
      id: r.id,
      label: r.label,
      kind: r.kind,
      value: Number(r.value) || 0,
    }));
    const saved = await api('/api/fin/' + encodeURIComponent(finCurrentYM), {
      method: 'PUT',
      body: { rows, totals: finTotalsCache },
    });
    finTotalsCache = Array.isArray(saved.totals) ? saved.totals : finTotalsCache;
    setFinDirty(false);
    toast('Consolidado salvo');
    await loadFinMonths();
    await loadFinData(finCurrentYM);
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
  }
}

async function createNewFinMonth() {
  if (!confirmDiscardFin()) return;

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
      const src = await api('/api/fin/' + encodeURIComponent(from));
      const idMap = new Map();
      const rows = (src.rows || []).map(r => {
        const id = newID();
        idMap.set(r.id, id);
        return { id, label: r.label, kind: r.kind, value: Number(r.value) || 0 };
      });
      const totals = (src.totals || []).map(t => ({
        id: newID(),
        label: t.label,
        rowIds: (t.rowIds || []).map(id => idMap.get(id)).filter(Boolean),
      }));
      await api('/api/fin/' + encodeURIComponent(finCurrentYM), {
        method: 'PUT',
        body: { rows, totals },
      });
      close();
      await loadFinData(finCurrentYM);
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

  if (rowData) {
    $('#fin-row-date', modal).value = rowData.date || defaultRowDate();
    $('#fin-row-label', modal).value = rowData.label || '';
    $('#fin-row-kind', modal).value = rowData.kind || '';
    $('#fin-row-value', modal).value = rowData.value !== undefined ? rowData.value : '';
    form.dataset.id = rowData.id || '';
  } else {
    $('#fin-row-date', modal).value = defaultRowDate();
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errEl.hidden = true;
    const fd = new FormData(form);
    const date = String(fd.get('date') || '').trim();
    const label = fd.get('label').trim();
    const kind = fd.get('kind').trim();
    const value = Number(fd.get('value'));
    if (!date) return showErr('Informe a data.');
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
        kind,
        value,
      };
      if (finTable) {
        if (isEdit && form.dataset.id) {
          finTable.updateData([{ id: form.dataset.id, ...row }]);
        } else {
          finTable.addRow(row);
        }
      }
      close();
      markFinDirty();
      updateFinTotals();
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
  select.innerHTML = rows.map(r => `<option value="${esc(r.id)}">${esc(r.label)} (${fmtBRL(r.value)})</option>`).join('');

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
    toast(isEdit ? 'Soma atualizada' : 'Soma criada');
  });

  function showErr(msg) {
    errEl.textContent = msg;
    errEl.hidden = false;
  }
}

/* ---------- utilidades ---------- */

function newID() {
  return Math.random().toString(36).slice(2, 10);
}

init();
