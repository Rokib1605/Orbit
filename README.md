# Orbit

Private messaging for close friends in Bangladesh. **Alpha 1 · Android and browser lab** • fictional accounts and local data only.

[Roadmap and release gates](ROADMAP.md) · [M02 design brief for Muse](docs/M02-MUSE.md) · [Shared example](packages/contracts/pilot.json)

## Alpha 1 · Live rehearsal

This branch adds a local five-account chat lab. Use Node 24, run `npm ci` and `npm run alpha1`, then open http://localhost:4184 in separate test profiles. Choose sample accounts, create passkeys, add friends and select **Open chats**. Only use fictional data. Messages and queued drafts lack end-to-end encryption.

- [Rehearse live chat and a Friday meetup](docs/ALPHA1.md) with Bangla messages, replies, offline retry, group membership, read receipts and quiet reminder settings.
- [Pair an Android phone over USB and send your first message](docs/ANDROID-ALPHA.md). The connected APK adds M02 swipe replies, shared hearts, group controls and expandable meetups to the M01 inbox and Spaces. Android and the browser share one local server. The local preview remains available separately.
- [Run the Dart client against the Node lab](packages/alpha_dart/README.md).
- [Follow the Alpha 1 branch checks](https://github.com/Rokib1605/Orbit/actions/workflows/pilot.yml?query=branch%3Acodex%2Falpha1-android-integration).

The earlier browser pilot, identity lab and MLS experiment are still available separately.

## Account and device lab

Run **npm ci** and **npm run devices** for the local passkey lab. Use a separate test browser profile. Read [setup, test commands and remaining gates](docs/CP02.md) first. The [three-client MLS experiment](experiments/mls/README.md) runs separately. Neither changes the security of the chat demo.

## Try the earlier CP01 preview

Use Node.js 24.4 or newer in the 24 series and npm. From the repository root run

~~~sh
npm ci
npm start
~~~

Open **http://127.0.0.1:4173**. Use two independent windows (normal and incognito) for two sessions. Each starts as Rokib. Open Profile and choose Nila in one. Send a message in Friday Adda, tap it in the other window, reply, then tap the meetup to change attendance. Click a message to save it to Moments. Try a friend request to Ayan from the plus button. Open another independent session as the same person to try Profile → Revoke.

For a single-file demo, run **npm run build** and open **dist/ORBIT.html** directly. Its five fictional personas share one in-memory store in the current tab. No server or network is needed after the build. Reload resets it. The server mode keeps changes across refreshes until it stops. Use the exact loopback address above.

## CP01 preview boundaries

The demo session picker lets anyone using this local preview choose any sample account. Revocation ends a session but cannot prevent starting another demo. No real authentication, encryption, durable storage, operating system alerts, calling or push exists here. Do not use personal messages or expose the dev server. The mute preference is stored and shown as an icon. There are no alerts to silence yet. Live is an empty state. Meetup attendance is an example, not a scheduled alarm. The roadmap records what still needs to ship.

The browser and loopback service share one state model. The server derives the actor from a random demo session, authorizes membership, tracks device revocation, and polls versioned snapshots. This pilot is intentionally separate from the planned production API. Data, including drafts, can be lost. The mobile branch is owned separately by Muse.

## Checks

- **npm run check** runs type checks, the model and API tests and the standalone build.
- **npm exec -- playwright-core install chromium** installs the browser for the smoke run. Alternatively set CHROME_PATH to an installed Chromium executable.
- **npm run smoke** starts an isolated server and verifies both session and file modes. Run the build first.
- See [manual acceptance checks](docs/CP01.md) for the remaining gates.

## Working together

Keep main as the shared starting point. Codex owns web, root tooling, contracts and services on codex/cp01-foundation. Muse owns apps/mobile on muse/cp01-mobile. Pull requests target main. Keep generated output and secrets out of the repository.

## Network foundation in development

The isolated [PostgreSQL delivery core](services/network/README.md) adds durable ordered events, receipt cursors, retry keys and membership checks for future authenticated network delivery. It has no public listener and is not connected to the APK. Follow [current progress](docs/ORBIT_PROGRESS.md) for the remaining gates. Preview and USB remain separate fictional test modes.
