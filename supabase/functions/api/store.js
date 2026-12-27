import { Buffer } from 'node:buffer';
import { createHash, randomBytes, randomInt } from 'node:crypto';

const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const MAX_ATTEMPTS = 2;
const CONNECTOR_VERSION = 2; // 네이버에 올릴 줄 아는 연결 프로그램
const hash = (value) => createHash('sha256').update(value).digest('hex');
const newKey = () => randomBytes(32).toString('base64url');

// 앞에서부터 차례로 한 번씩만 실행한다. 공개한 뒤에는 고치지 말고 뒤에 추가한다.
// 표는 모두 app 칸에 두고 잠가서, 서버를 거치지 않고는 아무도 읽을 수 없게 한다.
const MIGRATIONS = [
  `CREATE TABLE app.members (
     id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, login_id text NOT NULL UNIQUE,
     password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
   CREATE TABLE app.sessions (
     token_hash text PRIMARY KEY, member_id integer NOT NULL REFERENCES app.members ON DELETE CASCADE, expires_at timestamptz NOT NULL);
   CREATE TABLE app.pairing_codes (
     code_hash text PRIMARY KEY, member_id integer NOT NULL REFERENCES app.members ON DELETE CASCADE, expires_at timestamptz NOT NULL);
   CREATE TABLE app.devices (
     member_id integer PRIMARY KEY REFERENCES app.members ON DELETE CASCADE, name text NOT NULL,
     token_hash text NOT NULL UNIQUE, last_seen timestamptz, poll_id text);
   CREATE TABLE app.posts (
     id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, member_id integer NOT NULL REFERENCES app.members ON DELETE CASCADE,
     topic text NOT NULL, direction text NOT NULL, mood text NOT NULL,
     status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'waiting', 'running', 'done', 'failed')),
     attempts integer NOT NULL DEFAULT 0, view_key text NOT NULL UNIQUE, answer text, error text,
     created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz);
   CREATE INDEX posts_by_member ON app.posts (member_id, status, sent_at);
   CREATE TABLE app.photos (
     post_id integer NOT NULL REFERENCES app.posts ON DELETE CASCADE, position integer NOT NULL,
     feeling text NOT NULL, type text, data bytea, PRIMARY KEY (post_id, position));
   CREATE TABLE app.rate_limits (key text PRIMARY KEY, count integer NOT NULL, resets_at timestamptz NOT NULL);
   ALTER TABLE app.members ENABLE ROW LEVEL SECURITY;
   ALTER TABLE app.sessions ENABLE ROW LEVEL SECURITY;
   ALTER TABLE app.pairing_codes ENABLE ROW LEVEL SECURITY;
   ALTER TABLE app.devices ENABLE ROW LEVEL SECURITY;
   ALTER TABLE app.posts ENABLE ROW LEVEL SECURITY;
   ALTER TABLE app.photos ENABLE ROW LEVEL SECURITY;
   ALTER TABLE app.rate_limits ENABLE ROW LEVEL SECURITY;`,
  // 주인은 한 명이고, 주인이 만든 초대로만 가입한다.
  `ALTER TABLE app.members ADD COLUMN is_owner boolean NOT NULL DEFAULT false;
   UPDATE app.members SET is_owner = true WHERE id = (SELECT min(id) FROM app.members);
   CREATE UNIQUE INDEX only_one_owner ON app.members (is_owner) WHERE is_owner;
   CREATE TABLE app.invites (code_hash text PRIMARY KEY, expires_at timestamptz NOT NULL);
   ALTER TABLE app.invites ENABLE ROW LEVEL SECURITY;`,
  // 다 쓴 글을 네이버 블로그에 임시저장(draft)하거나 발행(publish)한다. naver_mode가 비어 있으면 글만 쓴다.
  `ALTER TABLE app.posts ADD COLUMN naver_mode text CHECK (naver_mode IN ('draft', 'publish')),
     ADD COLUMN naver_status text CHECK (naver_status IN ('waiting', 'running', 'done', 'failed')),
     ADD COLUMN naver_attempts integer NOT NULL DEFAULT 0, ADD COLUMN naver_url text, ADD COLUMN naver_error text;
   ALTER TABLE app.devices ADD COLUMN version integer NOT NULL DEFAULT 1, ADD COLUMN rules text;`,
];

