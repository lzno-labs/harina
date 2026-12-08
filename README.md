# Harina

Personal finance for people who pay with their phone. Log spending and income in colones and dollars, and let an iPhone shortcut record every Apple Pay payment (iPhone and, where it triggers the automation, Apple Watch) on its own, even offline. No bank connection, no AI, no tracking.

[Leer en español](README.es.md)

- **Server and web** (`src/`, `public/`): Node or Cloudflare Workers, SQLite. Passkey sign-in, monthly summary by currency and category, review list, export.
- **iOS app** (`ios/`): SwiftUI, iOS 17+. The "Registrar pago en Harina" Shortcuts action, offline storage, sync, Face ID.

Screenshots with sample data:

<p>
  <img src="docs/screenshots/mobile-dark.jpg" width="220" alt="">
  <img src="docs/screenshots/review-dark.jpg" width="220" alt="">
  <img src="docs/screenshots/add-dark.jpg" width="220" alt="">
</p>
<img src="docs/screenshots/desktop-dark.jpg" width="680" alt="">

## Self-host in a few commands

Requires Node 22.13 or newer. Data lives in one SQLite file.

```sh
git clone https://github.com/lzno-labs/harina && cd harina
npm ci
cp .env.example .env      # set HARINA_ORIGIN to the address you will open
npm start                 # prints a one-time setup code on first run
```

Open `http://localhost:8787`, type the setup code and create your passkey: that creates the first account. To let other people create their own accounts (each with a private personal space), set `HARINA_SIGNUP=open`. Lost every passkey? `npm run login-code` prints a one-time code to sign in and add a new one. For access from other devices, serve it over HTTPS (any reverse proxy) and set `HARINA_ORIGIN` to that address: passkeys are bound to the hostname.

To run on Cloudflare instead, copy `wrangler.example.toml` to `wrangler.toml`, create a D1 database, then `npx wrangler d1 migrations apply harina --remote` and `npx wrangler deploy`. See [ADR 0001](docs/adr/0001-where-it-runs.md).

`GET /health` answers `{"ok": true, "core": "<commit>"}` with the value of `LZNO_CORE_SHA`.

## Use Harina from your AI assistant (MCP)

Harina is a remote MCP server at `https://<your harina>/mcp` with its own OAuth (passkey sign-in and a consent page). Add it as a custom connector:

- **Claude** (web, desktop, mobile): Settings, Connectors, "Add custom connector", paste the URL.
- **ChatGPT**: Plugins, "Add custom MCP server", paste the URL.
- **Claude Code** / **Gemini CLI**: add an HTTP MCP server with the same URL; they open the browser to sign in.

You choose "see" (summary, movements, recurring, to review, categories, accounts, monthly plan, yearly expenses, envelopes, savings, reminders) and, optionally, "add, change, delete and plan": the same as you can do in the app, and the assistant is asked to show you what it will change or delete and wait for your yes. Connections are listed and revocable in Settings. Design: [`docs/design/mcp.md`](docs/design/mcp.md), [ADR 0004](docs/adr/0004-oauth-and-mcp.md).

**Plan your money from the chat.** Everything in the app's plan works from your assistant too: "load December's plan from this spreadsheet", "my Visa closes on the 30th and is due on the 10th", "the car tax is due in December", "what do I have to pay this week?", "what if I pay an extra 50,000 on the mortgage?". It shows you what it will save and waits for your yes; saving the same thing twice never duplicates it. Design: [`docs/design/mcp-everything.md`](docs/design/mcp-everything.md).

**Reconcile a bank statement.** Give your assistant the statement (a PDF from your bank, for example) and ask it to reconcile it with Harina. It compares every line with your movements, shows what matched, what is missing and what has a different amount, and, once you agree, adds the missing ones. Adding the same statement twice never duplicates anything, and a movement you deleted is not added back. Design: [`docs/design/mcp-statements.md`](docs/design/mcp-statements.md).

## iOS app

See [`ios/README.md`](ios/README.md): build with Xcode, link to your server with a one-time code, and create the Shortcuts automation.

## Export your data

Settings, "Tus datos": download everything as CSV or JSON. The iPhone app also exports CSV. Self-hosters can copy the SQLite file. "Borrar todos mis movimientos" deletes everything (iPhones receive the deletion when they sync).

## Development

```sh
npm test          # server, auth (real WebAuthn with a software authenticator), sync, export
npm run lint      # ESLint, no hardcoded user-facing text, locale parity
swift test --package-path ios/HarinaKit   # iOS logic, also runs on Linux
```

Every user-facing string lives in `locales/es.json` (web) or `ios/Harina/Resources/es.lproj/` (iOS). Spanish is the default; a new language is a new file. Architecture decisions are in [`docs/adr/`](docs/adr/), designs in [`docs/design/`](docs/design/).

## License

- Server and web: [AGPL-3.0-only](LICENSE).
- iOS app (`ios/`): [MPL-2.0](ios/LICENSE), so it can be distributed through TestFlight and the App Store while staying open (file-level copyleft).

Contributions are welcome under the DCO: see [CONTRIBUTING.md](CONTRIBUTING.md). Security reports: [SECURITY.md](SECURITY.md).
