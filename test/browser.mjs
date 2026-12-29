// Drives the extension in a throwaway Brave (or Chrome) profile.
//   node test/browser.mjs [--shard=1/4] [--only=text] [folder for screenshots]
// --only runs the tests with that text in their name.
// Each run has its own profile, so shards can run at the same time.
// Set BROWSER_PATH if Brave is not in its usual Windows location.
//
// The browser's own right-click menu cannot be clicked from here, so the tests
// send its click event to the extension. A real click also grants access to the
// page. The copy under test gets that access from an extra manifest entry.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const { values: options, positionals } = parseArgs({
  options: { shard: { type: 'string', default: '1/1' }, only: { type: 'string', default: '' } },
  allowPositionals: true,
});
const [SHARD, SHARDS] = options.shard.split('/').map(Number);
const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS = positionals[0];
const BROWSER =
  process.env.BROWSER_PATH ??
  path.join(process.env.LOCALAPPDATA ?? '', 'BraveSoftware/Brave-Browser/Application/brave.exe');

const page = (body, head = '') =>
  `<!doctype html><meta charset="utf-8"><title>Test</title>${head}<body style="font:16px sans-serif;margin:60px">${body}`;
const signup = `
  <form style="width:320px">
    <label>Email <input id="email" type="email" name="email"></label><br><br>
    <label>Password <input id="pw" type="password" name="password"></label><br><br>
    <label>Confirm <input id="confirm" type="password" name="confirm"></label><br><br>
    <button>Submit</button>
  </form>`;

const PAGES = {
  '/signup': page(signup),
  '/strict': page(signup),
  '/none': page('<p>Nothing to fill in here.</p>'),
  '/limit': page('<form><input id="pw" type="password" maxlength="12"></form>'),
  '/change': page(`<form>
    <input id="old" type="password"><input id="pw" type="password"><input id="confirm" type="password"></form>`),
  '/signin': page(`
    <form id="join"><input id="new1" type="password"><input id="new2" type="password"></form>
    <form id="login"><input id="user" name="username"><input id="pw" type="password" name="password"></form>`),
  '/login': page('<form><input id="pw" type="password" autocomplete="current-password"></form>'),
  '/account/signup': page('<form><input type="email"><input id="pw" type="password" autocomplete="current-password"></form>'),
  '/wide': page('<form id="form" style="width:420px;padding:30px"><input id="pw" type="password" style="width:200px"></form>'),
  '/low': page('<form style="margin-top:560px"><input id="pw" type="password"></form>'),
  '/both': page(`
    <form id="login"><input id="old" type="password" name="password"></form>
    <form id="register"><input id="pw" type="password" name="password"></form>`),
  '/keys': page(`<form>
    <input id="k1" type="password" name="stripe"><input id="k2" type="password" name="aws">
    <input id="k3" type="password" name="github"><input id="k4" type="password" name="slack"></form>`),
  '/shown': page('<form><input id="pw" type="text" name="password"></form>'),
  '/trap': page(`<form><input id="pw" type="password">
    <input id="trap" type="password" name="password2" style="position:absolute;left:-9999px"></form>`),
  '/shadow': page(`<div id="host"></div><script>
    const root = document.querySelector('#host').attachShadow({ mode: 'closed' });
    root.innerHTML = '<input type="password">';
    window.inner = root.querySelector('input');
  </script>`),
  '/dialog': page(`<dialog style="width:320px">${signup}</dialog>
    <script>document.querySelector('dialog').showModal()</script>`),
  // Form libraries such as React shadow the value property and ignore events
  // when they believe the value has not changed.
  '/tracked': page(`${signup}<script>
    window.seen = {};
    for (const input of document.querySelectorAll('input')) {
      const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      let tracked = '';
      Object.defineProperty(input, 'value', {
        configurable: true,
        get() { return native.get.call(this); },
        set(v) { tracked = String(v); native.set.call(this, v); },
      });
      input.addEventListener('input', () => {
        if (native.get.call(input) !== tracked) window.seen[input.id] = tracked = native.get.call(input);
      });
    }
  </script>`),
  '/rejects': page(`<form><input id="pw" type="password"></form><script>
    document.querySelector('#pw').addEventListener('input', (e) => { e.target.value = e.target.value.slice(0, 10); });
  </script>`),
  '/embeds': page('<iframe id="f" width="500" height="260"></iframe><script>f.src = `http://localhost:${location.port}/signup`</script>'),
};

const server = http.createServer((request, response) => {
  const body = PAGES[request.url];
  const headers = { 'content-type': 'text/html' };
  if (request.url === '/strict') {
    headers['content-security-policy'] =
      "default-src 'none'; form-action 'self'; require-trusted-types-for 'script'";
  }
  response.writeHead(body ? 200 : 404, headers).end(body);
});
server.listen(0);
await once(server, 'listening');
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'suggest-password-'));
const extension = path.join(temp, 'extension');
for (const name of ['src', 'icons']) {
  fs.cpSync(path.join(ROOT, name), path.join(extension, name), { recursive: true });
}
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
manifest.host_permissions = ['http://127.0.0.1/*'];
manifest.permissions.push('webNavigation');
fs.writeFileSync(path.join(extension, 'manifest.json'), JSON.stringify(manifest));

