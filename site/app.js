import { get, getBlob, post, putBytes, remove, setSession, signedIn, whenSignedOut } from './api.js';
import { bodyText, parseArticle } from './article.js';

const $ = (id) => document.getElementById(id);
const view = $('view');
const FEELINGS = ['설렘', '편안함', '뿌듯함', '신남', '맛있음', '고마움', '아쉬움', '그리움'];
const MOODS = ['담백하게', '다정하게', '유쾌하게', '꼼꼼하게', '감성적으로'];
const MAX_PHOTOS = 20;
const DRAFT = 'geulgam.draft';

let state = null;
let picked = [];
let drawn = '';
let installPrompt = null;

/* 화면 조각 만들기: 글자는 항상 글자로만 넣는다 */
function h(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false || value === null) continue;
    if (key.startsWith('on') || key === 'value' || key === 'disabled' || key === 'checked') node[key] = value;
    else node.setAttribute(key === 'class' ? 'class' : key, value === true ? '' : value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}
const penOf = (word) => ['', 'pen-b', 'pen-c', 'pen-d'][[...word].reduce((sum, c) => sum + c.codePointAt(0), 0) % 4];
const wordsOf = (text) => text.split(',').map((word) => word.trim()).filter(Boolean);
const marked = (word) => h('mark', { class: penOf(word) }, word);
const dateOf = (time) => new Date(time).toLocaleDateString('ko-KR', { year: 'numeric', month: 'long', day: 'numeric' });

let toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2600);
}
async function busy(button, work) {
  button.disabled = true;
  try { return await work(); }
  catch (error) { toast(error.message); }
  finally { button.disabled = false; }
}

/* 사진: 화면에 가까워질 때만 내려받고, 한 번 받은 것은 다시 쓴다 */
const blobs = new Map();
function photoBlob(id, n) {
  const key = `${id}/${n}`;
  if (!blobs.has(key)) {
    const loading = getBlob(`/api/posts/${id}/photos/${n}`).then((blob) => ({ blob, url: URL.createObjectURL(blob) }));
    loading.catch(() => blobs.delete(key));
    blobs.set(key, loading);
  }
  return blobs.get(key);
}
const nearby = new IntersectionObserver((entries) => {
  for (const { isIntersecting, target } of entries) {
    if (!isIntersecting) continue;
    nearby.unobserve(target);
    photoBlob(target.dataset.post, target.dataset.n).then(({ url }) => { target.src = url; }).catch(() => { target.alt = '사진을 불러오지 못했어요'; });
  }
}, { rootMargin: '600px' });
function savedPhoto(post, n) {
  const feeling = post.photos[n - 1];
  const img = h('img', { alt: feeling ? `사진 ${n}, ${feeling}` : `사진 ${n}`, 'data-post': post.id, 'data-n': n });
  nearby.observe(img);
  return img;
}
function forgetEverything() {
  for (const loading of blobs.values()) loading.then(({ url }) => URL.revokeObjectURL(url)).catch(() => {});
  blobs.clear();
  dropPicked();
  localStorage.removeItem(DRAFT);
  state = null;
}

