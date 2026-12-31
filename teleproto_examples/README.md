# teleproto examples

Short programs, one task each. They import `teleproto` like any project does,
so you can copy a file into your own. Here they run on the sources of this
repository, and nothing has to be built.

## Run

```
npm install
cd teleproto_examples
cp .env.example .env
```

Fill in `.env`: `api_id` and `api_hash` come from <https://my.telegram.org>, a
bot token from [@BotFather](https://t.me/BotFather). Then start any of them:

```
npx tsx --env-file=.env bots/commands.ts
```

Node.js 20.6 or later is enough, `server/gateway.ts` needs 22.13 for its
SQLite.

## Sign in

| Example | Shows |
| --- | --- |
| [phone.ts](sign-in/phone.ts) | phone number, code, login email, cloud password |
| [qr-code.ts](sign-in/qr-code.ts) | a QR code in the terminal, scanned with your phone |
| [passkey.ts](sign-in/passkey.ts) | adds a passkey to your account, then signs in with it, without a code |

The login is saved in `sessions/`, and the examples for accounts use it, so you
sign in once. Whoever can read that folder can use the account.

Telegram lets you add a passkey only from a login that is at least a day old.
The key of the example is kept in a plain file by an
[emulator for tests](https://github.com/Nikkei/nid-webauthn-emulator). On a real
server pass a `passkeyAuthenticator` that signs with your key store.

## Bots

| Example | Shows |
| --- | --- |
| [commands.ts](bots/commands.ts) | commands with arguments, answers to Telegram's errors |
| [keyboards.ts](bots/keyboards.ts) | a menu, a counter with colored buttons, inline mode |
| [rich-post.ts](bots/rich-post.ts) | headings, tables, checklists and collapsible sections in a message |

## Accounts

| Example | Shows |
| --- | --- |
| [updates.ts](accounts/updates.ts) | the `client.updates` chain: middleware, filters, what came while you were offline |
| [channels.ts](accounts/channels.ts) | posts of public channels, also of those you have not joined |
| [typed-api.ts](accounts/typed-api.ts) | any method of Telegram as a typed call, errors as classes |
| [terminal.ts](accounts/terminal.ts) | a small chat client in the terminal |

## Servers

| Example | Shows |
| --- | --- |
| [gateway.ts](server/gateway.ts) | many bots with their logins in one SQLite file, messages sent over HTTP |
| [video.ts](server/video.ts) | a video from Telegram that plays and seeks in the browser, without saving it |

Both listen on this computer only:

```
curl --json '{"bot":"<bot id>","chat":"durov","text":"hello"}' localhost:8080
open http://localhost:8080/<chat>/<message id>
```

## From GramJS

[gramjs/bot.ts](gramjs/bot.ts) is a bot written for GramJS. Only the imports
have changed, and the session string of GramJS signs it in: put it into `.env`
as `TG_STRING_SESSION`.

## Browser

[browser](browser) is a web client in one page: sign-in with a QR code, chats,
messages, pictures, files. It is a project of its own:

```
cd browser
npm install
npm run dev
```

The page asks for `api_id` and `api_hash` and keeps them in the browser. If you
build them into a public page, every visitor can read them.
