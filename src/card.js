// The small card that shows the suggested password and its settings.
(() => {
  const { generate, lengthRange, clamp } = globalThis.passwordGenerator;
  const { clickedField, findFields, describe, fill } = globalThis.passwordFields;

  // These files run again on every use, so close the card from last time.
  globalThis.passwordCard?.close();

  const GAP = 12;
  const STYLE = `
    :host {
      all: initial !important;
      position: fixed !important;
      inset: var(--top, 0) auto auto var(--left, 0) !important;
      display: block !important;
      z-index: 2147483647 !important;
      color-scheme: light dark !important;
    }
    * { box-sizing: border-box; }
    .card {
      width: 300px;
      max-width: calc(100vw - ${GAP * 2}px);
      padding: 14px;
      display: grid;
      gap: 12px;
      font: 14px/1.4 system-ui, sans-serif;
      color: light-dark(#1b1d22, #eceef2);
      background: light-dark(#ffffff, #25272d);
      border: 1px solid light-dark(#d5d8de, #41444d);
      border-radius: 12px;
      box-shadow: 0 10px 30px rgb(0 0 0 / 0.28);
    }
    header, .length, .actions { display: flex; align-items: center; gap: 8px; }
    header { justify-content: space-between; font-weight: 600; }
    output.password {
      padding: 10px;
      font: 15px/1.5 ui-monospace, Consolas, monospace;
      overflow-wrap: anywhere;
      user-select: all;
      background: light-dark(#f1f3f6, #181a1e);
      border-radius: 8px;
    }
    .length input { flex: 1; min-width: 0; margin: 0; }
    .length output { min-width: 2ch; text-align: right; font-variant-numeric: tabular-nums; }
    input { accent-color: light-dark(#2557d6, #86a8ff); }
    .kinds { display: flex; gap: 18px; }
    .kinds label { display: flex; align-items: center; gap: 6px; }
    .kinds input { margin: 0; }
    .username { display: grid; gap: 4px; }
    .username input {
      width: 100%;
      padding: 7px 10px;
      font: inherit;
      color: inherit;
      background: light-dark(#ffffff, #181a1e);
      border: 1px solid light-dark(#c3c7cf, #545863);
      border-radius: 8px;
    }
    button {
      font: inherit;
      color: inherit;
      padding: 7px 12px;
      background: light-dark(#ffffff, #33363e);
      border: 1px solid light-dark(#c3c7cf, #545863);
      border-radius: 8px;
      cursor: pointer;
    }
    button:hover { background: light-dark(#f1f3f6, #3e424b); }
    .actions button { flex: 1; }
    button.close { padding: 0 7px; font-size: 18px; line-height: 24px; border-color: transparent; background: none; }
    p { margin: 0; }
    .status:empty { display: none; }
    .warning { color: light-dark(#a33a00, #ffb084); }
    .saved { font-size: 13px; }
    .saved:not(.warning) { color: light-dark(#5a5f6b, #a9aebb); }
  `;

  const SAVED = {
    saved: 'Saved in your vault.',
    waiting: 'Saved. You’ll see it the next time you unlock your vault.',
  };

  let host = null;
  let whileOpen = null;

  function h(tag, props = {}, ...children) {
    const element = Object.assign(document.createElement(tag), props);
    element.append(...children);
    return element;
  }

  // Beside the form if there is room, because the browser's own list of saved
  // logins opens below the fields. A form can be as wide as the page, so the
  // fields alone are the second choice.
  function place(fields) {
    const { width, height } = host.getBoundingClientRect();
    const around = (elements) => {
      const boxes = elements.map((element) => element.getBoundingClientRect());
      return {
        left: Math.min(...boxes.map((box) => box.left)),
        right: Math.max(...boxes.map((box) => box.right)),
        top: Math.min(...boxes.map((box) => box.top)),
        bottom: Math.max(...boxes.map((box) => box.bottom)),
      };
    };
    let left = innerWidth - width - GAP;
    let top = GAP;
    if (fields.length) {
      const inner = around(fields);
      const outer = around([...fields, ...fields.map((field) => field.form).filter(Boolean)]);
      const beside = [outer, inner]
        .flatMap((area) => [area.right + GAP, area.left - GAP - width])
        .find((x) => x >= GAP && x + width + GAP <= innerWidth);
      left = beside ?? inner.left;
      top = inner.top;
      if (beside === undefined) {
        const above = inner.top - GAP - height;
        top = above >= GAP ? above : inner.bottom + GAP;
      }
    }
    host.style.setProperty('--left', `${clamp(left, GAP, Math.max(GAP, innerWidth - width - GAP))}px`);
    host.style.setProperty('--top', `${clamp(top, GAP, Math.max(GAP, innerHeight - height - GAP))}px`);
  }

  async function copy(text, root) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // The clipboard API is missing on http pages and blocked in some frames.
      const box = h('textarea', { value: text });
      box.style.cssText = 'position:fixed;opacity:0';
      root.append(box);
      box.select();
      const copied = document.execCommand('copy');
      box.remove();
      return copied;
    }
  }

  function open({ editable, canFill, settings }) {
    close();
    whileOpen = new AbortController();
    const { signal } = whileOpen;
    const id = crypto.randomUUID();
    const clicked = editable ? clickedField() : null;
    let fields = canFill ? findFields(clicked) : [];
    const form = describe(fields);
    const range = lengthRange(fields);
    let length = clamp(settings.length, range.min, range.max);
    let password = '';

    const passwordText = h('output', { className: 'password' });
    const lengthText = h('output', { value: length });
    const slider = h('input', { type: 'range', min: range.min, max: range.max, value: length });
    const digits = h('input', { type: 'checkbox', checked: settings.digits });
    const symbols = h('input', { type: 'checkbox', checked: settings.symbols });
    const username = h('input', {
      type: 'text', autocomplete: 'off', spellcheck: false, value: form.username?.value.trim() ?? '',
    });
    const copyButton = h('button', { type: 'button', textContent: 'Copy' });
    const againButton = h('button', { type: 'button', textContent: 'New password' });
    const closeButton = h('button', { type: 'button', className: 'close', textContent: '×', ariaLabel: 'Close' });
    const status = h('p', { className: 'status', role: 'status' });
    const saved = h('p', { className: 'saved', role: 'status' });
    const setUpButton = h('button', { type: 'button', textContent: 'Set up your vault' });
    let state = '';

    function say(text, warning = false) {
      status.textContent = text;
      status.classList.toggle('warning', warning);
    }

    function draw() {
      password = generate({ length, digits: digits.checked, symbols: symbols.checked });
      passwordText.value = password;
      lengthText.value = length;
    }

    function apply() {
      copyButton.textContent = 'Copy';
      if (!canFill) {
        return say('This form comes from another site, so it can’t be filled. Copy the password instead.', true);
      }
      // Some pages rebuild their form while it is being filled in.
      if (!fields.length || fields.some((field) => !field.isConnected)) fields = findFields(null);
      if (!fields.length) return say('No new password field found. Copy this one to use and save it.', true);

      const filled = password;
      fill(fields, filled);
      record();
      say(fields.length === 1 ? 'Filled 1 field.' : `Filled ${fields.length} fields.`);
      setTimeout(() => {
        if (password !== filled || fields.every((field) => field.value === filled)) return;
        say('The site changed or cleared this password. Try a shorter one or turn off symbols.', true);
      }, 200);
    }

    // Sent for every password that reaches the page or the clipboard, so one
    // that is in use somewhere is never lost.
    async function record() {
      const message = { type: 'save', id, username: username.value.trim(), password, change: form.change };
      const reply = await chrome.runtime.sendMessage(message).catch(() => null);
      if (signal.aborted) return;
      state = reply?.state ?? 'failed';
      if (reply?.username && !username.value) username.value = reply.username;
      saved.classList.toggle('warning', !(state in SAVED));
      if (state in SAVED) saved.textContent = SAVED[state];
      else if (state === 'no-vault') saved.textContent = 'Not saved, because you don’t have a vault yet.';
      else saved.textContent = 'This couldn’t be saved. Copy it before you leave.';
      if (state === 'no-vault') saved.after(setUpButton);
      else setUpButton.remove();
    }

    function save(change) {
      chrome.runtime.sendMessage({ type: 'settings', change }).catch(() => {});
      draw();
      apply();
    }

    slider.addEventListener('input', () => {
      length = slider.valueAsNumber;
      draw();
    });
    // The page is only filled once the slider is let go.
    slider.addEventListener('change', () => save({ length }));
    digits.addEventListener('change', () => save({ digits: digits.checked }));
    symbols.addEventListener('change', () => save({ symbols: symbols.checked }));
    againButton.addEventListener('click', () => {
      draw();
      apply();
    });
    copyButton.addEventListener('click', async () => {
      copyButton.textContent = (await copy(password, card)) ? 'Copied' : 'Copy failed';
      record();
    });
    username.addEventListener('change', () => {
      if (state) record();
    });
    // Follow the page's own username field until the card's is edited.
    let edited = false;
    username.addEventListener('input', () => (edited = true));
    form.username?.addEventListener('change', () => {
      if (edited) return;
      username.value = form.username.value.trim();
      if (state) record();
    }, { signal });
    setUpButton.addEventListener('click', () => chrome.runtime.sendMessage({ type: 'open-vault' }));
    // Back from setting up the vault: save what could not be saved before.
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && state === 'no-vault') record();
    }, { signal });
    closeButton.addEventListener('click', close);

    const card = h(
      'div',
      { className: 'card', role: 'dialog', ariaLabel: 'Suggested password' },
      h('header', {}, 'Suggested password', closeButton),
      passwordText,
      h('label', { className: 'length' }, 'Length', slider, lengthText),
      h(
        'div',
        { className: 'kinds' },
        h('label', {}, digits, 'Numbers'),
        h('label', {}, symbols, 'Symbols'),
      ),
      h('label', { className: 'username' }, 'Username or email', username),
      h('div', { className: 'actions' }, copyButton, againButton),
      status,
      saved,
    );
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
    });

    host = document.createElement('div');
    // Clicks in the card should not count as clicks outside a page's own popup.
    for (const type of ['pointerdown', 'mousedown', 'click', 'keydown', 'keypress', 'keyup', 'input', 'change', 'focusin']) {
      host.addEventListener(type, (event) => event.stopPropagation());
    }
    // Closed, so scripts on the page cannot read the card.
    const shadow = host.attachShadow({ mode: 'closed' });
    // Unlike a <style> tag, this works on pages with a strict content policy.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLE);
    shadow.adoptedStyleSheets = [sheet];
    shadow.append(card);

    // An open modal dialog makes everything outside it unclickable.
    const dialogs = document.querySelectorAll('dialog:modal');
    (dialogs[dialogs.length - 1] ?? document.documentElement).append(host);
    host.popover = 'manual';
    host.showPopover();

    draw();
    apply();
    place(fields);
    // Messages and long passwords make the card taller later on.
    const resized = new ResizeObserver(() => place(fields.filter((field) => field.isConnected)));
    resized.observe(host);
    signal.addEventListener('abort', () => resized.disconnect());
    copyButton.focus({ preventScroll: true });
  }

  function close() {
    whileOpen?.abort();
    host?.remove();
    host = null;
  }

  globalThis.passwordCard = { open, close };
})();
