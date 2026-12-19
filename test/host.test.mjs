/**
 * Registers the Host half against a fake context and exercises the two
 * authenticated Fetch routes without a browser. Run with:
 *   node test/host.test.mjs
 */
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../index.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'session-shredder-host-'));
const options = { dataDir: root, attachmentMinAgeMs: 0, requireApproval: false };

const tools = [];
const routes = new Map();
const ctx = {
  effect(callback) {
    return callback();
  },
  inject(services, callback) {
    if (!services.includes('connection')) return;
    callback({
      connection: this.get('connection'),
      effect: (effect) => effect(),
    });
  },
  get(name) {
    if (name === 'connection') {
      return {
        fetch: {
          register(route) {
            routes.set(route.path, route);
            return async () => {};
          },
        },
      };
    }
    if (name === 'workspaceRegistry') return { archivedSessionIds: ['session-archived-9999'] };
    return undefined;
  },
  tools: {
    register(definition) {
      tools.push(definition);
      return () => {};
    },
  },
  sessionPersistence: {
    async list() {
      return [
        {
          header: { version: 4, id: 'session-archived-9999', createdAt: 1_700_000_000_000, cwd: 'D:\Test' },
          revision: 'rev-archived',
          eventCount: 1,
          sizeBytes: 0,
        },
        {
          // Delegated child: a `session-` id whose header still marks it as a
          // subagent, so the route must report the header decision, not the id.
          header: {
            version: 4, id: 'session-sub-0002', createdAt: 1_700_000_100_000, cwd: 'D:\Test',
            origin: 'subagent', delegationDepth: 1, parentSession: 'session-archived-9999',
          },
          revision: 'rev-sub',
          eventCount: 2,
          sizeBytes: 0,
        },
        {
          // User fork: keeps `parentSession` for lineage but stays top-level.
          header: {
            version: 4, id: 'session-fork-0003', createdAt: 1_700_000_200_000, cwd: 'D:\Test',
            parentSession: 'session-archived-9999',
          },
          revision: 'rev-fork',
          eventCount: 3,
          sizeBytes: 0,
        },
      ];
    },
    async stat() {
      return undefined;
    },
    async open() {
      throw new Error('not found');
    },
  },
};

apply(ctx, options);

assert.equal(tools.length, 1);
assert.equal(tools[0].name, 'session_purge');
assert.deepEqual([...routes.keys()].sort(), [
  '/api/session-shredder/delete',
  '/api/session-shredder/sessions',
]);

const listRoute = routes.get('/api/session-shredder/sessions');
assert.deepEqual(listRoute.methods, ['GET']);
const listResponse = await listRoute.fetch(new Request('http://localhost/api/session-shredder/sessions'));
assert.equal(listResponse.status, 200);
const listing = await listResponse.json();
assert.equal(listing.total, 3);
assert.equal(listing.totalBytes, 0);
assert.equal(listing.sessions.length, 3);
const archivedRow = listing.sessions.find((session) => session.id === 'session-archived-9999');
assert.equal(archivedRow.archived, true);
assert.equal(archivedRow.live, false);
assert.equal(archivedRow.subagent, false);
assert.equal(archivedRow.parentSession, null);
const subagentRow = listing.sessions.find((session) => session.id === 'session-sub-0002');
assert.equal(subagentRow.subagent, true, 'header origin wins over the id shape');
assert.equal(subagentRow.parentSession, 'session-archived-9999');
const forkRow = listing.sessions.find((session) => session.id === 'session-fork-0003');
assert.equal(forkRow.subagent, false, 'a fork keeps parentSession but stays top-level');
assert.equal(forkRow.parentSession, 'session-archived-9999');
assert.equal(listing.hidden, 0);

const deleteRoute = routes.get('/api/session-shredder/delete');
assert.deepEqual(deleteRoute.methods, ['POST']);

async function callDelete(body, raw = false) {
  return deleteRoute.fetch(
    new Request('http://localhost/api/session-shredder/delete', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: raw ? body : JSON.stringify(body),
    }),
  );
}

const missingConfirm = await callDelete({ sessionIds: ['session-testpurge-0001'] });
assert.equal(missingConfirm.status, 400);
assert.match((await missingConfirm.json()).error, /confirm/);

const badJson = await callDelete('{', true);
assert.equal(badJson.status, 400);

const emptyIds = await callDelete({ sessionIds: [], confirm: true });
assert.equal(emptyIds.status, 400);

const wrongType = await callDelete({ sessionIds: [42], confirm: true });
assert.equal(wrongType.status, 400);

const unknown = await callDelete({ sessionIds: ['session-testpurge-0001'], confirm: true });
assert.equal(unknown.status, 409);
assert.match((await unknown.json()).error, /purge refused/);

// More than 50 targets are no longer rejected by a route-level batch cap.
const manyUnknown = Array.from({ length: 51 }, (_, index) => `session-unknown-${String(index).padStart(4, '0')}`);
const many = await callDelete({ sessionIds: manyUnknown, confirm: true });
assert.equal(many.status, 409, 'the request reaches planning instead of the removed 50-item validator');
const manyBody = await many.json();
assert.match(manyBody.error, /purge refused/);
assert.doesNotMatch(manyBody.error, /at most 50/);

// The browser requests the listing without Host-side title folding.
const untitledResponse = await listRoute.fetch(new Request('http://localhost/api/session-shredder/sessions?titles=0'));
assert.equal(untitledResponse.status, 200);
assert.equal((await untitledResponse.json()).total, 3);

await fs.rm(root, { recursive: true, force: true });
console.log('host.test.mjs: all checks passed');