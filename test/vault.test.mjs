import test, { beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import * as vault from '../src/vault.js';

function area() {
  let data = {};
  return {
    async get(keys) {
      return structuredClone(Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]])));
    },
    async set(change) { Object.assign(data, JSON.parse(JSON.stringify(change))); },
    async remove(key) { delete data[key]; },
    all: () => data,
    clear: () => { data = {}; },
  };
}
const local = area();
const session = area();
const alarms = new Map();
globalThis.chrome = {
  storage: { local, session },
  alarms: { create: async (name, { when }) => alarms.set(name, when), clear: async (name) => alarms.delete(name) },
};

const MASTER = 'correct horse battery';
const record = (over = {}) => ({
  id: 'card', origin: 'https://example.com', username: 'bob', password: 'S3cret!pass', time: 1000, change: false, ...over,
});

beforeEach(() => {
  local.clear();
  session.clear();
  alarms.clear();
});

test('creates, locks and unlocks', async () => {
  assert.equal(await vault.exists(), false);
  await vault.create(MASTER);
  assert.equal(await vault.isUnlocked(), true);
  await assert.rejects(vault.create('another one'), /already a vault/);

  await vault.lock();
  assert.equal(await vault.isUnlocked(), false);
  await assert.rejects(vault.read(), vault.LockedError);
  await assert.rejects(vault.update(() => {}), vault.LockedError);
  assert.equal(await vault.unlock(MASTER + ' '), false);
  assert.equal(await vault.isUnlocked(), false);
  assert.equal(await vault.unlock(MASTER), true);
  assert.deepEqual(await vault.read(), []);
});

test('nothing readable is stored', async () => {
  await vault.create(MASTER);
  await vault.saveGenerated(record({ username: 'bob.smith@mail.test' }));
  await vault.lock();
  await vault.saveGenerated(record({ id: 'two', username: 'ann.jones@mail.test', password: 'An0ther!one' }));
  const stored = JSON.stringify(local.all());
  for (const secret of [MASTER, 'bob.smith@mail.test', 'ann.jones@mail.test', 'S3cret!pass', 'An0ther!one', 'example.com']) {
    assert.ok(!stored.includes(secret), secret);
    assert.ok(!stored.includes(Buffer.from(secret).toString('base64').slice(0, 12)), secret);
  }
  assert.deepEqual(session.all(), {});
});

test('uses standard PBKDF2 and AES-256-GCM', async () => {
  // Opened here with Node's own crypto, not with the extension's code.
  await vault.create(MASTER);
  await vault.saveGenerated(record());
  const { kdf, iv, data } = local.all().vault;
  assert.ok(kdf.iterations >= 600_000);
  const key = crypto.pbkdf2Sync(MASTER, Buffer.from(kdf.salt, 'base64'), kdf.iterations, 32, 'sha256');
  const box = Buffer.from(data, 'base64');
  const cipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  cipher.setAuthTag(box.subarray(-16));
  const text = cipher.update(box.subarray(0, -16), undefined, 'utf8') + cipher.final('utf8');
  assert.equal(JSON.parse(text).logins[0].password, 'S3cret!pass');
});

test('never reuses an IV or a salt', async () => {
  await vault.create(MASTER);
  const { salt } = local.all().vault.kdf;
  const seen = new Set();
  for (let i = 0; i < 50; i++) {
    await vault.update(() => {});
    seen.add(local.all().vault.iv);
  }
  assert.equal(seen.size, 50);
  local.clear();
  await vault.create(MASTER);
  assert.notEqual(local.all().vault.kdf.salt, salt);
});

test('refuses a vault that was altered', async () => {
  await vault.create(MASTER);
  const { vault: stored } = local.all();
  const box = Buffer.from(stored.data, 'base64');
  box[10] ^= 1;
  await local.set({ vault: { ...stored, data: box.toString('base64') } });
  assert.equal(await vault.unlock(MASTER), false);
});

test('saves passwords while locked', async () => {
  assert.deepEqual(await vault.saveGenerated(record()), { state: 'no-vault' });
  await vault.create(MASTER);
  await vault.lock();
  assert.deepEqual(await vault.saveGenerated(record({ username: '', password: 'one' })), { state: 'waiting' });
  assert.deepEqual(await vault.saveGenerated(record({ password: 'two' })), { state: 'waiting' });
  assert.equal(local.all().inbox.length, 2);

  await vault.unlock(MASTER);
  const [login, ...rest] = await vault.read();
  assert.equal(rest.length, 0);
  assert.deepEqual([login.username, login.password, login.history[0].password], ['bob', 'two', 'one']);
  assert.deepEqual(local.all().inbox, []);
  assert.equal((await vault.read()).length, 1, 'must be filed only once');
});

