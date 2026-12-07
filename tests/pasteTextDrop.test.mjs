// Order 78 (D46) — pasted-text classification + text-naming sanitize tests.
//
// pasteIntent.ts and textNaming.ts are import-free, so Node's type stripping loads
// them directly (the mentionPickerState.ts precedent). The route and the dropzone
// wiring are pinned by source shape, the way imageNaming.test.mjs pins the
// image-naming wiring. No network, no Firebase.
//
// Run: node --test tests/pasteTextDrop.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyClipboardPaste } from '../src/lib/pasteIntent.ts';
import {
  sanitizeTextName,
  TEXT_NAME_PREFIX_CHARS,
  TEXT_SNIPPET_FALLBACK,
} from '../src/lib/textNaming.ts';

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const editorial = read('../src/components/editorial/EditorialDropZone.tsx');
const route = read('../src/app/api/text-name/route.ts');
const lib = read('../src/lib/imageNaming.ts');

// ---- clipboard classification (D46.2) ---------------------------------------

test('an image item always wins, even when text is present', () => {
  assert.deepEqual(classifyClipboardPaste(1, 'some text'), { kind: 'image' });
  assert.deepEqual(classifyClipboardPaste(3, ''), { kind: 'image' });
});

test('text is the fallback when there are no image items', () => {
  assert.deepEqual(classifyClipboardPaste(0, 'hello'), { kind: 'text', text: 'hello' });
});

test('multiline text is returned verbatim (newlines, tabs, CRLF, emoji)', () => {
  const text = 'line one\n\tline two\r\nline three 🚀';
  assert.deepEqual(classifyClipboardPaste(0, text), { kind: 'text', text });
});

test('surrounding whitespace qualifies but is never trimmed', () => {
  assert.deepEqual(classifyClipboardPaste(0, '  hi  '), { kind: 'text', text: '  hi  ' });
});

test('whitespace-only and empty pastes are a complete no-op', () => {
  for (const text of ['', ' ', '\n', '\t \r\n  ']) {
    assert.deepEqual(classifyClipboardPaste(0, text), { kind: 'none' });
  }
});

// ---- naming sanitize (mirrors /api/image-name) -------------------------------

test('the bounded naming prefix is 2000 chars', () => {
  assert.equal(TEXT_NAME_PREFIX_CHARS, 2000);
});

test('a plain answer is kept and whitespace-collapsed', () => {
  assert.equal(sanitizeTextName('  Sunset   over\nthe bay  '), 'Sunset over the bay');
});

test('surrounding quotes, hostile filename chars and trailing dots are stripped', () => {
  assert.equal(sanitizeTextName('"a/b\\c:d*e?f<g>h|i"'), 'abcdefghi');
  assert.equal(sanitizeTextName('name...'), 'name');
});

test('names are capped at 60 chars', () => {
  assert.equal(sanitizeTextName('x'.repeat(100)).length, 60);
});

test('a refusal or an empty answer falls back to "Text snippet"', () => {
  assert.equal(TEXT_SNIPPET_FALLBACK, 'Text snippet');
  assert.equal(sanitizeTextName("I'm sorry, but I can't help with that."), 'Text snippet');
  assert.equal(sanitizeTextName('I cannot assist with this.'), 'Text snippet');
  assert.equal(sanitizeTextName(''), 'Text snippet');
  assert.equal(sanitizeTextName('   '), 'Text snippet');
});

// ---- source shape: route + dropzone wiring -----------------------------------

test('the text-name route authenticates with a Firebase ID token', () => {
  assert.ok(route.includes('verifyIdToken'));
  assert.ok(route.includes("startsWith('Bearer ')"));
});

test('the route caps per-user usage on its own usage doc', () => {
  assert.ok(route.includes('textNamingUsage'));
  assert.ok(route.includes('const TEXT_DAILY_LIMIT = 20;'));
});

test('the route pins the Groq text model and forwards only the bounded prefix', () => {
  assert.ok(route.includes("const GROQ_TEXT_MODEL = 'openai/gpt-oss-120b';"));
  assert.ok(route.includes('text.slice(0, TEXT_NAME_PREFIX_CHARS)'));
});

test('the route rejects oversized bodies with 413', () => {
  assert.ok(route.includes('status: 413'));
  assert.ok(route.includes('const TEXT_MAX_BYTES = 32 * 1024;'));
});

test('the client helper never throws and answers null on failure', () => {
  assert.ok(lib.includes('export async function aiNameForText'));
  assert.ok(lib.includes("fetch('/api/text-name'"));
  assert.ok(lib.includes('return null;'));
});

test('the dropzone keeps the image branch first and wires the text branch after it', () => {
  const imageAt = editorial.indexOf('if (imageFiles.length > 0) {');
  const textAt = editorial.indexOf("if (intent.kind === 'text') {");
  assert.ok(imageAt > -1 && textAt > imageAt);
  assert.ok(editorial.includes('classifyClipboardPaste('));
  assert.ok(editorial.includes('await aiNameForText('));
});

test('the paste effect reads the zone selectors live', () => {
  assert.ok(
    editorial.includes(
      '}, [user, busy, showTextModal, uploadFiles, editModalOpen, aiNaming, expiration, locked, workspaceId, workspaceMembers]);'
    )
  );
});
