import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, readPasswordFile } from '../src/csv.js';
import { addImported } from '../src/logins.js';

const CHROME = 'name,url,username,password,note\r\n';
const NOW = 5000;
const olds = (login) => login.history.map((old) => old.password);

test('reads quotes, commas, line breaks and a byte order mark', () => {
  assert.deepEqual(parseCsv('\uFEFFa,b\r\n"x,1","say ""hi"""\n"two\r\nlines",\n\n'), [
    ['a', 'b'], ['x,1', 'say "hi"'], ['two\r\nlines', ''],
  ]);
  assert.deepEqual(parseCsv('a,b"c'), [['a', 'b"c']]);
  assert.throws(() => parseCsv('a,"b\nc,d\n'), /damaged/);
});

test('reads files from Chrome, Firefox and Safari', () => {
  const same = { origins: ['https://example.com'], username: 'bob', password: 'p,"w' };
  const files = {
    chrome: `${CHROME}example.com,https://example.com/login?a=1,bob,"p,""w",a note\r\n`,
    firefox: `"url","username","password","httpRealm","formActionOrigin","guid","timeCreated","timeLastUsed","timePasswordChanged"\r\n"https://example.com","bob","p,""w",,"https://example.com","{1}","1","2","3000"\r\n`,
    safari: `Title,URL,Username,Password,Notes,OTPAuth\nExample,https://example.com/,bob,"p,""w",,\n`,
  };
  for (const [name, text] of Object.entries(files)) {
    const { logins, skipped } = readPasswordFile(text);
    assert.deepEqual(logins, [{ ...same, time: name === 'firefox' ? 3000 : null }], name);
    assert.deepEqual(skipped, []);
  }
});

test('keeps passwords exactly as they are', () => {
  for (const password of [' spaces ', '=1+1', 'ünï-çødé', '"', "'", '\\n', '0012']) {
    const text = `${CHROME}x,https://example.com,bob,"${password.replaceAll('"', '""')}",\n`;
    assert.equal(readPasswordFile(text).logins[0].password, password);
  }
});

test('says what it skipped', () => {
  const { logins, skipped } = readPasswordFile(
    `${CHROME}app,android://hash@com.example/,bob,pw,\nx,https://example.com/,ann,,\ny,https://ok.com/,,pw,\nshort\n`,
  );
  assert.deepEqual(logins.map((login) => login.origins[0]), ['https://ok.com']);
  assert.deepEqual(skipped, [
    { name: 'android://hash@com.example/, bob', reason: 'not a website' },
    { name: 'https://example.com/, ann', reason: 'no password' },
    { name: 'Empty row', reason: 'not a website' },
  ]);
});

test('offers old http logins on https too, but not the other way round', () => {
  const [old, port, secure] = readPasswordFile(
    `${CHROME}a,http://old.com/x,b,p,\nb,http://router.lan:8080/,b,p,\nc,https://new.com/,b,p,\n`,
  ).logins.map((login) => login.origins);
  assert.deepEqual(old, ['https://old.com', 'http://old.com']);
  assert.deepEqual(port, ['http://router.lan:8080']);
  assert.deepEqual(secure, ['https://new.com']);
});

test('refuses other files', () => {
  for (const text of ['', 'hello', '{"format":"x"}', 'name,url,username\nx,https://a.com,bob\n']) {
    assert.throws(() => readPasswordFile(text), /doesn’t look like a password file/);
  }
});

const imported = (over = {}) => ({ origins: ['https://example.com'], username: 'bob', password: 'csv', time: null, ...over });
const saved = (over = {}) => ({
  id: '1', origins: ['https://www.example.com'], username: 'bob', password: 'vault', created: 1000, updated: 1000, history: [], ...over,
});

test('adds new logins, and importing twice changes nothing', () => {
  const logins = [];
  const rows = [imported(), imported({ username: 'ann' }), imported({ origins: ['https://other.com'] })];
  assert.deepEqual(addImported(logins, rows, NOW), { added: 3, updated: 0, conflicts: 0, known: 0 });
  assert.equal(new Set(logins.map((login) => login.id)).size, 3);
  const before = structuredClone(logins);
  assert.deepEqual(addImported(logins, rows, NOW + 1), { added: 0, updated: 0, conflicts: 0, known: 3 });
  assert.deepEqual(logins, before);
});

test('never replaces a vault password with one of unknown age', () => {
  const logins = [saved()];
  assert.deepEqual(addImported(logins, [imported()], NOW), { added: 0, updated: 0, conflicts: 1, known: 0 });
  assert.deepEqual([logins.length, logins[0].password, olds(logins[0])], [1, 'vault', ['csv']]);
  assert.equal(addImported(logins, [imported()], NOW).known, 1, 'already among the earlier passwords');
});

test('uses the dates in a Firefox file', () => {
  const newer = [saved()];
  assert.equal(addImported(newer, [imported({ time: 2000 })], NOW).updated, 1);
  assert.deepEqual([newer[0].password, olds(newer[0])], ['csv', ['vault']]);
  const older = [saved()];
  assert.equal(addImported(older, [imported({ time: 500 })], NOW).conflicts, 1);
  assert.equal(older[0].password, 'vault');
});

test('copes with thousands of logins', () => {
  const rows = Array.from({ length: 5000 }, (_, i) => imported({ origins: [`https://site${i}.com`] }));
  const logins = [];
  const start = performance.now();
  addImported(logins, rows, NOW);
  addImported(logins, rows, NOW);
  assert.equal(logins.length, 5000);
  assert.ok(performance.now() - start < 2000);
});
