import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { Timestamp } from 'firebase-admin/firestore';
import { activityTarget, recordDropActivity } from '../src/lib/dropActivity.ts';

const target = { workspaceId: 'team-5', dropId: 'drop_42' };
const time = n => new Timestamp(100, n * 1000);

test('activity accepts two IDs only, never a user, timestamp, path or reserved ID', () => {
  assert.deepEqual(activityTarget(target), target);
  for (const invalid of [null, [], {}, { ...target, uid: 'x' }, { ...target, at: 10 },
    { ...target, workspaceId: '../team' }, { ...target, dropId: '__reserved__' },
    { ...target, dropId: 'a'.repeat(257) }, { ...target, dropId: 42 }]) {
    assert.equal(activityTarget(invalid), null);
  }
});

async function attempt({ space = {}, drop = {}, uid = 'member', fence, created = 1 } = {}) {
  const writes = [];
  const reads = [];
  const db = {
    collection: name => ({ doc: id => ({ name, id }) }),
    runTransaction: run => run({
      getAll: async (ref, { fieldMask }) => {
        reads.push(ref.name);
        assert.ok(!fieldMask.includes('content') && !fieldMask.includes('inviteCode'));
        return [{
          data: () => ref.name === 'workspaces'
            ? space && { ownerId: 'owner', members: ['owner', 'member'], ...space }
            : drop && { userId: 'writer', workspaceId: target.workspaceId, type: 'text',
              dropActivityAt: time(5), ...drop },
          createTime: time(created), updateTime: time(6), readTime: time(7),
        }];
      },
      get: async ref => {
        assert.equal(ref.name, 'importFences');
        return { data: () => fence };
      },
      update: (ref, data) => writes.push({ ref, data }),
    }),
  };
  await recordDropActivity(db, uid, target);
  return { writes, reads };
}

test('one metadata field advances, using the save marker even after a later maintenance commit', async () => {
  for (const type of ['text', 'file']) {
    const result = await attempt({ drop: { type }, space: { lastDropActivityAt: time(4) } });
    assert.deepEqual(result.writes, [{
      ref: { name: 'workspaces', id: target.workspaceId }, data: { lastDropActivityAt: time(5) },
    }]);
  }
});

test('ineligible workspaces stop before reading a drop, including removed members', async () => {
  for (const space of [null, { members: [] }, { members: 'member' }, { deleting: true }]) {
    const result = await attempt({ space });
    assert.deepEqual(result, { writes: [], reads: ['workspaces'] });
  }
});

test('missing, personal, moved, expired, locked, call and unmarked drops cannot advance the order', async () => {
  for (const drop of [null, { workspaceId: null }, { workspaceId: 'elsewhere' },
    { type: 'call' }, { type: 'chat' }, { locked: true }, { expiresAt: time(7) },
    { expiresAt: 'bad' }, { dropActivityAt: undefined }, { dropActivityAt: time(8) },
    { dropActivityAt: { seconds: 100, nanoseconds: 5000 } }]) {
    assert.deepEqual((await attempt({ drop })).writes, []);
  }
  assert.equal((await attempt({ uid: 'owner', drop: { locked: true } })).writes.length, 1);
});

test('duplicates, out-of-order writes and requests from a former workspace incarnation are inert', async () => {
  for (const n of [5, 6]) {
    assert.deepEqual((await attempt({ space: { lastDropActivityAt: time(n) } })).writes, []);
  }
  assert.deepEqual((await attempt({ created: 6 })).writes, []);
});

test('archive records require a matching successful owner and import job on both paths', async () => {
  for (const [field, userId] of [['space', 'owner'], ['drop', 'writer']]) {
    const tagged = { [field]: { importJobId: 'j' } };
    const valid = { userId, jobId: 'j', state: 'closed-success' };
    for (const fence of [undefined, { ...valid, state: 'open' }, { ...valid, state: 'closed-cancelled' },
      { ...valid, jobId: 'other' }, { ...valid, userId: 'other' }]) {
      assert.deepEqual((await attempt({ ...tagged, fence })).writes, []);
    }
    assert.equal((await attempt({ ...tagged, fence: valid })).writes.length, 1);
  }
});

// Run actual web entry points with local doubles. Never import project credentials.
function loadModule(file, imports, globals = {}) {
  const exports = {};
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  runInNewContext(compiled.outputText, {
    exports, require: path => imports[path] ?? {}, Response, ...globals,
  });
  return exports;
}

test('route authenticates, rejects malformed input, gives opaque success and handles backend failure', async () => {
  const calls = [];
  const { POST } = loadModule('src/app/api/workspaces/drop-activity/route.ts', {
    '@/lib/firebase-admin': {
      getAdminAuth: () => ({ verifyIdToken: async token => {
        if (token !== 'ok') throw new Error('invalid');
        return { uid: 'member' };
      } }),
      getAdminDb: () => 'database',
    },
    '@/lib/dropActivity': { activityTarget, recordDropActivity: async (...args) => {
      calls.push(args);
      if (calls.length > 1) throw new Error('unavailable');
    } },
  });
  const post = (token, data) => POST(new Request('https://example.invalid/', {
    method: 'POST', headers: { authorization: token, 'content-type': 'application/json' },
    body: JSON.stringify(data),
  }));
  assert.equal((await post('', target)).status, 401);
  assert.equal((await post('Bearer bad', target)).status, 401);
  assert.equal((await post('Bearer ok', { ...target, at: 0 })).status, 400);
  assert.equal(calls.length, 0);
  const result = await post('Bearer ok', target);
  assert.equal(result.status, 204);
  assert.equal(await result.text(), '');
  assert.deepEqual(calls, [['database', 'member', target]]);
  assert.equal((await post('Bearer ok', target)).status, 503);
});