const browser = spawn(
  BROWSER,
  [
    '--headless=new',
    `--user-data-dir=${path.join(temp, 'profile')}`,
    '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-background-mode',
    '--window-size=1100,700',
    'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true },
);
// Whoever is using this computer goes first.
os.setPriority(browser.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);

// DevTools protocol over a pipe: JSON messages separated by zero bytes.
const waiting = new Map();
const workerSessions = new Map();
let nextId = 0;
let buffer = '';
browser.stdio[4].setEncoding('utf8').on('data', (chunk) => {
  const messages = (buffer + chunk).split('\0');
  buffer = messages.pop();
  for (const text of messages) {
    const message = JSON.parse(text);
    if (message.method === 'Target.detachedFromTarget') {
      for (const [target, session] of workerSessions) {
        if (session === message.params.sessionId) workerSessions.delete(target);
      }
    }
    const job = waiting.get(message.id);
    if (!job) continue;
    waiting.delete(message.id);
    if (message.error) job.reject(new Error(`${job.method}: ${message.error.message}`));
    else job.resolve(message.result);
  }
});
function send(method, params = {}, sessionId) {
  const id = ++nextId;
  browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject, method });
    const what = `${method} ${params.expression?.trim().slice(0, 90) ?? ''}`;
    setTimeout(() => reject(new Error(`No answer in 5 seconds: ${what}`)), 5_000).unref();
  });
}

async function until(what, check) {
  for (let i = 0; i < 100; i++) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function evaluate(sessionId, expression) {
  const { result, exceptionDetails } = await send(
    'Runtime.evaluate',
    { expression, awaitPromise: true, returnByValue: true, userGesture: true },
    sessionId,
  );
  if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
  return result.value;
}

async function attach(targetId) {
  return (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
}

const { id: extensionId } = await send('Extensions.loadUnpacked', { path: extension });
const { targetId: helperId } = await send('Target.createTarget', { url: 'about:blank' });
const helper = await attach(helperId);
await send('ServiceWorker.enable', {}, helper);

// The browser stops the extension's worker when it is idle and wakes it for a
// menu click. A stopped worker never answers, so look for a live one each time.
async function worker() {
  const find = async () =>
    (await send('Target.getTargets')).targetInfos.find(
      (target) => target.type === 'service_worker' && target.url.includes(extensionId),
    );
  let target = await find();
  if (!target) {
    // Asking again matters: a request made while the old worker is still
    // shutting down is dropped.
    target = await until('the worker to start', async () => {
      await send('ServiceWorker.startWorker', { scopeURL: `chrome-extension://${extensionId}/` }, helper);
      await sleep(100);
      return find();
    });
  }
  if (!workerSessions.has(target.targetId)) {
    workerSessions.set(target.targetId, await attach(target.targetId));
  }
  const session = workerSessions.get(target.targetId);
  // A worker that has only just started has no extension functions yet.
  await until('the worker to be ready', () => evaluate(session, 'Boolean(globalThis.chrome?.storage)'));
  return session;
}

class Tab {
  static all = new Set();

  static async open(url, size = {}) {
    const tab = new Tab();
    Tab.all.add(tab);
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    tab.targetId = targetId;
    tab.session = await attach(targetId);
    await tab.send('Emulation.setDeviceMetricsOverride', {
      width: 1100, height: 700, deviceScaleFactor: 1, mobile: false, ...size,
    });
    const address = new URL(url, ORIGIN).href;
    await tab.send('Page.navigate', { url: address });
    await until(`${url} to load`, () =>
      tab.run(`location.href === ${JSON.stringify(address)} && document.readyState === 'complete'`));
    return tab;
  }

  send(method, params) {
    return send(method, params, this.session);
  }

  run(expression) {
    return evaluate(this.session, expression);
  }

  value(id) {
    return this.run(`document.getElementById(${JSON.stringify(id)}).value`);
  }

  async mouse(type, x, y, extra = {}) {
    await this.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1, ...extra });
  }

  async click(x, y) {
    await this.mouse('mousePressed', x, y);
    await this.mouse('mouseReleased', x, y);
  }

  async clickField(id) {
    const [x, y] = await this.run(`(() => {
      const box = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
      return [box.x + 10, box.y + box.height / 2];
    })()`);
    await this.click(x, y);
  }

  // Sends the menu click, then waits for the card.
  async suggest({ editable = false, embedded = false } = {}) {
    await evaluate(await worker(), `(async () => {
      const [tab] = (await chrome.tabs.query({})).filter((t) => t.url?.startsWith(${JSON.stringify(
        ORIGIN + (await this.run('location.pathname')),
      )}));
      const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id });
      const frameId = ${embedded} ? frames.find((f) => f.frameId !== 0).frameId : 0;
      chrome.contextMenus.onClicked.dispatch({ menuItemId: 'suggest-password', editable: ${editable}, frameId }, tab);
    })()`);
    await until('the card', async () => (await this.card())?.status);
    await sleep(350);
    return this.card();
  }

  // The card is in a closed shadow root, so read it through the debugger.
  async card() {
    const { root } = await this.send('DOM.getDocument', { depth: -1, pierce: true });
    const found = [];
    const attribute = (node, name) => {
      const list = node.attributes ?? [];
      const at = list.indexOf(name);
      return at % 2 === 0 ? list[at + 1] : undefined;
    };
    const text = (node) => (node.nodeType === 3 ? node.nodeValue : (node.children ?? []).map(text).join(''));
    (function walk(node, inside) {
      const classes = attribute(node, 'class') ?? '';
      const here = inside || (classes === 'card' && attribute(node, 'role') === 'dialog');
      if (here) found.push({ node, classes, tag: node.localName, text: text(node) });
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) walk(child, here);
    })(root, false);
    if (!found.length) return null;
    const one = (test) => found.find(test);
    const inputs = found.filter((item) => item.tag === 'input');
    return {
      count: found.filter((item) => item.classes === 'card').length,
      password: one((item) => item.classes === 'password').text,
      status: one((item) => item.classes.startsWith('status')).text,
      warning: one((item) => item.classes.startsWith('status')).classes.includes('warning'),
      saved: one((item) => item.classes.startsWith('saved')).text,
      slider: { max: Number(attribute(inputs[0].node, 'max')), node: inputs[0].node },
      digits: inputs[1].node,
      symbols: inputs[2].node,
      username: inputs[3].node,
      box: one((item) => item.classes === 'card').node,
      button: (label) => one((item) => item.tag === 'button' && item.text === label)?.node,
    };
  }

  async bounds(node) {
    const { model } = await this.send('DOM.getBoxModel', { backendNodeId: node.backendNodeId });
    const [left, top, right, , , bottom] = model.border;
    return { left, top, right, bottom };
  }

  async clickNode(node, fraction = 0.5) {
    const { left, top, right, bottom } = await this.bounds(node);
    await this.click(left + (right - left) * fraction, (top + bottom) / 2);
    await sleep(300);
    return this.card();
  }

  async shot(name) {
    if (!SHOTS) return;
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, `${name}.png`), data, 'base64');
  }

  close() {
    Tab.all.delete(this);
    return send('Target.closeTarget', { targetId: this.targetId });
  }
}

