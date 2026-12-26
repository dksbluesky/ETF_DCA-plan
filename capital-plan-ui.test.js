const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rootDir = __dirname;
const engineCode = fs.readFileSync(path.join(rootDir, 'capital-plan-engine.js'), 'utf8');
const defaultsCode = fs.readFileSync(path.join(rootDir, 'capital-plan-defaults.js'), 'utf8');
const uiCode = fs.readFileSync(path.join(rootDir, 'capital-plan-ui.js'), 'utf8');
const cssCode = fs.readFileSync(path.join(rootDir, 'capital-plan.css'), 'utf8');
const htmlCode = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

function makeClassList() {
  const set = new Set();
  return {
    toggle(cls, force) {
      if (force === undefined) set.has(cls) ? set.delete(cls) : set.add(cls);
      else if (force) set.add(cls);
      else set.delete(cls);
    },
    contains(cls) { return set.has(cls); }
  };
}

function makeEl(tag, attrs = {}, parent = null) {
  const listeners = {};
  let _value = String(attrs.value ?? '');
  const el = {
    tagName: tag.toUpperCase(),
    dataset: {},
    get value() { return _value; },
    set value(v) { _value = String(v ?? ''); },
    disabled: Boolean(attrs.disabled),
    hidden: false,
    textContent: '',
    _innerHTML: '',
    children: [],
    classList: makeClassList(),
    parentElement: parent,
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    dispatchEvent(evt) {
      const event = typeof evt === 'string' ? { type: evt, target: el } : evt;
      for (const fn of listeners[event.type] || []) fn(event);
    },
    closest(sel) {
      if (sel === '.cp-field') return parent?.classList.contains('cp-field') ? parent : null;
      return null;
    },
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll() { return []; }
  };
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith('data-')) el.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
  }
  return el;
}

// Lightweight DOM harness tailored to CapitalPlanUI's markup and selectors.
const byId = new Map();
const cpNodes = [];
const fundingNodes = [];
const tab = makeEl('div', { id: 'tab-capital' });
byId.set('tab-capital', tab);

function mountMarkup(html) {
  cpNodes.length = 0;
  fundingNodes.length = 0;
  byId.clear();
  byId.set('tab-capital', tab);

  for (const id of [
    'cp-price-source', 'cp-budget-note', 'cp-path-note', 'cp-assumptions',
    'cp-visible-warning', 'cp-class-source', 'cp-dividend-source', 'cp-output'
  ]) {
    byId.set(id, makeEl('div', { id }));
  }
  const monthlyBox = makeEl('label', { class: 'cp-field cp-monthly-input' });
  monthlyBox.classList.toggle('cp-field', true);
  const monthlyInput = makeEl('input', { 'data-cp': 'monthlyAmount', value: '10000' }, monthlyBox);
  monthlyBox.querySelector = sel => sel === 'input' ? monthlyInput : null;

  const cpRegex = /<(input|select)([^>]*data-cp="([^"]+)"[^>]*)>/g;
  let m;
  while ((m = cpRegex.exec(html)) !== null) {
    const [, tag, attrsStr, key] = m;
    const valMatch = attrsStr.match(/\bvalue="([^"]*)"/);
    const val = valMatch ? valMatch[1] : '';
    if (key === 'monthlyAmount') {
      cpNodes.push(monthlyInput);
      continue;
    }
    const label = makeEl('label', { class: 'cp-field' });
    label.classList.toggle('cp-field', true);
    const node = makeEl(tag, { 'data-cp': key, value: val ?? '' }, label);
    if (tag === 'select') {
      Object.defineProperty(node, 'innerHTML', {
        get() { return this._innerHTML; },
        set(v) {
          this._innerHTML = v;
          this.options = [...v.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)]
            .map(([, ov, text]) => ({ value: ov, text }));
        }
      });
      if (key === 'months') node.value = '12';
      if (key === 'scenario') node.value = 'selected';
    }
    cpNodes.push(node);
  }

  for (const f of ['upfront', 'monthly', 'compare']) {
    fundingNodes.push(makeEl('button', { 'data-funding': f }));
  }

  tab.querySelector = sel => {
    if (sel === '.cp-monthly-input') return monthlyBox;
    if (sel.startsWith('#')) return byId.get(sel.slice(1)) || null;
    const dcp = sel.match(/^\[data-cp="([^"]+)"\]$/);
    if (dcp) return cpNodes.find(n => n.dataset.cp === dcp[1]) || null;
    return null;
  };
  tab.querySelectorAll = sel => {
    if (sel === '[data-cp]') return cpNodes;
    if (sel === '[data-funding]') return fundingNodes;
    return [];
  };
}

Object.defineProperty(tab, 'innerHTML', {
  get() { return this._innerHTML; },
  set(v) { this._innerHTML = v; mountMarkup(v); }
});

const outEl = {
  _innerHTML: '',
  get innerHTML() { return this._innerHTML; },
  set innerHTML(v) { this._innerHTML = v; },
  querySelectorAll() { return []; }
};

