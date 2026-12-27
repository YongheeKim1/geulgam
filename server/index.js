// 공개하기 전에 이 PC에서 똑같이 돌려보는 용도.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApi } from '../supabase/functions/api/app.js';
import { buildSite } from '../scripts/build.js';
import { openLocalDb, startLocalServer } from './local.js';

const port = Number(process.env.PORT ?? 4600);
const url = `http://127.0.0.1:${port}`;
const dataDir = process.env.DATA_DIR ?? fileURLToPath(new URL('../data', import.meta.url));
const siteDir = join(dataDir, 'site');
await buildSite({ out: siteDir, apiUrl: '', siteUrl: url, connectorApiUrl: url });
const db = await openLocalDb(join(dataDir, 'postgres'));
const ownerCode = randomBytes(18).toString('base64url');
const api = await createApi({ db, ownerCode });
await startLocalServer({ api, siteDir, port });
console.log(`웹사이트: ${url}`);
if (!(await db.query('SELECT 1 FROM app.members WHERE is_owner')).length) console.log(`주인으로 가입하는 주소: ${url}/#/join/${ownerCode}`);
