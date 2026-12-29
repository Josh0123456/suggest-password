// The encrypted vault.
//
// storage.local   vault   { format, version, kdf, publicKey, iv, data }
//                         `data` is all logins plus the private key, encrypted
//                         with AES-256-GCM. The key comes from the master
//                         password through PBKDF2.
//                 inbox   passwords generated while the vault was locked, each
//                         encrypted to the vault's public key. Only an unlocked
//                         vault has the private key that opens them.
// storage.session session { key, lockAt }: the unlocked key. This area is kept
//                         in memory, and websites and content scripts cannot
//                         read it.
import { applyGenerated, mergeLogins } from './logins.js';

const FORMAT = 'suggest-password-vault';
const ITERATIONS = 1_000_000;
const MAX_ITERATIONS = 20_000_000;
const CURVE = { name: 'ECDH', namedCurve: 'P-256' };
export const LOCK_ALARM = 'lock';
export const DEFAULT_LOCK_MINUTES = 15;

const { subtle } = crypto;
const encode = (text) => new TextEncoder().encode(text);
const base64 = (buffer) => new Uint8Array(buffer).toBase64();
const bytes = (text) => Uint8Array.fromBase64(text);
const random = (length) => crypto.getRandomValues(new Uint8Array(length));

export class LockedError extends Error {
  message = 'The vault is locked.';
}

// The popup, the vault page and the background worker can all write. This makes
// them take turns, so that no change is lost.
const takeTurn = (work) => navigator.locks.request('vault', work);

async function encrypt(key, value) {
  const aes = await subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const iv = random(12);
  const data = await subtle.encrypt({ name: 'AES-GCM', iv }, aes, encode(JSON.stringify(value)));
  return { iv: base64(iv), data: base64(data) };
}

// Throws if the key is wrong or the data was altered.
async function decrypt(key, { iv, data }) {
  const aes = await subtle.importKey('raw', key, 'AES-GCM', false, ['decrypt']);
  const text = await subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv) }, aes, bytes(data));
  return JSON.parse(new TextDecoder().decode(text));
}

async function deriveKey(masterPassword, { salt, iterations }) {
  // The same accented letter can be typed as different characters.
  const secret = encode(masterPassword.normalize('NFKC'));
  const material = await subtle.importKey('raw', secret, 'PBKDF2', false, ['deriveBits']);
  const params = { name: 'PBKDF2', hash: 'SHA-256', salt: bytes(salt), iterations };
  return new Uint8Array(await subtle.deriveBits(params, material, 256));
}

const newKdf = () => ({ name: 'PBKDF2-SHA256', iterations: ITERATIONS, salt: base64(random(16)) });

async function openWith(masterPassword, vault) {
  const key = await deriveKey(masterPassword, vault.kdf);
  try {
    return { key, contents: await decrypt(key, vault) };
  } catch {
    return null;
  }
}

// --- The inbox: a throwaway key pair and the vault's public key agree on a
// one-time key. The private half of the throwaway pair is then forgotten.

async function inboxKey(privateKey, publicKey, context) {
  const shared = await subtle.deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
  const material = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveBits']);
  const params = { name: 'HKDF', hash: 'SHA-256', salt: encode(context), info: encode(`${FORMAT} inbox`) };
  return new Uint8Array(await subtle.deriveBits(params, material, 256));
}

const importPublic = (text) => subtle.importKey('raw', bytes(text), CURVE, false, []);

async function seal(publicKey, value) {
  const once = await subtle.generateKey(CURVE, false, ['deriveBits']);
  const sender = base64(await subtle.exportKey('raw', once.publicKey));
  const key = await inboxKey(once.privateKey, await importPublic(publicKey), sender + publicKey);
  return { sender, ...(await encrypt(key, value)) };
}

async function unseal(contents, sealed) {
  const own = await subtle.importKey('pkcs8', bytes(contents.privateKey), CURVE, false, ['deriveBits']);
  const context = sealed.sender + contents.publicKey;
  return decrypt(await inboxKey(own, await importPublic(sealed.sender), context), sealed);
}

// --- Storage

async function store(key, kdf, contents, extra = {}) {
  const { publicKey } = contents;
  const vault = { format: FORMAT, version: 1, kdf, publicKey, ...(await encrypt(key, contents)) };
  await chrome.storage.local.set({ vault, ...extra });
  return vault;
}

async function currentKey() {
  const { session } = await chrome.storage.session.get('session');
  if (!session) return null;
  if (session.lockAt && Date.now() >= session.lockAt) {
    await lock();
    return null;
  }
  return bytes(session.key);
}

async function startSession(key) {
  const { lockMinutes = DEFAULT_LOCK_MINUTES } = await chrome.storage.local.get('lockMinutes');
  // Zero means "until the browser closes", which empties storage.session.
  const lockAt = lockMinutes ? Date.now() + lockMinutes * 60_000 : 0;
  await chrome.storage.session.set({ session: { key: base64(key), lockAt } });
  if (lockAt) await chrome.alarms.create(LOCK_ALARM, { when: lockAt });
  else await chrome.alarms.clear(LOCK_ALARM);
}

