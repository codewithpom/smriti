import { test } from 'node:test';
import assert from 'node:assert/strict';
import { b2Storage, signV4 } from '../_shared/b2.js';
import { storage } from '../_shared/store.js';

const ENV = { PHOTOS_BACKEND: 'b2', B2_ENDPOINT: 's3.us-west-004.backblazeb2.com', B2_BUCKET: 'smriti-test',
  B2_KEY_ID: 'key-id', B2_APPLICATION_KEY: 'app-key' };

test('signature matches the published AWS Signature V4 GET example', async () => {
  const headers = await signV4({
    method: 'GET', url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'), headers: { range: 'bytes=0-9' },
    keyId: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1',
    now: Date.UTC(2013, 4, 24),
  });
  assert.match(headers.authorization, /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/);
});

test('B2 adapter supports the R2-shaped API', async () => {
  const objects = new Map();
  const fetcher = async (input, init) => {
    const url = new URL(input);
    assert.match(init.headers.authorization, /^AWS4-HMAC-SHA256 Credential=key-id\/\d{8}\/us-west-004\/s3\//);
    if (url.searchParams.get('list-type') === '2') {
      const rows = [...objects].filter(([k]) => k.startsWith(url.searchParams.get('prefix') ?? ''))
        .map(([k, v]) => `<Contents><Key>${k.replace(/&/g, '&amp;')}</Key><Size>${v.length}</Size></Contents>`);
      return new Response(`<ListBucketResult><IsTruncated>false</IsTruncated>${rows.join('')}</ListBucketResult>`);
    }
    const key = decodeURIComponent(url.pathname.slice('/smriti-test/'.length));
    if (init.method === 'PUT') { objects.set(key, new Uint8Array(init.body)); return new Response(''); }
    if (init.method === 'DELETE') { objects.delete(key); return new Response(null, { status: 204 }); }
    return objects.has(key) ? new Response(objects.get(key)) : new Response('', { status: 404 });
  };
  const store = b2Storage(ENV, { fetcher });
  await store.put('pending/u/a & b.jpg', new Uint8Array([1, 2, 3]));
  assert.equal((await store.get('pending/u/a & b.jpg')).size, 3);
  assert.deepEqual((await store.list({ prefix: 'pending/' })).objects, [{ key: 'pending/u/a & b.jpg', size: 3 }]);
  await store.delete('pending/u/a & b.jpg');
  assert.equal(await store.get('pending/u/a & b.jpg'), null);
});

test('PHOTOS_BACKEND=b2 selects the adapter and missing secrets fail closed', () => {
  assert.equal(typeof storage(ENV).list, 'function');
  assert.throws(() => storage({ ...ENV, B2_APPLICATION_KEY: '' }), /b2_storage_not_configured/);
});
