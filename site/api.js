import { API_URL } from './config.js';

const KEY = 'geulgam.session';
let session = localStorage.getItem(KEY);
let onSignedOut = () => {};

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
export const signedIn = () => Boolean(session);
export const whenSignedOut = (work) => { onSignedOut = work; };

export function setSession(token) {
  session = token;
  if (token) localStorage.setItem(KEY, token);
  else localStorage.removeItem(KEY);
}

async function request(method, path, { json, bytes } = {}) {
  const used = session;
  let res;
  try {
    res = await fetch(API_URL + path, {
      method,
      headers: { ...(used ? { authorization: `Bearer ${used}` } : {}), ...(json ? { 'content-type': 'application/json' } : {}) },
      body: bytes ?? (json ? JSON.stringify(json) : undefined),
    });
  } catch {
    throw new ApiError(0, '인터넷에 연결할 수 없어요.');
  }
  if (res.ok) return res;
  const { error = '웹사이트에 문제가 생겼어요.' } = await res.json().catch(() => ({}));
  // 비밀번호가 틀린 것과 로그인이 풀린 것을 구분한다.
  if (res.status === 401 && used && used === session && path !== '/api/login' && path !== '/api/leave') {
    setSession(null);
    onSignedOut();
  }
  throw new ApiError(res.status, error);
}

export const get = async (path) => (await request('GET', path)).json();
export const post = async (path, json = {}) => (await request('POST', path, { json })).json();
export const remove = async (path) => (await request('DELETE', path)).json();
export const getBlob = async (path) => (await request('GET', path)).blob();

// 휴대폰 인터넷은 자주 끊기므로 사진은 세 번까지 다시 올린다.
export async function putBytes(path, bytes) {
  for (let tries = 1; ; tries++) {
    try {
      return await request('PUT', path, { bytes });
    } catch (error) {
      if (error.status !== 0 || tries === 3) throw error;
      await new Promise((r) => setTimeout(r, tries * 1000));
    }
  }
}