// Opens the vault and files whatever is waiting in the inbox.
async function openVault(key) {
  const { vault, inbox = [] } = await chrome.storage.local.get(['vault', 'inbox']);
  const contents = await decrypt(key, vault);
  const unreadable = [];
  for (const sealed of inbox) {
    try {
      applyGenerated(contents.logins, await unseal(contents, sealed));
    } catch {
      unreadable.push(sealed);
    }
  }
  if (unreadable.length < inbox.length) await store(key, vault.kdf, contents, { inbox: unreadable });
  return { kdf: vault.kdf, contents };
}

// --- What the rest of the extension uses

export async function exists() {
  return Boolean((await chrome.storage.local.get('vault')).vault);
}

export async function isUnlocked() {
  return Boolean(await currentKey());
}

export function create(masterPassword) {
  return takeTurn(async () => {
    if (await exists()) throw new Error('There is already a vault.');
    const pair = await subtle.generateKey(CURVE, true, ['deriveBits']);
    const contents = {
      logins: [],
      publicKey: base64(await subtle.exportKey('raw', pair.publicKey)),
      privateKey: base64(await subtle.exportKey('pkcs8', pair.privateKey)),
    };
    const kdf = newKdf();
    const key = await deriveKey(masterPassword, kdf);
    await store(key, kdf, contents);
    await startSession(key);
  });
}

// Returns false for a wrong master password.
export async function unlock(masterPassword) {
  const { vault } = await chrome.storage.local.get('vault');
  const opened = await openWith(masterPassword, vault);
  if (opened) await startSession(opened.key);
  return Boolean(opened);
}

export async function lock() {
  await chrome.storage.session.remove('session');
}

export function read() {
  return takeTurn(async () => {
    const key = await currentKey();
    if (!key) throw new LockedError();
    await startSession(key);
    return (await openVault(key)).contents.logins;
  });
}

// Runs `change` on the list of logins, saves it, and returns its result.
export function update(change) {
  return takeTurn(async () => {
    const key = await currentKey();
    if (!key) throw new LockedError();
    await startSession(key);
    const { kdf, contents } = await openVault(key);
    const result = change(contents.logins);
    await store(key, kdf, contents);
    return result;
  });
}

// Saves a password from the card, even while the vault is locked. This does not
// put off the automatic lock.
export function saveGenerated(record) {
  return takeTurn(async () => {
    const { vault, inbox = [] } = await chrome.storage.local.get(['vault', 'inbox']);
    if (!vault) return { state: 'no-vault' };
    const key = await currentKey();
    if (!key) {
      await chrome.storage.local.set({ inbox: [...inbox, await seal(vault.publicKey, record)] });
      return { state: 'waiting' };
    }
    const { kdf, contents } = await openVault(key);
    const { username } = applyGenerated(contents.logins, record);
    await store(key, kdf, contents);
    return { state: 'saved', username };
  });
}

export async function setLockMinutes(minutes) {
  await chrome.storage.local.set({ lockMinutes: minutes });
  const key = await currentKey();
  if (key) await startSession(key);
}

// Returns false if the current master password is wrong.
export function changeMasterPassword(current, next) {
  return takeTurn(async () => {
    const { vault } = await chrome.storage.local.get('vault');
    const opened = await openWith(current, vault);
    if (!opened) return false;
    const { contents } = await openVault(opened.key);
    const kdf = newKdf();
    const key = await deriveKey(next, kdf);
    await store(key, kdf, contents);
    await startSession(key);
    return true;
  });
}

// --- Backups are the vault exactly as stored, so they stay encrypted.

export async function exportBackup() {
  await read();
  const { vault } = await chrome.storage.local.get('vault');
  await chrome.storage.local.set({ lastBackup: Date.now() });
  return JSON.stringify(vault, null, 2);
}

export function parseBackup(text) {
  let file;
  try {
    file = JSON.parse(text);
    if (file.format !== FORMAT) throw 0;
    for (const part of [file.kdf.salt, file.publicKey, file.iv, file.data]) bytes(part);
  } catch {
    throw new Error('This file is not a Suggest Password backup.');
  }
  if (file.version !== 1) throw new Error('This backup needs a newer version of the extension.');
  const { iterations } = file.kdf;
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_ITERATIONS) {
    throw new Error('This backup is damaged.');
  }
  const { format, version, kdf, publicKey, iv, data } = file;
  return { format, version, kdf, publicKey, iv, data };
}

// For a new install: the backup becomes the vault, with its master password.
export function restoreBackup(backup) {
  return takeTurn(async () => {
    if (await exists()) throw new Error('There is already a vault.');
    await chrome.storage.local.set({ vault: backup });
  });
}

// Adds a backup's logins to the open vault. Returns null for a wrong password.
export async function importBackup(backup, masterPassword) {
  const opened = await openWith(masterPassword, backup);
  return opened && update((logins) => mergeLogins(logins, opened.contents.logins));
}
