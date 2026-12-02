# Relaydesk

[![CI](https://github.com/fikrifirmanf/relaydesk/actions/workflows/ci.yml/badge.svg)](https://github.com/fikrifirmanf/relaydesk/actions/workflows/ci.yml)

Relaydesk is a local dashboard for writing a message once and sending it to selected groups. Its first live integration uses a personal Telegram account.

## Run the demo

Requires Node.js 24 or newer.

```sh
npm ci
npm run build
npm start
```

Open [the local dashboard](http://127.0.0.1:4317) and choose **Start demo**. Pick individual groups, **Select all groups**, or save a selection for later. Write a message, review the group names, and send. Open the broadcast in **Delivery history** to see each group's result. Demo delivery stays on your computer.

Select text and use the composer toolbar, or type Markdown directly. The live preview and send confirmation show the same bold, italic, strikethrough, inline code, and web links. Turn off **Markdown** to send the draft as typed.

Choose **Schedule for later** in the review dialog to pick a date and time in your browser's time zone. Open **Delivery history** to cancel a scheduled broadcast before its first delivery attempt. If Relaydesk is closed when a broadcast is due, delivery starts when the app restarts.

## Use your Telegram account

1. Create an app under **API development tools** on [Telegram's developer portal](https://my.telegram.org). Copy its API ID and API hash.
2. Copy `.env.example` to `.env`. Set `RELAYDESK_MODE=telegram` and fill in `TELEGRAM_API_ID` and `TELEGRAM_API_HASH`.
3. Restart Relaydesk and click **Connect Telegram**. In Telegram on your phone, open **Settings → Devices → Link Desktop Device**, then scan the QR code. If prompted, enter your Telegram two-step password in the local dashboard.
4. Once groups load, send a short message to a private test group you control to confirm the setup.

Relaydesk lists writable Telegram groups and supergroups. Group permissions can change between refresh and delivery. For a result marked **Delivery uncertain**, check the group before sending the message again.

The app listens on `127.0.0.1` and is designed for one local user and one Telegram account. Keep `.env` and `.relaydesk/` private. Local data includes message history and an encrypted Telegram session. Demo data and Telegram data live in separate folders. You can revoke Relaydesk's session through **Settings → Devices** in Telegram. To switch accounts or start over after revoking the session, stop Relaydesk, choose a fresh `RELAYDESK_DATA_DIR`, then restart it. Use a single app process per data folder.

## Add another publishing platform

Implement [PublishingPlatform](src/application/ports.ts) with account linking, destination discovery, and publishing. Register the adapter in [the composition root](src/main.ts) and add its connection UI when its sign-in flow requires new fields. Keep provider-specific types and error handling inside the adapter. See the [architecture decision](docs/adr/0001-architecture.md) for what changes when one workspace supports multiple accounts or worker processes.

Run the tests and production build with `npm run check`. GitHub Actions runs the same command on every push and pull request, along with a secret scan, `npm audit`, dependency review and a workflow lint.
