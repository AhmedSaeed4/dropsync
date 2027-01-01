export type Mode = 'drops' | 'workspaces';

type Stroke = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'metaKey' | 'shiftKey' |
  'defaultPrevented' | 'isComposing' | 'repeat'>;

export function shortcut(event: Stroke, blocked: boolean, editable: boolean, ownInput: boolean): Mode | null {
  if (blocked || event.defaultPrevented || event.isComposing || event.repeat ||
      event.metaKey || event.altKey || (editable && !ownInput)) return null;
  if (event.code === 'Space' && event.shiftKey) return 'workspaces';
  if (!event.ctrlKey || event.shiftKey) return null;
  if (event.code === 'Space') return 'drops';
  if (event.code === 'KeyW') return 'workspaces';
  return null;
}

export function toggleMode(current: Mode | null, requested: Mode) {
  return current === requested ? null : requested;
}

type WorkspaceRow = { id: string; deleting?: boolean; members: string[] };
type DropRow = { id: string; workspaceId: string | null; type: string; expiresAt: Date | null };
type DropFilter = {
  spaceId: string | null;
  loading: boolean;
  pending: ReadonlyMap<string, unknown>;
  tombstone: ReadonlySet<string>;
};

export function eligibleWorkspace(workspace: WorkspaceRow, userId: string | null) {
  return !workspace.deleting && !!userId && workspace.members?.includes(userId);
}

export function eligibleDrop(drop: DropRow, filter: DropFilter, now: number) {
  return !filter.loading && drop.workspaceId === filter.spaceId && drop.type !== 'call' &&
    !filter.pending.has(drop.id) && !filter.tombstone.has(drop.id) &&
    (!drop.expiresAt || drop.expiresAt.getTime() > now);
}

export function pickWorkspace<T extends WorkspaceRow>(rows: T[], id: string, userId: string | null) {
  const row = rows.find(item => item.id === id);
  return row && eligibleWorkspace(row, userId) ? row : null;
}

export function pickDrop<T extends DropRow>(rows: T[], id: string, filter: DropFilter, now: number) {
  const row = rows.find(item => item.id === id);
  return row && eligibleDrop(row, filter, now) ? row : null;
}

const ROW_CAP = 100;

export function rank<T extends { name: string }>(rows: T[], query: string) {
  const needle = query.trim().toLowerCase();
  const starts: T[] = [];
  const contains: T[] = [];
  let matches = 0;
  for (const row of rows) {
    const index = needle ? row.name.toLowerCase().indexOf(needle) : 0;
    if (index < 0) continue;
    matches++;
    const tier = index === 0 ? starts : contains;
    if (tier.length < ROW_CAP) tier.push(row);
  }
  return { results: starts.concat(contains).slice(0, ROW_CAP), matches };
}

export function searchHint(mode: Mode, query: string, matches: number, spaceName: string, dropsLoading: boolean) {
  if (mode === 'drops' && dropsLoading) return 'Loading...';
  if (!query.trim()) return mode === 'drops' ? spaceName : 'All workspaces';
  if (matches > ROW_CAP) return 'First ' + ROW_CAP + ' of ' + matches;
  return matches + (matches === 1 ? ' result' : ' results');
}

export function stepSelection(index: number, delta: number, length: number) {
  return length ? (index + delta + length) % length : 0;
}

export function canReadTile(scope: string, liveScope: string, spaceId: string | null, dropSpace: string | null) {
  return scope === liveScope && scope === (spaceId ?? 'personal') && dropSpace === spaceId;
}

// The existing workspace listener supplies the latest known order before Spotlight
// opens. Older workspaces participate without any migration or history scan.
export function recentFirst<T extends { name: string; lastDropActivityAt?: number }>(spaces: T[]) {
  return [...spaces].sort((a, b) =>
    (b.lastDropActivityAt ?? 0) - (a.lastDropActivityAt ?? 0) || a.name.localeCompare(b.name));
}

const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

type StampResult =
  | { kind: 'workspace'; workspace: { lastDropActivityAt?: number } }
  | { kind: 'drop'; drop: { createdAt: Date } };

export function resultStamp(result: StampResult) {
  if (result.kind === 'drop') {
    const date = result.drop.createdAt;
    return Number.isFinite(date.getTime()) ? shortDate.format(date) : '';
  }

  const time = result.workspace.lastDropActivityAt;
  const date = typeof time === 'number' && time > 0 ? new Date(time) : null;
  return date && Number.isFinite(date.getTime()) ? shortDate.format(date) : 'No activity yet';
}

export function arrowMode(event: Omit<Stroke, 'code'> & { key: string }, query: string): Mode | null {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.ctrlKey || event.altKey || event.metaKey) return null;
  // Keep unmodified arrows available for caret movement while editing a query.
  if (query.length && !event.shiftKey) return null;
  if (event.key === 'ArrowLeft') return 'drops';
  if (event.key === 'ArrowRight') return 'workspaces';
  return null;
}
