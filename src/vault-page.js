// The vault's own page. It is the toolbar popup, and with "?tab" a full tab.
import * as vault from './vault.js';
import { readPasswordFile } from './csv.js';
import { addImported, belongsTo, hostOf, setPassword, toOrigin } from './logins.js';

const MIN_MASTER_LENGTH = 12;
const LOCK_CHOICES = [
  [5, 'After 5 minutes'],
  [15, 'After 15 minutes'],
  [60, 'After 1 hour'],
  [240, 'After 4 hours'],
  [0, 'When the browser closes'],
];

const app = document.querySelector('#app');
const inTab = location.search === '?tab';
document.body.classList.toggle('tab', inTab);

let tab = null; // the page the popup was opened on
let site = null; // and its origin, if it is a website
let query = '';

function h(name, props = {}, ...children) {
  const element = Object.assign(document.createElement(name), props);
  element.append(...children.filter(Boolean));
  return element;
}

function button(textContent, onclick, className = '') {
  return h('button', { type: 'button', textContent, onclick, className });
}

function show(...children) {
  app.replaceChildren(...children.filter(Boolean));
  app.querySelector('[autofocus]')?.focus();
}

// `action` returns a message if something is wrong.
function form(action, ...children) {
  const message = h('p', { className: 'message', role: 'alert' });
  const element = h('form', { noValidate: true }, ...children, message);
  element.addEventListener('submit', async (event) => {
    event.preventDefault();
    message.textContent = '';
    const buttons = element.querySelectorAll('button');
    for (const each of buttons) each.disabled = true;
    try {
      message.textContent = (await action()) ?? '';
    } catch (error) {
      if (error instanceof vault.LockedError) return start();
      message.textContent = error.message;
    } finally {
      for (const each of buttons) each.disabled = false;
    }
  });
  return element;
}

function secretInput(props = {}) {
  return h('input', { type: 'password', className: 'secret', autocomplete: 'off', spellcheck: false, ...props });
}

function copyButton(label, value) {
  const copy = button(label, async () => {
    await navigator.clipboard.writeText(value());
    copy.textContent = 'Copied';
    setTimeout(() => (copy.textContent = label), 1500);
  });
  return copy;
}

function newMasterFields(label = 'Master password') {
  const first = secretInput({ autocomplete: 'new-password' });
  const second = secretInput({ autocomplete: 'new-password' });
  return {
    first,
    rows: [h('label', {}, label, first), h('label', {}, 'Type it again', second)],
    problem() {
      if (first.value.length < MIN_MASTER_LENGTH) {
        return `Use at least ${MIN_MASTER_LENGTH} characters. A few random words work well.`;
      }
      if (first.value !== second.value) return 'The two passwords don’t match.';
    },
  };
}

function openTab() {
  chrome.tabs.create({ url: chrome.runtime.getURL('src/vault.html?tab') });
  window.close();
}

// Returns the text of the chosen file, or null.
async function chooseFile(accept) {
  const input = h('input', { type: 'file', accept });
  const file = await new Promise((resolve) => {
    input.onchange = () => resolve(input.files[0]);
    input.oncancel = () => resolve(null);
    // Kept in the page, or the browser may discard it while the dialog is open.
    input.hidden = true;
    document.body.append(input);
    input.click();
  });
  input.remove();
  return file ? file.text() : null;
}

async function chooseBackup() {
  const text = await chooseFile('.json,application/json');
  return text === null ? null : vault.parseBackup(text);
}

const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

// --- Screens

function setupScreen() {
  const master = newMasterFields();
  master.first.autofocus = true;
  const problem = h('p', { className: 'message', role: 'alert' });
  const restore = button('Restore a backup instead', async () => {
    // Choosing a file closes the popup.
    if (!inTab) return openTab();
    try {
      const backup = await chooseBackup();
      if (!backup) return;
      await vault.restoreBackup(backup);
      start();
    } catch (error) {
      problem.textContent = error.message;
    }
  }, 'plain');
  show(
    h('h1', {}, 'Create your vault'),
    h('p', {}, 'Your master password encrypts everything you save. Nobody can reset it, so write it down and keep it somewhere safe.'),
    form(
      async () => master.problem() ?? (await vault.create(master.first.value)),
      ...master.rows,
      h('button', { className: 'main', textContent: 'Create vault' }),
    ),
    restore,
    problem,
  );
}

