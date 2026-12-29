import './generator.js';
import * as vault from './vault.js';

const { normalizeSettings } = globalThis.passwordGenerator;
const MENU_ID = 'suggest-password';
const FILES = ['src/generator.js', 'src/fields.js', 'src/card.js'];

// The code that runs inside web pages gets no access to storage, not even to
// the encrypted vault.
const storageClosed = chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

// Keep this the only item. With two or more, the browser moves them all into a
// submenu.
const MENU_ITEM = {
  title: 'Suggest password',
  contexts: ['page', 'editable'],
  documentUrlPatterns: ['http://*/*', 'https://*/*'],
};

// Done at every start and not only when installed, because the browser can stop
// the worker before an install has finished. Creating it again is an error.
chrome.contextMenus.create({ id: MENU_ID, ...MENU_ITEM }, () => {
  if (chrome.runtime.lastError) chrome.contextMenus.update(MENU_ID, MENU_ITEM);
});

// Without a listener the browser would not start the worker after installing.
chrome.runtime.onInstalled.addListener(() => {});

async function loadSettings() {
  return normalizeSettings(await chrome.storage.local.get(['length', 'digits', 'symbols']));
}

async function openCard(tabId, frameId, options) {
  const target = { tabId, frameIds: [frameId] };
  await chrome.scripting.executeScript({ target, files: FILES });
  await chrome.scripting.executeScript({
    target,
    func: (opts) => globalThis.passwordCard.open(opts),
    args: [{ ...options, settings: await loadSettings() }],
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab?.id) return;
  const frameId = info.frameId ?? 0;
  await storageClosed;
  try {
    await openCard(tab.id, frameId, { editable: info.editable, canFill: true });
  } catch (error) {
    // The click grants access to the tab's own site only, so a form embedded
    // from another domain is out of reach. Offer a password to copy instead.
    if (frameId === 0) return console.warn('Cannot run on this page:', error.message);
    await openCard(tab.id, 0, { editable: false, canFill: false });
  }
});

const isText = (value, max) => typeof value === 'string' && value.length <= max;

// Messages come from the card. The website address is taken from the browser,
// not from the message, so a page cannot file a password under another site.
async function handle(message, sender) {
  switch (message?.type) {
    case 'save': {
      const { id, username, password, change } = message;
      if (!isText(id, 64) || !isText(username, 500) || !isText(password, 200) || !password) return null;
      const { origin } = new URL(sender.origin ?? sender.url);
      if (!/^https?:/.test(origin)) return null;
      return vault.saveGenerated({ id, origin, username, password, change: change === true, time: Date.now() });
    }
    case 'settings':
      return chrome.storage.local.set(normalizeSettings({ ...(await loadSettings()), ...message.change }));
    case 'open-vault':
      await chrome.tabs.create({ url: chrome.runtime.getURL('src/vault.html?tab') });
  }
  return null;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id) return;
  handle(message, sender).then(reply, (error) => {
    console.error(error);
    reply(null);
  });
  return true;
});

chrome.alarms.onAlarm.addListener((alarm) => {
  // Checking whether the vault is unlocked locks it if the time is up.
  if (alarm.name === vault.LOCK_ALARM) return vault.isUnlocked();
});