export async function openStore(db, { codeTtlMs, sessionTtlMs, inviteTtlMs, ownerCode }) {
  await db.tx(async (t) => {
    await t.query('SELECT pg_advisory_xact_lock(726401)');
    await t.exec(`CREATE SCHEMA IF NOT EXISTS app;
      CREATE TABLE IF NOT EXISTS app.schema_version (version integer NOT NULL);
      ALTER TABLE app.schema_version ENABLE ROW LEVEL SECURITY;`);
    const [saved] = await t.query('SELECT version FROM app.schema_version');
    if (!saved) await t.query('INSERT INTO app.schema_version VALUES (0)');
    for (const sql of MIGRATIONS.slice(saved?.version ?? 0)) await t.exec(sql);
    await t.query('UPDATE app.schema_version SET version = $1', [MIGRATIONS.length]);
  });

  const one = async (sql, params) => (await db.query(sql, params))[0];
  const isOwnerCode = (code) => Boolean(ownerCode) && hash(code) === hash(ownerCode);
  const LATER = "now() + $3::float8 * interval '1 millisecond'";

  return {
    // 정해진 시간 안에 몇 번째 시도인지 센다.
    async countTry(key, windowMs) {
      const row = await one(
        `INSERT INTO app.rate_limits AS r VALUES ($1, 1, now() + $2::float8 * interval '1 millisecond')
         ON CONFLICT (key) DO UPDATE SET
           count = CASE WHEN r.resets_at <= now() THEN 1 ELSE r.count + 1 END,
           resets_at = CASE WHEN r.resets_at <= now() THEN excluded.resets_at ELSE r.resets_at END
         RETURNING count`, [key, windowMs]);
      return row.count;
    },
    forgetTries: (key) => db.query('DELETE FROM app.rate_limits WHERE key = $1 OR resets_at <= now()', [key]),

    async createInvite() {
      const code = randomBytes(18).toString('base64url');
      await db.query('DELETE FROM app.invites WHERE expires_at <= now()');
      await db.query("INSERT INTO app.invites VALUES ($1, now() + $2::float8 * interval '1 millisecond')", [hash(code), inviteTtlMs]);
      return code;
    },
    async inviteWorks(code) {
      if (isOwnerCode(code)) return !(await one('SELECT 1 AS yes FROM app.members WHERE is_owner'));
      return Boolean(await one('SELECT 1 AS yes FROM app.invites WHERE code_hash = $1 AND expires_at > now()', [hash(code)]));
    },
    // 초대를 쓰는 것과 가입은 함께 되거나 함께 안 된다. 돌려주는 값: 회원 번호, 'invite'(못 쓰는 초대), 'taken'(이미 있는 아이디)
    createMember: (loginId, passwordHash, code) =>
      db.tx(async (t) => {
        const asOwner = isOwnerCode(code);
        const [open] = asOwner
          ? await t.query('SELECT 1 AS yes WHERE NOT EXISTS (SELECT 1 FROM app.members WHERE is_owner)')
          : await t.query('SELECT 1 AS yes FROM app.invites WHERE code_hash = $1 AND expires_at > now() FOR UPDATE', [hash(code)]);
        if (!open) return 'invite';
        const [row] = await t.query('INSERT INTO app.members (login_id, password_hash, is_owner) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING RETURNING id', [loginId, passwordHash, asOwner]);
        if (!row) return 'taken';
        if (!asOwner) await t.query('DELETE FROM app.invites WHERE code_hash = $1', [hash(code)]);
        return row.id;
      }),
    memberByLoginId: (loginId) => one('SELECT id, password_hash AS "passwordHash" FROM app.members WHERE login_id = $1', [loginId]),
    deleteMember: (memberId) => db.query('DELETE FROM app.members WHERE id = $1', [memberId]),

    async openSession(memberId) {
      const token = newKey();
      await db.query('DELETE FROM app.sessions WHERE expires_at <= now()');
      await db.query(`INSERT INTO app.sessions VALUES ($1, $2, ${LATER})`, [hash(token), memberId, sessionTtlMs]);
      return token;
    },
    closeSession: (token) => db.query('DELETE FROM app.sessions WHERE token_hash = $1', [hash(token)]),
    memberBySession: (token) =>
      one(`SELECT m.id, m.login_id AS "loginId", m.password_hash AS "passwordHash", m.is_owner AS "isOwner" FROM app.sessions s JOIN app.members m ON m.id = s.member_id
           WHERE s.token_hash = $1 AND s.expires_at > now()`, [hash(token)]),

    async createPairingCode(memberId) {
      const code = Array.from({ length: 8 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
      await db.query('DELETE FROM app.pairing_codes WHERE expires_at <= now()');
      await db.query(`INSERT INTO app.pairing_codes VALUES ($1, $2, ${LATER})`, [hash(code), memberId, codeTtlMs]);
      return code;
    },

    // 회원 한 명당 PC 한 대만 연결한다. 새 PC가 연결되면 그 회원의 이전 PC 열쇠는 무효가 된다.
    pairDevice: (code, name) =>
      db.tx(async (t) => {
        const [found] = await t.query('DELETE FROM app.pairing_codes WHERE code_hash = $1 AND expires_at > now() RETURNING member_id AS id', [hash(code)]);
        if (!found) return null;
        const token = newKey();
        await t.query('DELETE FROM app.pairing_codes WHERE member_id = $1', [found.id]);
        await t.query('DELETE FROM app.devices WHERE member_id = $1', [found.id]);
        await t.query('INSERT INTO app.devices (member_id, name, token_hash) VALUES ($1, $2, $3)', [found.id, name, hash(token)]);
        return token;
      }),
    disconnectDevice: (memberId) => db.query('DELETE FROM app.devices WHERE member_id = $1', [memberId]),
    device: (memberId, onlineWindowMs) =>
      one(`SELECT name, coalesce(last_seen > now() - $2::float8 * interval '1 millisecond', false) AS online, rules,
             last_seen IS NOT NULL AND version < $3 AS outdated
           FROM app.devices WHERE member_id = $1`, [memberId, onlineWindowMs, CONNECTOR_VERSION]),
    checkIn: (token) => one('UPDATE app.devices SET last_seen = now() WHERE token_hash = $1 RETURNING member_id AS "memberId"', [hash(token)]),

    // PC는 한 번에 하나만 처리하므로, 새로 물어볼 때 남아 있는 '처리 중'은 도중에 끊긴 것이다.
    startPoll: (token, { version, rules }) =>
      db.tx(async (t) => {
        const pollId = newKey();
        const [device] = await t.query('UPDATE app.devices SET last_seen = now(), poll_id = $2, version = $3, rules = $4 WHERE token_hash = $1 RETURNING member_id AS "memberId"', [hash(token), pollId, version, rules]);
        if (!device) return null;
        await t.query(`UPDATE app.posts SET status = 'failed', error = 'PC 연결이 두 번 끊겨 끝내지 못했어요.'
                       WHERE member_id = $1 AND status = 'running' AND attempts >= $2`, [device.memberId, MAX_ATTEMPTS]);
        await t.query("UPDATE app.posts SET status = 'waiting' WHERE member_id = $1 AND status = 'running'", [device.memberId]);
        // 발행은 끊기기 직전에 이미 공개됐을 수 있으므로 저절로 다시 하지 않는다.
        await t.query(`UPDATE app.posts SET naver_status = 'failed', naver_error = CASE WHEN naver_mode = 'publish'
                         THEN 'PC 연결이 끊겨 발행됐는지 확인하지 못했어요. 네이버 블로그를 먼저 확인해 주세요.'
                         ELSE 'PC 연결이 두 번 끊겨 임시저장하지 못했어요.' END
                       WHERE member_id = $1 AND naver_status = 'running' AND (naver_mode = 'publish' OR naver_attempts >= $2)`, [device.memberId, MAX_ATTEMPTS]);
        await t.query("UPDATE app.posts SET naver_status = 'waiting' WHERE member_id = $1 AND naver_status = 'running'", [device.memberId]);
        return { memberId: device.memberId, pollId, canNaver: version >= CONNECTOR_VERSION };
      }),
    // connected: PC 연결이 살아 있는가, current: 이 PC가 더 새로 물어본 적이 없는가
    async pollStatus({ memberId, pollId, canNaver }) {
      const row = await one(
        `SELECT d.poll_id = $2 AS current, EXISTS (SELECT 1 FROM app.posts p WHERE p.member_id = $1 AND (p.status = 'waiting' OR ($3 AND p.naver_status = 'waiting'))) AS "hasWork"
         FROM app.devices d WHERE d.member_id = $1`, [memberId, pollId, canNaver]);
      return { connected: Boolean(row), current: Boolean(row?.current), hasWork: Boolean(row?.hasWork) };
    },
    claimNextPost: ({ memberId, pollId }) =>
      one(`UPDATE app.posts p SET status = 'running', attempts = p.attempts + 1
           WHERE p.id = (SELECT w.id FROM app.posts w WHERE w.member_id = $1 AND w.status = 'waiting'
                           AND EXISTS (SELECT 1 FROM app.devices d WHERE d.member_id = $1 AND d.poll_id = $2)
                         ORDER BY w.sent_at, w.id LIMIT 1 FOR UPDATE SKIP LOCKED)
           RETURNING p.id, p.topic, p.direction, p.mood, p.naver_mode AS naver, p.view_key AS "viewKey",
             (SELECT count(*)::int FROM app.photos f WHERE f.post_id = p.id) AS "photoCount"`, [memberId, pollId]),
    claimNextNaver: ({ memberId, pollId, canNaver }) =>
      canNaver ? one(`UPDATE app.posts p SET naver_status = 'running', naver_attempts = p.naver_attempts + 1
           WHERE p.id = (SELECT w.id FROM app.posts w WHERE w.member_id = $1 AND w.naver_status = 'waiting'
                           AND EXISTS (SELECT 1 FROM app.devices d WHERE d.member_id = $1 AND d.poll_id = $2)
                         ORDER BY w.sent_at, w.id LIMIT 1 FOR UPDATE SKIP LOCKED)
           RETURNING p.id, p.naver_mode AS mode, p.answer AS article, p.view_key AS "viewKey",
             (SELECT count(*)::int FROM app.photos f WHERE f.post_id = p.id) AS "photoCount"`, [memberId, pollId]) : null,
    finishNaver: (memberId, id, { url = null, error = null }) =>
      one(`UPDATE app.posts SET naver_status = $3, naver_url = $4, naver_error = $5
           WHERE id = $1 AND member_id = $2 AND naver_status = 'running' RETURNING id`, [id, memberId, error === null ? 'done' : 'failed', url, error]),
    // 이미 네이버에 올린 글을 또 올려 같은 글이 두 개가 되지 않게 한다.
    sendToNaver: (memberId, id, mode) =>
      one(`UPDATE app.posts SET naver_mode = $3, naver_status = 'waiting', naver_attempts = 0, naver_url = NULL, naver_error = NULL
           WHERE id = $1 AND member_id = $2 AND status = 'done' AND (naver_status IS NULL OR naver_status = 'failed') RETURNING id`, [id, memberId, mode]),

    finishPost: (memberId, id, { answer = null, error = null }) =>
      one(`UPDATE app.posts SET status = $3, answer = $4, error = $5,
             naver_status = CASE WHEN $3 = 'done' AND naver_mode IS NOT NULL THEN 'waiting' END
           WHERE id = $1 AND member_id = $2 AND status = 'running' RETURNING id`, [id, memberId, error === null ? 'done' : 'failed', answer, error]),

    createPost: (memberId, { topic, direction, mood, naver, feelings }) =>
      db.tx(async (t) => {
        await t.query("DELETE FROM app.posts WHERE member_id = $1 AND status = 'draft' AND created_at < now() - interval '1 day'", [memberId]);
        const [{ id }] = await t.query('INSERT INTO app.posts (member_id, topic, direction, mood, naver_mode, view_key) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [memberId, topic, direction, mood, naver, newKey()]);
        for (const [i, feeling] of feelings.entries()) await t.query('INSERT INTO app.photos (post_id, position, feeling) VALUES ($1, $2, $3)', [id, i + 1, feeling]);
        return id;
      }),
    draftPhotoExists: (memberId, id, position) =>
      one(`SELECT 1 AS yes FROM app.photos f JOIN app.posts p ON p.id = f.post_id
           WHERE p.id = $1 AND p.member_id = $2 AND p.status = 'draft' AND f.position = $3`, [id, memberId, position]),
    async usedBytes(memberId) {
      return (await one('SELECT coalesce(sum(octet_length(f.data)), 0)::float8 AS n FROM app.photos f JOIN app.posts p ON p.id = f.post_id WHERE p.member_id = $1', [memberId])).n;
    },
    savePhoto: (id, position, type, data) => db.query('UPDATE app.photos SET type = $3, data = $4 WHERE post_id = $1 AND position = $2', [id, position, type, data]),
    sendPost: (memberId, id) =>
      one(`UPDATE app.posts SET status = 'waiting', sent_at = now() WHERE id = $1 AND member_id = $2 AND status = 'draft'
             AND NOT EXISTS (SELECT 1 FROM app.photos f WHERE f.post_id = $1 AND f.data IS NULL) RETURNING id`, [id, memberId]),
    retryPost: (memberId, id) =>
      one(`UPDATE app.posts SET status = 'waiting', attempts = 0, error = NULL, sent_at = now()
           WHERE id = $1 AND member_id = $2 AND status = 'failed' RETURNING id`, [id, memberId]),
    deletePost: (memberId, id) => one('DELETE FROM app.posts WHERE id = $1 AND member_id = $2 RETURNING id', [id, memberId]),
    posts: (memberId) =>
      db.query(`SELECT p.id, p.topic, p.direction, p.mood, p.status, p.answer, p.error,
                  CASE WHEN p.naver_status IS NOT NULL THEN json_build_object('mode', p.naver_mode, 'status', p.naver_status, 'url', p.naver_url, 'error', p.naver_error) END AS naver,
                  (extract(epoch FROM p.created_at) * 1000)::float8 AS "createdAt",
                  coalesce((SELECT json_agg(f.feeling ORDER BY f.position) FROM app.photos f WHERE f.post_id = p.id), '[]'::json) AS photos
                FROM app.posts p WHERE p.member_id = $1 AND p.status <> 'draft' ORDER BY p.id DESC LIMIT 100`, [memberId]),
    async photo(memberId, id, position) {
      const row = await one(`SELECT f.type, f.data FROM app.photos f JOIN app.posts p ON p.id = f.post_id
                             WHERE p.id = $1 AND p.member_id = $2 AND f.position = $3 AND f.data IS NOT NULL`, [id, memberId, position]);
      return row && { type: row.type, data: Buffer.from(row.data) };
    },

    // 사진 페이지는 로그인하지 않은 어사이드가 연다. 추측할 수 없는 주소이고, 처리하는 동안에만 열린다.
    async viewPhotos(viewKey) {
      const rows = await db.query(`SELECT f.feeling FROM app.photos f JOIN app.posts p ON p.id = f.post_id
                                   WHERE p.view_key = $1 AND 'running' IN (p.status, p.naver_status) ORDER BY f.position`, [viewKey]);
      return rows.map((row) => row.feeling);
    },
    async viewPhoto(viewKey, position) {
      const row = await one(`SELECT f.type, f.data FROM app.photos f JOIN app.posts p ON p.id = f.post_id
                             WHERE p.view_key = $1 AND 'running' IN (p.status, p.naver_status) AND f.position = $2`, [viewKey, position]);
      return row && { type: row.type, data: Buffer.from(row.data) };
    },
  };
}