const MASTER = 'correct horse battery';

// Drives the vault's own page the way a person would, by labels and buttons.
class Vault extends Tab {
  static async open(query = '?tab') {
    const tab = await Tab.open(`chrome-extension://${extensionId}/src/vault.html${query}`);
    return Object.setPrototypeOf(tab, Vault.prototype);
  }

  // Starts from an empty extension.
  static async create() {
    await evaluate(await worker(), 'chrome.storage.local.clear().then(() => chrome.storage.session.clear())');
    const vault = await Vault.open();
    await vault.shows('Create your vault');
    await vault.type('Master password', MASTER);
    await vault.type('Type it again', MASTER);
    await vault.press('Create vault');
    await vault.shows('Nothing saved yet');
    return vault;
  }

  text() {
    return this.run(`document.querySelector('#app').innerText`);
  }

  async shows(text) {
    try {
      await until(text, async () => (await this.text()).includes(text));
    } catch {
      throw new Error(`Expected “${text}” but the page says:\n${await this.text()}`);
    }
  }

  type(label, value) {
    return this.run(`(() => {
      const label = [...document.querySelectorAll('label')].find((l) => l.firstChild.textContent === ${JSON.stringify(label)});
      const input = label.control;
      input.value = ${JSON.stringify(value)};
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  }

  press(label) {
    return this.run(`(() => {
      const found = [...document.querySelectorAll('button')].find((b) => b.textContent === ${JSON.stringify(label)});
      if (!found) throw new Error(${JSON.stringify(`No button “${label}”`)});
      found.click();
    })()`);
  }

  // Opens the login with this username and reads its form.
  async login(username) {
    // The old page still shows the username while the new one is loading.
    await this.run('window.old = true; location.reload()');
    await until('the page to reload', () => this.run('!window.old && document.querySelectorAll(".open").length').catch(() => false));
    await this.shows(username);
    await this.run(`[...document.querySelectorAll('.open')].find((b) => b.innerText.includes(${JSON.stringify(username)})).click()`);
    await this.shows('Websites');
    return this.run(`({
      websites: document.querySelector('textarea').value,
      username: document.querySelector('#username').value,
      password: document.querySelector('#password').value,
      hidden: document.querySelector('#password').type === 'password',
      earlier: [...document.querySelectorAll('.old code')].map((c) => c.textContent),
    })`);
  }

  async chooseFile(button, file) {
    await this.send('Page.setInterceptFileChooserDialog', { enabled: true });
    // Blocking the dialog counts as closing it, which a person has not done.
    await this.run(`window.addEventListener('cancel', (event) => event.stopImmediatePropagation(), true); 1`);
    await this.press(button);
    const input = await until('the file input', async () => {
      const { result } = await this.send('Runtime.evaluate', { expression: `document.querySelector('input[type=file]')` });
      return result.objectId;
    });
    await this.send('DOM.setFileInputFiles', { files: [file], objectId: input });
  }
}

function typeInto(tab, id, value) {
  return tab.run(`(() => {
    const input = document.getElementById(${JSON.stringify(id)});
    input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
}

// Runs a function where the card's own code runs, out of reach of the page.
async function onPage(pathname, func) {
  return evaluate(await worker(), `(async () => {
    const tab = (await chrome.tabs.query({})).find((t) => t.url === ${JSON.stringify(ORIGIN + pathname)});
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: ${func} });
    return result;
  })()`);
}

// Opens the toolbar popup on top of a tab.
async function openPopup(tab) {
  await send('Target.activateTarget', { targetId: tab.targetId });
  await evaluate(await worker(), 'chrome.action.openPopup()');
  const target = await until('the popup', async () =>
    (await send('Target.getTargets')).targetInfos.find((t) => t.url.endsWith('/src/vault.html')));
  return Object.assign(Object.create(Vault.prototype), {
    targetId: target.targetId, session: await attach(target.targetId),
  });
}

const tests = {
  async 'keeps a generated password in the vault'() {
    const vault = await Vault.create();
    const tab = await Tab.open('/signup');
    await typeInto(tab, 'email', 'bob@mail.test');
    const first = await tab.suggest();
    assert.equal(first.saved, 'Saved in your vault.');
    const card = await tab.clickNode(first.button('New password'));
    await tab.shot('card-saved');
    const login = await vault.login('bob@mail.test');
    assert.deepEqual(login, {
      websites: ORIGIN, username: 'bob@mail.test', password: card.password, hidden: true, earlier: [first.password],
    });
    await vault.shot('vault-login');
    await tab.close();
  },

  async 'saves the username typed on the card or later on the page'() {
    const vault = await Vault.create();
    const tab = await Tab.open('/limit');
    const card = await tab.suggest();
    await tab.clickNode(card.username);
    await tab.send('Input.insertText', { text: 'typed-on-card' });
    await tab.clickNode(card.box, 0.99);
    await sleep(200);
    assert.equal((await vault.login('typed-on-card')).password, card.password);
    await tab.close();

    const later = await Tab.open('/signup');
    const second = await later.suggest();
    await typeInto(later, 'email', 'late@mail.test');
    await sleep(200);
    assert.equal((await vault.login('late@mail.test')).password, second.password);
    await later.close();
  },

  async 'saves while the vault is locked'() {
    const vault = await Vault.create();
    await vault.press('Lock');
    await vault.shows('Unlock your vault');
    const tab = await Tab.open('/signup');
    await typeInto(tab, 'email', 'bob@mail.test');
    const card = await tab.suggest();
    assert.match(card.saved, /^Saved\. You’ll see it/);
    await vault.type('Master password', 'not the password');
    await vault.press('Unlock');
    await vault.shows('not the master password');
    await vault.type('Master password', MASTER);
    await vault.press('Unlock');
    await vault.shows('bob@mail.test');
    assert.equal((await vault.login('bob@mail.test')).password, card.password);
    await tab.close();
  },

  async 'saves after setting up a vault halfway through a signup'() {
    await evaluate(await worker(), 'chrome.storage.local.clear().then(() => chrome.storage.session.clear())');
    const tab = await Tab.open('/signup');
    await typeInto(tab, 'email', 'bob@mail.test');
    const card = await tab.suggest();
    assert.match(card.saved, /don’t have a vault/);
    assert.ok(card.button('Set up your vault'));
    await tab.shot('card-no-vault');
    const vault = await Vault.open();
    await vault.shot('setup');
    await vault.type('Master password', 'short');
    await vault.press('Create vault');
    await vault.shows('at least 12 characters');
    await vault.type('Master password', MASTER);
    await vault.press('Create vault');
    await vault.shows('don’t match');
    await vault.type('Type it again', MASTER);
    await vault.press('Create vault');
    await vault.shows('Nothing saved yet');
    await send('Target.activateTarget', { targetId: tab.targetId });
    await until('the card to save', async () => (await tab.card()).saved === 'Saved in your vault.');
    assert.equal((await vault.login('bob@mail.test')).password, card.password);
    await tab.close();
  },

  async 'the popup fills a login on its own site only'() {
    const vault = await Vault.create();
    for (const [website, username, password] of [
      [ORIGIN, 'bob', 'right-password'],
      [ORIGIN.replace('127.0.0.1', 'localhost'), 'eve', 'other-password'],
    ]) {
      await vault.press('Add');
      await vault.type('Websites, one per line', website);
      await vault.type('Username or email', username);
      await vault.type('Password', password);
      await vault.press('Save');
      await vault.shows(username);
    }
    await vault.shot('vault-list');
    const tab = await Tab.open('/signin');
    const popup = await openPopup(tab);
    await popup.shows('This site');
    await popup.shot('popup');
    const rows = await popup.run(`[...document.querySelectorAll('.logins li')].map((li) => li.innerText.replace(/\\s+/g, ' '))`);
    assert.equal(rows.length, 2);
    assert.match(rows[0], /^127.*bob Fill$/);
    assert.match(rows[1], /^localhost.*eve Copy$/);
    await popup.press('Fill').catch(() => {});
    await until('the login to be filled', () => tab.value('pw'));
    assert.deepEqual(
      await Promise.all(['user', 'pw', 'new1', 'new2'].map((id) => tab.value(id))),
      ['bob', 'right-password', '', ''],
    );
    await tab.close();
  },

  async 'edits, searches and deletes logins'() {
    const vault = await Vault.create();
    await vault.press('Add');
    await vault.type('Websites, one per line', 'not a site');
    await vault.press('Save');
    await vault.shows('is not a website address');
    await vault.type('Websites, one per line', 'example.com\nhttps://login.example.com/start');
    await vault.type('Username or email', 'ann');
    await vault.type('Password', 'one');
    await vault.press('Save');
    await vault.shows('1 login');
    await vault.login('ann');
    await vault.type('Password', 'two');
    await vault.press('Save');
    await vault.shows('1 login');
    const login = await vault.login('ann');
    assert.equal(login.websites, 'https://example.com\nhttps://login.example.com');
    assert.deepEqual([login.password, login.earlier], ['two', ['one']]);

    await vault.press('Back');
    await vault.shows('1 login');
    await vault.run(`(() => { const b = document.querySelector('[type=search]'); b.value = 'zzz'; b.dispatchEvent(new Event('input')); })()`);
    await vault.shows('No matches');
    await vault.run(`(() => { const b = document.querySelector('[type=search]'); b.value = 'LOGIN ann'; b.dispatchEvent(new Event('input')); })()`);
    await vault.shows('1 login');

    await vault.login('ann');
    await vault.press('Delete');
    await vault.shows('Delete for good?');
    await vault.press('Delete for good?');
    await vault.shows('Nothing saved yet');
  },

  async 'backs up, restores and imports'() {
    const vault = await Vault.create();
    await vault.press('Add');
    await vault.type('Websites, one per line', 'example.com');
    await vault.type('Username or email', 'ann');
    await vault.type('Password', 'from-backup');
    await vault.press('Save');
    await vault.shows('ann');
    const downloads = path.join(temp, 'downloads');
    fs.mkdirSync(downloads, { recursive: true });
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads });
    await vault.press('Settings');
    await vault.shows('You haven’t made a backup yet');
    await vault.shot('settings');
    await vault.press('Save a backup');
    const name = await until('the backup file', () =>
      fs.readdirSync(downloads).find((file) => /^suggest-password-backup-\d{4}-\d\d-\d\d\.json$/.test(file)));
    const file = path.join(downloads, name);
    assert.ok(!/ann|from-backup|example/.test(fs.readFileSync(file, 'utf8')));

    // As after reinstalling: the backup becomes the vault.
    await evaluate(await worker(), 'chrome.storage.local.clear().then(() => chrome.storage.session.clear())');
    await vault.shows('Create your vault');
    await vault.chooseFile('Restore a backup instead', file);
    await vault.shows('Unlock your vault');
    await vault.type('Master password', MASTER);
    await vault.press('Unlock');
    await vault.shows('ann');
    await vault.login('ann');
    await vault.press('Delete');
    await vault.press('Delete for good?');
    await vault.shows('Nothing saved yet');

    // Into a vault that is already in use.
    await vault.press('Settings');
    await vault.shows('Import a backup');
    await vault.chooseFile('Import a backup', file);
    await vault.shows('Master password of that backup');
    await vault.type('Master password of that backup', MASTER);
    await vault.press('Import');
    await vault.shows('Imported: 1 new, 0 updated.');
    assert.equal((await vault.login('ann')).password, 'from-backup');
  },

  async 'imports a CSV file from another browser'() {
    const vault = await Vault.create();
    await vault.press('Add');
    await vault.type('Websites, one per line', 'example.com');
    await vault.type('Username or email', 'ann');
    await vault.type('Password', 'in-the-vault');
    await vault.press('Save');
    await vault.shows('ann');

    const file = path.join(temp, 'passwords.csv');
    const rows = [
      'name,url,username,password,note',
      `local,${ORIGIN}/signin,bob,"has,""quotes""",`,
      'example.com,https://example.com/login,ann,from-the-file,',
      'other.com,https://other.com/,cat,cats-password,hello',
      'an app,android://hash@com.example/,dan,x,',
    ];
    fs.writeFileSync(file, rows.join('\r\n'));
    await vault.press('Settings');
    await vault.shows('Import from another browser');
    await vault.chooseFile('Choose the CSV file', file);
    await vault.shows('2 logins added.');
    await vault.shows('1 login has a different password in the vault');
    await vault.shows('1 skipped');
    await vault.shows('Now delete the CSV file');
    await vault.shot('import');
    assert.equal((await vault.login('bob')).password, 'has,"quotes"');
    const kept = await vault.login('ann');
    assert.deepEqual([kept.password, kept.earlier], ['in-the-vault', ['from-the-file']]);

    // An imported login can be used right away.
    const tab = await Tab.open('/signin');
    const popup = await openPopup(tab);
    await popup.shows('This site');
    await popup.press('Fill').catch(() => {});
    await until('the login to be filled', () => tab.value('pw'));
    assert.deepEqual([await tab.value('user'), await tab.value('pw')], ['bob', 'has,"quotes"']);
    await tab.close();

    await vault.press('Back');
    await vault.shows('3 logins');
    await vault.press('Settings');
    await vault.shows('Import from another browser');
    fs.writeFileSync(file, 'just some text');
    await vault.chooseFile('Choose the CSV file', file);
    await vault.shows('doesn’t look like a password file');
  },

  async 'locks an open page when the time is up'() {
    const vault = await Vault.create();
    await vault.press('Add');
    await vault.shows('Add a login');
    await evaluate(await worker(), `chrome.storage.session.get('session').then(({ session }) =>
      chrome.storage.session.set({ session: { ...session, lockAt: Date.now() - 1 } }))`);
    await evaluate(await worker(), `chrome.alarms.create('lock', { when: Date.now() })`);
    await vault.shows('Unlock your vault');
  },

  async 'code inside a website cannot read the storage'() {
    const vault = await Vault.create();
    const tab = await Tab.open('/none');
    await tab.suggest();
    const seen = await evaluate(await worker(), `(async () => {
      const tab = (await chrome.tabs.query({})).find((t) => t.url?.endsWith('/none'));
      const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => {
        const tried = [];
        for (const name of ['local', 'session']) {
          try { tried.push(JSON.stringify(await chrome.storage[name].get())); } catch { tried.push('refused'); }
        }
        return tried;
      } });
      return result;
    })()`);
    assert.deepEqual(seen, ['refused', 'refused']);
    await tab.close();
  },

  async 'fills Password and Confirm, not Email'() {
    const tab = await Tab.open('/signup');
    await tab.clickField('pw');
    const card = await tab.suggest({ editable: true });
    assert.equal(card.password.length, 20);
    assert.equal(await tab.value('pw'), card.password);
    assert.equal(await tab.value('confirm'), card.password);
    assert.equal(await tab.value('email'), '');
    assert.equal(card.status, 'Filled 2 fields.');
    await tab.shot('signup');
  },

  async 'works when the click misses the field'() {
    const tab = await Tab.open('/signup');
    const card = await tab.suggest();
    assert.equal(await tab.value('confirm'), card.password);
  },

  async 'new password, toggles, slider, copy and close'() {
    const tab = await Tab.open('/signup');
    const first = await tab.suggest();
    let card = await tab.clickNode(first.button('New password'));
    assert.notEqual(card.password, first.password);
    assert.equal(await tab.value('pw'), card.password);

    card = await tab.clickNode(card.symbols);
    assert.match(card.password, /^[a-zA-Z0-9]+$/);
    card = await tab.clickNode(card.digits);
    assert.match(card.password, /^[a-zA-Z]+$/);

    card = await tab.clickNode(card.slider.node, 0.98);
    assert.ok(card.password.length > 60, `length ${card.password.length}`);
    assert.equal(await tab.value('pw'), card.password);
    assert.equal(await tab.value('confirm'), card.password);
    await tab.shot('long');

    // Catch the text on its way out, so the test never touches the clipboard of
    // the person at this computer.
    await onPage('/signup', () => {
      navigator.clipboard.writeText = async (text) => void (globalThis.copied = text);
    });
    card = await tab.clickNode(card.button('Copy'));
    assert.ok(card.button('Copied'), 'Copy did not report success');
    assert.equal(await onPage('/signup', () => globalThis.copied), card.password);

    // The settings are kept for the next page.
    const next = await Tab.open('/both');
    const later = await next.suggest();
    assert.equal(later.password.length, card.password.length);
    assert.match(later.password, /^[a-zA-Z]+$/);
    await next.close();
    await evaluate(await worker(), 'chrome.storage.local.clear()');

    assert.equal(await tab.clickNode(card.button('×') ?? (await tab.card()).button('×')), null);
  },

  async 'using it twice leaves one card'() {
    const tab = await Tab.open('/signup');
    const first = await tab.suggest();
    const second = await tab.suggest();
    assert.equal(second.count, 1);
    assert.notEqual(first.password, second.password);
    assert.equal(await tab.value('pw'), second.password);
  },

  async 'respects maxlength'() {
    const tab = await Tab.open('/limit');
    const card = await tab.suggest();
    assert.equal(card.slider.max, 12);
    assert.equal(card.password.length, 12);
    assert.equal(await tab.value('pw'), card.password);
  },

  async 'leaves the current password alone'() {
    const tab = await Tab.open('/change');
    const card = await tab.suggest();
    assert.equal(await tab.value('old'), '');
    assert.equal(await tab.value('pw'), card.password);
    assert.equal(await tab.value('confirm'), card.password);
  },

  async 'fills a login field only when it was clicked'() {
    const tab = await Tab.open('/login');
    const missed = await tab.suggest();
    assert.equal(await tab.value('pw'), '');
    assert.equal(missed.warning, true);
    await tab.clickField('pw');
    const card = await tab.suggest({ editable: true });
    assert.equal(await tab.value('pw'), card.password);
  },

  async 'fills a signup page that mislabels its password field'() {
    const tab = await Tab.open('/account/signup');
    const card = await tab.suggest();
    assert.equal(await tab.value('pw'), card.password);
  },

  async 'keeps the card off the form'() {
    const tab = await Tab.open('/wide');
    const box = await tab.bounds((await tab.suggest()).box);
    assert.ok(box.left >= (await tab.run('form.getBoundingClientRect().right')), JSON.stringify(box));
  },

  async 'stays on the screen when it grows'() {
    const vault = await Vault.create();
    await vault.close();
    const tab = await Tab.open('/low');
    let card = await tab.suggest();
    assert.equal(card.saved, 'Saved in your vault.');
    assert.ok((await tab.bounds(card.box)).bottom <= 700 - 12, 'after saving');
    card = await tab.clickNode(card.slider.node, 0.98);
    assert.ok(card.password.length > 60);
    assert.ok((await tab.bounds(card.box)).bottom <= 700 - 12, 'with a long password');
    await evaluate(await worker(), 'chrome.storage.local.clear().then(() => chrome.storage.session.clear())');
  },

  async 'prefers the signup form over the login form'() {
    const tab = await Tab.open('/both');
    const card = await tab.suggest();
    assert.equal(await tab.value('old'), '');
    assert.equal(await tab.value('pw'), card.password);
  },

  async 'never fills a whole page of secrets'() {
    const tab = await Tab.open('/keys');
    await tab.clickField('k3');
    const card = await tab.suggest({ editable: true });
    const values = await Promise.all(['k1', 'k2', 'k3', 'k4'].map((id) => tab.value(id)));
    assert.deepEqual(values, ['', '', card.password, '']);
  },

  async 'finds a password field that is being shown as text'() {
    const tab = await Tab.open('/shown');
    const card = await tab.suggest();
    assert.equal(await tab.value('pw'), card.password);
  },

  async 'ignores off-screen bot traps'() {
    const tab = await Tab.open('/trap');
    const card = await tab.suggest();
    assert.equal(await tab.value('pw'), card.password);
    assert.equal(await tab.value('trap'), '');
  },

  async 'fills fields inside web components'() {
    const tab = await Tab.open('/shadow');
    const card = await tab.suggest();
    assert.equal(await tab.run('inner.value'), card.password);
  },

  async 'can be used on top of a modal dialog'() {
    const tab = await Tab.open('/dialog');
    const first = await tab.suggest();
    const card = await tab.clickNode(first.button('New password'));
    assert.notEqual(card.password, first.password);
    assert.equal(await tab.value('pw'), card.password);
    await tab.shot('dialog');
  },

  async 'works under a strict content policy'() {
    const tab = await Tab.open('/strict');
    const card = await tab.suggest();
    assert.equal(await tab.value('pw'), card.password);
    const box = await tab.bounds(card.box);
    assert.equal(box.right - box.left, 300, 'the card lost its styles');
  },

  async 'form libraries see the new value'() {
    const tab = await Tab.open('/tracked');
    const card = await tab.suggest();
    assert.deepEqual(await tab.run('seen'), { pw: card.password, confirm: card.password });
  },

  async 'warns when the site changes the password'() {
    const tab = await Tab.open('/rejects');
    const card = await tab.suggest();
    assert.equal((await tab.value('pw')).length, 10);
    assert.equal(card.warning, true);
    assert.match(card.status, /changed or cleared/);
  },

  async 'offers a copy when there is nothing to fill'() {
    const tab = await Tab.open('/none');
    const card = await tab.suggest();
    assert.equal(card.password.length, 20);
    assert.match(card.status, /No new password field/);
  },

  async 'offers a copy for a form embedded from another site'() {
    const tab = await Tab.open('/embeds');
    await sleep(500);
    const card = await tab.suggest({ editable: true, embedded: true });
    assert.match(card.status, /comes from another site/);
    assert.equal(card.password.length, 20);
    await tab.shot('embedded');
  },

  async 'fits a small window'() {
    const tab = await Tab.open('/signup', { width: 360, height: 640 });
    const card = await tab.suggest();
    const box = await tab.bounds(card.box);
    assert.ok(box.left >= 0 && box.top >= 0 && box.right <= 360 && box.bottom <= 640, JSON.stringify(box));
    await tab.shot('small');
  },

  async 'still works after the browser stops the worker'() {
    const tab = await Tab.open('/signup');
    await worker();
    await send('ServiceWorker.stopAllWorkers', {}, helper);
    await sleep(300);
    const session = await worker();
    await until('the menu item', () => evaluate(session, `new Promise((resolve) =>
      chrome.contextMenus.update('suggest-password', {}, () => resolve(!chrome.runtime.lastError)))`));
    const card = await tab.suggest();
    assert.equal(await tab.value('confirm'), card.password);
  },

  async 'the page cannot read the card'() {
    const tab = await Tab.open('/none');
    const card = await tab.suggest();
    const visible = await tab.run(`(() => {
      const hosts = [...document.querySelectorAll('[popover]')];
      return { hosts: hosts.length, open: hosts.some((h) => h.shadowRoot), html: document.documentElement.outerHTML };
    })()`);
    assert.equal(visible.hosts, 1);
    assert.equal(visible.open, false);
    assert.ok(!visible.html.includes(card.password));
  },
};

// What must be in the vault after importing any of the files in test/files.
const IMPORTED = [
  [['https://192.168.1.1', 'http://192.168.1.1'], 'admin', 'router!'],
  [['https://bank.example'], 'ann', `com,ma "quoted" 'single'`],
  [['https://forum.example'], 'Ünï Çødé', 'pässwörd-日本語-🔑'],
  [['http://localhost:3000'], 'dev', 'local-dev'],
  [['https://noname.example'], '', 'only-a-password'],
  [['https://notes.example'], 'bob', 'p4ss with spaces'],
  [['https://old.example', 'http://old.example'], 'carl', 'old-http-site'],
  [['https://shop.example'], 'ann@mail.test', 'Simple-Pass-123'],
  [['https://sum.example'], '=cmd', '=1+1'],
  [['https://twice.example'], 'eve', 'same-pass'],
  [['https://www.video.example'], 'dora', 'www-pass'],
];
for (const format of ['chrome-brave', 'edge', 'firefox', 'safari']) {
  tests[`imports every login from a file like ${format}`] = async () => {
    const vault = await Vault.create();
    await vault.press('Settings');
    await vault.shows('Import from another browser');
    await vault.chooseFile('Choose the CSV file', path.join(ROOT, 'test/files', `${format}.csv`));
    await vault.shows('12 logins added.');
    await vault.shows('1 login was already in the vault.');
    await vault.shows('2 skipped');
    // Only Firefox says which of two passwords is the newer one.
    const dated = format === 'firefox';
    await vault.shows(dated ? '1 password was newer in the file' : '1 login has a different password in the vault');
    await vault.press('Back');
    await vault.shows('12 logins');
    const logins = await vault.run(`import('./vault.js').then((m) => m.read())`);
    const two = logins.find((login) => login.username === 'fay');
    assert.deepEqual(
      [two.password, two.history.map((old) => old.password)],
      dated ? ['second-one', ['first-one']] : ['first-one', ['second-one']],
    );
    const rest = logins.filter((login) => login !== two).map((l) => [l.origins, l.username, l.password]);
    const byPassword = (a, b) => (a[2] < b[2] ? -1 : 1);
    assert.deepEqual(rest.sort(byPassword), [...IMPORTED].sort(byPassword));
  };
}

let failed = 0;
const mine = Object.entries(tests)
  .filter(([name]) => name.includes(options.only))
  .filter((_, index) => index % SHARDS === SHARD - 1);
for (const [name, run] of mine) {
  try {
    await run();
    console.log(`ok    ${name}`);
  } catch (error) {
    failed++;
    console.log(`FAIL  ${name}\n      ${error.message.replaceAll('\n', '\n      ')}`);
  }
  for (const tab of Tab.all) await tab.close().catch(() => {});
}

await Promise.race([send('Browser.close').catch(() => {}), sleep(3000)]);
await Promise.race([browser.exitCode === null ? once(browser, 'exit') : null, sleep(3000)]);
browser.kill();
server.closeAllConnections();
server.close();
fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
console.log(`${mine.length - failed} of ${mine.length} passed`);
process.exit(failed ? 1 : 0);
