// The pure browser parts of Near You, and the area files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import { callLink, mapLink, helpMessage, whatsappLink, roundSpot, localPhone } from '../../js/near-text.js';
import { nearRoster } from '../../js/near-roster.js';

test('links and message', () => {
  assert.equal(callLink('919876543210'), 'tel:+919876543210');
  assert.equal(localPhone('919876543210'), '98765 43210');
  assert.equal(mapLink(22.44123, 88.39876), 'https://www.google.com/maps/search/?api=1&query=22.44123%2C88.39876');
  const text = helpMessage('Test & Person', { lat: 22.44123, lon: 88.39876 });
  assert.match(text, /Test & Person/);
  assert.match(text, /22\.44123%2C88\.39876/);
  assert.doesNotMatch(helpMessage('Test', null), /maps|null|undefined/);
  const link = new URL(whatsappLink('919876543210', text));
  assert.equal(link.origin + link.pathname, 'https://wa.me/919876543210');
  assert.equal(link.searchParams.get('text'), text);
  assert.deepEqual(roundSpot({ lat: 22.44623, lon: 88.39376 }), { lat: 22.45, lon: 88.39 });
});

test('member list: one batch, students with a reg number, closeness inside it', () => {
  const people = [
    { id: 'S1001', kind: 'student', reg_no: '1001', name: 'Test One', batch: 'MB27' }, { id: 'S1002', kind: 'student', reg_no: 1002, name: 'Test Two', batch: 'MB27' },
    { id: 'S2001', kind: 'student', reg_no: '2001', name: 'Other', batch: 'MB28' }, { id: 'STAFF_1', kind: 'staff', name: 'Staff', batch: 'MB27' },
    { id: 'X9', kind: 'student', reg_no: null, name: 'No number', batch: 'MB27' }];
  const edges = [{ a: 'S1001', b: 'S1002', weight: 2.5 }, { a: 'S1001', b: 'S2001', weight: 9 }];
  assert.deepEqual(nearRoster(people, edges, 'MB27'), [
    { regno: '1001', pid: 'S1001', name: 'Test One', close: { 1002: 2.5 } }, { regno: '1002', pid: 'S1002', name: 'Test Two', close: { 1001: 2.5 } }]);
  const many = Array.from({ length: 60 }, (_, i) => ({ id: `S${3000 + i}`, kind: 'student', reg_no: String(3000 + i), name: `N${i}`, batch: 'MB27' }));
  const close = nearRoster(many, many.slice(1).map((p, i) => ({ a: 'S3000', b: p.id, weight: i + 1 })), 'MB27')[0].close;
  assert.equal(Object.keys(close).length, 40);
  assert.equal(close[3059], 59);
  assert.equal(close[3001], undefined);
});

const DIR = new URL('../../js/areas/', import.meta.url);
test('area files are small, complete and inside India', async () => {
  const files = (await readdir(DIR)).filter((f) => f.endsWith('.json'));
  assert.ok(files.length >= 60);
  for (const file of files) {
    assert.match(file, /^[1-9]\d\.json$/);
    assert.ok((await stat(new URL(file, DIR))).size < 900000, file);
    for (const [pin, rows] of Object.entries(JSON.parse(await readFile(new URL(file, DIR), 'utf8')))) {
      assert.match(pin, /^[1-9]\d{5}$/);
      assert.equal(pin.slice(0, 2), file.slice(0, 2));
      for (const [area, district, lat, lon] of rows) {
        assert.match(area, /^[\p{L}\p{M}\p{N} .,'()&\/-]{1,60}$/u, `${pin} ${area}`);
        assert.equal(typeof district, 'string');
        assert.ok(lat >= 6 && lat <= 38 && lon >= 68 && lon <= 98, `${pin} ${lat} ${lon}`);
      }
    }
  }
});

test('area lookup', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url) => { try { return new Response(await readFile(new URL(url))); } catch { return new Response('', { status: 404 }); } });
  const { areasForPin, findAreas } = await import('../../js/areas.js');
  const rows = await areasForPin('700103');
  assert.ok(rows.some((r) => /narendrapur/i.test(r.area)), JSON.stringify(rows));
  assert.deepEqual(Object.keys(rows[0]).sort(), ['area', 'district', 'lat', 'lon', 'pin']);
  // Narendrapur is near 22.44 N, 88.40 E. The source is rough, so 15 km is allowed.
  assert.ok(Math.abs(rows[0].lat - 22.44) < 0.14 && Math.abs(rows[0].lon - 88.4) < 0.14, JSON.stringify(rows[0]));
  assert.deepEqual(await areasForPin('700998'), []);
  assert.deepEqual(await areasForPin('70'), []);
  assert.deepEqual(await areasForPin('../../x'), []);
  const found = await findAreas('garia');
  assert.ok(found.length > 0 && found.length <= 8);
  assert.match(found[0].area, /^garia/i);
  assert.deepEqual(await findAreas(' '), []);
});
