import { Buffer } from 'node:buffer';
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = (password, salt) => promisify(scrypt)(password.normalize('NFC'), salt, 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });

export async function hashPassword(password) {
  const salt = randomBytes(16);
  return `${salt.toString('base64')}.${(await derive(password, salt)).toString('base64')}`;
}

// 없는 아이디도 같은 시간이 걸리게 해서, 아이디가 있는지 알아낼 수 없게 한다.
const NOBODY = await hashPassword(randomBytes(16).toString('hex'));

export async function checkPassword(password, saved) {
  const [salt, key] = (saved ?? NOBODY).split('.').map((part) => Buffer.from(part, 'base64'));
  return timingSafeEqual(await derive(password, salt), key) && Boolean(saved);
}
