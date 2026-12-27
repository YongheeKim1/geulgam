import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi } from '../supabase/functions/api/app.js';
import { openLocalDb, startLocalServer } from '../server/local.js';

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
export const PASSWORD = 'test-password-1';
export const OWNER_CODE = 'owner-code-only-for-tests';
const siteDir = fileURLToPath(new URL('../site', import.meta.url));

// 시험 파일 하나가 DB 하나를 함께 쓰고, 시험마다 비운다.
export const db = await openLocalDb();

export async function startSite(t, { keepData = false, port = 0, ip, ...options } = {}) {
  if (!keepData) await db.exec('DROP SCHEMA IF EXISTS app CASCADE');
  const api = await createApi({ db, pollWaitMs: 150, pollCheckMs: 20, onlineWindowMs: 400, ownerCode: OWNER_CODE, ...options });
  const server = await startLocalServer({ api, siteDir, port, ip });
  let stopping;
  const stop = () => (stopping ??= server.stop());
  t.after(stop);

  // 맨 처음 회원은 주인이 되고, 그 뒤로는 주인이 만든 초대로 가입한다.
  let owner;
  const invite = async () => (owner ? (await owner.call('/api/invites', { body: {} })).body.code : OWNER_CODE);

  const visitor = () => {
    let session = '';
    const call = async (path, { method = 'POST', body, bytes, token = session, headers = {} } = {}) => {
      const res = await fetch(server.url + path, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: bytes ?? (body === undefined ? undefined : JSON.stringify(body)),
      });
      const type = res.headers.get('content-type') ?? '';
      return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
    const enter = async (path, loginId, password = PASSWORD) => {
      const body = { loginId, password, ...(path === '/api/signup' ? { invite: await invite() } : {}) };
      const reply = await call(path, { body });
      if (reply.status === 200) session = reply.body.token;
      return reply;
    };
    const pair = async (name = 'PC') => {
      const { body } = await call('/api/pairing-codes', { body: {} });
      return (await call('/api/device/pair', { body: { code: body.code, name } })).body.token;
    };
    const state = async () => (await call('/api/state', { method: 'GET' })).body;
    const send = async (topic, feelings = [], extra = {}) => {
      const { body } = await call('/api/posts', { body: { topic, photos: feelings.map((feeling) => ({ feeling })), ...extra } });
      for (let n = 1; n <= feelings.length; n++) await call(`/api/posts/${body.id}/photos/${n}`, { method: 'PUT', bytes: PNG });
      await call(`/api/posts/${body.id}/send`, { body: {} });
      return body.id;
    };
    const poll = async (token, about = { version: 2 }) => (await call('/api/device/poll', { body: about, token })).body.job;
    const finish = (token, id, result) => call(`/api/device/jobs/${id}/result`, { body: result, token });
    return { call, enter, pair, state, send, poll, finish, session: () => session };
  };
  const member = async (loginId) => {
    const person = visitor();
    if ((await person.enter('/api/signup', loginId)).status !== 200) await person.enter('/api/login', loginId);
    return person;
  };
  owner = await member('first');
  return { url: server.url, port: server.port, stop, visitor, member, ...owner };
}

export function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'blog-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