function unlockScreen() {
  const master = secretInput({ autofocus: true, autocomplete: 'current-password' });
  show(
    h('h1', {}, 'Unlock your vault'),
    form(
      async () => {
        if (await vault.unlock(master.value)) return;
        master.select();
        return 'That’s not the master password.';
      },
      h('label', {}, 'Master password', master),
      h('button', { className: 'main', textContent: 'Unlock' }),
    ),
  );
}

async function fillIn(login) {
  const target = { tabId: tab.id };
  await chrome.scripting.executeScript({ target, files: ['src/fields.js'] });
  const [{ result }] = await chrome.scripting.executeScript({
    target,
    // The page may have moved on since the popup opened.
    func: (origin, username, password) =>
      location.origin === origin && globalThis.passwordFields.fillLogin(username, password),
    args: [site, login.username, login.password],
  });
  return result;
}

function loginRow(login, message) {
  const matches = site && belongsTo(login, site);
  return h(
    'li',
    {},
    h(
      'button',
      { type: 'button', className: 'open', onclick: () => editScreen(login) },
      h('strong', {}, login.origins.map(hostOf).join(', ')),
      h('span', { className: 'quiet' }, login.username || 'No username'),
    ),
    matches
      ? button('Fill', async () => {
          const filled = await fillIn(login).catch(() => false);
          if (filled) window.close();
          else message.textContent = 'No login fields found on this page. Open the login to copy it.';
        }, 'main')
      : copyButton('Copy', () => login.password),
  );
}

async function listScreen() {
  const logins = (await vault.read()).sort(
    (a, b) => hostOf(a.origins[0]).localeCompare(hostOf(b.origins[0])) || a.username.localeCompare(b.username),
  );
  const message = h('p', { className: 'message', role: 'alert' });
  const results = h('div', { className: 'logins' });

  function group(title, some) {
    if (some.length) results.append(h('h2', {}, title), h('ul', {}, ...some.map((l) => loginRow(l, message))));
  }
  function draw() {
    const words = query.toLowerCase().split(/\s+/);
    const found = logins.filter((login) => {
      const text = [...login.origins, login.username].join(' ').toLowerCase();
      return words.every((word) => text.includes(word));
    });
    results.replaceChildren();
    if (site) {
      const here = found.filter((login) => belongsTo(login, site));
      group('This site', here);
      group('Other sites', found.filter((login) => !here.includes(login)));
      if (!here.length && !query) results.prepend(h('p', { className: 'quiet' }, `No logins for ${hostOf(site)}.`));
    } else {
      group(plural(found.length, 'login', 'logins'), found);
    }
    if (!logins.length) {
      results.replaceChildren(
        h('p', { className: 'quiet' },
          'Nothing saved yet. Right-click a signup form and choose “Suggest password”, or bring your logins from another browser in Settings.'),
      );
    } else if (!found.length) {
      results.replaceChildren(h('p', { className: 'quiet' }, 'No matches.'));
    }
  }

  const search = h('input', {
    type: 'search', placeholder: 'Search', ariaLabel: 'Search', value: query, autofocus: true,
    oninput: () => {
      query = search.value;
      draw();
    },
  });
  show(
    h(
      'header',
      {},
      h('h1', {}, 'Vault'),
      button('Add', () => editScreen(null)),
      inTab ? button('Settings', settingsScreen) : button('Open in tab', openTab),
      button('Lock', vault.lock),
    ),
    logins.length > 0 && search,
    message,
    results,
  );
  draw();
}

