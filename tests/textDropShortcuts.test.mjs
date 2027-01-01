import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { dKeyAction, contentKeyAction } from '../src/lib/textDropShortcuts.ts';

const source = path => readFileSync(new URL('../src/' + path, import.meta.url), 'utf8');
const zone = source('components/editorial/EditorialDropZone.tsx');
const modal = source('components/editorial/EditorialTextModal.tsx');
const hook = source('hooks/useMentionEditor.ts');
const idle = { signedIn: true, busy: false, textOpen: false, editOpen: false,
  blocked: false, typing: false, openingRepeat: false };
const d = (event = {}, state = {}) => dKeyAction({ key: 'd', ...event }, { ...idle, ...state });
const chord = { key: 'Enter', shiftKey: true };

test('D opens on a quiet page, including Caps Lock and Shift', () => {
  assert.equal(d(), 'open');
  assert.equal(d({ key: 'D' }), 'open');
  assert.equal(d({ key: 'D', shiftKey: true }), 'open');
  assert.equal(d({ key: 'd', shiftKey: true }), 'open');
});

test('D leaves modifiers, IME, cancelled events and ordinary auto-repeat alone', () => {
  for (const flag of ['ctrlKey', 'metaKey', 'altKey', 'isComposing', 'defaultPrevented', 'repeat']) {
    assert.equal(d({ [flag]: true }), 'ignore', flag);
  }
});

test('D requires sign-in, no upload, no create/edit window, no overlay and no typing', () => {
  assert.equal(d({}, { signedIn: false }), 'ignore');
  for (const flag of ['busy', 'textOpen', 'editOpen', 'blocked', 'typing']) {
    assert.equal(d({}, { [flag]: true }), 'ignore', flag);
  }
});

test('unrelated keys never open Add Text or request Save', () => {
  for (const key of ['e', 'Backspace', ' ', 'ArrowDown', 'Escape', 'Dead', 'F1']) {
    assert.equal(d({ key }), 'ignore');
    assert.equal(contentKeyAction({ key, shiftKey: true }, false), 'editor');
  }
  assert.equal(d(chord), 'ignore');
  assert.equal(d({ key: 'Enter' }), 'ignore');
});

test('only repeats of the opening D are swallowed after autofocus', () => {
  const opened = d() === 'open';
  const editor = { typing: true, blocked: true, textOpen: true, openingRepeat: opened };
  assert.equal(d({ repeat: true }, editor), 'suppress');
  assert.equal(d({ key: 'D', repeat: true }, editor), 'suppress');
  assert.equal(d({ repeat: true, isComposing: true }, editor), 'ignore');
  assert.equal(d({ repeat: true }, { ...editor, textOpen: false }), 'ignore');
  const fresh = d({}, editor);
  assert.equal(fresh, 'ignore');
  assert.equal(d({ repeat: true }, { ...editor, openingRepeat: fresh === 'open' }), 'ignore');
});

