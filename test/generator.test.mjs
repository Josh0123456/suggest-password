import test from 'node:test';
import assert from 'node:assert/strict';
import '../src/generator.js';

const { generate, normalizeSettings, lengthRange } = globalThis.passwordGenerator;
const all = { digits: true, symbols: true };

test('uses the requested length', () => {
  for (const length of [1, 3, 8, 20, 64]) {
    assert.equal(generate({ length, ...all }).length, length);
  }
});

test('contains every enabled kind of character', () => {
  for (let i = 0; i < 2000; i++) {
    const password = generate({ length: 8, ...all });
    for (const kind of [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/]) assert.match(password, kind);
  }
});

test('leaves out disabled kinds', () => {
  for (let i = 0; i < 500; i++) {
    assert.match(generate({ length: 20, digits: false, symbols: false }), /^[a-zA-Z]+$/);
    assert.match(generate({ length: 20, digits: true, symbols: false }), /^[a-zA-Z0-9]+$/);
    assert.doesNotMatch(generate({ length: 20, digits: false, symbols: true }), /[0-9]/);
  }
});

test('does not repeat passwords', () => {
  const seen = new Set(Array.from({ length: 5000 }, () => generate({ length: 20, ...all })));
  assert.equal(seen.size, 5000);
});

test('picks characters evenly', () => {
  // Length 64 makes the every-kind redraw so rare that it cannot skew the counts.
  const counts = new Map();
  const draws = 64 * 8000;
  for (let i = 0; i < 8000; i++) {
    for (const char of generate({ length: 64, ...all })) counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  assert.equal(counts.size, 75);
  const expected = draws / 75;
  for (const [char, count] of counts) {
    assert.ok(Math.abs(count - expected) < expected * 0.08, `${char}: ${count}, expected about ${expected}`);
  }
});

test('replaces missing or damaged settings', () => {
  const defaults = { length: 20, digits: true, symbols: true };
  assert.deepEqual(normalizeSettings(), defaults);
  assert.deepEqual(normalizeSettings({ length: '30', digits: 1, symbols: null }), defaults);
  assert.equal(normalizeSettings({ length: 2 }).length, 8);
  assert.equal(normalizeSettings({ length: 900 }).length, 64);
  assert.deepEqual(normalizeSettings({ length: 32, digits: false, symbols: false }), {
    length: 32,
    digits: false,
    symbols: false,
  });
});

test('follows the length limits of the site', () => {
  const field = (minLength, maxLength) => ({ minLength, maxLength });
  assert.deepEqual(lengthRange([]), { min: 8, max: 64 });
  assert.deepEqual(lengthRange([field(-1, -1)]), { min: 8, max: 64 });
  assert.deepEqual(lengthRange([field(12, 128), field(-1, 16)]), { min: 12, max: 16 });
  assert.deepEqual(lengthRange([field(-1, 4)]), { min: 4, max: 4 });
});
