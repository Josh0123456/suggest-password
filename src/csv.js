// Reads the password files that browsers export.
//   Chrome, Brave, Edge   name,url,username,password,note
//   Firefox               "url","username","password",...,"timePasswordChanged"
//   Safari                Title,URL,Username,Password,Notes,OTPAuth
import { toOrigin } from './logins.js';

// Quoted cells may contain commas, line breaks and doubled quotes.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const endCell = () => {
    row.push(cell);
    cell = '';
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  const source = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') cell += char;
      else if (source[i + 1] === '"') cell += source[++i];
      else quoted = false;
    } else if (char === '"' && cell === '') quoted = true;
    else if (char === ',') endCell();
    else if (char === '\n') endRow();
    else if (char !== '\r' || source[i + 1] !== '\n') cell += char;
  }
  // Guessing here could silently swallow every login after the broken one.
  if (quoted) throw new Error('This file is damaged or incomplete, so nothing was imported.');
  endRow();
  return rows;
}

// Returns { logins: [{ origins, username, password, time }], skipped: [{ name, reason }] }.
// `time` is when the password was last changed, or null if the file doesn't say.
export function readPasswordFile(text) {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((name) => name.trim().toLowerCase());
  const [url, username, password] = ['url', 'username', 'password'].map((name) => names.indexOf(name));
  const changed = names.indexOf('timepasswordchanged');
  if (url < 0 || username < 0 || password < 0) {
    throw new Error('This doesn’t look like a password file. It needs “url”, “username” and “password” columns.');
  }

  const logins = [];
  const skipped = [];
  for (const row of rows) {
    const address = row[url] ?? '';
    const origin = toOrigin(address);
    if (!row[password] || !origin) {
      skipped.push({
        name: [address, row[username]].filter(Boolean).join(', ') || 'Empty row',
        reason: origin ? 'no password' : 'not a website',
      });
      continue;
    }
    const time = Number(row[changed]);
    logins.push({
      // Old logins are often filed under http although the site has moved to
      // https since. Offering them on the secure version is safe.
      origins: /^http:\/\/[^:]+$/.test(origin) ? [origin.replace('http:', 'https:'), origin] : [origin],
      username: (row[username] ?? '').trim(),
      password: row[password],
      time: time > 0 ? time : null,
    });
  }
  return { logins, skipped };
}
