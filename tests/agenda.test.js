'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const WEB = path.join(__dirname, '..', 'web');
const INDEX_HTML = fs
  .readFileSync(path.join(WEB, 'index.html'), 'utf8')
  .replace(/<script[\s\S]*?<\/script>/gi, '');
const APP_JS = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8').replace(/\ninit\(\);\s*$/, '\n');

function installGlobals(w) {
  const values = {
    window: w,
    document: w.document,
    location: w.location,
    history: w.history,
    navigator: w.navigator,
    HTMLElement: w.HTMLElement,
    Element: w.Element,
    Node: w.Node,
    getComputedStyle: w.getComputedStyle,
    Event: w.Event,
    CustomEvent: w.CustomEvent,
    MouseEvent: w.MouseEvent,
    KeyboardEvent: w.KeyboardEvent,
    DOMRect: w.DOMRect,
    requestAnimationFrame: (cb) => w.setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id) => w.clearTimeout(id),
  };
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(global, key, { value, configurable: true, writable: true });
  }
}

function event(id, date, name) {
  return { id, date, name, start: '10:00', end: '11:00', category: 'casal', userId: 'u1' };
}

test('resposta antiga de loadDay não sobrescreve o dia mais novo', async (t) => {
  const dom = new JSDOM(INDEX_HTML, {
    pretendToBeVisual: true,
    url: 'http://localhost/',
    runScripts: 'dangerously',
  });
  const w = dom.window;
  installGlobals(w);
  t.after(() => w.close());

  const script = w.document.createElement('script');
  script.textContent = APP_JS;
  w.document.body.appendChild(script);

  w.eval(`
    state.me = { id: 'u1', name: 'A', color: 0 };
    state.users = [
      { id: 'u1', name: 'A', color: 0 },
      { id: 'u2', name: 'B', color: 1 },
    ];
    window.__pending = [];
    api = (url) => new Promise((resolve) => window.__pending.push({ url, resolve }));
  `);

  // Duas navegações em sequência, sem esperar a primeira terminar.
  const first = w.eval("loadDay('2026-12-01')");
  const second = w.eval("loadDay('2026-12-02')");
  const pending = w.__pending;
  assert.equal(pending.length, 2);

  // A resposta do dia mais novo chega primeiro.
  pending[1].resolve({
    date: '2026-12-02',
    events: [event('e2', '2026-12-02', 'Evento novo')],
    users: w.eval('state.users'),
  });
  await second;

  // A resposta atrasada do dia anterior não pode voltar a renderizar.
  pending[0].resolve({
    date: '2026-12-01',
    events: [event('e1', '2026-12-01', 'Evento antigo')],
    users: w.eval('state.users'),
  });
  await first;

  assert.equal(w.eval('state.date'), '2026-12-02');
  assert.equal(w.eval('state.events[0].name'), 'Evento novo');
  assert.match(w.document.querySelector('#gantt').textContent, /Evento novo/);
  assert.doesNotMatch(w.document.querySelector('#gantt').textContent, /Evento antigo/);
});
