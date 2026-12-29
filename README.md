# Suggest Password

A small open-source password manager for Brave and other Chromium browsers. Right-click a signup form, choose **Suggest password**, and it fills in a strong random password and saves it in an encrypted vault on your computer.

It is a young project and nobody has audited its security yet. Keep another copy of passwords you can't afford to lose.

## Install

1. Clone this repository, or choose **Code**, **Download ZIP** and unzip it.
2. Open `brave://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and choose the folder with `manifest.json` in it.
4. Pin the blue key icon to the toolbar, click it, and create your vault.

To update, replace the files and click the reload arrow on the extension's card in `brave://extensions`.

## Use

**Sign up:** right-click a password field, or anywhere on the page near it, and choose **Suggest password**. The card lets you change the length, numbers and symbols, get another password, copy it, and correct the username. The password is saved right away, even while the vault is locked.

**Log in:** click the key icon and choose **Fill** next to the login.

**Change a password:** right-click the "change password" form and choose **Suggest password**. The current password field is left alone, and the replaced password stays under **Earlier passwords**.

**Bring your logins from another browser:**

1. In the other browser's password manager, choose **Export passwords**. In Brave that is `brave://password-manager/settings`. You get a CSV file.
2. Click the key icon, then **Open in tab**, **Settings**, **Choose the CSV file**.
3. Delete the CSV file and empty the Recycle Bin. It isn't encrypted, so anyone who opens it can read your passwords.

Files from Brave, Chrome, Edge, Firefox and Safari work, and so should any CSV file with `url`, `username` and `password` columns. Notes, passkeys and one-time codes are not imported. If the vault already has a different password for a login, it keeps its own and puts the imported one under **Earlier passwords**, unless the file shows that the imported one is newer.

**Back up:** click the key icon, then **Open in tab**, **Settings**, **Save a backup**. Do this regularly.

## Good to know

- **Nobody can reset your master password.** If you forget it, the vault can't be opened.
- **Removing the extension deletes the vault.** Only a backup brings it back.
- A backup opens with the master password you had when you saved it.
- The vault locks after 15 minutes without use, and when the browser closes. You can change the time in Settings.
- **Fill** is only offered on the exact site a login was saved for, so a lookalike site won't get it. If a site signs you up at one address and logs you in at another, open the login and add the second address.
- Forms embedded from another site can't be filled. Copy the password instead.
- Copied passwords stay on your clipboard until you copy something else.
- It doesn't work on browser pages such as `brave://settings` or on the Chrome Web Store.

## Security

The extension makes no network requests and has no analytics. All cryptography is the browser's own.

- **Vault:** all logins, including website names, are one block encrypted with AES-256-GCM. The key comes from your master password through PBKDF2-SHA-256 with 1,000,000 rounds and a random salt. The master password is never stored.
- **While locked:** a new password is encrypted to the vault's public key (ECDH P-256, HKDF, AES-256-GCM). Only the unlocked vault has the private key that opens it.
- **While unlocked:** the key is held in the browser's memory. Websites, and the extension's own code inside websites, can't read it or the vault.
- **Passwords** come from the browser's secure random generator.

It can't protect you from malware on your computer, or from someone using your computer while the vault is unlocked. A page can read whatever is filled into it.

| Permission | Why |
| --- | --- |
| `activeTab` | Gives access to the current page, only after you use the menu item or the key icon |
| `alarms` | Locks the vault on time |
| `contextMenus` | Adds the right-click item |
| `scripting` | Fills the fields and shows the card |
| `storage` | Keeps the encrypted vault and your settings |

## Develop

There is no build step and nothing to install. The tests need Node 25 or later.

```sh
node --test "test/*.test.mjs"
node test/browser.mjs
```

The second command runs the extension in a temporary Brave profile. Set `BROWSER_PATH` to use another Chromium browser. Add `--shard=1/4` to run part of the tests, so several parts can run at once, or `--only=popup` to run the tests with that word in their name.

| File | What it does |
| --- | --- |
| `src/background.js` | Menu item, messages from the card, automatic lock |
| `src/generator.js` | Makes the passwords |
| `src/fields.js` | Finds and fills the fields on a page |
| `src/card.js` | The card shown on the page |
| `src/vault.js` | Encryption and storage |
| `src/logins.js` | Rules for matching, updating and merging logins |
| `src/csv.js` | Reads password files from other browsers |
| `src/vault-page.js` | The popup and the full vault page |

The `key` in `manifest.json` is public. It gives the extension the same ID wherever its folder is, so moving the folder doesn't leave the vault behind. Remove it from the copy you upload to the Chrome Web Store, which assigns its own ID.

## License

[GPL-3.0](LICENSE). You may use, change and share it. If you share a changed version, you have to share its source code under the same license.
