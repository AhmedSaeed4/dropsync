import { createRequire, register } from 'node:module';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
import { test } from 'node:test';

register('./helpers/hook-module-loader.mjs', import.meta.url);
const { JSDOM } = await import('jsdom');
const { window } = new JSDOM('<body><main></main></body>');
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
const require = createRequire(import.meta.url);
const React = require('react');
const { act, createElement: h } = React;
const { createRoot } = require('react-dom/client');
const ts = require('typescript');

function fixture() {
  let now = 100000;
  let tier = 'wide';
  const timers = new Map();
  const ticks = new Set();
  const deleted = [];
  const bulk = { id: 'batch', kind: 'delete', total: 2, done: 0, failed: [], status: 'running' };
  const deps = {
    react: React, 'react/jsx-runtime': require('react/jsx-runtime'), 'react-dom': require('react-dom'),
    'motion/react': {
      AnimatePresence: ({ children }) => children,
      motion: { span: () => h('span'), div: ({ children, className, style, role }) => h('div', { className, style, role }, children) },
    },
    '@/hooks/useEditorialClientTier': { useEditorialClientTier: () => tier },
    '@/lib/operationCenter': { useOperations: () => ({ operations: [bulk] }) },
    '@/lib/stickerOperations': { useStickerImports: () => ({ imports: [], cleanups: [] }) },
    '@/lib/archiveJournalVisibility': { assertDropWritableById: async () => {} },
    '@/lib/drops': { deleteDrop: async drop => { deleted.push(drop.id); return true; } },
  };
  function load(path) {
    const code = readFileSync('src/' + path, 'utf8');
    const exports = {};
    runInNewContext(ts.transpileModule(code, { compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText, {
      exports, document, window, require(id) { assert.ok(id in deps, id); return deps[id]; },
      Date: { now: () => now },
      setTimeout(fn, ms) { timers.set(fn, now + ms); return fn; },
      clearTimeout: fn => timers.delete(fn),
      setInterval(fn) { ticks.add(fn); return fn; },
      clearInterval: fn => ticks.delete(fn),
    });
    return exports;
  }
  deps['./editorial/editorialTheme'] = load('components/editorial/editorialTheme.ts');
  const store = load('lib/pendingDeletions.ts');
  const { UndoToast, UndoToastTarget } = load('components/UndoToast.tsx');
  const { OperationsPanel } = load('components/OperationsPanel.tsx');
  const root = createRoot(document.querySelector('main'));
  const refresh = () => {};
  function Screen({ version }) {
    const [host, setHost] = React.useState(null);
    const { pending } = store.usePendingDeletions();
    return h(UndoToastTarget.Provider, { value: host },
      h(OperationsPanel, { theme: 'dark', undoTargetRef: setHost }),
      ...Array.from(pending.values(), ({ drop, expiresAt }, index) => h(UndoToast, {
        key: version + drop.id, message: 'Drop deleted', dropName: drop.name,
        onUndo: () => store.undo(drop.id), onDismiss: () => store.dismiss(drop.id, refresh),
        expiresAt, index, editorial: true, theme: 'dark',
      })));
  }
  return {
    deleted, timers,
    mount: (version = 'a', device = 'wide') => act(async () => {
      tier = device;
      root.render(h(Screen, { version }));
    }),
    remove: id => act(async () => store.requestDelete({ id, name: id }, refresh)),
    advance: ms => act(async () => {
      now += ms;
      for (const [fn, at] of timers) if (at <= now) { timers.delete(fn); fn(); }
      for (const fn of ticks) fn();
    }),
    close: () => act(async () => root.unmount()),
  };
}

const panel = () => document.querySelector('.fixed.right-6');
const undoButtons = () => [...panel().querySelectorAll('button')].filter(b => b.textContent === 'Undo');

test('single delete shares the bulk panel immediately and Undo cancels the original deadline', async () => {
  const f = fixture();
  try {
    await f.mount();
    await f.remove('Note A');
    assert.match(panel().textContent, /Deleting 2 drops/);
    assert.match(panel().textContent, /Note A/);
    assert.match(panel().textContent, /30s/);
    assert.equal(undoButtons().length, 1);
    assert.equal(document.querySelector('.toast-container'), null);
    await act(async () => undoButtons()[0].click());
    assert.equal(f.timers.size, 0);
    await f.advance(31000);
    assert.deepEqual(f.deleted, []);
    assert.equal(undoButtons().length, 0);
    assert.match(panel().textContent, /Deleting 2 drops/);
  } finally { await f.close(); }
});

test('individual cards keep distinct deadlines across remounts and expire only once', async () => {
  const f = fixture();
  try {
    await f.mount();
    await f.remove('First');
    await f.advance(13000);
    await f.remove('Second');
    await f.mount('b', 'middle');
    assert.equal(undoButtons().length, 2);
    assert.match(panel().textContent, /17s/);
    assert.match(panel().textContent, /30s/);
    await f.advance(17000);
    assert.deepEqual(f.deleted, ['First']);
    assert.equal(undoButtons().length, 1);
    assert.match(panel().textContent, /Second/);
    await act(async () => undoButtons()[0].click());
    await f.advance(14000);
    assert.deepEqual(f.deleted, ['First']);
  } finally { await f.close(); }
});

test('phone keeps its centered toast and switching to desktop keeps the remaining time', async () => {
  const f = fixture();
  try {
    await f.mount('a', 'phone');
    await f.remove('Phone');
    assert.match(document.querySelector('.toast-container').textContent, /30s/);
    assert.equal(undoButtons().length, 0);
    await f.advance(5000);
    await f.mount('a', 'wide');
    assert.equal(document.querySelector('.toast-container'), null);
    assert.match(panel().textContent, /25s/);
    assert.equal(undoButtons().length, 1);
  } finally { await f.close(); }
});
