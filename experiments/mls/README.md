# CP02 • isolated browser interoperability probe

Run from the repository root after installing the root dev dependencies and Playwright Chromium or setting CHROME_PATH.

~~~sh
npm ci --prefix experiments/mls --ignore-scripts
npm test --prefix experiments/mls
~~~

This starts with three independent browser storage contexts and adds a fourth late-joining context, all using the same engine. Each generates an ephemeral test UUID and its own basic credential. Only welcome, key-package, commit and application packets pass between clients via a test runner. Assertions check that a Bengali sample round-trips, an identical packet fails twice across reload, a delayed message works after local state recovery, and one membership change advances the epoch. A removed client cannot obtain the fresh plaintext whether the commit is withheld or delivered. A modified packet fails but the intact original still works. The removed client stays excluded after reload. The fourth client rejects a welcome intended for other recipients, joins using a fresh key package, cannot decrypt pre-join application packets, reads delayed and out-of-order packets across reload, and rejects replays.

The browser worker uses CoreCrypto's own database. The key is wrapped via WebCrypto AES-KW with a non-exportable key in IndexedDB. This tests continuity, not resistance to compromised origin code or a stolen browser profile. The browser contexts are thrown away. No message archive or user recovery secret is implemented.

The isolated dev dependency @wireapp/core-crypto 12.0.0 declares GPL-3.0. The package, WASM and worker are not committed, delivered in either ORBIT app, or selected as production dependencies. Evaluate licensing, independent security review, browser delivery and Android compatibility before product adoption. Do not treat this as an audit, an Android interoperability test or a messaging feature. No live users or production keys.

Before integration, authenticate the device public key against the account directory, implement roster and epoch sequencing, bind application metadata, and test cross-implementation vectors. Require revoked credential handling to trigger removal commits in every group before permitting sends. No eligible client may receive old traffic keys by default.
