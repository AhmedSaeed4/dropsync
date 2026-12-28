import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';

type Target = { workspaceId: string; dropId: string };

function validId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{1,256}$/.test(value) && !/^__.*__$/.test(value);
}

// Accept references only. Neither the actor nor an activity time comes from the body.
export function activityTarget(value: unknown): Target | null {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 2) return null;
  const { workspaceId, dropId } = value as Partial<Target>;
  return validId(workspaceId) && validId(dropId) ? { workspaceId, dropId } : null;
}

async function released(db: Firestore, tx: Transaction, owner: unknown, job: unknown) {
  if (job === undefined) return true;
  if (!validId(owner) || !validId(job)) return false;
  const fence = (await tx.get(db.collection('importFences').doc(owner + '_' + job))).data();
  return fence?.userId === owner && fence.jobId === job && fence.state === 'closed-success';
}

// Firestore timestamps compare down to nanoseconds. Delayed notifications, retries and
// simultaneous saves must never move the workspace backwards or revive a deleted one.
export async function recordDropActivity(db: Firestore, uid: string, target: Target) {
  const workspace = db.collection('workspaces').doc(target.workspaceId);
  const drop = db.collection('drops').doc(target.dropId);
  await db.runTransaction(async tx => {
    const [space] = await tx.getAll(workspace, {
      fieldMask: ['members', 'ownerId', 'deleting', 'importJobId', 'lastDropActivityAt'],
    });
    const ws = space.data();
    if (!ws || !space.createTime || ws.deleting || !Array.isArray(ws.members) || !ws.members.includes(uid)) return;

    const [snapshot] = await tx.getAll(drop, {
      fieldMask: ['workspaceId', 'type', 'userId', 'locked', 'expiresAt', 'importJobId', 'dropActivityAt'],
    });
    const data = snapshot.data();
    if (!data || data.workspaceId !== workspace.id || (data.type !== 'text' && data.type !== 'file')) return;
    if (data.locked && uid !== data.userId && uid !== ws.ownerId) return;
    if (data.expiresAt != null && (!(data.expiresAt instanceof Timestamp) || data.expiresAt <= snapshot.readTime)) return;

    // The same save sets a server timestamp. Background label/cleanup writes may
    // advance updateTime later, so use it strictly as an upper bound on this marker.
    const at = data.dropActivityAt;
    if (!(at instanceof Timestamp) || !snapshot.updateTime || at > snapshot.updateTime || at < space.createTime) return;
    if (ws.lastDropActivityAt instanceof Timestamp && at <= ws.lastDropActivityAt) return;
    if (!await released(db, tx, ws.ownerId, ws.importJobId)) return;
    if (!await released(db, tx, data.userId, data.importJobId)) return;
    tx.update(workspace, { lastDropActivityAt: at });
  });
}
