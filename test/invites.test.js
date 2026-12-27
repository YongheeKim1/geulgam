import test from 'node:test';
import assert from 'node:assert/strict';
import { db, startSite, OWNER_CODE, PASSWORD } from '../testing/helpers.js';

const signUp = (person, loginId, invite, password = PASSWORD) => person.call('/api/signup', { body: { loginId, password, invite } });
const newInvite = async (owner) => (await owner.call('/api/invites', { body: {} })).body.code;

test('nobody can sign up without a real invite', async (t) => {
  const { visitor } = await startSite(t);
  for (const invite of [undefined, null, '', 'undefined', 'made-up-invite-code-1', { a: 1 }]) {
    assert.equal((await signUp(visitor(), 'mina', invite)).status, 403, String(invite));
  }
  assert.equal((await db.query('SELECT * FROM app.members')).length, 1);
});

test('an invite lets exactly one person in', async (t) => {
  const site = await startSite(t);
  const invite = await newInvite(site);
  assert.equal((await signUp(site.visitor(), 'mina', invite)).status, 200);
  assert.equal((await signUp(site.visitor(), 'juno', invite)).status, 403);
});

test('two people using one invite at the same moment do not both get in', async (t) => {
  const site = await startSite(t);
  const invite = await newInvite(site);
  const replies = await Promise.all(['mina', 'juno', 'sora'].map((id) => signUp(site.visitor(), id, invite)));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 403, 403]);
});

test('a sign-up that is refused does not use up the invite', async (t) => {
  const site = await startSite(t);
  const invite = await newInvite(site);
  assert.equal((await signUp(site.visitor(), 'first', invite)).status, 409);
  assert.equal((await signUp(site.visitor(), 'mina', invite, 'short')).status, 400);
  assert.equal((await signUp(site.visitor(), 'mina', invite)).status, 200);
});

test('an old invite no longer works', async (t) => {
  const site = await startSite(t, { inviteTtlMs: -1 });
  assert.equal((await signUp(site.visitor(), 'mina', await newInvite(site))).status, 403);
});

test('only the owner can invite', async (t) => {
  const site = await startSite(t);
  const mina = await site.member('mina');
  assert.equal((await mina.call('/api/invites', { body: {} })).status, 403);
  assert.equal((await site.visitor().call('/api/invites', { body: {} })).status, 401);
  assert.equal((await mina.state()).owner, false);
  assert.equal((await site.state()).owner, true);
});

test('the owner code makes one owner and then stops working', async (t) => {
  const site = await startSite(t);
  assert.equal((await site.state()).owner, true);
  assert.equal((await signUp(site.visitor(), 'mina', OWNER_CODE)).status, 403);
});

test('without an owner code set, nobody becomes the owner', async (t) => {
  const site = await startSite(t, { ownerCode: undefined });
  for (const invite of [undefined, '', 'undefined']) assert.equal((await signUp(site.visitor(), 'mina', invite)).status, 403);
  assert.equal((await db.query('SELECT * FROM app.members')).length, 0);
});

test('someone without an invite cannot find out which IDs exist', async (t) => {
  const { visitor } = await startSite(t);
  const taken = await signUp(visitor(), 'first', 'made-up-invite-code-1');
  const free = await signUp(visitor(), 'nobody', 'made-up-invite-code-1');
  assert.equal(taken.status, 403);
  assert.deepEqual(taken.body, free.body);
});

test('invites are not readable in the database', async (t) => {
  const site = await startSite(t);
  const invite = await newInvite(site);
  assert.ok(invite.length >= 20);
  const saved = await db.query('SELECT * FROM app.invites');
  assert.equal(saved.length, 1);
  assert.ok(!JSON.stringify(saved).includes(invite));
});
