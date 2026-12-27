import test from 'node:test';
import assert from 'node:assert/strict';
import { db, startSite, PASSWORD, PNG } from '../testing/helpers.js';

test('nothing can be seen or sent without logging in', async (t) => {
  const { visitor } = await startSite(t);
  const stranger = visitor();
  assert.equal((await stranger.call('/api/state', { method: 'GET' })).status, 401);
  for (const path of ['/api/posts', '/api/pairing-codes', '/api/disconnect-pc', '/api/posts/1/send', '/api/posts/1/retry']) {
    assert.equal((await stranger.call(path, { body: { topic: '몰래', photos: [] } })).status, 401, path);
  }
});

test('an ID that is already taken is refused whatever its letter case', async (t) => {
  const { visitor } = await startSite(t);
  assert.equal((await visitor().enter('/api/signup', 'Mina')).status, 200);
  assert.equal((await visitor().enter('/api/signup', 'mina')).status, 409);
});

test('a short password or an odd ID is refused at sign-up', async (t) => {
  const { visitor } = await startSite(t);
  assert.equal((await visitor().enter('/api/signup', 'mina', '1234567')).status, 400);
  assert.equal((await visitor().enter('/api/signup', '<b>')).status, 400);
});

test('logging in needs the right password and never says which part was wrong', async (t) => {
  const { visitor, member } = await startSite(t);
  await member('mina');
  const wrong = await visitor().enter('/api/login', 'mina', 'wrong-password');
  const unknown = await visitor().enter('/api/login', 'nobody');
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(unknown.body, wrong.body);
  const back = visitor();
  assert.equal((await back.enter('/api/login', 'MINA')).status, 200);
  assert.equal((await back.state()).member, 'mina');
});

test('guessing a password is stopped after a few tries, for that visitor only', async (t) => {
  let ip = 'attacker';
  const { visitor, member } = await startSite(t, { ip: () => ip });
  await member('mina');
  for (let i = 0; i < 10; i++) assert.equal((await visitor().enter('/api/login', 'mina', `wrong-guess-${i}`)).status, 401);
  assert.equal((await visitor().enter('/api/login', 'mina')).status, 429);
  ip = 'mina at home';
  assert.equal((await visitor().enter('/api/login', 'mina')).status, 200);
});

test('one visitor cannot create accounts without end', async (t) => {
  const { visitor } = await startSite(t, { ip: () => 'same place', maxSignups: 3 });
  assert.equal((await visitor().enter('/api/signup', 'two')).status, 200);
  assert.equal((await visitor().enter('/api/signup', 'three')).status, 200);
  assert.equal((await visitor().enter('/api/signup', 'four')).status, 429);
});

test('logging out ends the session even for a copied key', async (t) => {
  const { member, visitor } = await startSite(t);
  const mina = await member('mina');
  const token = mina.session();
  await mina.call('/api/logout', { body: {} });
  assert.equal((await visitor().call('/api/state', { method: 'GET', token })).status, 401);
});

test('an old session expires', async (t) => {
  const { call } = await startSite(t, { sessionTtlMs: -1 });
  assert.equal((await call('/api/state', { method: 'GET' })).status, 401);
});

test('passwords and keys are not readable in the database', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const saved = JSON.stringify([
    await db.query('SELECT * FROM app.members'),
    await db.query('SELECT * FROM app.sessions'),
    await db.query('SELECT * FROM app.devices'),
  ]);
  for (const secret of [PASSWORD, site.session(), pc]) assert.ok(!saved.includes(secret));
});

test('every table is closed to direct access from outside the server', async (t) => {
  await startSite(t);
  const tables = await db.query("SELECT relname AS name, relrowsecurity AS closed FROM pg_class WHERE relnamespace = 'app'::regnamespace AND relkind = 'r'");
  assert.ok(tables.length >= 7);
  assert.deepEqual(tables.filter((table) => !table.closed), []);
});

