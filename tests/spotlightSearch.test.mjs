import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  arrowMode, canReadTile, eligibleDrop, eligibleWorkspace, pickDrop, pickWorkspace, recentFirst,
  rank, resultStamp, searchHint, shortcut, stepSelection, toggleMode,
} from '../src/lib/spotlightSearch.ts';

const panel = readFileSync('src/components/editorial/EditorialQuickJump.tsx', 'utf8');
const layout = readFileSync('src/components/editorial/EditorialLayout.tsx', 'utf8');
const ctrlSpace = { code: 'Space', ctrlKey: true };
const ctrlW = { ...ctrlSpace, code: 'KeyW' };
const chords = [
  [ctrlSpace, 'drops'],
  [ctrlW, 'workspaces'],
  [{ ...ctrlSpace, shiftKey: true }, 'workspaces'],
  [{ code: 'Space', shiftKey: true }, 'workspaces'],
];

test('four opening chords, same-mode toggle and cross-mode switch', () => {
  for (const [stroke, mode] of chords) {
    assert.equal(shortcut(stroke, false, false, false), mode);
    assert.equal(toggleMode(null, mode), mode);
    assert.equal(toggleMode(mode, mode), null);
    assert.equal(toggleMode(mode === 'drops' ? 'workspaces' : 'drops', mode), mode);
  }
});

test('repeat, composition, Ctrl+Alt+Space, Ctrl+Shift+W, Meta/Alt+Shift+Space and cancelled', () => {
  for (const stroke of [
    { ...ctrlSpace, repeat: true }, { ...ctrlSpace, isComposing: true },
    { ...ctrlSpace, altKey: true }, { ...ctrlW, shiftKey: true },
    { code: 'Space', shiftKey: true, metaKey: true },
    { code: 'Space', shiftKey: true, altKey: true }, { ...ctrlSpace, defaultPrevented: true },
    { code: 'Space' }, { code: 'KeyW' },
  ]) assert.equal(shortcut(stroke, false, false, false), null);
});

