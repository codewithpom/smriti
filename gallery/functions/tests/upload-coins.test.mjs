import test from 'node:test';
import assert from 'node:assert/strict';
import { ownersOf } from '../_shared/uploads.js';
import { onRequestPost } from '../api/admin/upload-coins.js';

const store = (files) => ({
  async get(key) { return key in files ? { body: JSON.stringify(files[key]) } : null; },
  async list({ prefix }) { return { objects: Object.keys(files).filter((key) => key.startsWith(prefix)).map((key) => ({ key })) }; },
});

test('owners: the catalog wins, status files fill the gaps, pending and unknown photos are left out', async () => {
  const catalog = [{ id: 'a', uploader: 'u1' }, { id: 'b' }, { id: 'c', uploader: 'u1', pending: true }, { id: 'd' }];
  const owners = await ownersOf(store({
    'status/uploads/u2.json': { items: [{ state: 'live', photo: 'a' }, { state: 'live', photo: 'b' }, { state: 'duplicate', photo: 'd' }, { state: 'live', photo: 'gone' }] },
  }), catalog);
  assert.deepEqual([...owners].sort(), [['a', 'u1'], ['b', 'u2']]);
});

test('the coin catch-up is for admins only', async () => {
  const response = await onRequestPost({ request: new Request('https://gallery.test/api/admin/upload-coins', { method: 'POST' }), env: {} });
  assert.equal(response.status, 401);
});
