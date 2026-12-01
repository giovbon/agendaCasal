'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const WEB = path.join(__dirname, '..', 'web');
const TABS = path.join(WEB, 'vendor/tabulator.min.js');
const INDEX_HTML = fs
  .readFileSync(path.join(WEB, 'index.html'), 'utf8')
  .replace(/<script[\s\S]*?<\/script>/gi, '');
// A inicialização real depende de login/API. Nos testes carregamos só as
// funções do módulo financeiro e montamos a tabela manualmente.
const APP_JS = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8').replace(/\ninit\(\);\s*$/, '\n');

const wait = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

function installGlobals(w) {
  const values = {
    window: w,
    document: w.document,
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

function baseRow(r) {
  return {
    date: r.date || '',
    label: r.label || '',
    kind: r.kind || '',
    value: Number(r.value) || 0,
    provisional: !!r.provisional,
  };
}

async function createHarness(initialRows) {
  const dom = new JSDOM(INDEX_HTML, {
    pretendToBeVisual: true,
    url: 'http://localhost/',
    runScripts: 'dangerously',
  });
  const w = dom.window;
  installGlobals(w);
  w.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  // O Tabulator captura o document ao ser carregado; recarregamos para cada DOM.
  delete require.cache[require.resolve(TABS)];
  const Tabulator = require(TABS);
  w.Tabulator = Tabulator;

  const script = w.document.createElement('script');
  script.textContent = APP_JS;
  w.document.body.appendChild(script);

  const table = new Tabulator(w.document.getElementById('fin-table'), {
    height: '100%',
    layout: 'fitColumns',
    index: 'id',
    movableColumns: true,
    selectableRows: true,
    responsiveLayout: 'hide',
    addRowPos: 'bottom',
    columns: [
      { title: 'Data', field: 'date', width: 100, formatter: w.eval('fmtFinDate') },
      { title: 'Descrição', field: 'label', minWidth: 120, widthGrow: 4, formatter: w.eval('labelFormatter') },
      { title: 'Valor', field: 'value', width: 132, formatter: w.eval('valueFormatter'), bottomCalc: w.eval('confirmedSumCalc') },
      { title: '', field: 'actions', width: 118, formatter: w.eval('actionsFormatter'), cellClick: w.eval('onFinRowAction') },
    ],
  });
  w.__table = table;
  await new Promise((resolve) => table.on('tableBuilt', resolve));

  w.eval('finTable = window.__table');
  w.eval("finCurrentYM = '2026-12'");
  // Evita rede e debounce: o objeto dos testes é o estado/render imediato.
  w.eval('finIgnoreEdits = true');

  const harness = {
    dom,
    w,
    table,
    close() {
      w.close();
    },
    async setRows(rows) {
      await table.setData(rows.map((r) => ({ ...r })));
      w.eval(`finBaseRows = new Map(${JSON.stringify(rows.map((r) => [r.id, baseRow(r)]))})`);
      w.eval('updateFinTotals()');
    },
    row(id) {
      return table.getRow(id).getData();
    },
    totals() {
      return w.document.querySelector('#fin-totals').textContent.replace(/\s+/g, ' ').trim();
    },
    footerTotal() {
      return Number(table.getCalcResults().bottom.value) || 0;
    },
    money(value) {
      return w.eval('fmtBRL')(value);
    },
    async confirm(id) {
      const real = table.getRow(id);
      this.lastReformats = 0;
      const row = {
        getData: () => real.getData(),
        update: (data) => real.update(data),
        reformat: () => {
          this.lastReformats++;
          real.reformat();
        },
      };
      const btn = w.document.createElement('button');
      btn.dataset.finAct = 'confirm';
      const cell = { getRow: () => row };
      w.eval('onFinRowAction')({ target: btn }, cell);
      await wait(50);
    },
    async editProvisional(id, provisional) {
      w.eval('openFinRowModal')(table.getRow(id).getData(), true);
      const form = w.document.querySelector('#fin-row-form');
      assert.ok(form, 'modal de edição deveria estar aberto');
      w.document.querySelector('#fin-row-provisional').checked = provisional;
      form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
      await wait(250); // submit é async e o modal fecha no próximo ciclo
    },
  };

  await harness.setRows(initialRows);
  return harness;
}

test('confirmar uma provisão recalcula o resumo sem recarregar', async (t) => {
  const h = await createHarness([
    { id: 'r1', date: '2026-12-01', label: 'Salário', value: 5000, provisional: false },
    { id: 'r2', date: '2026-12-10', label: 'Luz', value: -180, provisional: true },
  ]);
  t.after(() => h.close());

  assert.match(h.totals(), /Confirmar/);
  assert.ok(h.totals().includes(`Saldo previsto ${h.money(4820)}`));
  assert.ok(h.totals().includes(`Saídas ${h.money(0)}`));

  await h.confirm('r2');

  assert.equal(h.row('r2').provisional, false);
  assert.ok(h.lastReformats >= 1, 'a linha precisa ser redesenhada para sumir o selo/≈');
  assert.ok(h.totals().includes(`Saídas ${h.money(-180)}`), h.totals());
  assert.doesNotMatch(h.totals(), /Saldo previsto/);
  assert.doesNotMatch(h.totals(), /Confirmar/);
  assert.equal(h.footerTotal(), 4820, 'rodapé confirmado precisa somar a linha recém-confirmada');

  const changes = h.w.eval('buildFinChanges()');
  const changed = changes.rows.find((r) => r.id === 'r2');
  assert.ok(changed, 'o sync precisa enviar a linha confirmada');
  assert.equal(changed.provisional, false);
});

test('confirmar várias provisões atualiza o resumo a cada clique', async (t) => {
  const h = await createHarness([
    { id: 'r1', date: '2026-12-01', label: 'Salário', value: 5000, provisional: false },
    { id: 'r2', date: '2026-12-10', label: 'Luz', value: -180, provisional: true },
    { id: 'r3', date: '2026-12-12', label: 'Mercado', value: -200, provisional: true },
  ]);
  t.after(() => h.close());

  assert.ok(h.totals().includes(`Saldo previsto ${h.money(4620)}`), h.totals());
  assert.equal(h.footerTotal(), 5000);

  await h.confirm('r2');
  assert.equal(h.row('r2').provisional, false);
  assert.equal(h.row('r3').provisional, true);
  assert.ok(h.totals().includes(`Saídas ${h.money(-180)}`), h.totals());
  assert.ok(h.totals().includes(`Saldo previsto ${h.money(4620)}`), h.totals());
  assert.equal(h.footerTotal(), 4820);

  await h.confirm('r3');
  assert.equal(h.row('r3').provisional, false);
  assert.ok(h.totals().includes(`Saídas ${h.money(-380)}`), h.totals());
  assert.doesNotMatch(h.totals(), /Saldo previsto/);
  assert.equal(h.footerTotal(), 4620);
});

test('editar uma linha para provisão e voltar atualiza o resumo na hora', async (t) => {
  const h = await createHarness([
    { id: 'r1', date: '2026-12-01', label: 'Salário', value: 5000, provisional: false },
    { id: 'r2', date: '2026-12-10', label: 'Luz', value: -180, provisional: false },
  ]);
  t.after(() => h.close());

  await h.editProvisional('r2', true);

  assert.equal(h.row('r2').provisional, true);
  assert.ok(h.totals().includes(`Saídas ${h.money(0)}`), h.totals());
  assert.ok(h.totals().includes(`Confirmar ≈ ${h.money(-180)}`), h.totals());
  assert.ok(h.totals().includes(`Saldo previsto ${h.money(4820)}`), h.totals());
  assert.equal(h.footerTotal(), 5000);

  let changes = h.w.eval('buildFinChanges()');
  assert.equal(changes.rows.find((r) => r.id === 'r2').provisional, true);

  await h.editProvisional('r2', false);

  assert.equal(h.row('r2').provisional, false);
  assert.ok(h.totals().includes(`Saídas ${h.money(-180)}`), h.totals());
  assert.doesNotMatch(h.totals(), /Saldo previsto/);
  assert.equal(h.footerTotal(), 4820);

  changes = h.w.eval('buildFinChanges()');
  assert.equal(changes.rows.find((r) => r.id === 'r2'), undefined, 'voltar ao estado original não precisa sincronizar');
});

test('resposta atrasada do polling não reverte uma confirmação recente', async (t) => {
  const h = await createHarness([
    { id: 'r1', date: '2026-12-01', label: 'Salário', value: 5000, provisional: false },
    { id: 'r2', date: '2026-12-10', label: 'Luz', value: -180, provisional: true },
  ]);
  t.after(() => h.close());

  await h.confirm('r2');
  assert.equal(h.row('r2').provisional, false);

  // Simula um GET iniciado antes da confirmação e que responde depois com o
  // estado antigo. O guard por finSaveSeq deve descartar essa resposta.
  h.w.eval('finUpdatedAt = "2026-12-01T10:00:00Z"');
  h.w.eval('finSaveSeq = 0');
  h.w.eval('finDirty = false; finSaving = false; finSaveTimer = null');
  h.w.eval('api = () => new Promise((resolve) => { window.__resolvePoll = resolve; })');
  const polling = h.w.eval('pollFinMonth()');
  await wait(0);

  // O save termina enquanto o GET antigo ainda está no ar.
  h.w.eval('finSaveSeq = 1; finUpdatedAt = "2026-12-01T10:00:01Z"');

  h.w.__resolvePoll({
    ym: '2026-12',
    updatedAt: '2026-12-01T09:59:00Z', // anterior ao save
    rows: [
      { id: 'r1', date: '2026-12-01', label: 'Salário', value: 5000, provisional: false },
      { id: 'r2', date: '2026-12-10', label: 'Luz', value: -180, provisional: true }, // estado velho
    ],
    totals: [],
  });
  await polling;

  assert.equal(h.row('r2').provisional, false, 'polling antigo não pode reverter a linha');
  assert.doesNotMatch(h.totals(), /Saldo previsto/);
  assert.ok(h.totals().includes(`Saídas ${h.money(-180)}`), h.totals());
});
