import { setTimeout as sleep } from 'node:timers/promises';
import { askAside, buildPrompt } from './aside.js';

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

export async function runConnector({ apiUrl, siteUrl, token, aside, asideEnv, timeout, signal, log = console.log, heartbeatMs = 10_000, retryMs = 3_000 }) {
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

  for (;;) {
    const { job } = await send('/api/device/poll', {});
    if (!job) continue;
    log(`요청 ${job.id}번을 어사이드에 맡겼어요.`);
    const heartbeat = setInterval(() => post(apiUrl, '/api/device/heartbeat', {}, { token, signal }).catch(() => {}), heartbeatMs);
    let result;
    try {
      result = { answer: await askAside(buildPrompt(job, siteUrl), { aside, env: asideEnv, timeout, signal, log }) };
    } catch (error) {
      if (signal?.aborted) throw error;
      result = { error: error.message };
    } finally {
      clearInterval(heartbeat);
    }
    try {
      await send(`/api/device/jobs/${job.id}/result`, result);
      log(result.error ? `요청 ${job.id}번 실패: ${result.error}` : `요청 ${job.id}번 답을 웹사이트에 보냈어요.`);
    } catch (error) {
      if (!(error instanceof Refused) || error.status !== 409) throw error;
      log(`요청 ${job.id}번은 이미 끝난 요청이라 답을 버렸어요.`);
    }
  }
}
