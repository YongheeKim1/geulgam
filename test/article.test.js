import test from 'node:test';
import assert from 'node:assert/strict';
import { bodyText, parseArticle } from '../site/article.js';

const ANSWER = `# 비 오는 날의 카페

창가에 앉았다.
빗소리가 **좋았다**.

[사진 2]

## 메뉴

라떼를 마셨다. [사진 1] 다시 오고 싶다.

#성수카페 #비오는날`;

test('an answer becomes a title, text, photos in place and tags', () => {
  assert.deepEqual(parseArticle(ANSWER, 2), {
    title: '비 오는 날의 카페',
    blocks: [
      { type: 'text', text: '창가에 앉았다.\n빗소리가 좋았다.' },
      { type: 'photo', n: 2 },
      { type: 'heading', text: '메뉴' },
      { type: 'text', text: '라떼를 마셨다.' },
      { type: 'photo', n: 1 },
      { type: 'text', text: '다시 오고 싶다.' },
    ],
    tags: ['#성수카페', '#비오는날'],
  });
});

test('photos the answer never placed still appear', () => {
  assert.deepEqual(parseArticle('제목\n\n본문', 2).blocks, [{ type: 'photo', n: 1 }, { type: 'photo', n: 2 }, { type: 'text', text: '본문' }]);
  assert.deepEqual(parseArticle('제목\n\n[사진 2]\n\n본문', 3).blocks.map((b) => b.n ?? b.text), [2, '본문', 1, 3]);
});

test('a photo is shown once and unknown photo numbers are ignored', () => {
  assert.deepEqual(parseArticle('제목\n\n[사진 1]\n본문\n[사진 1]\n[사진 9]', 1).blocks, [{ type: 'photo', n: 1 }, { type: 'text', text: '본문' }]);
});

test('an answer without a title line keeps all of its text', () => {
  assert.deepEqual(parseArticle('한 문장짜리 답이에요.', 0), { title: null, blocks: [{ type: 'text', text: '한 문장짜리 답이에요.' }], tags: [] });
  const long = '가'.repeat(80);
  assert.equal(parseArticle(`${long}\n\n둘째 문단`, 0).title, null);
});

test('copied body text keeps photo places and tags but not the title', () => {
  assert.equal(bodyText(parseArticle(ANSWER, 2)), '창가에 앉았다.\n빗소리가 좋았다.\n\n[사진 2]\n\n메뉴\n\n라떼를 마셨다.\n\n[사진 1]\n\n다시 오고 싶다.\n\n#성수카페 #비오는날');
});
