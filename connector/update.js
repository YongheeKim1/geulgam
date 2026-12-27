// 웹사이트에 새 버전이 올라오면 다시 내려받지 않아도 스스로 바뀐다.
const MARK = `//${'='.repeat(2)}PROGRAM${'='.repeat(2)}`;

// 내려받는 파일에서 프로그램 부분만 꺼낸다. 앞부분은 이것을 켜는 Windows 명령이다.
export function programIn(file) {
  const at = file.lastIndexOf(`\n${MARK}\n`);
  return at < 0 ? null : file.slice(at + 1);
}

export async function newerProgram({ siteUrl, current }) {
  try {
    const res = await fetch(`${siteUrl}/download/geulgam-connector.cmd`, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return null;
    const next = programIn(await res.text());
    if (!next || next === current || !next.slice(MARK.length).trim()) return null;
    new Function('require', next); // 문법이 깨진 파일이면 여기서 걸러진다
    return next;
  } catch {
    return null;
  }
}
