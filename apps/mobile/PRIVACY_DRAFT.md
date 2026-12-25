# Adda — Privacy Policy (DRAFT, MA43)

**Draft only — not published, not in effect, not legal advice.**
Do not link this from a store listing. It describes the current
preview/lab build truthfully so the owner can review, correct
and publish a real policy before any public release. Bracketed
items are placeholders the owner must fill; retention and
backend statements marked unverified must be confirmed with
Muse 1 (backend owner) before publication.

Last updated: [OWNER TO SET on publication]
Contact: [OWNER TO PROVIDE privacy contact email/address]
Operator: [OWNER TO PROVIDE legal name / entity, if any]

## Current status of the app

Adda is a preview under development. Current builds are for
synthetic/lab testing with fictional accounts and fictional
messages. **Do not use real accounts, real phone numbers or
real private conversations in preview/lab builds.** Production
use is not approved: the app fails closed for production
unless explicitly approved by the owner, and core messaging
is gated off outside the lab (staging requires a synthetic-
data acknowledgement; production is hard-off).

## Encryption — no end-to-end encryption claim

**Adda does not currently provide end-to-end encryption.**
The MLS encryption work is behind a feature flag (`a05`) that
is off by default and lab-only, and no reviewed MLS library
is integrated in this build. Messages sent in lab/synthetic
mode should be treated as visible to the lab server operator.
We will not claim end-to-end encryption until a reviewed
implementation ships and this policy is updated.

## Data the preview/lab build handles

- **Synthetic account/session data**: fictional identifiers,
  session and device records (device label, session times)
  needed to sign in to the lab backend and manage devices.
  Verified identity (IdP) is not configured; preview sign-in
  is not verified identity.
- **Synthetic message content**: fictional messages, drafts
  and queued (outbox) messages. Drafts/queued messages stay
  on the device while core messaging is gated. Local preview
  storage is ordinary app-private storage and is **not**
  encrypted at rest in this build — another reason to use
  fictional data only. Android backup is disabled
  (`allowBackup="false"` in the generated shell).
- **Push registration (if enabled)**: a push token may be
  registered with the lab server. Per the backend contract
  the token is stored hashed and no push provider dispatch
  exists yet, so notifications do not arrive. When a provider
  lands, push payloads are designed to be **content-free
  wake-ups only** — never message text. [Backend hashing /
  retention: UNVERIFIED from the Android tree — Muse 1 to
  confirm.]
- **Diagnostics (only if you export/share them)**: counts-and-
  states only, passed through a redactor (tokens, keys,
  message text, exact location, emails are stripped).
  Nothing is sent automatically; export is user-initiated.
- **No analytics or advertising SDKs** are included in the
  Android app's declared dependencies at this draft.
  [Transitive dependencies / backend logging: owner + Muse 1
  to confirm before publication.]

Permissions (camera, microphone, notifications, etc.) are not
declared in the current generated manifest; each will be
requested at runtime only with its feature and explained
before use. See `RELEASE_READINESS_MA43.md` §2.

## Deletion, logout and export

- **Account deletion is not available yet.** There is no
  server deletion operation in this build; the in-app
  "Delete account" flow explains this and deletes nothing.
  A real deletion path (in-app and web) must exist before
  public release. [Owner/Muse 1: contract + timeline.]
- **Logout everywhere (`logout_all`)** ends all sessions for
  the account and, per the backend contract, deletes push
  registrations server-side; the app also unregisters push
  best-effort first. It does not delete the account or
  messages. [Backend behaviour UNVERIFIED from Android tree.]
- **Export** currently shows a counts-only summary of data
  on this device (no message text). A full server export is
  not available yet.
- **Delete data on this device** (where offered) removes
  local preview data from that device only; it does not
  delete the account or anything on a server.
- Retention periods for lab data: [OWNER/Muse 1 TO SET —
  e.g. lab databases wiped on a stated schedule.]

## Children, rights, changes

- Target audience / minimum age: [OWNER TO SET; complete
  Play target-audience declaration consistently.]
- Depending on where users live, rights to access, correct,
  delete and export personal data may apply; the contact
  above is the route once published. [Owner/legal review.]
- Material changes will be announced in-app and in this
  policy before they take effect for a public release.

## Before this draft can be published

1. Owner fills contact/operator/retention/audience items and
   gets appropriate legal review for the launch regions.
2. Muse 1 confirms backend facts (push-token hashing,
   `logout_all` effects, logging, retention, deletion op).
3. IdP, MLS/E2EE, push provider, TURN and object-store
   decisions land, and every statement above is re-checked
   against the actual release build (merged-manifest
   permissions, SDK list, data-safety form must match).
4. Publish at a stable public URL; link it in the store
   listing and in-app.
