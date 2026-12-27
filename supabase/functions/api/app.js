import { Buffer } from 'node:buffer';
import { checkPassword, hashPassword } from './passwords.js';
import { openStore } from './store.js';

const MINUTE = 60_000;
const MAX_JSON = 100 * 1024;
const MAX_PHOTO = 5 * 1024 * 1024;
const MAX_PHOTOS = 20;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function photoType(data) {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png';
  if (data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

async function readBytes(req, limit, message) {
  if (Number(req.headers.get('content-length')) > limit) throw new HttpError(413, message);
  const bytes = Buffer.from(await req.arrayBuffer());
  if (bytes.length > limit) throw new HttpError(413, message);
  return bytes;
}

async function readJson(req) {
  const bytes = await readBytes(req, MAX_JSON, '내용이 너무 길어요.');
  try {
    const body = JSON.parse(bytes.toString('utf8'));
    if (body && typeof body === 'object') return body;
  } catch { /* 아래에서 알린다 */ }
  throw new HttpError(400, '요청을 읽지 못했어요.');
}

const cleanText = (value, max) => String(value ?? '').trim().slice(0, max);
const cleanLoginId = (value) => String(value ?? '').normalize('NFC').trim().toLowerCase();
const photo = ({ type, data }, cache) => new Response(data, { headers: { 'content-type': type, 'cache-control': cache, vary: 'Authorization, Origin' } });

export async function createApi({
  db,
  siteOrigins = [],
  pollWaitMs = 20_000,
  pollCheckMs = 1_000,
  onlineWindowMs = 40_000,
  codeTtlMs = 10 * MINUTE,
  sessionTtlMs = 60 * 24 * 60 * MINUTE,
  inviteTtlMs = 7 * 24 * 60 * MINUTE,
  ownerCode,
  maxSignups = 20,
  maxMemberBytes = 200 * 1024 * 1024,
}) {
  const store = await openStore(db, { codeTtlMs, sessionTtlMs, inviteTtlMs, ownerCode });

  const bearer = (req) => (req.headers.get('authorization') ?? '').replace(/^Bearer /i, '');
  const requireMember = async (req) => {
    const member = await store.memberBySession(bearer(req));
    if (!member) throw new HttpError(401, '로그인해 주세요.');
    return member;
  };
  const requireDevice = async (req) => {
    const device = await store.checkIn(bearer(req));
    if (!device) throw new HttpError(401, 'PC 연결이 끊겼어요. 다시 연결해 주세요.');
    return device;
  };
  const limit = async (key, max, windowMs) => {
    if ((await store.countTry(key, windowMs)) > max) throw new HttpError(429, '시도가 너무 많았어요. 잠시 뒤에 다시 해주세요.');
  };
  const orFail = (row, status, message) => {
    if (!row) throw new HttpError(status, message);
    return {};
  };

  async function signUp(req, { ip }) {
    const body = await readJson(req);
    const loginId = cleanLoginId(body.loginId);
    const password = String(body.password ?? '');
    if (!/^[\p{L}\p{N}_-]{2,20}$/u.test(loginId)) throw new HttpError(400, '아이디는 글자, 숫자, _, -로 2~20자여야 해요.');
    if (password.length < 8 || password.length > 200) throw new HttpError(400, '비밀번호는 8자 이상이어야 해요.');
    await limit(`signup:${ip}`, maxSignups, 60 * MINUTE);
    const invite = typeof body.invite === 'string' ? body.invite : '';
    const refused = new HttpError(403, '초대 링크가 없거나, 이미 쓰였거나, 만료됐어요. 초대한 사람에게 새 링크를 부탁하세요.');
    if (!(await store.inviteWorks(invite))) throw refused;
    const id = await store.createMember(loginId, await hashPassword(password), invite);
    if (id === 'invite') throw refused;
    if (id === 'taken') throw new HttpError(409, '이미 쓰고 있는 아이디예요.');
    return { token: await store.openSession(id) };
  }

  async function logIn(req, { ip }) {
    const body = await readJson(req);
    const loginId = cleanLoginId(body.loginId).slice(0, 40);
    const mine = `login:${ip}:${loginId}`;
    await limit(mine, 10, 15 * MINUTE);
    await limit(`login-ip:${ip}`, 60, 15 * MINUTE);
    await limit(`login-id:${loginId}`, 200, 15 * MINUTE);
    const member = await store.memberByLoginId(loginId);
    if (!(await checkPassword(String(body.password ?? '').slice(0, 200), member?.passwordHash))) throw new HttpError(401, '아이디나 비밀번호가 맞지 않아요.');
    await store.forgetTries(mine);
    return { token: await store.openSession(member.id) };
  }

  async function leave(member, req) {
    await limit(`leave:${member.id}`, 10, 15 * MINUTE);
    const { password } = await readJson(req);
    if (!(await checkPassword(String(password ?? '').slice(0, 200), member.passwordHash))) throw new HttpError(401, '비밀번호가 맞지 않아요.');
    await store.deleteMember(member.id);
    return {};
  }

  async function pairDevice(req, { ip }) {
    await limit(`pair:${ip}`, 30, 15 * MINUTE);
    const body = await readJson(req);
    const token = await store.pairDevice(cleanText(body.code, 20).toUpperCase(), cleanText(body.name, 60) || 'PC');
    if (!token) throw new HttpError(400, '연결 코드가 틀렸거나 만료됐어요.');
    return { token };
  }

  async function poll(req) {
    const about = await readJson(req);
    const turn = await store.startPoll(bearer(req), { version: Number.isInteger(about.version) ? Math.min(about.version, 1000) : 1, rules: cleanText(about.rules, 100) || null });
    if (!turn) throw new HttpError(401, 'PC 연결이 끊겼어요. 다시 연결해 주세요.');
    const deadline = Date.now() + pollWaitMs;
    for (;;) {
      const { connected, current, hasWork } = await store.pollStatus(turn);
      if (!connected) throw new HttpError(401, 'PC 연결이 끊겼어요. 다시 연결해 주세요.');
      const naver = current && hasWork ? await store.claimNextNaver(turn) : null;
      if (naver) return { job: { kind: 'naver', ...naver } };
      const post = current && hasWork ? await store.claimNextPost(turn) : null;
      if (post) {
        const { id, topic, direction, mood, naver: naverMode, photoCount, viewKey } = post;
        const text = [`주제: ${topic}`, direction && `방향: ${direction}`, mood && `느낌: ${mood}`].filter(Boolean).join('\n');
        return { job: { kind: 'write', id, text, naver: naverMode, photoCount, viewKey } };
      }
      if (!current || Date.now() >= deadline) return { job: null };
      await new Promise((r) => setTimeout(r, pollCheckMs));
    }
  }

  const naverMode = (value) => {
    if (value !== 'draft' && value !== 'publish') throw new HttpError(400, '임시저장과 바로 발행 중에서 골라 주세요.');
    return value;
  };

  async function createPost(member, req) {
    const body = await readJson(req);
    const topic = cleanText(body.topic, 500);
    if (!topic) throw new HttpError(400, '무엇에 대한 글인지 적어 주세요.');
    const photos = Array.isArray(body.photos) ? body.photos : [];
    if (photos.length > MAX_PHOTOS) throw new HttpError(400, `사진은 ${MAX_PHOTOS}장까지 올릴 수 있어요.`);
    return {
      id: await store.createPost(member.id, {
        topic,
        direction: cleanText(body.direction, 2000),
        mood: cleanText(body.mood, 200),
        naver: body.naver === undefined ? null : naverMode(body.naver),
        feelings: photos.map((p) => cleanText(p?.feeling, 200)),
      }),
    };
  }

  async function uploadPhoto(member, req, _context, id, position) {
    const data = await readBytes(req, MAX_PHOTO, '사진 한 장은 5MB까지 올릴 수 있어요.');
    const type = photoType(data);
    if (!type) throw new HttpError(400, 'JPG, PNG, WebP 사진만 올릴 수 있어요.');
    if (!(await store.draftPhotoExists(member.id, id, position))) throw new HttpError(404, '없는 글감이에요.');
    if ((await store.usedBytes(member.id)) + data.length > maxMemberBytes) throw new HttpError(413, '사진을 둘 공간이 가득 찼어요. 예전 글을 지워 주세요.');
    await store.savePhoto(id, position, type, data);
    return {};
  }

  const asMember = (work) => async (req, context, ...params) => work(await requireMember(req), req, context, ...params);
  const routes = [
    ['POST', /^\/api\/signup$/, signUp],
    ['POST', /^\/api\/login$/, logIn],
    ['POST', /^\/api\/logout$/, async (req) => { await store.closeSession(bearer(req)); return {}; }],
    ['POST', /^\/api\/leave$/, asMember(leave)],
    ['GET', /^\/api\/state$/, asMember(async (member) => ({
      member: member.loginId,
      owner: member.isOwner,
      device: (await store.device(member.id, onlineWindowMs)) ?? null,
      posts: await store.posts(member.id),
    }))],
    ['POST', /^\/api\/invites$/, asMember(async (member) => {
      if (!member.isOwner) throw new HttpError(403, '초대는 주인만 할 수 있어요.');
      return { code: await store.createInvite() };
    })],
    ['POST', /^\/api\/pairing-codes$/, asMember(async (member) => ({ code: await store.createPairingCode(member.id) }))],
    ['POST', /^\/api\/disconnect-pc$/, asMember(async (member) => { await store.disconnectDevice(member.id); return {}; })],
    ['POST', /^\/api\/posts$/, asMember(createPost)],
    ['PUT', /^\/api\/posts\/(\d{1,9})\/photos\/(\d{1,2})$/, asMember(uploadPhoto)],
    ['GET', /^\/api\/posts\/(\d{1,9})\/photos\/(\d{1,2})$/, asMember(async (member, _req, _context, id, position) => {
      const found = await store.photo(member.id, id, position);
      if (!found) throw new HttpError(404, '없는 사진이에요.');
      return photo(found, 'private, max-age=86400');
    })],
    ['POST', /^\/api\/posts\/(\d{1,9})\/send$/, asMember(async (member, _req, _context, id) => orFail(await store.sendPost(member.id, id), 409, '사진이 아직 다 올라오지 않았어요.'))],
    ['POST', /^\/api\/posts\/(\d{1,9})\/retry$/, asMember(async (member, _req, _context, id) => orFail(await store.retryPost(member.id, id), 409, '다시 맡길 수 없는 글이에요.'))],
    ['POST', /^\/api\/posts\/(\d{1,9})\/naver$/, asMember(async (member, req, _context, id) => {
      const mode = naverMode((await readJson(req)).mode);
      return orFail(await store.sendToNaver(member.id, id, mode), 409, '이미 네이버에 보냈거나 보낼 수 없는 글이에요.');
    })],
    ['DELETE', /^\/api\/posts\/(\d{1,9})$/, asMember(async (member, _req, _context, id) => orFail(await store.deletePost(member.id, id), 404, '없는 글이에요.'))],
    ['GET', /^\/api\/view\/([\w-]{20,60})$/, async (_req, _context, viewKey) => {
      const photos = await store.viewPhotos(viewKey);
      if (!photos.length) throw new HttpError(404, '없는 페이지예요.');
      return { photos };
    }],
    ['GET', /^\/api\/view\/([\w-]{20,60})\/(\d{1,2})$/, async (_req, _context, viewKey, position) => {
      const found = await store.viewPhoto(viewKey, position);
      if (!found) throw new HttpError(404, '없는 사진이에요.');
      return photo(found, 'no-store');
    }],
    ['POST', /^\/api\/device\/pair$/, pairDevice],
    ['POST', /^\/api\/device\/poll$/, poll],
    ['POST', /^\/api\/device\/heartbeat$/, async (req) => { await requireDevice(req); return {}; }],
    ['POST', /^\/api\/device\/jobs\/(\d{1,9})\/result$/, async (req, _context, id) => {
      const { memberId } = await requireDevice(req);
      const body = await readJson(req);
      const outcome = body.error === undefined ? { answer: String(body.answer ?? '') } : { error: cleanText(body.error, 500) };
      return orFail(await store.finishPost(memberId, id, outcome), 409, '이미 끝난 요청이에요.');
    }],
    ['POST', /^\/api\/device\/jobs\/(\d{1,9})\/naver$/, async (req, _context, id) => {
      const { memberId } = await requireDevice(req);
      const body = await readJson(req);
      const url = /^https:\/\/(m\.)?blog\.naver\.com\/[\w./?=&%-]{1,300}$/.test(body.url) ? body.url : null;
      const outcome = body.error === undefined ? { url } : { error: cleanText(body.error, 500) };
      return orFail(await store.finishNaver(memberId, id, outcome), 409, '이미 끝난 요청이에요.');
    }],
  ];

  async function route(req, context) {
    const { pathname, origin } = new URL(req.url);
    const from = req.headers.get('origin');
    if (from && from !== origin && !siteOrigins.includes(from)) throw new HttpError(403, '다른 웹사이트에서는 쓸 수 없어요.');
    if (req.method === 'OPTIONS') return new Response(null, { status: 204 });
    for (const [method, pattern, work] of routes) {
      const match = req.method === method && pathname.match(pattern);
      if (!match) continue;
      const reply = await work(req, context, ...match.slice(1).map((value) => (/^\d{1,9}$/.test(value) ? Number(value) : value)));
      return reply instanceof Response ? reply : Response.json(reply, { headers: { 'cache-control': 'no-store', vary: 'Origin' } });
    }
    throw new HttpError(404, '없는 주소예요.');
  }

  return async function handle(req, context = {}) {
    let res;
    try {
      res = await route(req, context);
    } catch (error) {
      if (!(error instanceof HttpError)) console.error(error);
      const message = error instanceof HttpError ? error.message : '웹사이트에 문제가 생겼어요. 잠시 뒤에 다시 해주세요.';
      res = Response.json({ error: message }, { status: error.status ?? 500, headers: { 'cache-control': 'no-store', vary: 'Origin' } });
    }
    res.headers.set('x-content-type-options', 'nosniff');
    const from = req.headers.get('origin');
    if (from && siteOrigins.includes(from)) {
      res.headers.set('access-control-allow-origin', from);
      res.headers.set('access-control-allow-headers', 'authorization, content-type');
      res.headers.set('access-control-allow-methods', 'GET, POST, PUT, DELETE');
      res.headers.set('access-control-max-age', '86400');
    }
    return res;
  };
}