function writers({ workspaceId = 'team-5', saveError = false, routeError = false } = {}) {
  const writes = [];
  const sends = [];
  const storageCalls = [];
  const stamp = Symbol('serverTimestamp');
  const persist = async (ref, changes) => {
    if (saveError) throw new Error('denied');
    writes.push(changes);
    return { id: 'newId' };
  };
  const api = loadModule('src/lib/drops.ts', {
    'firebase/firestore': {
      doc: () => ({}), collection: () => ({}), serverTimestamp: () => stamp,
      deleteField: () => 'removed', Timestamp: { fromDate: date => date },
      updateDoc: persist, addDoc: persist,
    },
    './firebase': { auth: { currentUser: { getIdToken: async () => 'demo' } } },
    './archiveJournalVisibility': {
      assertDropWritableById: async () => workspaceId,
      assertWorkspaceWritableById: async () => {}, assertCategoryNamesWritable: async () => {},
    },
    './keys': { getWorkspaceKey: async () => 'demo' },
    './crypto': { encryptData: async () => ({ encrypted: 'demo', iv: 'demo' }) },
    './youtubeLabels': {
      sourceFromDrop: () => ({}), createYouTubeLabelGuard: () => ({}),
      labelDropBestEffort: async () => {}, normalizeYoutubeLabels: () => [], isPasswordCategories: () => false,
    },
  }, {
    XMLHttpRequest: class {
      upload = {};
      open() {}
      setRequestHeader() {}
      send() { this.status = 200; this.onload(); }
    },
    fetch: async (url, options) => {
      if (url === '/api/presign' || url === '/api/delete') {
        storageCalls.push(url);
        return { ok: true, json: async () => ({ presignedUrl: 'mock', key: 'test', fileUrl: 'mock' }) };
      }
      sends.push({ url, options, saved: writes.length });
      if (routeError) throw new Error('offline');
    },
  });
  return { api, writes, sends, stamp, storageCalls };
}

test('web create, edit, pin and unpin publish only IDs after each successful save', async () => {
  const { api, sends, writes, stamp } = writers();
  const drop = await api.createTextDrop('member', 'Example', 'Private text', '2h', 'team-5');
  assert.equal(drop?.id, 'newId');
  assert.ok(await api.updateDropMetadata(drop.id, { name: 'New title' }));
  assert.ok(await api.updateTextDrop(drop, { content: 'More private text' }, 'member'));
  assert.ok(await api.pinDrop(drop.id));
  assert.ok(await api.unpinDrop(drop.id));
  await setImmediate();
  assert.equal(sends.length, 5);
  for (const [i, { url, options, saved }] of sends.entries()) {
    assert.equal(saved, i + 1);
    assert.equal(url, '/api/workspaces/drop-activity');
    assert.equal(options.headers.Authorization, 'Bearer demo');
    assert.deepEqual(JSON.parse(options.body), { workspaceId: 'team-5', dropId: 'newId' });
    assert.equal(writes[i].dropActivityAt, stamp);
  }
});

test('personal, dismissal-only and rejected edits do not request activity, offline API cannot fail a save', async () => {
  const personal = writers({ workspaceId: null });
  assert.ok(await personal.api.pinDrop('p'));
  assert.ok(await personal.api.updateDropMetadata('p', { name: 'P' }));
  const dismiss = writers();
  assert.ok(await dismiss.api.updateDropMetadata('d', { reminderDismissedBy: 'member' }));
  await setImmediate();
  for (const { sends, writes } of [personal, dismiss]) {
    assert.equal(sends.length, 0);
    assert.ok(writes.every(write => !('dropActivityAt' in write)));
  }
  const rejected = writers({ saveError: true });
  assert.equal(await rejected.api.pinDrop('d'), false);
  await setImmediate();
  assert.equal(rejected.sends.length, 0);
  const offline = writers({ routeError: true });
  assert.ok(await offline.api.pinDrop('d'));
  await setImmediate();
  assert.equal(offline.sends.length, 1);
});

test('move and copy publish only the destination and use the new ID for copies', async () => {
  const { api, sends } = writers();
  const drop = { type: 'text', id: 'source', userId: 'member', workspaceId: 'team-5',
    name: 'Thing', content: 'Sample', expiresAt: new Date(Date.now() + 60000), expirationOption: '2h' };
  for (const fn of [api.moveDrop, api.copyDrop]) {
    const result = await fn(drop, 'team-6', 'member');
    assert.ok(result.success, result.error);
  }
  await setImmediate();
  assert.deepEqual(sends.map(send => JSON.parse(send.options.body)), [
    { workspaceId: 'team-6', dropId: 'source' }, { workspaceId: 'team-6', dropId: 'newId' },
  ]);
});

test('a failed notification never deletes an uploaded file, while failed persistence still cleans it up', async () => {
  const file = { name: 'sample.bin', type: 'application/octet-stream', size: 11000000 };
  const ok = writers({ routeError: true });
  const result = await ok.api.createFileDrop('member', file, '2h', 'team-5');
  await setImmediate();
  assert.equal(result.drop?.id, 'newId');
  assert.equal(ok.writes[0].dropActivityAt, ok.stamp);
  assert.equal(ok.sends.length, 1);
  assert.deepEqual(ok.storageCalls, ['/api/presign']);
  const fail = writers({ saveError: true });
  assert.equal((await fail.api.createFileDrop('member', file, '2h', 'team-5')).drop, null);
  await setImmediate();
  assert.equal(fail.sends.length, 0);
  assert.deepEqual(fail.storageCalls, ['/api/presign', '/api/delete']);
});
