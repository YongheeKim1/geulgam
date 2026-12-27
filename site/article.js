// 어사이드가 보낸 글을 화면에 그릴 수 있는 조각으로 나눈다.
const PHOTO = /\[\s*사진\s*(\d+)\s*\]/;
const TAG_LINE = /^#[^\s#]+(\s+#[^\s#]+)*$/;
const plain = (line) => line.replace(/\*\*(.+?)\*\*/g, '$1').trim();

export function parseArticle(answer, photoCount) {
  const lines = answer.replace(/\r/g, '').trim().split('\n').map((line) => line.trim());
  const isTitle = lines.length > 1 && lines[0].length <= 70 && !PHOTO.test(lines[0]) && !TAG_LINE.test(lines[0]);
  const title = isTitle ? plain(lines.shift().replace(/^#+\s+/, '')) : null;

  const blocks = [];
  const tags = [];
  const placed = new Set();
  let paragraph = [];
  const endParagraph = () => {
    if (paragraph.length) blocks.push({ type: 'text', text: paragraph.join('\n') });
    paragraph = [];
  };
  for (const line of lines) {
    if (TAG_LINE.test(line)) {
      endParagraph();
      tags.push(...line.split(/\s+/));
    } else if (/^#+\s+/.test(line)) {
      endParagraph();
      blocks.push({ type: 'heading', text: plain(line.replace(/^#+\s+/, '')) });
    } else if (!line) {
      endParagraph();
    } else {
      // 나누면 글, 사진 번호, 글, 사진 번호… 순서가 된다.
      line.split(new RegExp(PHOTO, 'g')).forEach((part, i) => {
        if (i % 2 === 0) {
          if (part.trim()) paragraph.push(plain(part));
          return;
        }
        endParagraph();
        const n = Number(part);
        if (n >= 1 && n <= photoCount && !placed.has(n)) blocks.push({ type: 'photo', n });
        placed.add(n);
      });
    }
  }
  endParagraph();

  const missing = Array.from({ length: photoCount }, (_, i) => i + 1).filter((n) => !placed.has(n)).map((n) => ({ type: 'photo', n }));
  const somePlaced = blocks.some((block) => block.type === 'photo');
  return { title, blocks: somePlaced ? [...blocks, ...missing] : [...missing, ...blocks], tags };
}

export function bodyText({ blocks, tags }) {
  const parts = blocks.map((block) => (block.type === 'photo' ? `[사진 ${block.n}]` : block.text));
  if (tags.length) parts.push(tags.join(' '));
  return parts.join('\n\n');
}
