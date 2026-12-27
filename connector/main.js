/* global API_URL, SITE_URL -- 빌드할 때 웹사이트 주소로 바뀐다 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, hostname } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { post, runConnector } from './client.js';
import { loadRules } from './rules.js';
import { newerProgram, programIn } from './update.js';

const asideBin = process.env.ASIDE_BIN ?? join(process.env.LOCALAPPDATA ?? '', 'Aside', 'CLI', 'current', 'aside.exe');
const dataDir = process.env.GEULGAM_DIR ?? join(homedir(), '.geulgam');
const keyFile = join(dataDir, 'device.json');
const UPDATE_CHECK_MS = Number(process.env.GEULGAM_UPDATE_MS ?? 10 * 60_000);

// 두 개가 함께 돌면 같은 글감을 두 번 처리하므로 하나만 켜지게 한다.
function lockOnce() {
  const id = createHash('sha256').update(keyFile.toLowerCase()).digest('hex').slice(0, 16);
  return new Promise((resolve, reject) => {
    const lock = createServer().unref();
    lock.on('error', () => reject(new Error('연결 프로그램이 이미 켜져 있어요.')));
    lock.listen(`\\\\.\\pipe\\geulgam-${id}`, () => resolve(lock));
  });
}

function savedToken() {
  try {
    const saved = JSON.parse(readFileSync(keyFile, 'utf8'));
    return saved.apiUrl === API_URL ? saved.token : null;
  } catch {
    return null;
  }
}

async function askCode() {
  if (!process.stdin.isTTY) throw new Error('연결 코드가 필요해요.');
  const input = createInterface({ input: process.stdin, output: process.stdout });
  const code = await input.question('웹사이트의 "내 PC"에서 만든 연결 코드를 넣고 Enter: ');
  input.close();
  return code;
}

async function pair(code) {
  const { token } = await post(API_URL, '/api/device/pair', { code, name: hostname() });
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(keyFile, JSON.stringify({ apiUrl: API_URL, token }), { mode: 0o600 });
  return token;
}

// 지금 도는 프로그램. 스스로 바뀐 뒤에는 파일이 아니라 바뀐 내용이 기준이다.
function currentProgram() {
  if (globalThis.geulgamProgram) return globalThis.geulgamProgram;
  try { return programIn(readFileSync(process.env.SELF, 'utf8')); } catch { return null; }
}

async function main() {
  const lock = await lockOnce();
  const current = currentProgram();
  let next = null;
  let checkedAt = 0;
  const findUpdate = async () => {
    if (!current || Date.now() - checkedAt < UPDATE_CHECK_MS) return false;
    checkedAt = Date.now();
    next = await newerProgram({ siteUrl: SITE_URL, current });
    return Boolean(next);
  };
  const switchToNext = async () => {
    console.log('새 버전으로 바꿔서 이어 할게요.\n');
    await new Promise((resolve) => lock.close(resolve));
    globalThis.geulgamProgram = next;
    new Function('require', next)(require);
  };
  if (await findUpdate()) return switchToNext();
  console.log(`글감 연결 프로그램\n${SITE_URL}\n이 창을 켜 두면 올린 글감을 어사이드가 써요.\n`);
  let code = process.argv.at(-1).match(/^[A-Za-z0-9]{8}$/)?.[0];
  for (;;) {
    try {
      const token = (!code && savedToken()) || (await pair(code ?? (await askCode())));
      if (code) process.argv.pop(); // 한 번 쓴 코드는 새 버전으로 바뀐 뒤에 다시 쓰지 않는다
      code = undefined;
      await runConnector({ apiUrl: API_URL, siteUrl: SITE_URL, token, aside: [asideBin], rules: () => loadRules({ home: homedir(), dataDir }), shouldStop: findUpdate });
      return switchToNext();
    } catch (error) {
      if (error.status === 401) rmSync(keyFile, { force: true });
      if (!error.status || !process.stdin.isTTY) throw error;
      console.error(error.message);
      code = undefined;
    }
  }
}

main().catch((error) => {
  console.error(error.cause ? '웹사이트에 연결할 수 없어요. 인터넷을 확인해 주세요.' : error.message);
  process.exitCode = 1;
});
