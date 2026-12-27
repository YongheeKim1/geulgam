import test from 'node:test';
import assert from 'node:assert/strict';
import { startSite, PNG } from '../testing/helpers.js';

const naverOf = async (site) => (await site.state()).posts[0].naver;
const written = async (site, pc, naver, feelings = []) => {
  const id = await site.send('카페', feelings, { naver });
  await site.poll(pc);
  await site.finish(pc, id, { answer: '제목\n\n본문' });
  return id;
};
const finishNaver = (site, pc, id, body) => site.call(`/api/device/jobs/${id}/naver`, { body, token: pc });

test('after the article is written the PC is asked to save it to Naver', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await written(site, pc, 'draft', ['설렘']);
  const post = (await site.state()).posts[0];
  assert.equal(post.status, 'done');
  assert.equal(post.answer, '제목\n\n본문');
  assert.deepEqual(post.naver, { mode: 'draft', status: 'waiting', url: null, error: null });
  const job = await site.poll(pc);
  assert.deepEqual({ ...job, viewKey: null }, { kind: 'naver', id, mode: 'draft', article: '제목\n\n본문', photoCount: 1, viewKey: null });
  assert.equal((await naverOf(site)).status, 'running');
  assert.equal((await finishNaver(site, pc, id, {})).status, 200);
  assert.equal((await naverOf(site)).status, 'done');
  assert.equal(await site.poll(pc), null);
});

test('the photos stay open for Aside while it saves to Naver, then close', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await written(site, pc, 'draft', ['설렘']);
  const { viewKey } = await site.poll(pc);
  const look = () => site.visitor().call(`/api/view/${viewKey}/1`, { method: 'GET' });
  assert.deepEqual((await look()).body, PNG);
  await finishNaver(site, pc, id, {});
  assert.equal((await look()).status, 404);
});

test('publishing at once is only done when the member chose it', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await site.send('카페', [], { naver: 'publish' });
  assert.equal((await site.poll(pc)).naver, 'publish');
  await site.finish(pc, id, { answer: '글' });
  assert.equal((await site.poll(pc)).mode, 'publish');
  await finishNaver(site, pc, id, { url: 'https://blog.naver.com/someone/123' });
  assert.deepEqual(await naverOf(site), { mode: 'publish', status: 'done', url: 'https://blog.naver.com/someone/123', error: null });
});

test('an unknown choice is refused instead of guessed', async (t) => {
  const site = await startSite(t);
  assert.equal((await site.call('/api/posts', { body: { topic: '카페', photos: [], naver: 'everything' } })).status, 400);
});

test('only a Naver blog address is kept as the link', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await written(site, pc, 'publish');
  await site.poll(pc);
  await finishNaver(site, pc, id, { url: 'https://evil.example/blog.naver.com/' });
  assert.equal((await naverOf(site)).url, null);
});

test('when Naver fails the article is kept and can be sent to Naver again', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await written(site, pc, 'draft');
  await site.poll(pc);
  await finishNaver(site, pc, id, { error: '네이버 로그인이 필요해요.' });
  assert.deepEqual(await naverOf(site), { mode: 'draft', status: 'failed', url: null, error: '네이버 로그인이 필요해요.' });
  assert.equal((await site.state()).posts[0].answer, '제목\n\n본문');
  assert.equal((await site.call(`/api/posts/${id}/naver`, { body: { mode: 'draft' } })).status, 200);
  assert.equal((await site.poll(pc)).kind, 'naver');
});

test('an article that was never sent to Naver can be sent later, but not twice', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await written(site, pc, undefined);
  assert.equal(await naverOf(site), null);
  assert.equal(await site.poll(pc), null);
  const send = (mode) => site.call(`/api/posts/${id}/naver`, { body: { mode } });
  assert.equal((await send('nonsense')).status, 400);
  assert.equal((await send('publish')).status, 200);
  assert.equal((await send('publish')).status, 409);
  await site.poll(pc);
  await finishNaver(site, pc, id, {});
  assert.equal((await send('publish')).status, 409);
});

test('a cut-off publish is never repeated, because it may already be public', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  await written(site, pc, 'publish');
  assert.equal((await site.poll(pc)).kind, 'naver');
  assert.equal(await site.poll(pc), null);
  const naver = await naverOf(site);
  assert.equal(naver.status, 'failed');
  assert.match(naver.error, /발행됐는지/);
});

test('a cut-off draft save is tried once more', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  await written(site, pc, 'draft');
  await site.poll(pc);
  assert.equal((await site.poll(pc)).kind, 'naver');
  assert.equal(await site.poll(pc), null);
  assert.equal((await naverOf(site)).status, 'failed');
});

test('an old connector still writes but is not given Naver work', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  const id = await site.send('카페', [], { naver: 'draft' });
  assert.equal((await site.poll(pc, {})).id, id);
  await site.finish(pc, id, { answer: '글' });
  assert.equal(await site.poll(pc, {}), null);
  assert.equal((await site.state()).device.outdated, true);
  assert.equal((await site.poll(pc)).kind, 'naver');
  assert.equal((await site.state()).device.outdated, false);
});

test('the site shows which writing rules the PC is using', async (t) => {
  const site = await startSite(t);
  const pc = await site.pair();
  await site.poll(pc, { version: 2, rules: '나의_블로그_글쓰기.md' });
  assert.equal((await site.state()).device.rules, '나의_블로그_글쓰기.md');
});

test('nobody else can send, finish or see a member’s Naver work', async (t) => {
  const site = await startSite(t);
  const [mina, juno] = [await site.member('mina'), await site.member('juno')];
  const [minaPc, junoPc] = [await mina.pair(), await juno.pair()];
  const id = await mina.send('카페', [], { naver: 'draft' });
  await mina.poll(minaPc);
  await mina.finish(minaPc, id, { answer: '글' });
  assert.equal(await juno.poll(junoPc), null);
  assert.equal((await juno.call(`/api/posts/${id}/naver`, { body: { mode: 'publish' } })).status, 409);
  await mina.poll(minaPc);
  assert.equal((await finishNaver(juno, junoPc, id, {})).status, 409);
  assert.equal((await mina.state()).posts[0].naver.status, 'running');
});