test('blocked beats own input and other editable targets are exempt', () => {
  for (const [stroke, mode] of chords) {
    assert.equal(shortcut(stroke, true, true, true), null);
    assert.equal(shortcut(stroke, true, false, false), null);
    assert.equal(shortcut(stroke, false, true, false), null);
    assert.equal(shortcut(stroke, false, true, true), mode);
  }
  assert.ok(panel.includes('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
  assert.ok(layout.includes('(showChat && isMobile)'));
  assert.ok(readFileSync('src/app/page.tsx', 'utf8').includes("(layoutMode === 'editorial' && e.shiftKey)"));
});

test('stable prefix and contains tiers, with trimmed case-insensitive names', () => {
  const rows = ['Beta Ax', 'Axel', 'tax', 'AX', 'other'].map(name => ({ name }));
  assert.deepEqual(rank(rows, ' Ax '), { matches: 4, results: [rows[1], rows[3], rows[0], rows[2]] });
});

test('late prefixes displace contains rows, full match counts survive both tier caps', () => {
  const contains = Array.from({ length: 120 }, (_, i) => ({ name: 'my file ' + i }));
  const prefixes = Array.from({ length: 101 }, (_, i) => ({ name: 'file ' + i }));
  const { results, matches } = rank([...contains, ...prefixes], 'file');
  assert.deepEqual(results, prefixes.slice(0, 100));
  assert.equal(matches, 221);
  assert.equal(searchHint('drops', 'file', matches, 'Personal', false), 'First 100 of 221');
  assert.deepEqual(rank([...contains, prefixes[0]], 'file').results, [prefixes[0], ...contains.slice(0, 99)]);
});

test('empty or whitespace query lists the first 100 in source order', () => {
  const rows = Array.from({ length: 115 }, (_, i) => ({ name: String(i) }));
  for (const query of ['', '  ']) assert.deepEqual(rank(rows, query), { results: rows.slice(0, 100), matches: 115 });
  assert.deepEqual(rank([], ''), { results: [], matches: 0 });
});

test('loading, Personal, named space, workspaces and query hints', () => {
  assert.equal(searchHint('drops', '', 30, 'Personal', false), 'Personal');
  assert.equal(searchHint('drops', ' ', 0, 'Project', false), 'Project');
  assert.equal(searchHint('drops', 'a', 1, 'Project', true), 'Loading...');
  assert.equal(searchHint('workspaces', '', 4, 'Personal', true), 'All workspaces');
  for (const n of [0, 1, 2, 100]) {
    assert.equal(searchHint('workspaces', 'a', n, 'Project', true), n + (n === 1 ? ' result' : ' results'));
  }
});

const filter = { spaceId: null, loading: false, pending: new Map(), tombstone: new Set() };
const drop = { id: 'd', type: 'text', name: 'Note', workspaceId: null, expiresAt: null };
const named = { ...drop, id: 'w', workspaceId: 'space' };
const now = 1000;

test('Personal and named spaces are disjoint, both searchable and pickable', () => {
  for (const current of [drop, named]) {
    const scope = { ...filter, spaceId: current.workspaceId };
    const eligible = [drop, named].filter(item => eligibleDrop(item, scope, now));
    assert.deepEqual(rank(eligible, 'no').results, [current]);
    assert.equal(pickDrop([drop, named], current.id, scope, now), current);
  }
});

test('drop revalidation rejects removal, movement, calls, expiry, pending, tombstones and loading', () => {
  assert.equal(pickDrop([], drop.id, filter, now), null);
  for (const [edits, changes] of [
    [{ workspaceId: 'moved' }, {}], [{ type: 'call' }, {}],
    [{ expiresAt: new Date(now) }, {}], [{ expiresAt: new Date(now - 1) }, {}],
    [{}, { pending: new Map([[drop.id, {}]]) }], [{}, { tombstone: new Set([drop.id]) }],
    [{}, { loading: true }],
  ]) {
    const live = { ...drop, ...edits };
    const state = { ...filter, ...changes };
    assert.equal(eligibleDrop(live, state, now), false);
    assert.equal(pickDrop([live], drop.id, state, now), null);
  }
  const fresh = { ...drop, name: 'Edited', expiresAt: new Date(now + 1) };
  assert.equal(pickDrop([fresh], drop.id, filter, now), fresh);
  assert.equal(pickDrop([fresh], drop.id, filter, now + 200), null);
});

test('workspace membership and deletion apply at list and pick, including removal', () => {
  const ws = { id: 'w', members: ['me'] };
  assert.equal(pickWorkspace([ws], 'w', 'me'), ws);
  assert.equal(pickWorkspace([], 'w', 'me'), null);
  for (const [live, viewer] of [[ws, null], [ws, 'other'], [{ ...ws, deleting: true }, 'me']]) {
    assert.equal(eligibleWorkspace(live, viewer), false);
    assert.equal(pickWorkspace([live], 'w', viewer), null);
  }
});

test('arrows wrap at each end and respect empty or single-row lists', () => {
  assert.equal(stepSelection(0, -1, 4), 3);
  assert.equal(stepSelection(3, 1, 4), 0);
  assert.equal(stepSelection(0, 1, 1), 0);
  assert.equal(stepSelection(0, -1, 0), 0);
  assert.match(panel, /isComposing \|\| !results.length\) return/);
});

test('tiles require matching captured, live and drop scopes before enabling the shared hook', () => {
  assert.ok(canReadTile('personal', 'personal', null, null));
  assert.ok(canReadTile('a', 'a', 'a', 'a'));
  assert.ok(!canReadTile('a', 'b', 'b', 'b'));
  assert.ok(!canReadTile('a', 'a', 'b', 'a'));
  assert.ok(!canReadTile('a', 'a', 'a', 'b'));
  assert.ok(!canReadTile('personal', 'personal', 'unresolved', 'unresolved'));
  assert.ok(layout.includes("resourceScope={currentWorkspace?.id ?? 'personal'}"));
  assert.ok(panel.includes('canReadTile(scope, resourceScope, currentWorkspaceId, result.drop.workspaceId)'));
  assert.ok(panel.includes('useEditorialCardResources(visible && !!access.viewer, access.scope, drop, access.viewer)'));
  assert.ok(panel.includes('closest(\'[role="listbox"]\')'));
  assert.ok(panel.includes('observer.disconnect()'));
  assert.doesNotMatch(panel, /revokeScope|beginSession|editorialCardCache|fetch\(|decryptDrop|\.fileUrl|\.imageUrl/);
});

test('modal session, focus and listbox wiring stay local to Spotlight', () => {
  for (const text of [
    'if (!session) return null;', 'dialog.showModal()', 'return () => dialog.close()',
    'aria-label="Spotlight search"', 'role="combobox"', 'aria-activedescendant=',
    'role="listbox"', 'role="option"', 'role="status"', 'data-lenis-prevent',
    'aria-label="Close Spotlight"', "event.pointerType === 'mouse'",
    "scrollIntoView({ block: 'nearest' })", 'scrollTo(0, 0)', 'onMouseDown={event => event.preventDefault()}',
  ]) assert.ok(panel.includes(text), text);
});

test('close paths converge on paired animation, reduced motion bypass and final revalidation', () => {
  for (const text of [
    'if (!mode) requestClose()', 'if (invalid && !session.closing)', 'session.spaceId !== currentWorkspaceId',
    'if (!composing.current) requestClose()', 'event.clientY > r.bottom) requestClose()',
    'choice.current = chosen;', 'choice.current && resolve(choice.current)',
    'if (!motion.matches)', 'window.clearTimeout(fallback)', 'dialog.removeEventListener',
    '@media (prefers-reduced-motion: no-preference)', '&[open], &::backdrop',
    'ds-spotlight-in 220ms ease-out', '&[open][data-closing], &[data-closing]::backdrop',
    'modal-fade-out 200ms ease-in forwards', 'getComputedStyle(dialog).opacity',
  ]) assert.ok(panel.includes(text), text);
  assert.match(panel, /event.key === 'Escape'[\s\S]*?event.nativeEvent.isComposing[\s\S]*?requestClose\(\)/);
  assert.equal(panel.match(/setSession\(null\)/g)?.length, 1);
});

test('tab changes keep the query, closing disposes it, Tab wraps without a footer', () => {
  assert.equal(panel.match(/setQuery\(/g)?.length, 1);
  assert.ok(panel.includes('setQuery(event.target.value)'));
  assert.ok(panel.includes("const [query, setQuery] = useState('')"));
  assert.ok(panel.includes("querySelector<HTMLButtonElement>('.mode:last-of-type')"));
  assert.doesNotMatch(panel, /<footer|keyhelp|setTheme|Switch app theme|button\.theme/);
  assert.doesNotMatch(layout.slice(layout.indexOf('<EditorialQuickJump'), layout.indexOf('/>', layout.indexOf('<EditorialQuickJump'))), /setTheme/);
});

test('the fifth of seven workspaces is immediately first, and the next edit can overtake it', () => {
  const spaces = Array.from({ length: 7 }, (_, i) => ({ name: 'Team ' + (i + 1) }));
  spaces[4].lastDropActivityAt = 100;
  const first = rank(recentFirst(spaces), '').results;
  assert.equal(first[0].name, 'Team 5');
  spaces[6].lastDropActivityAt = 100.5;
  assert.deepEqual(rank(recentFirst(spaces), '').results.slice(0, 2), [spaces[6], spaces[4]]);
  assert.equal(spaces[0].name, 'Team 1');
});

test('legacy spaces and ties are alphabetical, independent of creation, and query prefixes still win', () => {
  const rows = [
    { name: 'Blue', createdAt: new Date(9000) }, { name: 'Amber' },
    { name: 'Deep Blue', lastDropActivityAt: 10 }, { name: 'Azure', lastDropActivityAt: 10 },
  ];
  assert.deepEqual(recentFirst(rows).map(row => row.name), ['Azure', 'Deep Blue', 'Amber', 'Blue']);
  assert.deepEqual(rank(recentFirst(rows), 'blue').results.map(row => row.name), ['Blue', 'Deep Blue']);
});

test('the snapshot is already ranked on open, Enter picks directly and a changed leader is selected', () => {
  assert.doesNotMatch(panel, /useSpotlightActivity|queuedEnter|pendingSwitch|Checking activity|onSnapshot|getDocs/);
  assert.match(panel, /recentFirst\(spaces\)/);
  assert.match(panel, /leader !== firstWorkspace[\s\S]*?setSelected\(0\)/);
  assert.match(panel, /event.key === 'Enter'\) \{\s*event.preventDefault\(\);\s*pick\(activeIndex\);/);
  const source = readFileSync('src/lib/workspaces.ts', 'utf8');
  assert.equal(source.match(/data\.lastDropActivityAt\.toMillis\(\)/g)?.length, 2);
  assert.match(source, /workspaces.sort\(\(a, b\) => a.name.localeCompare\(b.name\)\)/);
});

const expectedDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

test('workspace dates use the latest activity snapshot even when creation differs', () => {
  const workspace = { createdAt: new Date(2019, 0, 1), lastDropActivityAt: Date.UTC(2026, 11, 28, 12) };
  const updated = { ...workspace, lastDropActivityAt: Date.UTC(2027, 0, 3, 12) };
  for (const row of [workspace, updated]) {
    assert.equal(resultStamp({ kind: 'workspace', workspace: row }), expectedDate.format(row.lastDropActivityAt));
  }
});

test('a workspace without activity never falls back to its creation date', () => {
  const workspace = { createdAt: new Date(2020, 0, 1) };
  assert.equal(resultStamp({ kind: 'workspace', workspace }), 'No activity yet');
});

test('drop dates retain the original creation format and invalid-date behavior', () => {
  for (const createdAt of [new Date(0), new Date(2026, 11, 28), new Date(NaN)]) {
    const expected = Number.isFinite(createdAt.getTime()) ? expectedDate.format(createdAt) : '';
    assert.equal(resultStamp({ kind: 'drop', drop: { createdAt } }), expected);
  }
});

test('invalid workspace activity is never formatted as a date', () => {
  for (const lastDropActivityAt of [undefined, NaN, Infinity, -Infinity, 0, -1, Number.MAX_VALUE]) {
    assert.equal(resultStamp({ kind: 'workspace', workspace: { lastDropActivityAt } }), 'No activity yet');
  }
});

test('the shared trailing slot stays hidden from assistive tech and shows Enter on the active row', () => {
  const helpers = readFileSync('src/lib/spotlightSearch.ts', 'utf8');
  assert.equal((panel + helpers).match(/new Intl\.DateTimeFormat\(/g)?.length, 1);
  assert.ok(panel.includes('const stamp = resultStamp(result);'));
  assert.ok(panel.includes('<span className="trailing" aria-hidden="true">{active ? <Icon name="enter" /> : stamp}</span>'));
});

test('activity labels are excluded from search and prefix matches still precede newer substring matches', () => {
  const prefix = { name: 'Blue' };
  const contains = { name: 'Deep Blue', lastDropActivityAt: Date.UTC(2026, 11, 28) };
  const rows = recentFirst([prefix, contains]);
  assert.deepEqual(rank(rows, '').results, [contains, prefix]);
  assert.deepEqual(rank(rows, 'blue').results, [prefix, contains]);
  for (const workspace of rows) {
    const label = resultStamp({ kind: 'workspace', workspace });
    assert.equal(rank(rows, label).matches, 0);
  }
  assert.equal(rank(rows, 'no activity').matches, 0);
});

test('horizontal arrows point to the matching Spotlight modes with an empty query', () => {
  for (const shiftKey of [false, true]) {
    assert.equal(arrowMode({ key: 'ArrowLeft', shiftKey }, ''), 'drops');
    assert.equal(arrowMode({ key: 'ArrowRight', shiftKey }, ''), 'workspaces');
  }
});

test('plain arrows edit a nonempty query and Shift+arrows still switch modes', () => {
  for (const query of ['invoice', ' ']) {
    for (const [key, mode] of [['ArrowLeft', 'drops'], ['ArrowRight', 'workspaces']]) {
      assert.equal(arrowMode({ key }, query), null);
      assert.equal(arrowMode({ key, shiftKey: true }, query), mode);
    }
  }
});

test('horizontal navigation ignores composition, cancelled and modified shortcuts and other keys', () => {
  for (const key of ['ArrowLeft', 'ArrowRight']) {
    for (const flag of ['isComposing', 'defaultPrevented', 'repeat', 'ctrlKey', 'altKey', 'metaKey']) {
      assert.equal(arrowMode({ key, [flag]: true }, ''), null);
      assert.equal(arrowMode({ key, shiftKey: true, [flag]: true }, 'invoice'), null);
    }
  }
  for (const key of ['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape', ' ']) {
    assert.equal(arrowMode({ key }, ''), null);
  }
});

test('dialog handles arrows independently of match count and leaves the current mode selection alone', () => {
  const handler = panel.slice(panel.indexOf('onKeyDown={event =>'), panel.indexOf('onClick={event => {', panel.indexOf('<dialog')));
  assert.match(handler, /!closing && !composing\.current[\s\S]*?arrowMode\(event\.nativeEvent, query\)/);
  assert.match(handler, /if \(next\) \{\s*event\.preventDefault\(\);\s*event\.stopPropagation\(\);\s*if \(next !== mode\) switchMode\(next\);/);
  assert.doesNotMatch(handler, /results\.length|setQuery\(/);
  assert.match(panel, /function switchMode[\s\S]*?setSelected\(0\);\s*setMode\(next\);\s*inputRef\.current\?\.focus/);
});

test('Spotlight mode colors switch instantly while the dialog and backdrop keep their fades', () => {
  const modes = panel.slice(panel.indexOf('  .mode {'), panel.indexOf('  .hint {'));
  assert.match(modes, /\.mode\[aria-pressed=true\] \{ background: var\(--active\); color: var\(--active-text\);/);
  assert.doesNotMatch(modes, /\b(?:transition|animation)(?:-[\w-]+)?\s*:/);
  assert.ok(panel.includes('&[open], &::backdrop { animation: ds-spotlight-in 220ms ease-out; }'));
  assert.match(panel, /&\[open\]\[data-closing\], &\[data-closing\]::backdrop \{\s*animation: modal-fade-out 200ms ease-in forwards;/);
});
