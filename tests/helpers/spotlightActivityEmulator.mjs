// Standalone integration check. Use only the isolated emulator with the repository rules.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { initializeApp as adminApp, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getFirestore as adminDb, FieldValue } from 'firebase-admin/firestore';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  collection, connectFirestoreEmulator, doc, getFirestore, onSnapshot, query,
  serverTimestamp, setDoc, terminate, Timestamp, updateDoc, where,
} from 'firebase/firestore';
import { recordDropActivity } from '../../src/lib/dropActivity.ts';
import { recentFirst } from '../../src/lib/spotlightSearch.ts';

const projectId = 'demo-dropsync-spotlight';
assert.equal(process.env.GCLOUD_PROJECT, projectId);
assert.equal(process.env.FIRESTORE_EMULATOR_HOST, '127.0.0.1:18679');
assert.equal(process.env.GOOGLE_APPLICATION_CREDENTIALS, undefined);

test('existing workspace, real member writes, owner listener, unchanged rules and concurrent delivery',
  { timeout: 45000 }, async t => {
    const app = adminApp({ projectId });
    const db = adminDb(app);
    const client = uid => {
      const web = initializeApp({ projectId, apiKey: 'demo-only' }, uid);
      const store = getFirestore(web);
      connectFirestoreEmulator(store, '127.0.0.1', 18679, { mockUserToken: { sub: uid } });
      t.after(async () => { await terminate(store); await deleteApp(web); });
      return store;
    };
    const owner = client('owner');
    const member = client('member');
    t.after(() => deleteAdmin(app));
    const workspaceId = 'team5';
    const ws = db.doc('workspaces/' + workspaceId);
    const original = { ownerId: 'owner', members: ['owner', 'member'], inviteCode: 'demo', name: 'Team 5' };
    for (let i = 1; i <= 7; i++) {
      await db.doc('workspaces/team' + i).set({ ...original, name: 'Team ' + i, createdAt: FieldValue.serverTimestamp() });
    }
    const ownerRef = doc(owner, 'workspaces', workspaceId);
    const states = [];
    let ready, changed;
    const initial = new Promise(resolve => { ready = resolve; });
    const after = new Promise(resolve => { changed = resolve; });
    const unsub = onSnapshot(query(collection(owner, 'workspaces'), where('members', 'array-contains', 'owner')),
      snapshot => {
        const rows = snapshot.docs.map(row => ({
          name: row.get('name'), lastDropActivityAt: row.get('lastDropActivityAt')?.toMillis(),
        }));
        if (rows.length !== 7) return;
        const list = recentFirst(rows);
        states.push(list[0].name);
        if (list[0].lastDropActivityAt) changed();
        else ready();
      });
    t.after(unsub);
    await initial;
    assert.equal(states[0], 'Team 1');
    const dropId = 'first';
    const target = { workspaceId, dropId };
    const entry = doc(member, 'drops', dropId);
    const payload = { type: 'text', name: 'Synthetic', userId: 'member', workspaceId,
      expirationOption: '24h', expiresAt: Timestamp.fromMillis(Date.now() + 86400000),
      createdAt: serverTimestamp(), dropActivityAt: serverTimestamp() };
    await setDoc(entry, payload);
    const saved = await db.doc('drops/' + dropId).get();
    await recordDropActivity(db, 'outsider', target);
    assert.equal((await ws.get()).get('lastDropActivityAt'), undefined);
    await recordDropActivity(db, 'member', target);
    const first = await ws.get();
    assert.ok(first.get('lastDropActivityAt')?.isEqual(saved.get('dropActivityAt')));
    assert.equal(first.get('inviteCode'), original.inviteCode);
    assert.ok((await db.doc('drops/' + dropId).get()).updateTime.isEqual(saved.updateTime));
    await after;
    unsub();
    assert.equal(states.at(-1), 'Team 5');
    await updateDoc(entry, { youtubeVideoLabels: [] });
    await recordDropActivity(db, 'member', target);
    assert.ok((await ws.get()).updateTime.isEqual(first.updateTime));

    await assert.rejects(updateDoc(ownerRef, { lastDropActivityAt: serverTimestamp() }), { code: 'permission-denied' });
    await updateDoc(ownerRef, { name: 'Renamed' });
    await updateDoc(doc(owner, 'drops', dropId), { name: 'Edited', dropActivityAt: serverTimestamp() });
    await setDoc(doc(member, 'drops', 'second'), { ...payload, type: 'file' });
    const times = await Promise.all(['first', 'second'].map(async id =>
      (await db.doc('drops/' + id).get()).get('dropActivityAt')));
    await Promise.all(['second', 'first', 'second'].map(id =>
      recordDropActivity(db, 'member', { workspaceId, dropId: id })));
    const latest = await ws.get();
    assert.equal(latest.get('name'), 'Renamed');
    assert.ok(latest.get('lastDropActivityAt').isEqual(times[1]));
    assert.ok(times[1] > first.get('lastDropActivityAt'));
    await ws.delete();
    await recordDropActivity(db, 'member', target);
    assert.equal((await ws.get()).exists, false);
    await ws.set(original);
    await recordDropActivity(db, 'member', target);
    assert.equal((await ws.get()).get('lastDropActivityAt'), undefined);
  });
