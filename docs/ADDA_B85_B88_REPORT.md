# B85-B88 attachments/notifications (2026-12-29)
Union 496 (B84 493 + 3 tests). Flags OFF, 0/56, production 48.
Attachments: streaming/resumable transport, canonical 25MiB cap, digest, grants/replay/revocation, orphan sweep. Synthetic store only; real S3/provider owner-gated.
Notifications: retry taxonomy, FCM error taxonomy (fake fetch), content-free dedupKey, wakeup policy/coalesce, vault rewrap/previous-key, 90d target exclusion. No FCM credentials/delivery.
Adversarial 6 defects fixed: cross-provider token move, vault maxRows+hash index, retry-after-unregister, fcm-only dedup burn, bounded details/expired scans; sessions provider passthrough.
Tests: targeted 34/34; adjacent 81/83 then b38/b49+provider residuals 46/46 with identity deps (env). Full suite owed next batch.
Blockers: object-store provider/creds, FCM/APNs creds, KMS, Android sync/token-refresh, durable dispatch queue, session TTL vs long uploads.