const document = {
  getElementById: id => id === 'tab-capital' ? tab : byId.get(id) || null,
  querySelector: sel => {
    const m = sel.match(/^#tab-capital \[data-cp="([^"]+)"\]$/);
    return m ? tab.querySelector(`[data-cp="${m[1]}"]`) : null;
  }
};

const window = { document, Intl, Math, Number, String, Object, Set, Map, Array, Date, Error };
window.window = window;
vm.createContext(window);
vm.runInContext(engineCode, window);
vm.runInContext(defaultsCode, window);
vm.runInContext(uiCode, window);

// Ensure #cp-output tracks innerHTML for assertions.
const origGetElementById = document.getElementById;
document.getElementById = id => id === 'cp-output' ? outEl : origGetElementById(id);

window.CapitalPlanUI.render();
const origOut = byId.get('cp-output');
const get = key => tab.querySelector(`[data-cp="${key}"]`);
const selectScenario = id => {
  const s = get('scenario');
  s.value = id;
  s.dispatchEvent('change');
};
const setVal = (key, val) => {
  const n = get(key);
  assert.equal(n.disabled, false, `Expected ${key} to be enabled before editing`);
  n.value = String(val);
  n.dispatchEvent('change');
};
const optionText = id => get('scenario').options.find(o => o.value === id)?.text;

// 1. Defaults & exact dropdown labels (no percentages).
assert.equal(optionText('sideways'), '橫盤 Sideways');
assert.equal(optionText('down'), '下行 Downtrend');
assert.equal(get('scenario').value, 'selected');
assert.equal(Number(get('downDecline').value), 20);
assert.equal(Number(get('sidewaysAmplitude').value), 10);
assert.equal(get('downDecline').disabled, true);
assert.equal(get('sidewaysAmplitude').disabled, true);
assert.equal(get('downDecline').parentElement.classList.contains('is-disabled'), true);
assert.equal(get('sidewaysAmplitude').parentElement.classList.contains('is-disabled'), true);

// 2. Every scenario updates disabled state correctly.
const allIds = get('scenario').options.map(o => o.value);
assert.ok(allIds.length >= 10);
for (const id of allIds) {
  selectScenario(id);
  assert.equal(optionText('sideways'), '橫盤 Sideways');
  assert.equal(optionText('down'), '下行 Downtrend');
  assert.equal(get('downDecline').disabled, id !== 'down', `downDecline disabled mismatch on ${id}`);
  assert.equal(get('sidewaysAmplitude').disabled, id !== 'sideways', `sidewaysAmplitude disabled mismatch on ${id}`);
  assert.equal(get('downDecline').parentElement.classList.contains('is-disabled'), id !== 'down');
  assert.equal(get('sidewaysAmplitude').parentElement.classList.contains('is-disabled'), id !== 'sideways');
}

// 3. Sequence A: down (30) -> sideways (15) -> steady -> down -> selected
selectScenario('down');
setVal('downDecline', 30);
selectScenario('sideways');
assert.equal(get('downDecline').disabled, true);
assert.equal(Number(get('downDecline').value), 30);
setVal('sidewaysAmplitude', 15);
selectScenario('steady');
assert.equal(get('downDecline').disabled, true);
assert.equal(get('sidewaysAmplitude').disabled, true);
assert.equal(Number(get('downDecline').value), 30);
assert.equal(Number(get('sidewaysAmplitude').value), 15);
selectScenario('down');
assert.equal(get('downDecline').disabled, false);
assert.equal(Number(get('downDecline').value), 30);
selectScenario('selected');
assert.equal(get('downDecline').disabled, true);
assert.equal(get('sidewaysAmplitude').disabled, true);
assert.equal(Number(get('downDecline').value), 30);
assert.equal(Number(get('sidewaysAmplitude').value), 15);

// 4. Sequence B: sideways (25) -> down (40) -> early-0 -> sideways -> selected
selectScenario('sideways');
setVal('sidewaysAmplitude', 25);
selectScenario('down');
assert.equal(Number(get('sidewaysAmplitude').value), 25);
setVal('downDecline', 40);
selectScenario('early-0');
assert.equal(get('downDecline').disabled, true);
assert.equal(get('sidewaysAmplitude').disabled, true);
assert.equal(Number(get('downDecline').value), 40);
assert.equal(Number(get('sidewaysAmplitude').value), 25);
selectScenario('sideways');
assert.equal(get('sidewaysAmplitude').disabled, false);
assert.equal(Number(get('sidewaysAmplitude').value), 25);
selectScenario('selected');
assert.equal(get('downDecline').disabled, true);
assert.equal(get('sidewaysAmplitude').disabled, true);
assert.equal(Number(get('downDecline').value), 40);
assert.equal(Number(get('sidewaysAmplitude').value), 25);

// 5. Cross-scenario calculations on `selected` (both inputs disabled) still include 40% & 25%.
const st = window.CapitalPlanUI.state;
assert.equal(st.downDecline, 0.4);
assert.equal(st.sidewaysAmplitude, 0.25);
const expected = window.CapitalPlanEngine.compare(st);
const expectedDefault = window.CapitalPlanEngine.compare({ ...st, downDecline: 0.2, sidewaysAmplitude: 0.1 });
assert.notEqual(
  expected.results['lump-upfront'].range.min,
  expectedDefault.results['lump-upfront'].range.min,
  'Customized downDecline must still affect cross-scenario range while disabled'
);
const money = n => Number(n).toLocaleString('zh-TW', { maximumFractionDigits: 2 });
assert.ok(origOut.innerHTML.includes(money(expected.results['fixed-upfront'].range.min)));
assert.ok(origOut.innerHTML.includes(money(expected.results['fixed-upfront'].range.max)));

// 6. Early return (budget=0) still keeps disabled states accurate.
get('budget').value = '0';
get('budget').dispatchEvent('change');
assert.equal(get('downDecline').disabled, true);
assert.equal(get('sidewaysAmplitude').disabled, true);

// 7. Disabled styling & cache-bust assertions.
assert.match(cssCode, /\.cp-field\.is-disabled/);
assert.match(cssCode, /\.cp-field input:disabled/);
assert.match(cssCode, /cursor:not-allowed/);
assert.match(htmlCode, /capital-plan-ui\.js\?v=cp-phase5-1-20261226/);
assert.match(htmlCode, /capital-plan\.css\?v=cp-phase5-1-20261226/);

console.log('Capital Plan Phase 5.1 UI tests passed');