/* 가입과 로그인: 가입 화면은 초대 링크(#/join/…)로 들어왔을 때만 나온다 */
const inviteInAddress = () => location.hash.match(/^#\/join\/([\w-]+)$/)?.[1];
function drawWelcome() {
  const invite = inviteInAddress();
  const signingUp = Boolean(invite);
  const id = h('input', { id: 'login-id', maxlength: 20, autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false', required: true });
  const password = h('input', { id: 'password', type: 'password', maxlength: 200, autocomplete: signingUp ? 'new-password' : 'current-password', required: true });
  const error = h('p', { class: 'bad field', role: 'alert', hidden: true });
  const submit = h('button', { class: 'main wide' }, signingUp ? '가입하고 시작하기' : '로그인');
  const form = h('form', {
    onsubmit: async (event) => {
      event.preventDefault();
      error.hidden = true;
      submit.disabled = true;
      try {
        const { token } = await post(signingUp ? '/api/signup' : '/api/login', { loginId: id.value, password: password.value, invite });
        setSession(token);
        location.hash = signingUp ? '#/pc' : '#/';
        await refresh();
        route();
      } catch (problem) {
        error.textContent = problem.message;
        error.hidden = false;
      }
      submit.disabled = false;
    },
  },
  h('div', { class: 'field' }, h('label', { for: 'login-id' }, '아이디'), id),
  h('div', { class: 'field' }, h('label', { for: 'password' }, '비밀번호'), password, signingUp && h('p', { class: 'soft small' }, '8자 이상. 비밀번호 찾기가 아직 없으니 꼭 기억해 주세요.')),
  signingUp && h('p', { class: 'soft small field' }, '올린 사진과 글은 이 웹사이트에 저장되고, 내 PC의 어사이드가 쓰는 AI로 전달돼요. 다른 회원에게는 보이지 않지만 운영자는 기술적으로 볼 수 있어요. 언제든 지우거나 탈퇴할 수 있어요.'),
  error, submit);
  show('outside', h('section', { class: 'welcome' },
    h('h1', {}, '사진에 ', h('mark', {}, '감정'), '을 적으면 블로그 글이 돼요'),
    h('p', { class: 'soft' }, signingUp ? '초대를 받으셨네요. 아이디와 비밀번호만 정하면 돼요.' : '내 PC의 어사이드가 내 글쓰기 규칙대로 써서 여기로 보내줘요.'),
    form,
    signingUp ? h('a', { class: 'back', href: '#/' }, '이미 계정이 있어요') : h('p', { class: 'soft small field' }, '가입은 초대 링크를 받은 분만 할 수 있어요.')));
}

/* 글 목록 */
const waitingText = (post) => (post.status === 'running'
  ? (state.device?.online ? '어사이드가 쓰고 있어요' : 'PC 연결이 끊겼어요. 다시 켜면 이어서 써요')
  : (state.device?.online ? '어사이드에 전달하고 있어요' : 'PC를 켜면 쓰기 시작해요'));

/* 네이버에 올리는 상태 */
const isBusy = ({ status }) => status === 'waiting' || status === 'running';
const naverWord = (mode) => (mode === 'publish' ? '발행' : '임시저장');
function naverText({ mode, status }) {
  if (status === 'done') return `네이버에 ${naverWord(mode)}했어요`;
  if (status === 'failed') return `네이버에 ${naverWord(mode)}하지 못했어요`;
  if (state.device?.outdated) return '연결 프로그램을 새로 받으면 네이버에 올려요';
  if (!state.device?.online) return `PC를 켜면 네이버에 ${naverWord(mode)}해요`;
  return `네이버에 ${naverWord(mode)}하고 있어요`;
}
function naverPanel({ id, naver }) {
  const send = (mode, label, main) => h('button', { class: main ? 'main' : '', onclick: async (event) => {
    if (mode === 'publish' && !confirm('네이버 블로그에 바로 공개할까요?')) return;
    await busy(event.currentTarget, async () => { await post(`/api/posts/${id}/naver`, { mode }); await refresh(); keepFresh(); });
  } }, label);
  const choices = () => h('div', { class: 'pair' }, send('draft', '네이버에 임시저장', true), send('publish', '바로 발행'));
  if (!naver) return h('section', { class: 'naver' }, h('p', {}, '이 글과 사진을 네이버 블로그로 보낼 수 있어요.'), choices());
  if (isBusy(naver)) return h('section', { class: 'naver working' }, h('p', {}, h('mark', {}, naverText(naver))), state.device?.outdated && h('a', { href: '#/pc' }, '연결 프로그램 새로 받기'));
  if (naver.status === 'failed') return h('section', { class: 'naver' }, h('p', { class: 'bad' }, `${naverText(naver)}. ${naver.error}`), choices());
  return h('section', { class: 'naver' }, h('p', {}, h('strong', {}, naverText(naver))),
    naver.mode === 'publish'
      ? h('a', { class: 'button', href: naver.url ?? 'https://blog.naver.com/', target: '_blank', rel: 'noopener noreferrer' }, '발행된 글 보기')
      : [h('p', { class: 'soft small' }, '네이버 글쓰기 화면 위쪽의 저장 목록에서 열어 확인하고 발행하세요.'),
        h('a', { class: 'button', href: 'https://blog.naver.com/GoBlogWrite.naver', target: '_blank', rel: 'noopener noreferrer' }, '네이버 글쓰기 열기')]);
}

// 옛 연결 프로그램은 글만 쓸 줄 안다. 글감을 올리기 전에 알 수 있게 어디서나 보여준다.
const connectorFile = (label) => h('a', { class: 'button main', href: 'download/geulgam-connector.cmd', download: 'geulgam-connector.cmd' }, label);
const outdatedTip = () => state.device?.outdated && h('div', { class: 'tip' },
  h('span', {}, h('strong', {}, '지금은 글만 쓰고 네이버에는 못 올려요. '), 'PC에서 켜 둔 연결 프로그램 창을 닫고, 새 파일을 받아 열어 주세요. 코드는 다시 넣지 않아도 돼요.'), connectorFile('받기'));

function drawFeed() {
  if (!state.posts.length) {
    show('listing', h('section', { class: 'empty' },
      h('h1', {}, '아직 쓴 글이 없어요'),
      h('p', { class: 'soft' }, state.device ? '사진 몇 장과 한 줄이면 충분해요.' : '먼저 내 PC를 연결하면 올린 글감이 바로 글이 돼요.'),
      state.device ? h('a', { class: 'button main', href: '#/new' }, '첫 글감 올리기') : h('a', { class: 'button main', href: '#/pc' }, '내 PC 연결하기')));
    return;
  }
  show('listing',
    outdatedTip(),
    installPrompt && !localStorage.getItem('geulgam.no-install') && h('div', { class: 'tip' }, '홈 화면에 두고 앱처럼 쓸 수 있어요.', h('span', {}, h('button', { onclick: install }, '설치'), h('button', { 'aria-label': '안내 닫기', onclick: () => { localStorage.setItem('geulgam.no-install', '1'); redraw(); } }, '닫기'))),
    h('div', { class: 'feed' }, state.posts.map((post) => {
      const article = post.answer === null ? null : parseArticle(post.answer, post.photos.length);
      const excerpt = article?.blocks.find((block) => block.type === 'text')?.text;
      const working = post.status === 'waiting' || post.status === 'running';
      return h('a', { class: 'entry', href: `#/post/${post.id}` },
        post.photos.length > 0 && h('div', { class: 'cover' }, savedPhoto(post, 1), post.photos.length > 1 && h('span', { class: 'count' }, `사진 ${post.photos.length}장`)),
        h('h2', {}, article?.title ?? post.topic),
        working && h('p', { class: 'excerpt working' }, h('mark', {}, waitingText(post))),
        post.status === 'failed' && h('p', { class: 'excerpt bad' }, '끝내지 못했어요. 눌러서 다시 맡길 수 있어요.'),
        excerpt && h('p', { class: 'excerpt' }, excerpt),
        post.naver && h('p', { class: `small ${post.naver.status === 'failed' ? 'bad' : isBusy(post.naver) ? 'working' : 'soft'}` }, isBusy(post.naver) ? h('mark', {}, naverText(post.naver)) : naverText(post.naver)),
        h('p', { class: 'meta' }, dateOf(post.createdAt), [...new Set(post.photos.flatMap(wordsOf))].slice(0, 3).map(marked)));
    })));
}

/* 글 읽기 */
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { toast('복사하지 못했어요. 글을 길게 눌러 복사해 주세요.'); }
}
async function savePhotos(post, order) {
  const files = await Promise.all(order.map(async (n, i) => {
    const { blob } = await photoBlob(post.id, n);
    return new File([blob], `${String(i + 1).padStart(2, '0')}-사진${n}.${blob.type.split('/')[1].replace('jpeg', 'jpg')}`, { type: blob.type });
  }));
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files })) {
    await navigator.share({ files }).catch((error) => { if (error.name !== 'AbortError') throw new Error('사진을 저장하지 못했어요. 사진을 길게 눌러 저장해 주세요.'); });
    return;
  }
  for (const file of files) {
    const url = URL.createObjectURL(file);
    h('a', { href: url, download: file.name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    await new Promise((r) => setTimeout(r, 250));
  }
}

function drawPost(id) {
  const saved = state.posts.find((item) => item.id === id);
  const back = h('a', { class: 'back', href: '#/' }, '← 내 글');
  if (!saved) return show('reading', back, h('h1', {}, '없는 글이에요'));
  const erase = h('button', { class: 'text-button', onclick: async (event) => {
    if (!confirm('이 글과 사진을 지울까요? 되돌릴 수 없어요.')) return;
    await busy(event.currentTarget, async () => { await remove(`/api/posts/${id}`); await refresh(); location.hash = '#/'; toast('지웠어요.'); });
  } }, '글과 사진 지우기');
  const brief = h('section', { class: 'brief' }, h('p', { class: 'label' }, '내가 보낸 글감'),
    h('p', { class: 'soft' }, [saved.topic, saved.direction, saved.mood].filter(Boolean).join('\n')), erase);

  if (saved.answer === null) {
    const failed = saved.status === 'failed';
    return show('reading', back, h('article', { class: 'article' },
      h('h1', {}, saved.topic),
      failed ? h('p', { class: 'bad' }, saved.error) : h('p', { class: 'working' }, h('mark', {}, waitingText(saved))),
      failed && h('button', { class: 'main wide field', onclick: (event) => busy(event.currentTarget, async () => { await post(`/api/posts/${id}/retry`); await refresh(); }) }, '다시 맡기기'),
      h('div', { class: 'body' }, saved.photos.map((_, i) => figure(saved, i + 1))), brief));
  }

  const article = parseArticle(saved.answer, saved.photos.length);
  const order = article.blocks.filter((block) => block.type === 'photo').map((block) => block.n);
  const title = article.title ?? saved.topic;
  show('reading', back,
    h('article', { class: 'article' },
      h('h1', {}, title),
      h('p', { class: 'soft small' }, dateOf(saved.createdAt)),
      naverPanel(saved),
      h('div', { class: 'body' },
        article.blocks.map((block) => (block.type === 'photo' ? figure(saved, block.n) : h(block.type === 'heading' ? 'h2' : 'p', {}, block.text))),
        article.tags.length > 0 && h('p', { class: 'tags' }, article.tags.join(' '))),
      brief),
    h('div', { class: 'bottom' }, h('div', { class: 'actions' },
      h('button', { onclick: () => copy(title, '제목을 복사했어요.') }, '제목 복사'),
      h('button', { class: 'main', onclick: () => copy(bodyText(article), '본문을 복사했어요.') }, '본문 복사'),
      h('button', { disabled: !order.length, onclick: (event) => busy(event.currentTarget, () => savePhotos(saved, order)) }, '사진 저장'))));
}
function figure(post, n) {
  const feeling = post.photos[n - 1];
  return h('figure', {}, h('div', { class: 'shot' }, savedPhoto(post, n)), feeling && h('figcaption', {}, wordsOf(feeling).flatMap((word, i) => [i > 0 && ' ', marked(word)])));
}

/* 글감 쓰기 */
function dropPicked() {
  for (const photo of picked) URL.revokeObjectURL(photo.url);
  picked = [];
}
// 다시 그려서 올리면 용량이 줄고, 사진에 든 위치 정보도 지워진다.
async function shrink(file) {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, 2048 / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
  if (!blob) throw new Error('empty');
  return blob;
}
// 단추로 고르거나 직접 적는 칸. 고른 말은 칸에 그대로 들어간다.
function wordPicker({ words, value, label, placeholder, onchange }) {
  const input = h('input', { value, maxlength: 200, placeholder, 'aria-label': label });
  const parts = () => wordsOf(input.value);
  const buttons = words.map((word) => h('button', { type: 'button', class: penOf(word), onclick: () => {
    const now = parts();
    input.value = (now.includes(word) ? now.filter((other) => other !== word) : [...now, word]).join(', ');
    update();
  } }, word));
  const update = () => {
    const now = parts();
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', now.includes(words[i])));
    onchange(input.value.trim());
  };
  input.oninput = update;
  update();
  return h('div', {}, h('div', { class: 'chips' }, buttons), input);
}

function drawNew() {
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem(DRAFT)) ?? {}; } catch { /* 처음 쓰는 글감 */ }
  const keep = (change) => { draft = { ...draft, ...change }; localStorage.setItem(DRAFT, JSON.stringify(draft)); };
  const shots = h('div', { class: 'shots' });
  const pickerText = h('span', {});
  const file = h('input', { type: 'file', accept: 'image/*', multiple: true, 'aria-label': '사진 고르기' });
  const picker = h('label', { class: 'picker' }, pickerText, file);

  const drawShots = () => {
    shots.replaceChildren(...picked.map((photo, i) => {
      const move = (to) => { picked.splice(to, 0, ...picked.splice(i, 1)); drawShots(); };
      return h('div', { class: 'shot-card' },
        h('div', { class: 'shot' }, h('img', { src: photo.url, alt: `고른 사진 ${i + 1}` })),
        h('div', { class: 'tools' }, h('strong', {}, `사진 ${i + 1}`),
          i > 0 && h('button', { type: 'button', 'aria-label': `사진 ${i + 1} 앞으로`, onclick: () => move(i - 1) }, '↑'),
          i < picked.length - 1 && h('button', { type: 'button', 'aria-label': `사진 ${i + 1} 뒤로`, onclick: () => move(i + 1) }, '↓'),
          h('button', { type: 'button', 'aria-label': `사진 ${i + 1} 빼기`, onclick: () => { URL.revokeObjectURL(photo.url); picked.splice(i, 1); drawShots(); } }, '빼기')),
        wordPicker({ words: FEELINGS, value: photo.feeling, label: `사진 ${i + 1}의 감정`, placeholder: '이 사진의 감정을 직접 적어도 돼요', onchange: (feeling) => { photo.feeling = feeling; } }));
    }));
    picker.classList.toggle('more', picked.length > 0);
    picker.hidden = picked.length >= MAX_PHOTOS;
    pickerText.replaceChildren(...(picked.length ? ['사진 더 고르기'] : [h('strong', {}, '사진 고르기'), h('br'), h('span', { class: 'soft small' }, `최대 ${MAX_PHOTOS}장. 위치 정보는 지우고 올려요.`)]));
  };
  file.onchange = async () => {
    const files = [...file.files];
    file.value = '';
    for (const [i, one] of files.entries()) {
      if (picked.length >= MAX_PHOTOS) { toast(`사진은 ${MAX_PHOTOS}장까지 올릴 수 있어요.`); break; }
      pickerText.textContent = `사진 준비 중 ${i + 1}/${files.length}`;
      try { const blob = await shrink(one); picked.push({ blob, url: URL.createObjectURL(blob), feeling: '' }); }
      catch { toast(`${one.name}을 열지 못했어요. JPG나 PNG로 올려 주세요.`); }
    }
    drawShots();
  };

  const topic = h('input', { id: 'topic', maxlength: 500, value: draft.topic ?? '', placeholder: '예: 성수동 카페에서 보낸 오후', required: true, oninput: () => keep({ topic: topic.value }) });
  const direction = h('textarea', { id: 'direction', maxlength: 2000, placeholder: '예: 조용히 작업하기 좋다는 점 위주로. 콘센트가 많고 주말엔 붐벼요.', oninput: () => keep({ direction: direction.value }) });
  direction.value = draft.direction ?? '';
  const submit = h('button', { class: 'main wide' }, '글쓰기 맡기기');
  // 실수로 공개되지 않게, 새 글감은 언제나 임시저장이 골라진 채로 시작한다.
  let naver = 'draft';
  const naverChoice = (value, title, note) => h('label', { class: 'choice' },
    h('input', { type: 'radio', name: 'naver', value, checked: value === naver, onchange: () => { naver = value; } }),
    h('span', {}, h('strong', {}, title), h('span', { class: 'soft small' }, note)));

  const form = h('form', { onsubmit: async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    await busy(submit, async () => {
      try {
        const { id } = await post('/api/posts', { topic: topic.value, direction: direction.value, mood: draft.mood ?? '', naver, photos: picked.map(({ feeling }) => ({ feeling })) });
        for (const [i, { blob }] of picked.entries()) {
          submit.textContent = `사진 올리는 중 ${i + 1}/${picked.length}`;
          await putBytes(`/api/posts/${id}/photos/${i + 1}`, blob);
        }
        await post(`/api/posts/${id}/send`);
        dropPicked();
        localStorage.removeItem(DRAFT);
        await refresh();
        location.hash = '#/';
        toast(state?.device?.online ? '어사이드에 맡겼어요.' : '저장했어요. PC를 켜면 쓰기 시작해요.');
      } finally { submit.textContent = '글쓰기 맡기기'; }
    });
  } },
  h('div', { class: 'field' }, h('p', { class: 'label' }, '사진과 감정'), shots, picker),
  h('div', { class: 'field' }, h('label', { for: 'topic' }, '무엇에 대한 글인가요?'), topic),
  h('div', { class: 'field' }, h('label', { for: 'direction' }, '어떤 방향으로 쓸까요? ', h('span', { class: 'soft small' }, '안 적어도 돼요')), direction),
  h('div', { class: 'field' }, h('p', { class: 'label' }, '전체 느낌'), wordPicker({ words: MOODS, value: draft.mood ?? '', label: '전체 느낌', placeholder: '직접 적어도 돼요', onchange: (mood) => keep({ mood }) })),
  h('fieldset', { class: 'field' }, h('legend', { class: 'label' }, '다 쓰면 네이버 블로그에'),
    naverChoice('draft', '임시저장', '네이버에서 확인한 뒤 직접 발행해요.'),
    naverChoice('publish', '바로 발행', '확인하지 않고 바로 공개돼요.')),
  h('div', { class: 'bottom' }, submit));

  drawShots();
  show('writing', h('a', { class: 'back', href: '#/' }, '← 내 글'), h('h1', {}, '새 글감'), outdatedTip(), writingTips(), form);
}

