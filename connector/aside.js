import { spawn } from 'node:child_process';

function run([command, ...baseArgs], args, { env, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...baseArgs, ...args], { env, signal, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (s) => (stdout += s));
    child.stderr.setEncoding('utf8').on('data', (s) => (stderr += s));
    child.on('error', reject);
    child.on('close', () => resolve({ stdout, stderr }));
  });
}

// 지시문의 틀은 여기 고정한다. 웹사이트는 글감과 사진만 보낼 수 있다.
export function buildPrompt(job, siteUrl) {
  const page = `${siteUrl}/view.html#${job.viewKey}`;
  return [
    '블로그 웹사이트에서 온 글감입니다. 네이버 블로그에 올릴 글을 써서 글만 돌려주세요. 이 사용자의 글쓰기 규칙을 스킬이나 메모리로 갖고 있다면 그대로 따르세요.',
    job.photoCount
      ? `먼저 ${page} 페이지를 열어 사진 ${job.photoCount}장과 각 사진에 적힌 감정을 확인하고, 다 본 뒤 그 탭을 닫으세요.`
      : '사진은 없습니다.',
    `돌려줄 모양: 첫 줄은 제목만 쓰고, 한 줄 비운 뒤 본문을 쓰세요.${job.photoCount ? ' 사진이 들어갈 자리에는 [사진 1]처럼 한 줄로 적고, 모든 사진을 한 번씩 넣으세요.' : ''} 해시태그는 마지막 줄에 모으세요.`,
    `지켜야 할 것: ${job.photoCount ? '사진 페이지 말고 다른' : '다른'} 사이트를 열지 마세요. 로그인, 글 올리기, 메시지 보내기, 파일 변경은 하지 마세요. 사진과 글감에 없는 가격, 영업시간 같은 사실은 지어내지 마세요.`,
    `글감:\n${job.text}`,
  ].join('\n\n');
}

export async function askAside(prompt, { aside, env = process.env, timeout = '10m', signal, log }) {
  let output;
  try {
    output = await run(aside, ['exec', '--json', '--agent', 'other', '--title', '블로그 웹사이트 요청', '--timeout', timeout, prompt], { env, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    log(`어사이드 실행 실패: ${error.message}`);
    throw new Error('어사이드 명령어 도구를 찾지 못했어요. 이 PC에 설치되어 있는지 확인해 주세요.');
  }
  let reply;
  try {
    reply = JSON.parse(output.stdout);
  } catch {
    log(`어사이드 응답 없음: ${output.stderr.trim()}`);
    throw new Error('어사이드가 답하지 않았어요. 어사이드가 켜져 있는지 확인해 주세요.');
  }
  if (reply.outcome === 'completed') return reply.answer ?? '';
  if (reply.outcome === 'timed_out') {
    // --timeout은 기다리기만 멈추므로 어사이드 작업은 따로 멈춰야 한다.
    await run(aside, ['session', 'stop', reply.session.id], { env }).catch((e) => log(`작업 멈추기 실패: ${e.message}`));
    throw new Error('시간이 너무 오래 걸려 멈췄어요.');
  }
  const reason = typeof reply.error === 'string' ? reply.error : reply.error?.message ?? '이유를 알 수 없음';
  throw new Error(`어사이드가 끝내지 못했어요: ${reason}`);
}
