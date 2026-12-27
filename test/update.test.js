import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { newerProgram, programIn } from '../connector/update.js';

const file = (code) => `@echo off\r\nrem s.lastIndexOf('//'+'==PROGRAM==')\r\nexit /b\r\n//==PROGRAM==\n${code}`;
async function site(t, reply) {
  const server = createServer((req, res) => {
    const { status = 200, body } = req.url === '/my-blog/download/geulgam-connector.cmd' ? reply : { status: 404, body: '' };
    res.writeHead(status).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/my-blog`;
}

test('a changed program on the site is picked up', async (t) => {
  const siteUrl = await site(t, { body: file('let version = 3;') });
  const next = await newerProgram({ siteUrl, current: programIn(file('let version = 2;')) });
  assert.equal(next, programIn(file('let version = 3;')));
});

test('the same program is not started again', async (t) => {
  const siteUrl = await site(t, { body: file('let version = 2;') });
  assert.equal(await newerProgram({ siteUrl, current: programIn(file('let version = 2;')) }), null);
});

test('an error page or a broken program never replaces a working one', async (t) => {
  const current = programIn(file('let version = 2;'));
  for (const reply of [{ status: 404, body: file('let version = 3;') }, { body: '<html>점검 중</html>' }, { body: file('let version = ;') }, { body: file('') }]) {
    assert.equal(await newerProgram({ siteUrl: await site(t, reply), current }), null, JSON.stringify(reply));
  }
});

test('without internet the current program keeps running', async () => {
  assert.equal(await newerProgram({ siteUrl: 'http://127.0.0.1:1', current: 'x' }), null);
});