/* 새 글감을 적기 전에 펼쳐 보는 작성 팁 */
const WRITING_TIPS = [
  ['직접 겪은 일을 적어요', '언제, 어디서, 무엇을 했는지.'],
  ['검색할 때 칠 말을 넣어요', '"무엇에 대한 글" 칸에 적어요. 예: 원주 보릿고개 웨이팅, 이벤트 41 원인'],
  ['결론을 먼저 알려 줘요', '좋았는지, 어떻게 해결했는지 한 줄로.'],
  ['숫자를 적어요', '가격, 기다린 시간, 프로그램 버전. 어사이드가 확인하지 못한 사실은 글에서 빠지거나 [확인 필요]로 남아요.'],
  ['아쉬운 점도 적어요', '불편했던 것, 해 봤는데 안 됐던 방법.'],
  ['받은 게 있으면 꼭 알려요', '돈, 물건, 할인을 받았다면 글 앞부분에 #협찬 표시가 있어야 해요.'],
  ['개인정보는 가려요', '사진과 화면 속 이름, 전화번호, 컴퓨터 이름.'],
];
const writingTips = () => h('details', { class: 'howto' },
  h('summary', {}, '작성 팁 보기'),
  h('ul', {}, WRITING_TIPS.map(([title, note]) => h('li', {}, h('strong', {}, title), h('span', { class: 'soft small' }, note)))));