function editScreen(login) {
  const origins = login?.origins ?? (site ? [site] : []);
  const websites = h('textarea', { rows: Math.max(1, origins.length), value: origins.join('\n'), spellcheck: false });
  const username = h('input', { value: login?.username ?? '', autocomplete: 'off', spellcheck: false });
  const password = secretInput({ value: login?.password ?? '' });
  const reveal = button('Show', () => {
    const hidden = password.type === 'password';
    password.type = hidden ? 'text' : 'password';
    reveal.textContent = hidden ? 'Hide' : 'Show';
  });

  async function save() {
    const lines = websites.value.split('\n').filter((line) => line.trim());
    const wrong = lines.find((line) => !toOrigin(line));
    if (wrong) return `“${wrong.trim()}” is not a website address.`;
    if (!lines.length) return 'Add the website this login is for.';
    if (!password.value) return 'Add the password.';
    await vault.update((logins) => {
      const time = Date.now();
      let saved = login && logins.find((other) => other.id === login.id);
      if (!saved) {
        saved = { id: crypto.randomUUID(), password: '', created: time, updated: time, history: [] };
        logins.push(saved);
      }
      saved.origins = [...new Set(lines.map(toOrigin))];
      saved.username = username.value.trim();
      setPassword(saved, password.value, time);
    });
    await listScreen();
  }

  const remove = button('Delete', async () => {
    if (remove.textContent === 'Delete') {
      remove.textContent = 'Delete for good?';
      return;
    }
    try {
      await vault.update((logins) => logins.splice(0, Infinity, ...logins.filter((other) => other.id !== login.id)));
      await listScreen();
    } catch {
      start();
    }
  }, 'danger');

  show(
    h('header', {}, h('h1', {}, login ? 'Login' : 'Add a login'), button('Back', start)),
    form(
      save,
      h('label', {}, 'Websites, one per line', websites),
      h('div', { className: 'field' },
        h('label', { htmlFor: 'username' }, 'Username or email'),
        h('div', { className: 'line' }, Object.assign(username, { id: 'username' }),
          login && copyButton('Copy', () => username.value))),
      h('div', { className: 'field' },
        h('label', { htmlFor: 'password' }, 'Password'),
        h('div', { className: 'line' }, Object.assign(password, { id: 'password' }), reveal,
          login && copyButton('Copy', () => password.value))),
      h('div', { className: 'line' }, h('button', { className: 'main', textContent: 'Save' }), login && remove),
    ),
    login?.history.length > 0 && h(
      'details',
      {},
      h('summary', {}, `Earlier passwords (${login.history.length})`),
      h('ul', {}, ...login.history.map((old) =>
        h('li', { className: 'old' }, h('code', {}, old.password), copyButton('Copy', () => old.password)))),
    ),
  );
}

function importReport(count, skipped) {
  const lines = [
    `${plural(count.added, 'login', 'logins')} added.`,
    count.updated && `${plural(count.updated, 'password was', 'passwords were')} newer in the file, so the vault was updated.`,
    count.known && `${plural(count.known, 'login was', 'logins were')} already in the vault.`,
    count.conflicts &&
      `${plural(count.conflicts, 'login has', 'logins have')} a different password in the vault. The vault’s was kept, and the imported one is under “Earlier passwords”.`,
  ];
  return [
    ...lines.filter(Boolean).map((line) => h('p', {}, line)),
    skipped.length && h(
      'details',
      {},
      h('summary', {}, `${skipped.length} skipped`),
      h('ul', {}, ...skipped.map(({ name, reason }) => h('li', { className: 'skipped' }, `${name}: ${reason}`))),
    ),
    h('p', { className: 'message' }, 'Now delete the CSV file and empty the Recycle Bin. Anyone who opens it can read every password in it.'),
  ].filter(Boolean);
}

