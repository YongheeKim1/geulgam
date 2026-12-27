import { setTimeout as sleep } from 'node:timers/promises';
import { askAside, naverPrompt, readNaverResult, writePrompt } from './aside.js';

const VERSION = 2; // 서버가 이 숫자를 보고 네이버 작업을 맡겨도 되는지 안다

class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function post(apiUrl, path, body, { token, signal } = {}) {
  const res = await fetch(apiUrl + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal,
  });
  const reply = await res.json().catch(() => ({}));
  if (!res.ok) throw new Refused(res.status, reply.error ?? `웹사이트 오류 ${res.status}`);
  return reply;
}

export async function runConnector({ apiUrl, siteUrl, token, aside, asideEnv, rules, shouldStop, timeout, signal, log = console.log, heartbeatMs = 10_000, retryMs = 3_000 }) {
  let connected = null;

  // 웹사이트가 잠시 꺼지거나 인터넷이 끊겨도 돌아올 때까지 다시 시도한다.
  const send = async (path, body) => {
    for (;;) {
      signal?.throwIfAborted();
      try {
        const reply = await post(apiUrl, path, body, { token, signal });
        if (connected !== true) log('웹사이트에 연결됐어요. 요청을 기다리는 중이에요.');
        connected = true;
        return reply;
      } catch (error) {
        if (signal?.aborted || (error instanceof Refused && error.status < 500)) throw error;
        if (connected !== false) log('웹사이트에 연결할 수 없어요. 계속 다시 시도할게요.');
        connected = false;
        await sleep(retryMs, undefined, { signal });
      }
    }
  };

  const ask = (prompt, title) => askAside(prompt, { aside, env: asideEnv, title, timeout, signal, log });
  const work = async (job) => {
    if (job.kind === 'naver') return readNaverResult(await ask(naverPrompt(job, { apiUrl, rules: rules() }), '블로그 글 네이버에 올리기'));
    const mine = rules();
    log(`글쓰기 규칙: ${mine.name}${mine.isDefault ? ' (내 규칙 파일이 없어 기본 규칙을 써요)' : ''}`);
    return { answer: await ask(writePrompt(job, { siteUrl, rules: mine }), '블로그 글쓰기') };
  };

  for (;;) {
    if (await shouldStop?.()) return;
    const { job } = await send('/api/device/poll', { version: VERSION, rules: rules().name });
    if (!job) continue;
    log(job.kind === 'naver' ? `요청 ${job.id}번 글을 네이버에 ${job.mode === 'publish' ? '발행' : '임시저장'}하라고 맡겼어요.` : `요청 ${job.id}번을 어사이드에 맡겼어요.`);
    const heartbeat = setInterval(() => post(apiUrl, '/api/device/heartbeat', {}, { token, signal }).catch(() => {}), heartbeatMs);
    let result;
    try {
      result = await work(job);
    } catch (error) {
      if (signal?.aborted) throw error;
      result = { error: error.message };
    } finally {
      clearInterval(heartbeat);
    }
    try {
      await send(`/api/device/jobs/${job.id}/${job.kind === 'naver' ? 'naver' : 'result'}`, result);
      log(result.error ? `요청 ${job.id}번 실패: ${result.error}` : `요청 ${job.id}번을 끝냈어요.`);
    } catch (error) {
      if (!(error instanceof Refused) || error.status !== 409) throw error;
      log(`요청 ${job.id}번은 이미 끝난 요청이라 답을 버렸어요.`);
    }
  }
}
