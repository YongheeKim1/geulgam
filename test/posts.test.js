import test from 'node:test';
import assert from 'node:assert/strict';
import { startSite, PNG } from '../testing/helpers.js';

test('a request sent while the PC is waiting is delivered at once', async (t) => {
  const site = await startSite(t, { pollWaitMs: 5000 });
  const pc = await site.pair();
  const waiting = site.poll(pc);
  await new Promise((r) => setTimeout(r, 50));
  const started = Date.now();
  await site.send('카페', [], { direction: '조용한 점 위주', mood: '담백하게' });
  const job = await waiting;
  assert.match(job.text, /카페[\s\S]*조용한 점 위주[\s\S]*담백하게/);
  assert.ok(Date.now() - started < 1000);
});

test('requests wait while the PC is off and come out oldest first', async (t) => {
  const site = await startSite(t);
  await site.send('첫째');
  await site.send('둘째');
  const pc = await site.pair();
  const first = await site.poll(pc);
  assert.match(first.text, /첫째/);
  await site.finish(pc, first.id, { answer: '끝' });
  assert.match((await site.poll(pc)).text, /둘째/);
});

test('the answer from the PC appears on the site', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  await site.send('질문', ['설렘']);
  const job = await site.poll(pc);
  assert.equal((await site.state()).posts[0].status, 'running');
  assert.equal((await site.finish(pc, job.id, { answer: '답변' })).status, 200);
  const [post] = (await site.state()).posts;
  assert.equal(post.status, 'done');
  assert.equal(post.answer, '답변');
  assert.deepEqual(post.photos, ['설렘']);
});

test('a second result for the same request is refused', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  await site.send('질문');
  const job = await site.poll(pc);
  await site.finish(pc, job.id, { answer: '처음' });
  assert.equal((await site.finish(pc, job.id, { answer: '나중' })).status, 409);
  assert.equal((await site.state()).posts[0].answer, '처음');
});

test('a failed request shows its reason and can be handed over again', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await site.send('질문');
  await site.poll(pc);
  await site.finish(pc, id, { error: '시간 초과' });
  assert.equal((await site.state()).posts[0].error, '시간 초과');
  assert.equal((await site.call(`/api/posts/${id}/retry`, { body: {} })).status, 200);
  assert.equal((await site.poll(pc)).id, id);
  assert.equal((await site.state()).posts[0].error, null);
});

test('a finished request cannot be handed over again by mistake', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await site.send('질문');
  await site.poll(pc);
  await site.finish(pc, id, { answer: '답' });
  assert.equal((await site.call(`/api/posts/${id}/retry`, { body: {} })).status, 409);
});

test('a request cut off by a PC restart is retried once, then fails', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  await site.send('질문');
  const first = await site.poll(pc);
  assert.equal((await site.poll(pc)).id, first.id);
  assert.equal(await site.poll(pc), null);
  assert.equal((await site.state()).posts[0].status, 'failed');
});

test('an abandoned wait from a restarted PC does not swallow the next request', async (t) => {
  const site = await startSite(t, { pollWaitMs: 1000 });
  const pc = await site.pair();
  const abandoned = site.poll(pc);
  await new Promise((r) => setTimeout(r, 60));
  const current = site.poll(pc);
  await new Promise((r) => setTimeout(r, 60));
  const id = await site.send('질문');
  assert.equal(await abandoned, null);
  assert.equal((await current).id, id);
});

test('the PC shows online while it checks in and offline after it stops', async (t) => {
  const site = await startSite(t);
  assert.equal((await site.state()).device, null);
  const pc = await site.pair('거실 PC');
  await site.call('/api/device/heartbeat', { body: {}, token: pc });
  const { name, online } = (await site.state()).device;
  assert.deepEqual({ name, online }, { name: '거실 PC', online: true });
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await site.state()).device.online, false);
});

test('photos open for Aside only while the request is being handled', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  await site.send('사진 봐줘', ['설렘', '편안함']);
  const { viewKey, photoCount, id } = await site.poll(pc);
  assert.equal(photoCount, 2);
  const stranger = site.visitor();
  const list = await stranger.call(`/api/view/${viewKey}`, { method: 'GET' });
  assert.deepEqual(list.body.photos, ['설렘', '편안함']);
  const image = await stranger.call(`/api/view/${viewKey}/2`, { method: 'GET' });
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(image.body, PNG);
  await site.finish(pc, id, { answer: '봤어요' });
  assert.equal((await stranger.call(`/api/view/${viewKey}`, { method: 'GET' })).status, 404);
  assert.equal((await stranger.call(`/api/view/${viewKey}/2`, { method: 'GET' })).status, 404);
});

test('a request is not sent until every photo has arrived', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const { id } = (await site.call('/api/posts', { body: { topic: '카페', photos: [{ feeling: '' }, { feeling: '' }] } })).body;
  await site.call(`/api/posts/${id}/photos/1`, { method: 'PUT', bytes: PNG });
  assert.equal((await site.call(`/api/posts/${id}/send`, { body: {} })).status, 409);
  assert.equal(await site.poll(pc), null);
  assert.deepEqual((await site.state()).posts, []);
  await site.call(`/api/posts/${id}/photos/2`, { method: 'PUT', bytes: PNG });
  assert.equal((await site.call(`/api/posts/${id}/send`, { body: {} })).status, 200);
  assert.equal((await site.poll(pc)).id, id);
});

test('a file that is not a photo is refused', async (t) => {
  const site = await startSite(t);
  const { id } = (await site.call('/api/posts', { body: { topic: '카페', photos: [{ feeling: '' }] } })).body;
  const reply = await site.call(`/api/posts/${id}/photos/1`, { method: 'PUT', bytes: Buffer.from('<svg onload=alert(1)>') });
  assert.equal(reply.status, 400);
});

test('a request needs a topic and at most 20 photos', async (t) => {
  const site = await startSite(t);
  assert.equal((await site.call('/api/posts', { body: { topic: '  ', photos: [] } })).status, 400);
  assert.equal((await site.call('/api/posts', { body: { topic: '카페', photos: Array(21).fill({ feeling: '' }) } })).status, 400);
});

test('a member who runs out of space is told so', async (t) => {
  const site = await startSite(t, { maxMemberBytes: PNG.length + 1 });
  const { id } = (await site.call('/api/posts', { body: { topic: '카페', photos: [{ feeling: '' }, { feeling: '' }] } })).body;
  assert.equal((await site.call(`/api/posts/${id}/photos/1`, { method: 'PUT', bytes: PNG })).status, 200);
  const full = await site.call(`/api/posts/${id}/photos/2`, { method: 'PUT', bytes: PNG });
  assert.equal(full.status, 413);
  assert.match(full.body.error, /공간/);
});

test('deleting a post removes it and its photos for good', async (t) => {
  const site = await startSite(t);
  const id = await site.send('지울 글', ['설렘']);
  assert.equal((await site.call(`/api/posts/${id}/photos/1`, { method: 'GET' })).status, 200);
  assert.equal((await site.call(`/api/posts/${id}`, { method: 'DELETE' })).status, 200);
  assert.deepEqual((await site.state()).posts, []);
  assert.equal((await site.call(`/api/posts/${id}/photos/1`, { method: 'GET' })).status, 404);
});