/* 초대: 주인에게만 보인다 */
function invitePanel() {
  const made = h('div', {});
  const make = h('button', { onclick: () => busy(make, async () => {
    const { code } = await post('/api/invites');
    const link = `${location.origin}${location.pathname}#/join/${code}`;
    const shareable = matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ url: link });
    make.textContent = '다른 링크 만들기';
    made.replaceChildren(
      h('input', { value: link, readonly: true, 'aria-label': '초대 링크', onfocus: (event) => event.currentTarget.select() }),
      h('button', { class: 'main wide', onclick: () => (shareable ? navigator.share({ title: '글감 초대', url: link }).catch(() => {}) : copy(link, '초대 링크를 복사했어요.')) }, shareable ? '초대 링크 보내기' : '초대 링크 복사'));
  }) }, '초대 링크 만들기');
  return h('section', { class: 'panel' }, h('h2', {}, '초대하기'),
    h('p', { class: 'soft' }, '링크 하나로 한 명만 가입할 수 있어요. 7일이 지나면 못 써요.'), made, make);
}

/* 내 PC와 계정 */
async function install() {
  installPrompt?.prompt();
  await installPrompt?.userChoice;
  installPrompt = null;
  redraw();
}
function drawPc() {
  const { device, member } = state;
  const code = h('p', { class: 'code', hidden: true });
  const codeHint = h('p', { class: 'soft small', hidden: true }, '10분 동안 한 번만 쓸 수 있어요.');
  const guide = h('ol', { class: 'steps' },
    h('li', {}, h('strong', {}, '어사이드가 설치된 PC에서 이 웹사이트를 여세요'), h('p', { class: 'soft small' }, location.origin + location.pathname)),
    h('li', {}, h('strong', {}, '연결 프로그램을 내려받아 여세요'),
      h('p', { class: 'soft small' }, 'Windows가 경고하면 내용을 확인하고 실행을 누르세요. 이 창이 켜져 있는 동안 글을 써요. 어사이드 명령어 도구(CLI)도 필요해요.'),
      h('a', { class: 'button', href: 'download/geulgam-connector.cmd', download: 'geulgam-connector.cmd' }, '연결 프로그램 받기')),
    h('li', {}, h('strong', {}, '연결 코드를 프로그램에 넣으세요'), h('br'),
      h('button', { onclick: (event) => busy(event.currentTarget, async () => { code.textContent = (await post('/api/pairing-codes')).code; code.hidden = codeHint.hidden = false; }) }, '연결 코드 만들기'), code, codeHint));
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const isIphone = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

  show('listing-narrow',
    h('h1', {}, '내 PC'),
    h('section', { class: 'panel' },
      device
        ? [h('h2', {}, device.name, ' ', h('mark', { class: device.online ? '' : 'pen-d' }, device.online ? '온라인' : '오프라인')),
          outdatedTip(),
          device.rules && h('p', { class: 'soft' }, '글쓰기 규칙: ', h('strong', {}, device.rules)),
          h('p', { class: 'soft' }, device.online ? '글감을 올리면 바로 쓰기 시작해요.' : 'PC에서 연결 프로그램을 켜면 자동으로 다시 연결돼요. 그동안 올린 글감은 기다려요.'),
          h('details', {}, h('summary', { class: 'soft' }, '다른 PC 연결하기'), h('div', { class: 'field' }, guide)),
          h('button', { class: 'text-button', onclick: async (event) => { if (confirm('이 PC의 연결을 끊을까요? 다시 쓰려면 새 코드가 필요해요.')) await busy(event.currentTarget, async () => { await post('/api/disconnect-pc'); await refresh(); }); } }, 'PC 연결 끊기')]
        : [h('h2', {}, '어사이드가 있는 PC를 연결하세요'), guide]),
    !standalone && (installPrompt || isIphone) && h('section', { class: 'panel' }, h('h2', {}, '앱처럼 쓰기'),
      installPrompt ? h('button', { onclick: install }, '홈 화면에 설치') : h('p', { class: 'soft' }, 'Safari 아래쪽의 공유 단추를 누르고 "홈 화면에 추가"를 고르세요.')),
    state.owner && invitePanel(),
    h('section', { class: 'panel' }, h('h2', {}, '계정'), h('p', { class: 'soft' }, member),
      h('button', { onclick: (event) => busy(event.currentTarget, async () => { await post('/api/logout'); setSession(null); forgetEverything(); route(); }) }, '로그아웃'),
      h('details', {}, h('summary', { class: 'soft' }, '탈퇴하기'), leaveForm())));
}
function leaveForm() {
  const password = h('input', { id: 'leave-password', type: 'password', autocomplete: 'current-password', required: true });
  const submit = h('button', { class: 'bad' }, '모두 지우고 탈퇴');
  return h('form', { onsubmit: (event) => {
    event.preventDefault();
    busy(submit, async () => { await post('/api/leave', { password: password.value }); setSession(null); forgetEverything(); route(); toast('탈퇴했어요.'); });
  } }, h('p', { class: 'soft small field' }, '올린 사진과 글이 모두 지워지고 되돌릴 수 없어요.'), h('div', { class: 'field' }, h('label', { for: 'leave-password' }, '비밀번호'), password), h('div', { class: 'field' }, submit));
}

