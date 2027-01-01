# Android sign-in release preflight

Run this offline check against the final distributed APK and a local copy of the proposed Digital Asset Links file. Check production and staging separately. The public signing certificate fingerprint must come from an independently approved source. Do not share private signing keys, tokens or client secrets.

## Inputs

- Install Android SDK command-line tools and build tools. Set `ANDROID_HOME` to that SDK.
- Set `ADDA_APP_LINK_HOST` to the bare callback domain used by the Android build.
- Set `OIDC_REDIRECT_URI` to the exact registered provider redirect. The Android route is `https://<domain>/auth/callback`.
- Set `APP_SIGNING_SHA256` to the public, colon-separated certificate fingerprint. For Play App Signing, use the app signing certificate associated with the installed build. The upload key may differ.

```sh
python3 scripts/check_android_links.py "$APK" "$ASSETLINKS_JSON" --approved "$APP_SIGNING_SHA256"
```

Use an additional `--approved` argument for each approved signing certificate during rotation. The checker supports direct statements and a single current APK signer. It checks the signed APK package, debug and backup flags, exported callback, exact HTTPS route, verified intent filter, registered redirect and approved Android link associations. It rejects the two lab package IDs on this domain.

## Acceptance still required

A pass covers consistency of the supplied local files only. Verify the deployed HTTPS response at `/.well-known/assetlinks.json`, Android domain association on the installed app and real sign-in on authorized phones. Exercise cancellation, replay rejection, process restart, revocation and recovery. No sign-in feature is enabled by this script.

[Android Digital Asset Links configuration](https://developer.android.com/training/app-links/configure-assetlinks)
