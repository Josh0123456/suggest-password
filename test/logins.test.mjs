import test from 'node:test';
import assert from 'node:assert/strict';
import { applyGenerated, belongsTo, mergeLogins, sameSite, toOrigin } from '../src/logins.js';

const SITE = 'https://example.com';
const MINUTE = 60_000;
const login = (over = {}) => ({
  id: 'old', origins: [SITE], username: 'bob', password: 'first', created: 1, updated: 1, history: [], ...over,
});
const record = (over = {}) => ({
  id: 'card', origin: SITE, username: '', password: 'new', time: 1000, change: false, ...over,
});
const olds = (entry) => entry.history.map((old) => old.password);

test('reads websites the way people type them', () => {
  assert.equal(toOrigin('example.com'), SITE);
  assert.equal(toOrigin(' https://example.com/login?x=1 '), SITE);
  assert.equal(toOrigin('localhost:3000'), 'https://localhost:3000');
  assert.equal(toOrigin('http://example.com'), 'http://example.com');
  assert.equal(toOrigin('http://[::1]:8080/x'), 'http://[::1]:8080');
  assert.equal(toOrigin('bücher.example'), 'https://xn--bcher-kva.example');
  for (const bad of ['', '   ', 'two%20words', 'javascript:alert(1)', 'file:///c:/x', 'chrome-extension://abc/x', 'two words']) {
    assert.equal(toOrigin(bad), null, bad);
  }
});

test('offers a login on its own site only', () => {
  assert.ok(sameSite(SITE, 'https://www.example.com'));
  for (const other of [
    'http://example.com', 'https://example.com:8443', 'https://login.example.com', 'https://example.com.evil.net',
    'https://examp1e.com', 'https://notexample.com', 'https://www.www.example.com',
  ]) {
    assert.ok(!sameSite(SITE, other), other);
  }
  assert.ok(belongsTo(login({ origins: ['https://a.com', SITE] }), SITE));
});

test('a new signup becomes one login, whatever is changed on the card', () => {
  const logins = [];
  applyGenerated(logins, record({ password: 'one' }));
  applyGenerated(logins, record({ password: 'two' }));
  applyGenerated(logins, record({ password: 'two', username: 'bo' }));
  applyGenerated(logins, record({ password: 'two', username: 'bob' }));
  assert.equal(logins.length, 1);
  assert.equal(logins[0].username, 'bob');
  assert.equal(logins[0].password, 'two');
  assert.deepEqual(olds(logins[0]), ['one']);
});

test('trying a signup again reuses the unnamed login, but not a day later', () => {
  const logins = [];
  applyGenerated(logins, record({ id: 'a', password: 'one' }));
  applyGenerated(logins, record({ id: 'b', password: 'two', time: 1000 + 5 * MINUTE, username: 'bob' }));
  assert.equal(logins.length, 1);
  assert.deepEqual([logins[0].username, logins[0].password, olds(logins[0])], ['bob', 'two', ['one']]);

  const later = [];
  applyGenerated(later, record({ id: 'a', password: 'one' }));
  applyGenerated(later, record({ id: 'b', password: 'two', time: 1000 + 24 * 60 * MINUTE }));
  assert.deepEqual(later.map((entry) => entry.password), ['one', 'two']);
});

test('a known username updates that login and keeps the old password', () => {
  const logins = [login()];
  applyGenerated(logins, record({ username: 'bob' }));
  assert.equal(logins.length, 1);
  assert.equal(logins[0].password, 'new');
  assert.deepEqual(olds(logins[0]), ['first']);
});

test('typing a known username on the card folds the new login into it', () => {
  const logins = [login()];
  applyGenerated(logins, record({ password: 'one' }));
  applyGenerated(logins, record({ password: 'two' }));
  assert.equal(logins.length, 2);
  applyGenerated(logins, record({ password: 'two', username: 'bob' }));
  assert.equal(logins.length, 1);
  assert.equal(logins[0].password, 'two');
  assert.deepEqual(olds(logins[0]).sort(), ['first', 'one']);
});

test('correcting a username leaves the other login in place', () => {
  const logins = [login()];
  applyGenerated(logins, record({ username: 'bob' }));
  applyGenerated(logins, record({ username: 'bobby' }));
  assert.deepEqual(logins.map((entry) => entry.username), ['bob', 'bobby']);
  assert.ok(olds(logins[0]).includes('first'));
});

test('a change-password form updates the only login for the site', () => {
  const logins = [login(), login({ id: 'x', origins: ['https://other.com'] })];
  const changed = applyGenerated(logins, record({ change: true }));
  assert.equal(changed.username, 'bob');
  applyGenerated(logins, record({ change: true, password: 'newer' }));
  assert.equal(logins.length, 2);
  assert.deepEqual([logins[0].password, olds(logins[0])], ['newer', ['new', 'first']]);

  const two = [login(), login({ id: 'x', username: 'ann' })];
  applyGenerated(two, record({ change: true }));
  assert.equal(two.length, 3, 'must not guess between two logins');
});

test('importing keeps the newer password and loses nothing', () => {
  const logins = [login({ password: 'mine', updated: 5 })];
  const incoming = [
    login({ id: 'b1', password: 'theirs', updated: 9, history: [{ password: 'first', time: 2 }] }),
    login({ id: 'b2', username: 'ann' }),
    { id: 'junk', origins: ['javascript:alert(1)'] },
  ];
  assert.deepEqual(mergeLogins(logins, structuredClone(incoming)), { added: 1, updated: 1 });
  assert.deepEqual([logins[0].password, olds(logins[0])], ['theirs', ['mine', 'first']]);
  // Importing the same file again changes nothing.
  assert.deepEqual(mergeLogins(logins, structuredClone(incoming)), { added: 0, updated: 0 });

  const newer = [login({ password: 'mine', updated: 50 })];
  mergeLogins(newer, [login({ id: 'b', password: 'theirs', updated: 9 })]);
  assert.deepEqual([newer[0].password, olds(newer[0])], ['mine', ['theirs']]);
});
