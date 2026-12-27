import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadRules } from '../connector/rules.js';
import { tempDir } from '../testing/helpers.js';

function pc(t) {
  const home = tempDir(t);
  const put = (path, text, minutesAgo = 0) => {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    const when = new Date(Date.now() - minutesAgo * 60_000);
    utimesSync(file, when, when);
  };
  return { home, put, load: () => loadRules({ home, dataDir: join(home, '.geulgam') }) };
}

test('the writing rules Aside made for this person are used', (t) => {
  const { put, load } = pc(t);
  put('.aside/u/0/sessions/2026-12-28_abc/artifacts/나의_블로그_글쓰기.md', '내 말투');
  assert.deepEqual(load(), { name: '나의_블로그_글쓰기.md', text: '내 말투', isDefault: false });
});

test('a Korean name saved by a Mac is recognised too', (t) => {
  const { put, load } = pc(t);
  put(`.aside/u/0/memory/user/${'블로그 말투'.normalize('NFD')}.md`, '내 말투');
  assert.equal(load().name, '블로그 말투.md');
});

test('the newest rules win when there are several', (t) => {
  const { put, load } = pc(t);
  put('.aside/u/0/sessions/old/artifacts/나의_블로그_글쓰기.md', '예전', 60);
  put('.aside/u/0/skills/my-blog-style/blog-style.md', '최신', 1);
  assert.equal(load().text, '최신');
});

test('articles, built-in skills and unrelated notes are not mistaken for rules', (t) => {
  const { put, load } = pc(t);
  put('.aside/u/0/sessions/a/artifacts/블로그_카페_초안.md', '글');
  put('.aside/u/0/skills/builtin/x/blog-writing.md', '기본 제공');
  put('.aside/u/0/memory/USER.md', '메모');
  put('.aside/u/0/sessions/a/artifacts/나의_블로그_글쓰기.md', '   ');
  assert.equal(load().isDefault, true);
});

test('without any rules a default file is written once and then kept as edited', (t) => {
  const { home, load } = pc(t);
  const first = load();
  assert.equal(first.isDefault, true);
  const file = join(home, '.geulgam', '기본_블로그_글쓰기.md');
  assert.equal(readFileSync(file, 'utf8'), first.text);
  assert.match(first.text, /말투[\s\S]*글 구조[\s\S]*규칙/);
  writeFileSync(file, '내가 고친 규칙');
  assert.equal(load().text, '내가 고친 규칙');
  assert.ok(existsSync(file));
});

test('very long rules are cut so the request still fits', (t) => {
  const { put, load } = pc(t);
  put('.aside/u/0/memory/블로그_규칙.md', '가'.repeat(50_000));
  assert.ok(load().text.length <= 16_000);
});