/* 화면 바꾸기 */
function show(kind, ...children) {
  document.body.className = kind;
  $('top').hidden = kind === 'outside';
  view.replaceChildren(...children.flat().filter(Boolean));
}
function draw() {
  const path = location.hash.slice(1) || '/';
  const id = path.match(/^\/post\/(\d+)$/)?.[1];
  const tab = path === '/new' ? 'new' : path === '/pc' ? 'pc' : 'feed';
  for (const link of document.querySelectorAll('#tabs a')) link.toggleAttribute('aria-current', link.dataset.tab === tab);
  if (id) drawPost(Number(id));
  else if (path === '/new') drawNew();
  else if (path === '/pc') drawPc();
  else drawFeed();
}
function redraw() {
  // 글감을 쓰는 중에는 다시 그리지 않아야 적던 내용이 남는다.
  if (state && location.hash !== '#/new') draw();
}
function route() {
  if (!signedIn()) return drawWelcome();
  if (!state) return show('listing', h('p', { class: 'soft empty' }, '불러오는 중'));
  // 로그인이 풀린 기록만 남은 사람은 초대 링크로 가입할 수 있어야 하므로, 로그인을 확인한 뒤에만 옮긴다.
  if (inviteInAddress()) return location.replace('#/');
  draw();
  scrollTo(0, 0);
}

