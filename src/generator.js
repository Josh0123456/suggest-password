// Password generation. Runs as an injected script and in the Node tests, so it
// attaches to globalThis instead of exporting.
(() => {
  const LOWER = 'abcdefghijklmnopqrstuvwxyz';
  const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const DIGITS = '0123456789';
  // Kept to symbols that most sites accept.
  const SYMBOLS = '!@#$%^&*-_=+?';

  const MIN_LENGTH = 8;
  const MAX_LENGTH = 64;
  const DEFAULTS = Object.freeze({ length: 20, digits: true, symbols: true });

  // Bytes past the last full multiple of n are thrown away. Using them would
  // make the first characters of the alphabet slightly more likely.
  function randomIndex(n) {
    const limit = 256 - (256 % n);
    const byte = new Uint8Array(1);
    do crypto.getRandomValues(byte);
    while (byte[0] >= limit);
    return byte[0] % n;
  }

  function generate({ length, digits, symbols }) {
    const classes = [LOWER, UPPER];
    if (digits) classes.push(DIGITS);
    if (symbols) classes.push(SYMBOLS);
    const alphabet = classes.join('');

    // Redraw the whole password until every class appears. Forcing characters
    // into fixed positions instead would make it more predictable.
    for (;;) {
      const password = Array.from({ length }, () => alphabet[randomIndex(alphabet.length)]);
      const complete = classes.every((set) => password.some((char) => set.includes(char)));
      if (complete || length < classes.length) return password.join('');
    }
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  function normalizeSettings(stored = {}) {
    const length = Number.isInteger(stored.length) ? stored.length : DEFAULTS.length;
    return {
      length: clamp(length, MIN_LENGTH, MAX_LENGTH),
      digits: typeof stored.digits === 'boolean' ? stored.digits : DEFAULTS.digits,
      symbols: typeof stored.symbols === 'boolean' ? stored.symbols : DEFAULTS.symbols,
    };
  }

  // The lengths a site allows, from its fields' minlength and maxlength.
  // The DOM reports -1 when the attribute is missing.
  function lengthRange(fields) {
    const maxes = fields.map((field) => field.maxLength).filter((n) => n > 0);
    const mins = fields.map((field) => field.minLength).filter((n) => n > 0);
    const max = Math.min(MAX_LENGTH, ...maxes);
    return { min: Math.min(max, Math.max(MIN_LENGTH, ...mins)), max };
  }

  globalThis.passwordGenerator = { generate, normalizeSettings, lengthRange, clamp };
})();
