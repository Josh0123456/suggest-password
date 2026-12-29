// Finds the username and password fields on a page and fills them.
(() => {
  const PASSWORD = /pass(word|phrase|code)|passwd|pwd/i;
  const CURRENT = /current|existing|\bold\b|old[_-]?pass|pass(word)?[_-]?old/i;
  const CONFIRM = /confirm|repeat|again|verif|re-?(type|enter)/i;
  const SIGNUP = /sign[ _-]?up|regist|create|join|reset|new/i;
  const USERNAME = /user|e-?mail|log-?in|account|handle|nick/i;
  const SIGNUP_PAGE = /sign[_-]?up|regist|create|join/i;
  const NOT_A_PASSWORD = /\b(cc-|one-time-code)/i;

  function* inputsIn(root) {
    for (const element of root.querySelectorAll('*')) {
      if (!(element instanceof HTMLElement)) continue;
      if (element instanceof HTMLInputElement) yield element;
      const shadow = chrome.dom.openOrClosedShadowRoot(element);
      if (shadow) yield* inputsIn(shadow);
    }
  }

  function hints(field) {
    const labels = [...(field.labels ?? [])].map((label) => label.textContent);
    return [field.name, field.id, field.placeholder, field.ariaLabel, ...labels].join(' ');
  }

  const isMarkedNew = (field) => /\bnew-password\b/i.test(field.autocomplete);
  const isConfirm = (field) => CONFIRM.test(hints(field));
  const isCurrent = (field) =>
    !isMarkedNew(field) &&
    (/\bcurrent-password\b/i.test(field.autocomplete) || CURRENT.test(hints(field)));

  function isPassword(field) {
    if (NOT_A_PASSWORD.test(field.autocomplete)) return false;
    if (field.type === 'password') return true;
    // A "show password" button turns the field into a text field.
    return field.type === 'text' && (isMarkedNew(field) || PASSWORD.test(hints(field)));
  }

  const isUsable = (field) => !field.disabled && !field.readOnly && isVisible(field);

  function isVisible(field) {
    if (!field.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const box = field.getBoundingClientRect();
    // Fields parked off the left or top edge are traps for bots.
    return box.width > 1 && box.height > 1 && box.right + scrollX > 0 && box.bottom + scrollY > 0;
  }

  function clickedField() {
    let element = document.activeElement;
    for (;;) {
      const shadow = element instanceof HTMLElement && chrome.dom.openOrClosedShadowRoot(element);
      if (!shadow?.activeElement) break;
      element = shadow.activeElement;
    }
    return element instanceof HTMLInputElement ? element : null;
  }

  // Picks the fields of one form that should receive the new password.
  function newFieldsOf(form, clicked) {
    let fields = form.filter((field) => !isCurrent(field));
    const firstMarked = fields.findIndex(isMarkedNew);
    if (firstMarked > 0) fields = fields.slice(firstMarked);
    // Three unlabelled fields are the usual current, new, confirm.
    else if (firstMarked < 0 && form.length === 3 && fields.length === 3) fields = fields.slice(1);

    // The user pointed at this exact field, so trust them over the guess.
    if (clicked && !fields.includes(clicked)) return [clicked];

    // Settings pages can hold many secret fields. Never overwrite them all.
    if (fields.length > 2) {
      const main =
        clicked && !isConfirm(clicked) ? clicked : fields.find((field) => !isConfirm(field));
      fields = fields.filter((field) => field === main || isConfirm(field));
    }
    return fields;
  }

  function formWords({ form }) {
    if (!form) return '';
    return ['id', 'name', 'action', 'class'].map((name) => form.getAttribute(name)).join(' ');
  }

  function score(fields) {
    return (
      (fields.some(isMarkedNew) ? 4 : 0) +
      (fields.length > 1 ? 2 : 0) +
      (SIGNUP.test(formWords(fields[0])) ? 1 : 0)
    );
  }

  function findFields(clicked) {
    const passwords = [...inputsIn(document)].filter((f) => isPassword(f) && isUsable(f));
    const forms = Map.groupBy(passwords, (field) => field.form);

    if (clicked && passwords.includes(clicked)) return newFieldsOf(forms.get(clicked.form), clicked);

    // The click was near the form, not in a password field. Prefer the form
    // that was clicked in, then the one that looks most like a signup.
    if (clicked?.form && forms.has(clicked.form)) {
      const fields = newFieldsOf(forms.get(clicked.form), null);
      if (fields.length) return fields;
    }
    let best = [];
    let bestScore = -1;
    for (const form of forms.values()) {
      const fields = newFieldsOf(form, null);
      if (fields.length && score(fields) > bestScore) {
        best = fields;
        bestScore = score(fields);
      }
    }
    // Some signup pages wrongly mark their only password field as the current one.
    if (!best.length && passwords.length === 1 && SIGNUP_PAGE.test(location.pathname)) return passwords;
    return best;
  }

  // The field of the same form that most looks like it holds the username.
  function findUsername(fields, password) {
    const rank = (field) => {
      if (/\busername\b/i.test(field.autocomplete)) return 3;
      if (field.type === 'email' || /\bemail\b/i.test(field.autocomplete)) return 2;
      return USERNAME.test(hints(field)) ? 1 : 0;
    };
    return fields
      .filter((field) => /^(text|email|tel)$/.test(field.type) && field.form === password.form)
      .filter((field) => !isPassword(field) && isVisible(field) && rank(field) > 0)
      .sort((a, b) => rank(b) - rank(a))[0];
  }

  // What the card needs to know about the form it is filling.
  function describe(filled) {
    if (!filled.length) return { username: null, change: false };
    const all = [...inputsIn(document)];
    return {
      username: findUsername(all, filled[0]) ?? null,
      change: all.some(
        (field) => field.form === filled[0].form && !filled.includes(field) &&
          field.type === 'password' && isUsable(field) && isCurrent(field),
      ) || isThirdOfThree(all, filled),
    };
  }

  // Current, new, confirm, without any labels.
  function isThirdOfThree(all, filled) {
    const form = all.filter((f) => f.form === filled[0].form && isPassword(f) && isUsable(f));
    return form.length === 3 && filled.length === 2 && !filled.includes(form[0]);
  }

  // Fills a saved login. Signup forms are left alone: only a field for an
  // existing password will do. Returns false if there is no such field.
  function fillLogin(username, password) {
    const all = [...inputsIn(document)];
    const passwords = all.filter((field) => isPassword(field) && !isMarkedNew(field) && isUsable(field));
    const forms = Map.groupBy(passwords, (field) => field.form);
    const alone = passwords.filter((field) => forms.get(field.form).length === 1);
    const clicked = clickedField();
    const field =
      alone.find((candidate) => candidate === clicked) ??
      passwords.find(isCurrent) ??
      alone.find((candidate) => !SIGNUP.test(formWords(candidate))) ??
      alone[0];
    if (field) {
      const name = findUsername(all, field);
      if (name && username && isUsable(name)) fill([name], username);
      fill([field], password);
      return true;
    }
    // Some sites ask for the username first and the password on the next page.
    const name = !passwords.length && username && all.find((f) => isUsable(f) && findUsername([f], f));
    if (name) fill([name], username);
    return Boolean(name);
  }

  // One field at a time, value then events, the way typing would do it. Form
  // libraries that keep their own copy of the value only update on the events.
  function fill(fields, password) {
    for (const field of fields) {
      field.value = password;
      field.dispatchEvent(
        new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: password }),
      );
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  globalThis.passwordFields = { clickedField, findFields, describe, fill, fillLogin };
})();
