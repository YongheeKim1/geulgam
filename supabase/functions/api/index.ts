// Supabase에서 도는 입구. 실제 동작은 app.js에 있고, 이 PC에서 시험할 때도 같은 파일을 쓴다.
import postgres from 'npm:postgres@3.4.7';
import { createApi } from './app.js';

const sql = postgres(Deno.env.get('SUPABASE_DB_URL')!, { prepare: false, max: 4, idle_timeout: 20 });
// deno-lint-ignore no-explicit-any
const wrap = (c: any) => ({ query: (text: string, params: unknown[] = []) => c.unsafe(text, params), exec: (text: string) => c.unsafe(text) });
// deno-lint-ignore no-explicit-any
const db = { ...wrap(sql), tx: (work: (t: any) => unknown) => sql.begin((t: any) => work(wrap(t))) };
const siteOrigins = (Deno.env.get('SITE_ORIGINS') ?? '').split(',').filter(Boolean);

let ready: ReturnType<typeof createApi> | undefined;
Deno.serve(async (req) => {
  // 켜 둔 PC가 요청 횟수를 많이 쓰지 않게 한 번 물어보면 50초까지 기다린다. 온라인 판정은 그보다 길어야 한다.
  ready ??= createApi({ db, siteOrigins, ownerCode: Deno.env.get('OWNER_CODE'), pollWaitMs: 50_000, pollCheckMs: 1_500, onlineWindowMs: 75_000 });
  let api;
  try {
    api = await ready;
  } catch (error) {
    ready = undefined;
    console.error(error);
    return Response.json({ error: '서버를 준비하고 있어요. 잠시 뒤에 다시 해주세요.' }, { status: 503 });
  }
  return api(req, { ip: req.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown' });
});
