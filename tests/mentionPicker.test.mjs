// Order 77 (D45) — trigger grammar + "Escape stays closed" suppression tests.
//
// dropTagUtils.ts imports the type-only '@/types' (a directory module the house
// loader cannot resolve), so it is loaded the way archiveSafety.test.mjs loads
// lib sources: transpile with the repo's typescript, evaluate with a stub
// require. mentionPickerState.ts has no imports and loads directly.
//
// Run: node --test tests/mentionPicker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import {
  NO_DISMISSED_TRIGGERS,
  dismissTrigger,
  evaluateTrigger,
} from '../src/lib/mentionPickerState.ts';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const root = path.resolve(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'src/lib/dropTagUtils.ts'), 'utf8');
const tagUtils = {};
vm.runInNewContext(
  ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText,
  {
    exports: tagUtils,
    require: (id) => {
      if (id === '@/types') return {};
      throw new Error('unexpected require: ' + id);
    },
  },
);
const { detectHashtagTrigger, detectMentionTrigger } = tagUtils;
// Results are objects created inside the vm context (different prototype), so
// normalize to plain host objects before deepStrictEqual.
const trigger = (t) => (t ? { query: t.query, startIndex: t.startIndex } : null);

// ---- trigger grammar (D45.3: a space is just another character) -------------

test('# multi-word query keeps matching; startIndex is the # position', () => {
  assert.deepEqual(trigger(detectHashtagTrigger('see #ai computer')), { query: 'ai computer', startIndex: 4 });
});

test('# consecutive spaces stay part of the query', () => {
  assert.deepEqual(trigger(detectHashtagTrigger('#ai   computer')), { query: 'ai   computer', startIndex: 0 });
});

test('@ multi-word query keeps matching', () => {
  assert.deepEqual(trigger(detectMentionTrigger('hi @first last')), { query: 'first last', startIndex: 3 });
});

test('a newline still terminates the query', () => {
  assert.equal(detectHashtagTrigger('#ai\nmore text'), null);
  assert.equal(detectHashtagTrigger('#ai two\n'), null);
  assert.equal(detectMentionTrigger('@first\nlast'), null);
  assert.deepEqual(trigger(detectHashtagTrigger('line one\n#ai two')), { query: 'ai two', startIndex: 9 });
});

test('mid-word # / @ does not trigger (boundary unchanged)', () => {
  assert.equal(detectHashtagTrigger('abc#def'), null);
  assert.equal(detectMentionTrigger('abc@def'), null);
});

test('line-start trigger starts at index 0', () => {
  assert.deepEqual(trigger(detectHashtagTrigger('#abc')), { query: 'abc', startIndex: 0 });
  assert.deepEqual(trigger(detectMentionTrigger('@abc')), { query: 'abc', startIndex: 0 });
});

test('after-chip ZWSP adjacency behaves exactly as before', () => {
  // A zero-width space is not whitespace, so a trigger glued to a chip does not match …
  assert.equal(detectHashtagTrigger('\u200B#x'), null);
  // … while a real space after the chip is the usual boundary.
  assert.deepEqual(trigger(detectHashtagTrigger('\u200B #x')), { query: 'x', startIndex: 2 });
});

test('bare # / @ still match with an empty query (the hook keeps the open gate)', () => {
  assert.deepEqual(trigger(detectHashtagTrigger('#')), { query: '', startIndex: 0 });
  assert.deepEqual(trigger(detectMentionTrigger('@')), { query: '', startIndex: 0 });
});

test('index contract unchanged for the single-word case', () => {
  assert.deepEqual(trigger(detectHashtagTrigger('hello #ab')), { query: 'ab', startIndex: 6 });
  assert.deepEqual(trigger(detectMentionTrigger('hi @ab')), { query: 'ab', startIndex: 3 });
});

// ---- Escape suppression (D45.4) --------------------------------------------

test('a dismissed trigger stays closed while it keeps matching', () => {
  const node = {};
  const trigger = { node, startIndex: 3 };
  const dismissed = dismissTrigger(NO_DISMISSED_TRIGGERS, 'drop', trigger);
  const first = evaluateTrigger(dismissed, 'drop', trigger);
  assert.equal(first.open, false);
  assert.equal(first.state.drop, dismissed.drop, 'record is kept');
  const second = evaluateTrigger(first.state, 'drop', trigger);
  assert.equal(second.open, false, 'still closed on the next keystroke');
});

test('deleting the trigger re-arms the picker', () => {
  const node = {};
  const dismissed = dismissTrigger(NO_DISMISSED_TRIGGERS, 'drop', { node, startIndex: 3 });
  const gone = evaluateTrigger(dismissed, 'drop', null);
  assert.equal(gone.open, false);
  assert.equal(gone.state.drop, null);
  assert.equal(evaluateTrigger(gone.state, 'drop', { node, startIndex: 3 }).open, true);
});

test('a moved trigger re-arms (different start index)', () => {
  const node = {};
  const dismissed = dismissTrigger(NO_DISMISSED_TRIGGERS, 'drop', { node, startIndex: 3 });
  const moved = evaluateTrigger(dismissed, 'drop', { node, startIndex: 9 });
  assert.equal(moved.open, true);
  assert.equal(moved.state.drop, null);
});

test('a trigger in a different text node re-arms', () => {
  const dismissed = dismissTrigger(NO_DISMISSED_TRIGGERS, 'drop', { node: {}, startIndex: 3 });
  assert.equal(evaluateTrigger(dismissed, 'drop', { node: {}, startIndex: 3 }).open, true);
});

test('each picker kind is suppressed independently', () => {
  const node = {};
  const dismissed = dismissTrigger(NO_DISMISSED_TRIGGERS, 'drop', { node, startIndex: 3 });
  const user = evaluateTrigger(dismissed, 'user', { node, startIndex: 3 });
  assert.equal(user.open, true, 'an @ occurrence is not blocked by the # record');
  assert.equal(user.state.drop, dismissed.drop, 'the # record survives');
});

test('dismissTrigger without a tracked trigger is a no-op', () => {
  assert.equal(dismissTrigger(NO_DISMISSED_TRIGGERS, 'user', null), NO_DISMISSED_TRIGGERS);
});
