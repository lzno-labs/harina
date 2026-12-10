# App Store release

Status: proposed, 2026-12-10. Applies ADR-0003 (authentication), ADR-0005 (hosted decider) and ADR-0006 (accounts and spaces).

## Problem

Harina is on TestFlight for internal testers only. To reach family, friends and anyone else, it needs a public TestFlight link first and then the App Store, and App Review checks a few things the app does not do yet.

## What changes

- **Privacy manifest** (`ios/Harina/PrivacyInfo.xcprivacy`). No tracking. Declared: other financial info, name and user ID, all linked to the person and used only for the app to work. Required-reason API: `UserDefaults`, reason `CA92.1` (the app's own settings). The iOS CI checks the manifest is in the built app.
- **Deleting the account from the app** (Guideline 5.1.1(v)). Ajustes, Cuenta gets «Borrar mi cuenta», a link straight to the web page where the person signs in with their passkey and deletes the account. The server keeps requiring a browser session for `POST /api/account/delete`, so a device token alone cannot delete an account.
- **Demo mode for screenshots.** With the launch argument `-HarinaDemo YES` the app opens an in-memory store with made-up data, and `-HarinaTab N` picks the tab. It never opens the person's store and never syncs. `.github/workflows/screenshots.yml` builds the app, runs it on the largest iPhone simulator in Spanish (Costa Rica) and keeps the PNGs as an artifact.
- **Listing texts** in `ios/AppStore/es-MX/` (one file per field, the layout common release tools read): name, subtitle, description, keywords, promotional text, URLs. Support URL `https://lzno.app` (it shows the support address), privacy policy `https://lzno.app/harina/privacidad`.

## App Privacy answers (App Store Connect)

| Data type | Collected | Linked to the person | Tracking | Purpose |
| --- | --- | --- | --- | --- |
| Financial info: other financial info (movements, plan, accounts) | Yes, when the person syncs | Yes | No | App functionality |
| Contact info: name (the name shown in shared spaces) | Yes, if the person sets it | Yes | No | App functionality |
| Identifiers: user ID | Yes, with an account | Yes | No | App functionality |
| Everything else (email, location, contacts, usage data, diagnostics, ads) | No | | | |

Without an account nothing leaves the phone. With the optional hosted decider (ADR-0005), the merchant, the amount and the category names go to the model only with the person's permission; that is still financial info for app functionality.

## Review notes

The app works without an account, so the reviewer needs no login. The notes explain how to try the Apple Pay capture: Atajos, Automatización, «Transacción» (Wallet) and the «Registrar pago en Harina» action, which the onboarding sets up. The reviewer contact details are entered in App Store Connect, not here.

## Out of scope

Other languages and stores outside Costa Rica: the first release is Spanish, Costa Rica first. Paid features: none.
