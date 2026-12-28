'use client';

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Image from 'next/image';
import type { Drop, Workspace } from '@/types';
import { usePendingDeletions } from '@/lib/pendingDeletions';
import { useNow } from '@/hooks/useNow';
import { useEditorialCardResources } from '@/hooks/useEditorialCardResources';
import { formatFileSize } from '@/lib/drops';
import {
  canReadTile, eligibleDrop, eligibleWorkspace, pickDrop, pickWorkspace, rank, recentFirst, searchHint,
  shortcut, stepSelection, toggleMode, type Mode,
} from '@/lib/spotlightSearch';

type Theme = 'light' | 'dark' | 'minimal';
type Result = { kind: 'drop'; drop: Drop } | { kind: 'workspace'; workspace: Workspace };

interface EditorialQuickJumpProps {
  theme: Theme;
  currentSpaceName: string;
  currentWorkspaceId: string | null;
  resourceScope: string;
  userId: string | null;
  workspaces: Workspace[];
  drops: Drop[];
  dropsLoading: boolean;
  blocked: boolean;
  onSwitchWorkspace: (id: string | null) => void;
  onOpenRootDrop: (drop: Drop) => void;
}

const paths = {
  search: 'M20.5 20.5 16 16 M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0Z',
  workspaces: 'M5.5 3.5h13a2.5 2.5 0 0 1 2.5 2.5v12a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 18V6a2.5 2.5 0 0 1 2.5-2.5ZM10 3.5v17M10 11.5h11',
  note: 'M6 3.5h12A2.5 2.5 0 0 1 20.5 6v8.5l-6 6H6A2.5 2.5 0 0 1 3.5 18V6A2.5 2.5 0 0 1 6 3.5Zm8.5 17v-4a2 2 0 0 1 2-2h4M8 8.5h8M8 12h4',
  link: 'm8.5 15.5 7-7M10 6.5 12 4.5a5.3 5.3 0 0 1 7.5 7.5l-2 2M14 17.5l-2 2A5.3 5.3 0 0 1 4.5 12l2-2',
  file: 'M13.5 2.5H7A2.5 2.5 0 0 0 4.5 5v14A2.5 2.5 0 0 0 7 21.5h10a2.5 2.5 0 0 0 2.5-2.5V8.5l-6-6Zm0 0V7A1.5 1.5 0 0 0 15 8.5h4.5M8.5 13h7M8.5 16.5H13',
  sheet: 'M5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11A2.5 2.5 0 0 1 5.5 4ZM3 9.5h18M3 14.75h18M9.5 9.5V20',
  folder: 'M3 9h18v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9Zm0 0V6a2 2 0 0 1 2-2h4l2.5 2.5H19a2 2 0 0 1 2 2V9',
  enter: 'M20 5v7a3 3 0 0 1-3 3H4m5-5-5 5 5 5',
  drawing: 'M17 3l4 4L8 20l-5 1 1-5L17 3z',
  image: 'M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M16 8h.1',
};

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg aria-hidden="true" viewBox="0 0 24 24"><path d={paths[name]} /></svg>;
}

function mediaSlot(drop: Drop) {
  if (!drop.encrypted) return null;
  if (drop.type === 'file' && drop.mimeType?.startsWith('image/')) return 'file';
  if (drop.type === 'text' && drop.imageR2Key) return 'image';
  return null;
}

type TileAccess = { scope: string; viewer: string | undefined };

