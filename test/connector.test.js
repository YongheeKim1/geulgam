import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { naverPrompt } from '../connector/aside.js';
import { runConnector } from '../connector/client.js';
import { startSite, tempDir } from '../testing/helpers.js';

const FAKE = fileURLToPath(new URL('../testing/fake-aside.js', import.meta.url));

function connect(t, { url, token, mode = 'ok', shouldStop }) {
  const logFile = join(tempDir(t), 'calls.log');
  const stop = new AbortController();
  const finished = runConnector({
    apiUrl: url,
    siteUrl: 'https://blog.example/my-blog',
    rules: () => ({ name: '나의_블로그_글쓰기.md', text: '끝은 사람 이야기로\n- 소제목은 글자 크기 20, 파란색', isDefault: false }),
    token,
    aside: [process.execPath, FAKE],
    asideEnv: { ...process.env, FAKE_LOG: logFile, FAKE_MODE: mode },
    shouldStop,
    heartbeatMs: 100,
    retryMs: 50,
    signal: stop.signal,
    log: () => {},
  });
  finished.catch(() => {});
  t.after(async () => {
    stop.abort();
    await finished.catch(() => {});
  });
  return { finished, calls: () => readFileSync(logFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) };
}

async function until(check, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error('기다리던 상태가 되지 않음');
    await new Promise((r) => setTimeout(r, 30));
  }
}
const finishedJob = (site) => until(async () => (await site.state()).posts.find((j) => j.status === 'done' || j.status === 'failed'));

test('a request typed on the site comes back with the answer from Aside', async (t) => {
  const site = await startSite(t);
  connect(t, { url: site.url, token: await site.pair() });
  await site.send('안녕');
  const job = await finishedJob(site);
  assert.equal(job.status, 'done');
  assert.equal(job.answer, '어사이드의 답');
});

test('Aside receives the request and the address of the photo page', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair() });
  await site.send('카페 "따옴표" & 줄\n바꿈', ['설렘']);
  await finishedJob(site);
  const prompt = pc.calls()[0].at(-1);
  assert.ok(prompt.includes('카페 "따옴표" & 줄\n바꿈'));
  assert.match(prompt, /https:\/\/blog\.example\/my-blog\/view\.html#[\w-]{20,}/);
});

const finishedNaver = (site) => until(async () => (await site.state()).posts.find((j) => ['done', 'failed'].includes(j.naver?.status)));

test('Aside is given the person’s own writing rules', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair() });
  await site.send('카페');
  await finishedJob(site);
  assert.match(pc.calls()[0].at(-1), /나의_블로그_글쓰기\.md[\s\S]*끝은 사람 이야기로/);
  assert.equal((await site.state()).device.rules, '나의_블로그_글쓰기.md');
});

test('the article and every photo file go to Aside for the Naver draft', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair() });
  await site.send('카페', ['설렘', '편안함'], { naver: 'draft' });
  const { naver } = await finishedNaver(site);
  assert.equal(naver.status, 'done');
  assert.equal(naver.url, 'https://blog.naver.com/someone/123');
  const prompt = pc.calls()[1].at(-1);
  assert.match(prompt, /어사이드의 답/);
  const { origin } = new URL(site.url);
  for (const n of [1, 2]) assert.match(prompt, new RegExp(`${origin}/api/view/[\\w-]{20,}/${n}\\b`));
  assert.match(prompt, /임시저장/);
  assert.match(prompt, /발행 단추는 누르지 마세요/);
});

test('Aside is told to publish only when that was chosen', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair() });
  await site.send('카페', [], { naver: 'publish' });
  await finishedNaver(site);
  const prompt = pc.calls()[1].at(-1);
  assert.doesNotMatch(prompt, /발행 단추는 누르지 마세요/);
  assert.match(prompt, /바로 발행/);
});

test('a missed publish click may be repeated, but only after checking the post is not public', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair() });
  await site.send('카페', [], { naver: 'publish' });
  await finishedNaver(site);
  const prompt = pc.calls()[1].at(-1);
  assert.doesNotMatch(prompt, /한 번만 누르세요/);
  assert.match(prompt, /없을 때만 다시 누르세요/);
  assert.match(prompt, /같은 제목의 글이 이미 공개되어 있으면/);
});

test('the writing rules on this PC decide how subheadings look in Naver', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair(), mode: 'headings' });
  await site.send('카페', [], { naver: 'draft' });
  await finishedNaver(site);
  assert.match(pc.calls()[1].at(-1), /글자 크기 20, 파란색/);
});