async function refresh() {
  if (!signedIn()) return;
  const before = state;
  try {
    const next = await get('/api/state');
    if (!signedIn()) return;
    state = next;
    $('notice').hidden = true;
  } catch (error) {
    if (error.status === 401) return;
    $('notice').textContent = `${error.message} 연결되면 자동으로 이어져요.`;
    $('notice').hidden = false;
    return;
  }
  $('dot').className = state.device?.online ? 'dot on' : 'dot';
  if (before && state.posts.some((now) => now.status === 'done' && before.posts.some((old) => old.id === now.id && old.status !== 'done'))) toast('글이 도착했어요.');
  const arrived = before && state.posts.find((now) => now.naver?.status === 'done' && before.posts.some((old) => old.id === now.id && old.naver?.status !== 'done'));
  if (arrived) toast(`${naverText(arrived.naver)}.`);
  const snapshot = JSON.stringify(state);
  if (snapshot === drawn) return;
  drawn = snapshot;
  if (before) redraw(); else route();
}

// 쓰는 중이거나 PC를 연결하는 중에는 자주, 아니면 가끔 확인한다. 화면이 꺼져 있으면 쉰다.
let timer;
async function keepFresh() {
  clearTimeout(timer);
  if (document.hidden) return;
  await refresh();
  const active = location.hash === '#/pc' ? !state?.device?.online : state?.posts.some((item) => isBusy(item) || (item.naver && isBusy(item.naver)));
  clearTimeout(timer);
  timer = setTimeout(keepFresh, active ? 2500 : 20_000);
}

whenSignedOut(() => { forgetEverything(); route(); });
addEventListener('hashchange', () => { route(); view.focus({ preventScroll: true }); keepFresh(); });
document.addEventListener('visibilitychange', keepFresh);
addEventListener('online', keepFresh);
addEventListener('beforeinstallprompt', (event) => { event.preventDefault(); installPrompt = event; redraw(); });
navigator.serviceWorker?.register('sw.js').catch((error) => console.warn('오프라인 준비를 못 했어요.', error.message));
route();
keepFresh();