test('one scoped listener mirrors the button and resets ownership on a fresh press', () => {
  assert.equal(zone.match(/document\.addEventListener\('keydown'/g)?.length, 1);
  assert.match(zone, /document\.addEventListener\('keydown', handleD\);\s*return \(\) => document\.removeEventListener\('keydown', handleD\)/);
  assert.match(zone, /if \(!e\.repeat\) openedWithD\.current = action === 'open'/);
  assert.match(zone, /openingRepeat: openedWithD.current && !!target\?\.closest\('form \[contenteditable="true"\]\[role="textbox"\]'\)/);
  assert.match(zone, /if \(action === 'ignore'\) return;\s*e\.preventDefault\(\);\s*if \(action === 'suppress'\) return;\s*retractFooterIfUp\(\);\s*setShowTextModal\(true\)/);
  assert.match(modal, /mention\.editorRef\.current\?\.focus\(\)/);
});

test('typing guard covers nested targets and focus, including select and custom textboxes', () => {
  assert.match(zone, /input, textarea, select, \[contenteditable\].*\[role="textbox"\]/);
  assert.match(zone, /isContentEditable/);
  assert.match(zone, /isTypingSurface\(target\) \|\| isTypingSurface\(document.activeElement\)/);
});

test('overlay guard keeps windows, menus and lists but excludes ordinary chat and transient notices', () => {
  const blockers = zone.match(/const TEXT_DROP_OVERLAYS = \[([\s\S]*?)\]\.join\(/)?.[1];
  assert.ok(blockers);
  for (const marker of ['dialog[open]', '[role="dialog"]', '[role="menu"]', '[role="listbox"]',
    '.modal-fade-in', '.modal-fade-out', '.dropsync-loading-screen', '.fixed.inset-0:not([class~="wide:hidden"])',
    '.absolute.top-full.z-50', '.absolute.inset-0.z-10.flex.overflow-hidden',
    'body > [style*="position: fixed"][style*="z-index: 1200"]']) {
    assert.ok(blockers.includes(marker), marker);
  }
  const notices = ['.fixed.right-6[class~="z-[60]"] > *', '.fixed.bottom-4.right-4.z-40',
    '[role="tooltip"]', 'body > .animate-slide-up', '.absolute.bottom-20.z-50'];
  assert.deepEqual(notices.filter(marker => blockers.includes(marker)), []);
  const effect = zone.slice(zone.indexOf('const openedWithD'), zone.indexOf('// --- Clipboard paste'));
  assert.match(effect, /document\.querySelector\(.*\)/);
  assert.doesNotMatch(effect, /showChat|workspaceId|theme/);
  for (const state of ['user', 'busy', 'editModalOpen', 'showTextModal', 'showForeverLocked', 'importing', 'isDragging']) {
    assert.ok(effect.includes(state), state);
  }
});

test('Shift+Enter saves unless a displayed suggestion takes precedence', () => {
  assert.equal(contentKeyAction(chord, false), 'save');
  assert.equal(contentKeyAction(chord, true), 'pick');
  for (const visible of [false, true]) {
    assert.equal(contentKeyAction({ key: 'Enter' }, visible), 'editor');
    for (const flag of ['defaultPrevented', 'isComposing']) {
      assert.equal(contentKeyAction({ ...chord, [flag]: true }, visible), 'ignore');
    }
  }
});

// Exercise the actual content callback with a minimal editor and submit button.
const handler = modal.match(/onKeyDown=\{([\s\S]*?)\}\s+onBlur=\{mention\.handleBlur\}/)?.[1];
function editor(overrides = {}) {
  const calls = [];
  const button = { disabled: false, click: () => calls.push('save') };
  const mention = {
    showMention: false, filteredMentionDrops: ['first', 'second'], mentionIndex: 1,
    insertMention(drop) { calls.push(drop); mention.showMention = false; },
    handleKeyDown(e) { calls.push(e.key); },
  };
  const dispatch = runInNewContext('(' + handler + ')', {
    contentKeyAction, mention, saveButtonRef: { current: button }, closing: false,
    showDiscardConfirm: false, showCloseDiscardConfirm: false, showForeverLocked: false, ...overrides,
  });
  function press(event = chord) {
    let prevented = false;
    dispatch({ ...event, nativeEvent: event, preventDefault() { prevented = true; } });
    return prevented;
  }
  return { calls, press, button, mention };
}

test('real handler picks the highlight first, suppresses held Enter, then saves on the next press', () => {
  const { press, calls, mention } = editor();
  mention.showMention = true;
  assert.equal(press(), true);
  assert.deepEqual(calls, ['second']);
  assert.equal(press({ ...chord, repeat: true }), true);
  assert.deepEqual(calls, ['second']);
  assert.equal(press(), true);
  assert.deepEqual(calls, ['second', 'save']);
  assert.match(hook, /const insertMention[\s\S]*?setShowMention\(false\)/);
});

test('a # query without matches has no visible picker and saves', () => {
  const { press, calls, mention } = editor();
  mention.showMention = true;
  mention.filteredMentionDrops = [];
  assert.equal(press(), true);
  assert.deepEqual(calls, ['save']);
});

test('disabled Save, a save in progress or a nested prompt cannot trigger another submission', () => {
  const { press, calls, button } = editor();
  button.disabled = true;
  assert.equal(press(), true);
  assert.deepEqual(calls, []);
  button.disabled = false;
  press();
  button.disabled = true;
  press();
  assert.deepEqual(calls, ['save']);
  for (const flag of ['closing', 'showDiscardConfirm', 'showCloseDiscardConfirm', 'showForeverLocked']) {
    const nested = editor({ [flag]: true });
    nested.press();
    assert.deepEqual(nested.calls, []);
  }
});

test('ordinary Enter and picker navigation delegate unchanged, composition and cancellation pass through', () => {
  const { press, calls, mention } = editor();
  assert.equal(press({ key: 'Enter' }), false);
  mention.showMention = true;
  for (const key of ['ArrowDown', 'Enter', 'Escape']) press({ key });
  assert.equal(press({ ...chord, isComposing: true }), false);
  assert.equal(press({ ...chord, defaultPrevented: true }), false);
  assert.deepEqual(calls, ['Enter', 'ArrowDown', 'Enter', 'Escape']);
});

test('create and edit use the same real form submitter with its entire disabled rule', () => {
  assert.match(modal, /<form onSubmit=\{handleSubmit\}/);
  assert.match(modal, /ref=\{saveButtonRef\}\s+type="submit"\s+disabled=\{loading \|\| \(isEditMode && !hasChanges\) \|\| \(!isFileDrop && !content\.trim\(\) && !drawingFile\) \|\| \(reminderEnabled && reminderInvalidValue\)\}/);
  assert.match(modal, /await onEdit\(editDrop,[\s\S]*await onSubmit\(name\.trim\(\)/);
  assert.doesNotMatch(handler, /handleSubmit|onEdit|onSubmit/);
});

test('only the content box has a key handler and Name keeps native submission', () => {
  assert.equal(modal.match(/onKeyDown=/g)?.length, 1);
  assert.match(modal, /ref=\{mention\.editorRef\}\s+contentEditable[\s\S]*?onKeyDown=/);
  const name = modal.match(/<input\s+type="text"\s+value=\{name\}[\s\S]*?\/>/)?.[0];
  assert.ok(name);
  assert.doesNotMatch(name, /onKey/);
});

test('all eight other hook calls and the hook itself remain outside the shortcut code', () => {
  for (const [path, count] of [['ChatPanel', 3], ['editorial/EditorialChatPanel', 3],
    ['editorial/mobile/MobileCreateView', 1], ['TextModal', 1]]) {
    const host = source('components/' + path + '.tsx');
    assert.equal(host.match(/useMentionEditor\(/g)?.length, count);
    assert.doesNotMatch(host, /textDropShortcuts|contentKeyAction|saveButtonRef/);
  }
  assert.doesNotMatch(hook, /textDropShortcuts|contentKeyAction|saveButtonRef/);
  assert.equal(hook.match(/e\.key === 'Enter' && !e\.shiftKey/g)?.length, 2);
});

test('shortcut additions contain no hint, tooltip, visible JSX or label', () => {
  const guards = zone.slice(zone.indexOf('const TEXT_DROP_OVERLAYS'), zone.indexOf('interface EditorialDropZoneProps'));
  const listener = zone.slice(zone.indexOf('const openedWithD'), zone.indexOf('// --- Clipboard paste'));
  for (const block of [guards, listener, handler]) {
    assert.ok(block);
    assert.doesNotMatch(block, /title=|aria-label|Tooltip|<[a-z]|Shift\+Enter|Press D/);
  }
});
