import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const MAX_LENGTH = 16_000;
const ABOUT_BLOG = /블로그|blog/i;
const ABOUT_WRITING = /글쓰기|말투|문체|스타일|규칙|가이드|style|guide|voice|tone|writing|rule/i;
const SKIP = new Set(['builtin', 'node_modules', 'tmp', 'cache', '.internal']);

export const DEFAULT_RULES = `# 기본 블로그 글쓰기 MD

내 글쓰기 규칙 파일이 없어서 만든 기본 규칙이에요. 이 파일을 고치면 다음 글부터 그대로 따라요.
어사이드에게 "내 말투를 분석해서 나의_블로그_글쓰기.md를 만들어줘"라고 하면 그 파일을 먼저 써요.

## 1. 말투
- 차분한 해요체. 옆 사람에게 말하듯 쓴다.
- 1인칭으로 쓴다. 나를 제3자처럼 부르지 않는다.
- 좋은 건 이유와 함께 분명하게 말한다.
- ㅋㅋ, ㅠㅠ, 이모지는 되도록 쓰지 않는다.

## 2. 글 구조
1. 제목: 장소나 주제 + 내 한마디
2. 서론: 인사와 오늘의 주제를 2~3문장으로
3. 중심: 사진 순서대로 이야기한다. 소제목 2~3개
4. 결론: 나에게 어떤 의미였는지, 누구에게 권하고 싶은지
5. 정보: 확인한 주소, 영업시간, 가격이 있을 때만

## 3. 규칙
- 한 문장에는 한 생각만. 40자 안팎으로 쓴다.
- 한 줄에 한 문장. 2~3문장마다 한 줄 띈다.
- 같은 끝맺음을 연달아 쓰지 않는다.
- 사진마다 적힌 감정을 그 사진 가까이의 문장에 녹인다.
- 말하지 않은 경험과 감상은 지어내지 않는다.
- 남의 후기 문장을 가져다 쓰지 않는다.
`;

function* markdownFiles(dir, depth = 4) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (depth > 0 && !SKIP.has(entry.name)) yield* markdownFiles(path, depth - 1);
    } else if (/\.md$/i.test(entry.name)) yield path;
  }
}

function read(path) {
  try {
    const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
    return text.trim() ? text.slice(0, MAX_LENGTH) : null;
  } catch {
    return null;
  }
}

// 스킬은 파일 이름이 모두 SKILL.md라서 폴더 이름을 본다.
const nameOf = (path) => (basename(path) === 'SKILL.md' ? `${basename(dirname(path))}.md` : basename(path)).normalize('NFC');

// 어사이드가 이 사람을 분석해 만든 규칙 파일을 찾는다. 여러 개면 가장 최근에 고친 것을 쓴다.
export function loadRules({ home, dataDir }) {
  const accounts = join(home, '.aside', 'u');
  let folders = [];
  try { folders = readdirSync(accounts); } catch { /* 아직 없는 PC */ }
  const found = folders
    .flatMap((account) => ['sessions', 'skills', 'memory'].flatMap((part) => [...markdownFiles(join(accounts, account, part))]))
    .filter((path) => ABOUT_BLOG.test(nameOf(path)) && ABOUT_WRITING.test(nameOf(path)))
    .map((path) => ({ path, time: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => b.time - a.time);
  for (const { path } of found) {
    const text = read(path);
    if (text) return { name: nameOf(path), text, isDefault: false };
  }

  const name = '기본_블로그_글쓰기.md';
  const file = join(dataDir, name);
  let text = read(file);
  if (!text) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file, DEFAULT_RULES);
    text = DEFAULT_RULES;
  }
  return { name, text, isDefault: true };
}
