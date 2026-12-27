// 글을 쓰는 동안에만 열리는 사진 페이지. 어사이드가 여기서 사진과 감정을 본다.
import { API_URL } from './config.js';

const main = document.getElementById('photos');
const base = `${API_URL}/api/view/${encodeURIComponent(location.hash.slice(1))}`;
try {
  const res = await fetch(base);
  if (!res.ok) throw new Error();
  const { photos } = await res.json();
  document.title = `사진 ${photos.length}장`;
  main.replaceChildren(...photos.flatMap((feeling, i) => {
    const heading = document.createElement('h2');
    heading.textContent = `사진 ${i + 1}`;
    const text = document.createElement('p');
    text.textContent = `감정: ${feeling || '적지 않음'}`;
    const image = document.createElement('img');
    image.src = `${base}/${i + 1}`;
    image.alt = `사진 ${i + 1}`;
    image.style.cssText = 'display:block;max-width:100%;max-height:80vh;margin:8px 0 32px';
    return [heading, text, image];
  }));
} catch {
  main.textContent = '사진을 볼 수 없어요. 글쓰기가 끝났거나 주소가 틀렸어요.';
}