async function settingsScreen() {
  const { lockMinutes = vault.DEFAULT_LOCK_MINUTES, lastBackup } =
    await chrome.storage.local.get(['lockMinutes', 'lastBackup']);

  const lockAfter = h('select', { onchange: () => vault.setLockMinutes(Number(lockAfter.value)) },
    ...LOCK_CHOICES.map(([value, label]) => h('option', { value, selected: value === lockMinutes }, label)));

  const backupStatus = h('p', { className: 'quiet' },
    lastBackup ? `Last backup: ${new Date(lastBackup).toLocaleDateString()}` : 'You haven’t made a backup yet.');
  const save = button('Save a backup', async () => {
    try {
      const url = URL.createObjectURL(new Blob([await vault.exportBackup()], { type: 'application/json' }));
      const day = new Date().toLocaleDateString('sv'); // 2026-01-31
      h('a', { href: url, download: `suggest-password-backup-${day}.json` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      backupStatus.textContent = 'Backup saved to your downloads. Keep a copy on another device.';
    } catch {
      start();
    }
  }, 'main');

  const importArea = h('div');
  const load = button('Import a backup', async () => {
    try {
      const backup = await chooseBackup();
      if (!backup) return;
      const master = secretInput();
      importArea.replaceChildren(
        form(
          async () => {
            const count = await vault.importBackup(backup, master.value);
            if (!count) return 'That’s not the master password for this backup.';
            importArea.replaceChildren(h('p', { role: 'status' }, `Imported: ${count.added} new, ${count.updated} updated.`));
          },
          h('label', {}, 'Master password of that backup', master),
          h('div', {}, h('button', { className: 'main', textContent: 'Import' })),
        ),
      );
      master.focus();
    } catch (error) {
      importArea.replaceChildren(h('p', { className: 'message', role: 'alert' }, error.message));
    }
  });

  const csvResult = h('div', { role: 'status' });
  const loadCsv = button('Choose the CSV file', async () => {
    try {
      const text = await chooseFile('.csv,text/csv');
      if (text === null) return;
      const file = readPasswordFile(text);
      const count = await vault.update((logins) => addImported(logins, file.logins, Date.now()));
      csvResult.replaceChildren(...importReport(count, file.skipped));
    } catch (error) {
      if (error instanceof vault.LockedError) return start();
      csvResult.replaceChildren(h('p', { className: 'message' }, error.message));
    }
  });

  const current = secretInput({ autocomplete: 'current-password' });
  const master = newMasterFields('New master password');
  const changed = h('p', { role: 'status' });

  show(
    h('header', {}, h('h1', {}, 'Settings'), button('Back', start)),
    h('section', {}, h('label', {}, 'Lock the vault', lockAfter)),
    h('section', {},
      h('h2', {}, 'Import from another browser'),
      h('p', {}, 'Export your passwords from Brave, Chrome, Edge, Firefox or Safari as a CSV file, then choose it here. Look for “Export passwords” in that browser’s password manager.'),
      h('p', { className: 'quiet' }, 'Websites, usernames and passwords are imported. Notes, passkeys and one-time codes are not.'),
      h('div', { className: 'line' }, loadCsv),
      csvResult),
    h('section', {},
      h('h2', {}, 'Backup'),
      h('p', {}, 'Removing the extension deletes your vault. A backup is encrypted, and opens with the master password you have when you save it.'),
      backupStatus,
      h('div', { className: 'line' }, save, load),
      importArea),
    h('section', {},
      h('h2', {}, 'Change master password'),
      form(
        async () => {
          changed.textContent = '';
          const problem = master.problem();
          if (problem) return problem;
          if (!(await vault.changeMasterPassword(current.value, master.first.value))) {
            return 'The current master password is wrong.';
          }
          for (const input of app.querySelectorAll('input')) input.value = '';
          changed.textContent = 'Master password changed. Save a new backup, because older ones still use the old password.';
        },
        h('label', {}, 'Current master password', current),
        ...master.rows,
        h('div', {}, h('button', { className: 'main', textContent: 'Change it' })),
      ),
      changed),
  );
}

async function start() {
  if (!(await vault.exists())) return setupScreen();
  if (!(await vault.isUnlocked())) return unlockScreen();
  try {
    await listScreen();
  } catch (error) {
    if (!(error instanceof vault.LockedError)) throw error;
    unlockScreen();
  }
}

// Locking or unlocking anywhere, also by the timer, switches the screen here.
chrome.storage.session.onChanged.addListener(({ session }) => {
  if (session && Boolean(session.oldValue) !== Boolean(session.newValue)) start();
});

if (!inTab) {
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (/^https?:/.test(tab?.url ?? '')) site = new URL(tab.url).origin;
}
await start();