test('subheadings in Naver get the look from the writing rules, and are checked after saving', () => {
  const job = { mode: 'draft', photoCount: 0, article: '제목\n\n## 하는 일\n본문' };
  const mine = naverPrompt(job, { apiUrl: 'https://x.test', rules: { text: '- 소제목은 짧은 명사형으로 쓴다.\n   - 글자 크기 24, 굵게, 초록색(#00a84b)\n- 초안을 보여주고 확인한 뒤에만 발행한다.\n| 책 서평 | 소제목으로 정리 |' } });
  assert.match(mine, /글자 크기 24, 굵게, 초록색\(#00a84b\)/);
  assert.doesNotMatch(mine, /확인한 뒤에만 발행|책 서평/);
  assert.match(mine, /소제목 1개/);
  assert.match(naverPrompt(job, { apiUrl: 'https://x.test', rules: { text: '존댓말로 쓴다.' } }), /글자 크기 24, 굵게/);
});

test('saving a draft says nothing about publishing again', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair() });
  await site.send('카페', [], { naver: 'draft' });
  await finishedNaver(site);
  assert.doesNotMatch(pc.calls()[1].at(-1), /다시 누르세요|이미 공개되어/);
});

test('the site shows why Naver did not work', async (t) => {
  const site = await startSite(t);
  connect(t, { url: site.url, token: await site.pair(), mode: 'no_login' });
  await site.send('카페', [], { naver: 'draft' });
  const { naver, answer } = await finishedNaver(site);
  assert.equal(naver.error, '네이버 로그인이 필요해요.');
  assert.equal(answer, '어사이드의 답');
});

test('an unclear reply about Naver is not reported as success', async (t) => {
  const site = await startSite(t);
  connect(t, { url: site.url, token: await site.pair(), mode: 'unclear' });
  await site.send('카페', [], { naver: 'draft' });
  const { naver } = await finishedNaver(site);
  assert.equal(naver.status, 'failed');
  assert.match(naver.error, /확인하지 못했어요/);
});

test('when Aside takes too long its task is stopped and the site shows why', async (t) => {
  const site = await startSite(t);
  const pc = connect(t, { url: site.url, token: await site.pair(), mode: 'timed_out' });
  await site.send('질문');
  const job = await finishedJob(site);
  assert.equal(job.status, 'failed');
  assert.match(job.error, /오래 걸려/);
  assert.deepEqual(pc.calls()[1], ['session', 'stop', 'ses_1']);
});

test('the reason Aside gives for a failure appears on the site', async (t) => {
  const site = await startSite(t);
  connect(t, { url: site.url, token: await site.pair(), mode: 'failed' });
  await site.send('질문');
  assert.match((await finishedJob(site)).error, /credits used up/);
});

test('the site says to check Aside when it does not respond', async (t) => {
  const site = await startSite(t);
  connect(t, { url: site.url, token: await site.pair(), mode: 'not_running' });
  await site.send('질문');
  assert.match((await finishedJob(site)).error, /어사이드가 켜져 있는지/);
});

test('the PC stays online while Aside is working on a long request', async (t) => {
  const site = await startSite(t);
  connect(t, { url: site.url, token: await site.pair(), mode: 'slow' });
  await site.send('질문');
  await until(async () => (await site.state()).posts[0].status === 'running');
  await new Promise((r) => setTimeout(r, 600));
  const { device, posts } = await site.state();
  assert.equal(posts[0].status, 'running');
  assert.equal(device.online, true);
});

test('the connector reconnects by itself after the site comes back', async (t) => {
  const before = await startSite(t);
  const token = await before.pair();
  await before.stop();
  connect(t, { url: before.url, token });
  await new Promise((r) => setTimeout(r, 200));
  const after = await startSite(t, { port: before.port, keepData: true });
  await after.send('다시');
  assert.equal((await finishedJob(after)).answer, '어사이드의 답');
});

test('the connector stops and asks to connect again when its key is no longer valid', async (t) => {
  const site = await startSite(t);
  const { finished } = connect(t, { url: site.url, token: 'old-key' });
  await assert.rejects(finished, /다시 연결/);
});

test('the connector steps aside for a new version only between requests', async (t) => {
  const site = await startSite(t);
  let update = false;
  const pc = connect(t, { url: site.url, token: await site.pair(), mode: 'slow', shouldStop: async () => update });
  await site.send('질문');
  await until(async () => (await site.state()).posts[0].status === 'running');
  update = true;
  await pc.finished;
  assert.equal((await site.state()).posts[0].status, 'done');
});