function Thumbnail({ drop, slot, access }: {
  drop: Drop; slot: 'file' | 'image'; access: TileAccess;
}) {
  const tile = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [loaded, setLoaded] = useState<string>();
  useEffect(() => {
    const node = tile.current;
    const root = node?.closest('[role="listbox"]');
    if (!node || !root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => {
      setVisible(entry.isIntersecting && entry.intersectionRatio > 0);
    }, { root, threshold: [0, 0.001] });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const resources = useEditorialCardResources(visible && !!access.viewer, access.scope, drop, access.viewer);
  const src = resources[slot];
  const ready = !!src && loaded === src;
  return (
    <span ref={tile} className={ready ? 'tile image' : 'tile'}>
      {!ready && <Icon name={drop.isDrawing ? 'drawing' : 'image'} />}
      {src?.startsWith('data:image/') && (
        <Image alt="" src={src} width={35} height={35} unoptimized loading="eager" draggable={false}
          style={{ display: ready ? 'block' : 'none' }} onLoad={() => setLoaded(src)} onError={() => setLoaded(undefined)} />
      )}
    </span>
  );
}

function dropDetails(drop: Drop): { icon: keyof typeof paths; label: string } {
  if (drop.isDrawing) return { icon: 'drawing', label: 'Drawing' };
  if (drop.type === 'text') {
    const link = drop.category?.toLowerCase() === 'link' || drop.categories?.some(c => c.toLowerCase() === 'link');
    return link ? { icon: 'link', label: 'Link' } : { icon: 'note', label: 'Text' };
  }
  if (drop.mimeType?.startsWith('image/')) return { icon: 'image', label: 'Image' };
  if (/\.(xlsx?|csv|ods)$/i.test(drop.name)) return { icon: 'sheet', label: 'Spreadsheet' };
  if (/\.(zip|rar|7z|tar|gz)$/i.test(drop.name)) return { icon: 'folder', label: 'Archive' };
  return { icon: 'file', label: /\.pdf$/i.test(drop.name) ? 'PDF' : 'File' };
}

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
function resultName(result: Result) {
  return result.kind === 'workspace' ? result.workspace.name : result.drop.name;
}

function ResultContent({ result, active, currentSpaceId, access }: {
  result: Result; active: boolean; currentSpaceId: string | null; access: TileAccess;
}) {
  const drop = result.kind === 'drop' ? result.drop : null;
  const slot = drop && mediaSlot(drop);
  const { icon, label } = drop ? dropDetails(drop) : { icon: 'workspaces' as const, label: 'Workspace' };
  const bytes = drop?.type === 'file' ? drop.fileSize : drop?.imageSize;
  const current = result.kind === 'workspace' && result.workspace.id === currentSpaceId;
  const date = result.kind === 'workspace' ? result.workspace.createdAt : result.drop.createdAt;
  const stamp = Number.isFinite(date.getTime()) ? shortDate.format(date) : '';
  return (
    <>
      {drop && slot
        ? <Thumbnail drop={drop} slot={slot} access={access} />
        : <span className="tile"><Icon name={icon} /></span>}
      <span className="copy">
        <b>{resultName(result)}</b>
        <small>{current ? 'Current workspace' : label}{bytes != null && ' \u00b7 ' + formatFileSize(bytes)}</small>
      </span>
      <span className="trailing" aria-hidden="true">{active ? <Icon name="enter" /> : stamp}</span>
    </>
  );
}

type Session = {
  mode: Mode;
  scope: string;
  spaceId: string | null;
  userId: string | null;
  closing: boolean;
};

// Only the shortcut listener survives between searches.
export function EditorialQuickJump(props: EditorialQuickJumpProps) {
  const { blocked, currentWorkspaceId, resourceScope, userId } = props;
  const [session, setSession] = useState<Session | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  function requestClose() {
    setSession(current => current && !current.closing ? { ...current, closing: true } : current);
  }

  const handleShortcut = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const editable = !!target?.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]');
    const requested = shortcut(event, blocked, editable, event.target === inputRef.current);
    if (!requested) return;
    event.preventDefault();
    if (session?.closing) return;
    const mode = toggleMode(session?.mode ?? null, requested);
    if (!mode) requestClose();
    else if (session) setSession({ ...session, mode });
    else setSession({ mode, scope: resourceScope, spaceId: currentWorkspaceId, userId, closing: false });
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => handleShortcut(event);
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if (!session) return null;
  // Latch even a transient block until the exit finishes.
  const invalid = blocked || session.spaceId !== currentWorkspaceId || session.userId !== userId;
  if (invalid && !session.closing) setSession({ ...session, closing: true });
  return createPortal(
    <Spotlight {...props} session={session} inputRef={inputRef}
      setMode={mode => setSession({ ...session, mode })}
      requestClose={requestClose} unmount={() => setSession(null)} />,
    document.body,
  );
}

function Spotlight({
  theme, currentSpaceName, currentWorkspaceId, resourceScope, userId, blocked,
  workspaces, drops, dropsLoading, onSwitchWorkspace, onOpenRootDrop,
  session, setMode, inputRef, requestClose, unmount,
}: EditorialQuickJumpProps & {
  session: Session;
  setMode: (value: Mode) => void;
  inputRef: React.RefObject<HTMLInputElement | null>;
  requestClose: () => void;
  unmount: () => void;
}) {
  const { mode, closing, scope, spaceId } = session;
  const { pending, tombstone } = usePendingDeletions();
  const now = useNow().getTime();
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(0);
  const [lastMode, setLastMode] = useState(mode);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  const choice = useRef<Result | null>(null);

  if (lastMode !== mode) {
    setLastMode(mode);
    setSelected(0);
  }

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useLayoutEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, [mode, inputRef]);

  const filter = useMemo(() => ({ spaceId, loading: dropsLoading, pending, tombstone }),
    [spaceId, dropsLoading, pending, tombstone]);
  const eligible = useMemo(() => drops.filter(drop => eligibleDrop(drop, filter, now)), [drops, filter, now]);
  const spaces = useMemo(() => workspaces.filter(ws => eligibleWorkspace(ws, userId)), [workspaces, userId]);
  const recent = useMemo(() => recentFirst(spaces), [spaces]);
  const normalized = query.trim().toLowerCase();
  const { results, matches } = useMemo(() => {
    if (mode === 'drops') {
      const ranked = rank(eligible, normalized);
      return { results: ranked.results.map((drop): Result => ({ kind: 'drop', drop })), matches: ranked.matches };
    }
    const ranked = rank(recent, normalized);
    return { results: ranked.results.map((workspace): Result => ({ kind: 'workspace', workspace })), matches: ranked.matches };
  }, [normalized, mode, eligible, recent]);

  const firstWorkspace = results[0]?.kind === 'workspace' ? results[0].workspace.id : null;
  const [leader, setLeader] = useState(firstWorkspace);
  if (leader !== firstWorkspace) {
    setLeader(firstWorkspace);
    setSelected(0);
  }
  const activeIndex = Math.min(selected, Math.max(0, results.length - 1));
  useLayoutEffect(() => {
    listRef.current?.scrollTo(0, 0);
  }, [mode, query, firstWorkspace]);
  useLayoutEffect(() => {
    listRef.current?.children[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, mode, query]);

  function resolve(chosen: Result): Result | null {
    if (blocked || currentWorkspaceId !== spaceId || userId !== session.userId) return null;
    if (chosen.kind === 'workspace') {
      const workspace = pickWorkspace(workspaces, chosen.workspace.id, userId);
      return workspace && { kind: 'workspace', workspace };
    }
    const drop = pickDrop(drops, chosen.drop.id, filter, Date.now());
    return drop && { kind: 'drop', drop };
  }

  function pick(index: number) {
    const chosen = results[index];
    if (closing || !chosen || !resolve(chosen)) return;
    choice.current = chosen;
    requestClose();
  }

  // Revalidate against the latest props after the fade, before navigating.
  const finish = useEffectEvent(() => {
    const picked = choice.current && resolve(choice.current);
    choice.current = null;
    unmount();
    if (picked?.kind === 'workspace') onSwitchWorkspace(picked.workspace.id);
    else if (picked) onOpenRootDrop(picked.drop);
  });

  useLayoutEffect(() => {
    if (!closing) return;
    const dialog = dialogRef.current!;
    const motion = window.matchMedia('(prefers-reduced-motion: no-preference)');
    if (!motion.matches) {
      finish();
      return;
    }
    // A quick dismissal can interrupt the entrance. Start at the painted opacity.
    const opacity = getComputedStyle(dialog).opacity;
    if (opacity !== '1') {
      dialog.style.setProperty('--exit-opacity', opacity);
      dialog.dataset.interrupted = 'true';
    }
    dialog.dataset.closing = 'true';
    let finished = false;
    const done = () => {
      if (finished) return;
      finished = true;
      finish();
    };
    const onEnd = (event: AnimationEvent) => {
      if (event.target !== dialog || event.pseudoElement) return;
      if (event.animationName === 'modal-fade-out' || event.animationName === 'ds-spotlight-interrupted') done();
    };
    dialog.addEventListener('animationend', onEnd);
    motion.addEventListener('change', done);
    const fallback = window.setTimeout(done, 300); // lost animationend (e.g. a hidden tab)
    return () => {
      dialog.removeEventListener('animationend', onEnd);
      motion.removeEventListener('change', done);
      window.clearTimeout(fallback);
    };
  }, [closing]);

  const label = mode === 'drops' ? 'Search drops' : 'Search workspaces';
  const loading = mode === 'drops' && dropsLoading;
  const hint = searchHint(mode, normalized, matches, currentSpaceName, dropsLoading);
  const onInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (closing || event.nativeEvent.isComposing || !results.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setSelected(stepSelection(activeIndex, event.key === 'ArrowDown' ? 1 : -1, results.length));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      pick(activeIndex);
    }
  };

  function switchMode(next: Mode) {
    if (closing) return;
    setSelected(0);
    setMode(next);
    inputRef.current?.focus({ preventScroll: true });
  }

  const viewer = !blocked && userId && userId === session.userId ? userId : undefined;
  return (
    <dialog ref={dialogRef} className="ds-spotlight" data-theme={theme} aria-label="Spotlight search"
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onCancel={event => {
        event.preventDefault();
        if (!composing.current) requestClose();
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (event.nativeEvent.isComposing || composing.current) return;
          event.preventDefault();
          requestClose();
        } else if (event.key === 'Tab') {
          const first = inputRef.current;
          const last = event.currentTarget.querySelector<HTMLButtonElement>('.mode:last-of-type');
          if (event.shiftKey && event.target === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && event.target === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}
      onClick={event => {
        if (event.target !== event.currentTarget) return;
        const r = event.currentTarget.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) requestClose();
      }}
    >
      <style>{spotlightStyles}</style>
      <div className="field">
        <Icon name="search" />
        <input ref={inputRef} value={query} readOnly={closing}
          onChange={event => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={onInputKeyDown} placeholder={label + '...'} aria-label={label} role="combobox"
          aria-autocomplete="list" aria-expanded="true" aria-controls="editorial-quick-jump-results"
          aria-activedescendant={results.length ? 'quick-result-' + activeIndex : undefined}
          autoComplete="off" spellCheck={false} />
        <button type="button" className="escape" aria-label="Close Spotlight" onMouseDown={event => event.preventDefault()} onClick={() => { if (!composing.current) requestClose(); }}>Esc</button>
      </div>
      <div className="modes" role="group" aria-label="Search in">
        <button type="button" className="mode" aria-pressed={mode === 'drops'} title="Ctrl + Space"
          onClick={() => { switchMode('drops'); }}>
          Drops<small>{dropsLoading ? '\u2026' : eligible.length}</small>
        </button>
        <button type="button" className="mode" aria-pressed={mode === 'workspaces'} title="Shift + Space"
          onClick={() => { switchMode('workspaces'); }}>
          Workspaces<small>{spaces.length}</small>
        </button>
        <span className="hint" role="status">{hint}</span>
      </div>
      <div ref={listRef} data-lenis-prevent className="options" id="editorial-quick-jump-results" role="listbox" aria-label={label}>
        {results.length ? results.map((result, index) => (
          <div key={result.kind === 'workspace' ? 'workspace-' + result.workspace.id : 'drop-' + result.drop.id}
            className="result" role="option" aria-selected={index === activeIndex} id={'quick-result-' + index}
            onPointerMove={event => {
              if (!closing && event.pointerType === 'mouse' && activeIndex !== index) {
                setSelected(index);
              }
            }}
            onMouseDown={event => event.preventDefault()} onClick={() => pick(index)}>
            <ResultContent result={result} active={index === activeIndex} currentSpaceId={spaceId}
              access={{ scope, viewer: result.kind === 'drop' &&
                canReadTile(scope, resourceScope, currentWorkspaceId, result.drop.workspaceId) ? viewer : undefined }} />
          </div>
        )) : (
          <div className="empty" role="presentation">
            <Icon name="search" />
            <strong>{loading ? 'Loading drops...' : normalized ? 'No ' + mode + ' match' : 'No ' + mode + ' yet'}</strong>
            {normalized && !loading && 'Try a different name.'}
          </div>
        )}
      </div>
    </dialog>
  );
}

const spotlightStyles = `
@keyframes ds-spotlight-in { from { opacity: 0; } to { opacity: 1; } }
@keyframes ds-spotlight-interrupted { from { opacity: var(--exit-opacity); } to { opacity: 0; } }
dialog.ds-spotlight {
  --ink: #fafafa;
  --sub: #a4a4a5;
  --panel: rgba(22,22,23,.93);
  --line: #ffffff18;
  --outline: #ffffff24;
  --selection: #ffffff18;
  --mask: rgba(0,0,0,.55);
  --shadow: 0 20px 65px #0006, 0 4px 14px #0002;
  --active: #faf7f2;
  --active-text: #0d0d0d;
  --count: rgb(13 13 13 / 55%);
  --inactive: rgb(250 247 242 / 60%);
  --muted: #888;
  --hover: rgb(250 247 242 / 10%);

  &[data-theme=light], &[data-theme=minimal] {
    --ink: #1a1a1a;
    --sub: #626262;
    --panel: rgba(255,255,252,.94);
    --line: #00000016;
    --outline: #00000020;
    --selection: #17171310;
    --mask: rgba(0,0,0,.35);
    --shadow: 0 18px 65px #16161026, 0 4px 14px #1616100c;
    --active: #1a1a1a;
    --active-text: #faf7f2;
    --count: rgb(250 247 242 / 70%);
    --inactive: #666;
    --muted: #666;
    --hover: rgb(26 26 26 / 10%);
  }
  &[data-theme=minimal] {
    --sub: #494d42;
    --panel: rgba(213,217,202,.94);
    --selection: #1c260f17;
    --inactive: #4a4a4a;
    --muted: #4a4a4a;
  }

  position: fixed;
  inset: 0;
  margin: auto;
  width: min(616px, calc(100vw - 32px));
  max-width: none;
  max-height: calc(100dvh - 32px);
  padding: 0;
  overflow: hidden;
  color: var(--ink);
  background: var(--panel);
  border: 1px solid var(--outline);
  border-radius: 8px;
  box-shadow: var(--shadow);
  font: 14px var(--font-inter);
  &, & * { -webkit-app-region: no-drag; }
  &[open] { display: flex; flex-direction: column; }
  &::backdrop { background: var(--mask); backdrop-filter: blur(4px); }
  @media (prefers-reduced-motion: no-preference) {
    &[open], &::backdrop { animation: ds-spotlight-in 220ms ease-out; }
    &[open][data-closing], &[data-closing]::backdrop {
      animation: modal-fade-out 200ms ease-in forwards;
    }
    &[open][data-interrupted], &[data-interrupted]::backdrop {
      animation-name: ds-spotlight-interrupted;
    }
  }
  button, input { font: inherit; color: inherit; background: none; border: 0; padding: 0; }
  button { cursor: pointer; }
  button:focus-visible { outline: 2px solid var(--ink); outline-offset: 1px; }
  svg {
    display: block; flex: none; width: 18px; height: 18px;
    stroke: currentColor; stroke-width: 1.65; fill: none; stroke-linecap: round; stroke-linejoin: round;
  }
  .field, .result, .modes, .mode, .tile {
    display: flex; align-items: center; gap: 10px;
  }
  .field { flex: none; padding: 0 21px; height: 50px; border-bottom: 1px solid var(--line); }
  .field svg { height: 16px; width: 16px; color: var(--sub); }
  input { outline: none; min-width: 0; flex: 1; font: 400 15px var(--font-raleway); height: 100%; }
  input::placeholder { color: var(--sub); opacity: 1; }
  .escape {
    display: inline-flex; align-items: center; justify-content: center;
    border: 1px solid var(--outline); border-radius: 6px; min-width: 21px;
    height: 24px; padding: 0 7px; color: var(--sub); font: 400 11px var(--font-inter);
  }
  .escape:hover { color: var(--ink); background: var(--line); }
  .modes { flex: none; gap: 12px; padding: 16px 17px; }
  .mode, .hint, .result small, .trailing { font-family: var(--font-raleway); }
  .mode {
    font-size: 12px; gap: 6px; line-height: 16px; padding: 6px 12px; font-weight: 400;
    border-radius: 6px; color: var(--inactive); transition: background-color 150ms, color 150ms;
  }
  .mode small { font-size: 10px; color: var(--muted); }
  .mode[aria-pressed=false]:hover { background: var(--hover); }
  .mode[aria-pressed=true] { background: var(--active); color: var(--active-text); }
  .mode[aria-pressed=true] small { color: var(--count); }
  .hint {
    margin-left: auto; padding-right: 7px; color: var(--sub); font-size: 11.5px;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .options {
    flex: 1 1 auto; min-height: 0; overflow: auto; scrollbar-width: thin;
    scrollbar-color: var(--outline) transparent; margin: 0 9px 14px;
    padding: 0 1px; overscroll-behavior: contain; height: 285px;
  }
  .result {
    height: 57px; gap: 13px; border-radius: 6px; padding: 0 14px 0 11px;
    cursor: pointer; user-select: none; color: var(--ink);
  }
  .result[aria-selected=true] { background: var(--selection); }
  .tile {
    border-radius: 6px; color: color-mix(in srgb,var(--ink) 76%,var(--sub)); background: var(--line);
    width: 35px; height: 35px; flex: none; justify-content: center; overflow: hidden;
  }
  .tile.image { background: transparent; }
  .tile svg { width: 19px; height: 19px; stroke-width: 1.7; }
  .tile img { width: 100%; height: 100%; object-fit: cover; display: block; }
  .copy { min-width: 0; display: grid; gap: 4px; }
  .copy b, .copy small { white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
  .copy b { font-size: 14px; line-height: 18px; font-weight: 500; }
  .copy small { font-size: 12px; line-height: 15px; color: var(--sub); }
  .trailing { margin-left: auto; font-size: 11.5px; white-space: nowrap; color: var(--sub); }
  .trailing svg { width: 17px; }
  .empty {
    height: 100%; display: grid; align-content: center; justify-items: center;
    gap: 8px; text-align: center; color: var(--sub); font-size: 13px;
  }
  .empty svg { width: 24px; height: 24px; margin-bottom: 6px; }
  .empty strong { font-weight: 500; color: var(--ink); font-size: 15px; }
  @media (prefers-reduced-motion: reduce) {
    .mode { transition: none; }
  }
}
`;
