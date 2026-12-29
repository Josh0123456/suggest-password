// The rules for saved logins. Nothing here touches storage or encryption.
//
// A login is { id, origins, username, password, created, updated, history }.
// `history` holds replaced passwords, newest first, and is never trimmed: a
// site may still be using one of them.

const HOUR = 60 * 60 * 1000;

// Browsers turn "two words" into the host "two%20words" instead of refusing it.
const HOST = /^([a-z0-9._-]+|\[[0-9a-f:.]+\])$/;

// Accepts "example.com" as well as a full address. Returns null if it is not a
// website.
export function toOrigin(text) {
  const address = text.trim();
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`);
  return url && /^https?:$/.test(url.protocol) && HOST.test(url.hostname) ? url.origin : null;
}

export function hostOf(origin) {
  return new URL(origin).host.replace(/^www\./, '');
}

// Same protocol, host and port. Only a leading "www." may differ, so a login
// is never offered on a lookalike, a sibling subdomain or an http copy.
export function sameSite(a, b) {
  return new URL(a).protocol === new URL(b).protocol && hostOf(a) === hostOf(b);
}

export function belongsTo(login, origin) {
  return login.origins.some((own) => sameSite(own, origin));
}

export function setPassword(login, password, time) {
  if (login.password === password) return;
  if (login.password) login.history.unshift({ password: login.password, time: login.updated });
  login.password = password;
  login.updated = time;
}

// Files a password from the card. One card sends several of these: a new one
// for each regenerated password or corrected username, all with the same id.
export function applyGenerated(logins, { id, origin, username, password, time, change }) {
  const here = logins.filter((login) => belongsTo(login, origin));
  const named = username ? here.find((login) => login.username === username) : undefined;
  const own = logins.find((login) => login.id === id);
  let login = own ?? logins.find((other) => other.card === id);

  if (named && named !== login) {
    // The username turned out to be one we already know, so the login this
    // card created is folded into it.
    if (own) {
      logins.splice(logins.indexOf(own), 1);
      named.history.unshift(...own.history);
    }
    login = named;
  } else if (login && !own && username && login.username && login.username !== username) {
    // The card had been filed under someone else's login.
    login = undefined;
  }

  login ??=
    named ??
    // A "change password" form rarely shows the username.
    (change && !username && here.length === 1 ? here[0] : undefined) ??
    // Another try at the same signup.
    here.find((other) => !other.username && time - other.updated < HOUR);

  if (!login) {
    login = { id, origins: [origin], username: '', password: '', created: time, updated: time, history: [] };
    logins.push(login);
  }
  login.card = id;
  if (username) login.username = username;
  setPassword(login, password, time);
  return login;
}

const isText = (value) => typeof value === 'string';
const isTime = (value) => Number.isFinite(value);

function isLogin(login) {
  return (
    isText(login?.id) &&
    isText(login.username) &&
    isText(login.password) &&
    isTime(login.created) &&
    isTime(login.updated) &&
    Array.isArray(login.origins) &&
    login.origins.length > 0 &&
    login.origins.every((origin) => isText(origin) && toOrigin(origin) === origin) &&
    Array.isArray(login.history) &&
    login.history.every((old) => isText(old?.password) && isTime(old.time))
  );
}

// Adds the logins of a backup. When both sides know a login, the newer password
// wins and the other one goes into the history.
export function mergeLogins(logins, incoming) {
  const count = { added: 0, updated: 0 };
  for (const login of incoming.filter(isLogin)) {
    const known =
      logins.find((other) => other.id === login.id) ??
      logins.find(
        (other) =>
          other.username === login.username && login.origins.some((origin) => belongsTo(other, origin)),
      );
    if (!known) {
      logins.push(login);
      count.added++;
      continue;
    }
    const before = JSON.stringify(known);
    known.origins = [...new Set([...known.origins, ...login.origins])];
    const passwords = [
      { password: known.password, time: known.updated },
      { password: login.password, time: login.updated },
      ...known.history,
      ...login.history,
    ].sort((a, b) => b.time - a.time);
    const current = known.updated >= login.updated ? known : login;
    const seen = new Set([current.password]);
    [known.password, known.updated] = [current.password, current.updated];
    known.history = passwords.filter(({ password }) => !seen.has(password) && seen.add(password));
    if (JSON.stringify(known) !== before) count.updated++;
  }
  return count;
}

// Adds logins from another browser's file. Most files don't say how old a
// password is, so where the vault has a different one, the vault's stays and
// the imported one goes into the history.
export function addImported(logins, rows, now) {
  const count = { added: 0, updated: 0, conflicts: 0, known: 0 };
  // Files can hold thousands of logins, so look them up instead of searching.
  const keyOf = (origin, username) => `${new URL(origin).protocol}//${hostOf(origin)} ${username}`;
  const index = new Map();
  const remember = (login) => {
    for (const origin of login.origins) {
      const key = keyOf(origin, login.username);
      if (!index.has(key)) index.set(key, login);
    }
  };
  logins.forEach(remember);

  for (const { origins, username, password, time } of rows) {
    const login = origins.map((origin) => index.get(keyOf(origin, username))).find(Boolean);
    if (!login) {
      const added = {
        id: crypto.randomUUID(), origins, username, password, created: now, updated: time ?? now, history: [],
      };
      logins.push(added);
      remember(added);
      count.added++;
    } else if (login.password === password || login.history.some((old) => old.password === password)) {
      count.known++;
    } else if (time && time > login.updated) {
      setPassword(login, password, time);
      count.updated++;
    } else {
      login.history.push({ password, time: time ?? now });
      count.conflicts++;
    }
  }
  return count;
}