test('another website cannot use the server from a visitor’s browser', async (t) => {
  const { call } = await startSite(t, { siteOrigins: ['https://blog.example'] });
  const evil = await call('/api/state', { method: 'GET', headers: { origin: 'https://evil.example' } });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  const ours = await call('/api/state', { method: 'GET', headers: { origin: 'https://blog.example' } });
  assert.equal(ours.status, 200);
  assert.equal(ours.headers.get('access-control-allow-origin'), 'https://blog.example');
  const preflight = await call('/api/state', { method: 'OPTIONS', headers: { origin: 'https://blog.example', 'access-control-request-method': 'PUT' } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-headers'), /authorization/);
  assert.match(preflight.headers.get('access-control-allow-methods'), /PUT.*DELETE/);
});

test('members see only their own posts, photos and PC', async (t) => {
  const { member } = await startSite(t);
  const [mina, juno] = [await member('mina'), await member('juno')];
  await mina.pair('미나 PC');
  const id = await mina.send('미나의 글감', ['설렘']);
  await juno.send('주노의 글감');
  assert.deepEqual((await mina.state()).posts.map((p) => p.topic), ['미나의 글감']);
  assert.equal((await mina.state()).device.name, '미나 PC');
  assert.deepEqual((await juno.state()).posts.map((p) => p.topic), ['주노의 글감']);
  assert.equal((await juno.state()).device, null);
  assert.deepEqual((await mina.call(`/api/posts/${id}/photos/1`, { method: 'GET' })).body, PNG);
  assert.equal((await juno.call(`/api/posts/${id}/photos/1`, { method: 'GET' })).status, 404);
});

test('a member cannot change, resend or delete another member’s post', async (t) => {
  const { member } = await startSite(t);
  const [mina, juno] = [await member('mina'), await member('juno')];
  const pc = await mina.pair();
  const { id: draft } = (await mina.call('/api/posts', { body: { topic: '초안', photos: [{ feeling: '' }] } })).body;
  assert.equal((await juno.call(`/api/posts/${draft}/photos/1`, { method: 'PUT', bytes: PNG })).status, 404);
  await mina.call(`/api/posts/${draft}/photos/1`, { method: 'PUT', bytes: PNG });
  assert.equal((await juno.call(`/api/posts/${draft}/send`, { body: {} })).status, 409);
  const failed = await mina.send('실패할 글');
  await mina.poll(pc);
  await mina.finish(pc, failed, { error: 'x' });
  assert.equal((await juno.call(`/api/posts/${failed}/retry`, { body: {} })).status, 409);
  assert.equal((await juno.call(`/api/posts/${failed}`, { method: 'DELETE' })).status, 404);
  assert.equal((await mina.state()).posts.length, 1);
});

test('a request goes only to its owner’s PC', async (t) => {
  const { member } = await startSite(t);
  const [mina, juno] = [await member('mina'), await member('juno')];
  const [minaPc, junoPc] = [await mina.pair(), await juno.pair()];
  const id = await mina.send('미나의 글감');
  assert.equal(await juno.poll(junoPc), null);
  assert.equal((await mina.poll(minaPc)).id, id);
});

test('a PC cannot answer another member’s request', async (t) => {
  const { member } = await startSite(t);
  const [mina, juno] = [await member('mina'), await member('juno')];
  const [minaPc, junoPc] = [await mina.pair(), await juno.pair()];
  const id = await mina.send('미나의 글감');
  await mina.poll(minaPc);
  assert.equal((await juno.finish(junoPc, id, { answer: '가짜' })).status, 409);
  assert.equal((await mina.state()).posts[0].status, 'running');
});

test('one member’s PC restarting does not disturb another member’s request', async (t) => {
  const { member } = await startSite(t);
  const [mina, juno] = [await member('mina'), await member('juno')];
  const [minaPc, junoPc] = [await mina.pair(), await juno.pair()];
  await mina.send('미나의 글감');
  await mina.poll(minaPc);
  await juno.poll(junoPc);
  assert.equal((await mina.state()).posts[0].status, 'running');
});

test('a pairing code works once, expires, and survives making another', async (t) => {
  const site = await startSite(t);
  const code = async () => (await site.call('/api/pairing-codes', { body: {} })).body.code;
  const use = async (value) => (await site.call('/api/device/pair', { body: { code: value, name: 'PC' } })).status;
  const [copied, newer] = [await code(), await code()];
  assert.equal(await use(copied), 200);
  assert.equal(await use(copied), 400);
  assert.equal(await use(newer), 400);
  const old = await startSite(t, { codeTtlMs: -1 });
  const expired = (await old.call('/api/pairing-codes', { body: {} })).body.code;
  assert.equal((await old.call('/api/device/pair', { body: { code: expired, name: 'PC' } })).status, 400);
});

test('connecting a new PC replaces only your own previous one', async (t) => {
  const { member } = await startSite(t);
  const [mina, juno] = [await member('mina'), await member('juno')];
  const minaPc = await mina.pair();
  const minaCode = (await mina.call('/api/pairing-codes', { body: {} })).body.code;
  const junoOld = await juno.pair();
  await juno.pair();
  const beat = async (token) => (await mina.call('/api/device/heartbeat', { body: {}, token })).status;
  assert.equal(await beat(junoOld), 401);
  assert.equal(await beat(minaPc), 200);
  assert.equal((await mina.call('/api/device/pair', { body: { code: minaCode, name: 'PC' } })).status, 200);
});

test('disconnecting stops only your own PC, at once', async (t) => {
  const { member } = await startSite(t, { pollWaitMs: 5000 });
  const [mina, juno] = [await member('mina'), await member('juno')];
  const [minaPc, junoPc] = [await mina.pair(), await juno.pair()];
  const waiting = mina.call('/api/device/poll', { body: {}, token: minaPc });
  await new Promise((r) => setTimeout(r, 50));
  const started = Date.now();
  await mina.call('/api/disconnect-pc', { body: {} });
  assert.equal((await waiting).status, 401);
  assert.ok(Date.now() - started < 1000);
  assert.equal((await mina.state()).device, null);
  assert.equal((await juno.call('/api/device/heartbeat', { body: {}, token: junoPc })).status, 200);
});

test('leaving needs the password and erases only that member’s data', async (t) => {
  const { member, visitor } = await startSite(t);
  const [mina, juno] = [await member('mina'), await member('juno')];
  await mina.send('미나의 글감', ['설렘']);
  await juno.send('주노의 글감', ['편안함']);
  assert.equal((await mina.call('/api/leave', { body: { password: 'wrong-password' } })).status, 401);
  assert.equal((await mina.call('/api/leave', { body: { password: PASSWORD } })).status, 200);
  assert.equal((await mina.call('/api/state', { method: 'GET' })).status, 401);
  assert.equal((await visitor().enter('/api/login', 'mina')).status, 401);
  assert.equal((await db.query('SELECT * FROM app.photos')).length, 1);
  assert.equal((await juno.state()).posts.length, 1);
});