test('a damaged waiting password does not block the others', async () => {
  await vault.create(MASTER);
  await vault.lock();
  await vault.saveGenerated(record({ password: 'one' }));
  await vault.saveGenerated(record({ id: 'two', username: 'ann', password: 'two' }));
  const { inbox } = local.all();
  await local.set({ inbox: [{ ...inbox[0], iv: inbox[1].iv }, inbox[1]] });
  await vault.unlock(MASTER);
  assert.deepEqual((await vault.read()).map((login) => login.password), ['two']);
  assert.equal(local.all().inbox.length, 1);
});

test('changes made at the same time are all kept', async () => {
  await vault.create(MASTER);
  await Promise.all(
    Array.from({ length: 25 }, (_, i) => vault.saveGenerated(record({ id: `c${i}`, username: `user${i}` }))),
  );
  assert.equal((await vault.read()).length, 25);
});

test('locks itself after the chosen time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  await vault.create(MASTER);
  assert.equal(alarms.get(vault.LOCK_ALARM), 1_000_000 + 15 * 60_000);
  t.mock.timers.tick(14 * 60_000);
  await vault.read(); // using the vault starts the time again
  t.mock.timers.tick(14 * 60_000);
  assert.equal(await vault.isUnlocked(), true);
  await vault.saveGenerated(record()); // a website must not be able to keep it open
  t.mock.timers.tick(60_000);
  assert.equal(await vault.isUnlocked(), false);
  assert.deepEqual(session.all(), {});

  await vault.unlock(MASTER);
  await vault.setLockMinutes(0);
  t.mock.timers.tick(1000 * 60_000);
  assert.equal(await vault.isUnlocked(), true);
  assert.equal(alarms.size, 0);
});

test('changes the master password', async () => {
  await vault.create(MASTER);
  await vault.saveGenerated(record());
  await vault.lock();
  await vault.saveGenerated(record({ id: 'two', username: 'ann' }));
  assert.equal(await vault.changeMasterPassword('wrong one', 'brand new phrase'), false);
  assert.equal(await vault.changeMasterPassword(MASTER, 'brand new phrase'), true);
  await vault.lock();
  assert.equal(await vault.unlock(MASTER), false);
  assert.equal(await vault.unlock('brand new phrase'), true);
  assert.equal((await vault.read()).length, 2);
});

test('restores and imports backups', async () => {
  await vault.create(MASTER);
  await vault.saveGenerated(record());
  const file = await vault.exportBackup();
  assert.ok(!file.includes('S3cret!pass'));
  await vault.lock();
  await assert.rejects(vault.exportBackup(), vault.LockedError);

  local.clear();
  await vault.restoreBackup(vault.parseBackup(file));
  assert.equal(await vault.unlock(MASTER), true);
  assert.equal((await vault.read())[0].password, 'S3cret!pass');
  await assert.rejects(vault.restoreBackup(vault.parseBackup(file)), /already a vault/);

  local.clear();
  await vault.create('a different master');
  await vault.saveGenerated(record({ id: 'mine', username: 'ann' }));
  assert.equal(await vault.importBackup(vault.parseBackup(file), 'wrong one'), null);
  assert.deepEqual(await vault.importBackup(vault.parseBackup(file), MASTER), { added: 1, updated: 0 });
  await vault.lock();
  assert.equal(await vault.unlock('a different master'), true);
  assert.equal((await vault.read()).length, 2);
});

test('rejects files that are not backups', async () => {
  await vault.create(MASTER);
  const good = JSON.parse(await vault.exportBackup());
  for (const text of ['', 'hello', 'null', '{}', JSON.stringify({ ...good, data: '%%' }), JSON.stringify({ ...good, kdf: null })]) {
    assert.throws(() => vault.parseBackup(text), /not a Suggest Password backup/, text.slice(0, 20));
  }
  assert.throws(() => vault.parseBackup(JSON.stringify({ ...good, version: 2 })), /newer version/);
  const slow = { ...good, kdf: { ...good.kdf, iterations: 1e12 } };
  assert.throws(() => vault.parseBackup(JSON.stringify(slow)), /damaged/);
});
