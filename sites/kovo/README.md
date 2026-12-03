# KOVO — private messages, voice and video calls

Standalone app (split out of South Street Connect) at **https://kovo.1zayd1.tech**.
One Node 22 process, no npm packages, SQLite. Installs on phones and PCs from the browser (PWA: Android, iPhone, Windows, macOS, Linux).

## What the server knows — and what it never sees

| On the server | Never on the server |
|---|---|
| Google e-mail, name, photo, terms acceptance (date + IP) | message text, photos, voice notes |
| sign-in times, IPs, country, device type | call audio / video |
| each device's **public** keys | any private key |
| who added / blocked whom, reports | chat history (it lives on the devices) |
| sealed envelopes until the device collects them (≤ 30 days) | |

How a message travels (`public/kcrypto.js`):

1. Each device makes two P-256 key pairs (ECDH to receive, ECDSA to sign). Private keys are created
   **non-extractable** in the browser's crypto engine: even KOVO's own code cannot read their bytes.
2. For every receiving device: new ephemeral ECDH key → shared secret → HKDF-SHA256 → AES-256-GCM.
   The payload is compressed (deflate) before encryption, then the envelope is signed by the sending device.
3. The relay stores the envelope under the receiving device id and deletes it on acknowledgement.
4. Calls: WebRTC media is DTLS-SRTP device-to-device (or via the coturn relay, which only sees ciphertext).
   The call set-up (with the DTLS fingerprints) travels inside the signed sealed envelopes, so the server
   cannot put itself in the middle. People can compare a **safety code** (chat menu) to rule out key substitution.

Someone who copies the whole server (database, backups, disk) gets account data and unreadable envelopes.

## Speed and data size (the honest version)

No algorithm can turn arbitrary 1 GB into 10 KB — that would break the mathematical limit of compression
(Shannon). KOVO gets its size savings where they are real:

- text: deflate before encryption (long messages shrink 2–5×);
- photos: re-encoded on the device to ≤ 1600 px WebP (a 4 MB phone photo → ~150–300 KB);
- voice notes: Opus 24 kb/s ≈ 180 KB per minute;
- calls: Opus voice with packet-loss repair at 32 kb/s (16 kb/s in **Data saver**); video prefers VP9;
  every 2 s the sender adapts bitrate, resolution and frame rate to the measured loss and delay.

## Super Admin

`/admin` opens only when **all** of these hold, checked on every request:

1. signed in with an e-mail listed in `SUPER_ADMIN_EMAILS` (server `.env`; nothing in the app can add one);
2. the request comes from a country in `ADMIN_COUNTRIES` (IP → country from DB-IP Lite, refreshed monthly;
   if the list is missing the dashboard stays closed);
3. the security key (FIDO2 key, Windows Hello or phone passkey) was used within the last 30 minutes.

The first key can only be added with a one-time link made on the server:
`sudo -u kovo node --env-file=/home/kovo/.env /home/kovo/app/scripts/admin-enroll.js`.

Dashboard: accounts, disable/enable, reports (with evidence the reporter chose to attach), **legal export**
(everything held about one account, recorded with authority + reference), append-only security log.
Trap paths (`/.env`, `/wp-login.php`, …) log the caller and block that IP for 24 h.

## Run locally

```bash
cd sites/kovo
DEV_LOGIN=1 SUPER_ADMIN_EMAILS=owner@kovo.test npm run dev     # http://localhost:3400  (test sign-in: /auth/dev?email=…)
npm test
```

## Deploy / update / move

```bash
SUPER_ADMIN_EMAILS=<owner gmail> bash sites/kovo/deploy/deploy.sh        # install or update on the VPS
OLD=root@45.9.190.236 NEW=root@<new ip> bash sites/kovo/deploy/move.sh    # move to another server
```

Everything KOVO keeps: `/var/lib/kovo` (database, encrypted files, IP list, 14 daily backups) and `/home/kovo/.env`.
A Docker image (`Dockerfile`, `docker-compose.yml`) is there for hosts without systemd.

One-time set-up after the first install:

1. DNS (Hostinger): `kovo` A → server IP, then run `deploy.sh` again for HTTPS.
2. Google Cloud console → OAuth client (Web) → redirect URI `https://kovo.1zayd1.tech/auth/google/callback`;
   put `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `/home/kovo/.env`, `systemctl restart kovo`.
   The downloaded client file is kept (never in git) at `/var/lib/kovo/secrets/google-oauth-client.json` on the
   server (moves with `move.sh`) and in `sites/kovo/secrets/` on the PC. Cloud project: `kovo-516520` (kovo.alg@gmail.com).
3. Sign in with e-mail (optional, recommended): in `/home/kovo/.env` set `SMTP_HOST`, `SMTP_PORT` (465 TLS or 587 STARTTLS),
   `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (e.g. `KOVO <you@gmail.com>`), `systemctl restart kovo`.
   Gmail: turn on 2-step verification, then make an **app password** at https://myaccount.google.com/apppasswords.
   People then type their e-mail on the welcome page and get a one-time link (15 min); opening it creates the account.
4. `admin-enroll.js` → open the link → add the security key.

## Android app (android/)

The KOVO app for Android is the KOVO web app in a WebView plus what a page cannot do by itself:
a full-screen ringing screen with KOVO's own ringtone (also over the lock screen), message alerts while
KOVO is closed, a foreground service that keeps a call going with the screen off, and Google sign-in
(opened in the phone's browser, which hands a one-time link back to the app via
`intent://auth?t=…;package=tech.zayd1.kovo`). Package `tech.zayd1.kovo`, minSdk 26.

Build (on the VPS, the only place with the signing key `/home/builder/keys/kovo.p12` + `kovo-pass`):

    bash sites/kovo/android/scripts/build-release.sh <code> <name> [--publish]

`--publish` puts it at https://kovo.1zayd1.tech/download/kovo.apk (file `/var/lib/kovo/downloads/KOVO.apk`);
Android browsers then see "Get the KOVO app for Android". Signing certificate SHA-256 starts `3d99ad34`;
it is also `ANDROID_CERT_SHA256` in `/home/kovo/.env` (served at `/.well-known/assetlinks.json`, so e-mail
sign-in links open the app).

### Ringing while KOVO is closed (Firebase Cloud Messaging)

Push needs a Firebase project (free). The push carries only the caller's name and an id, never message text.
1. https://console.firebase.google.com › Add project › pick the existing Google Cloud project **kovo-516520**.
2. Project settings › General › Add app › Android, package `tech.zayd1.kovo`. Copy from the shown config:
   App ID (`1:…:android:…`), API key, Project ID, Sender ID (project number). Put them on the VPS in
   `/home/builder/kovo-android/firebase.properties` as `appId=…`, `apiKey=…`, `projectId=…`, `senderId=…`,
   then build again.
3. Project settings › Service accounts › Generate new private key. Save the JSON on the VPS as
   `/var/lib/kovo/secrets/firebase-service-account.json` (owner kovo, mode 600). The server picks it up within
   a minute (or set `FIREBASE_SERVICE_ACCOUNT=` to another path). Never put it in git.

Phones from some makers (Infinix/Tecno/Xiaomi…) stop apps in the background: set KOVO's battery use to
"No restrictions" so calls always ring.

## Next steps (not in 1.0)

- **Rust core**: move the crypto to a Rust library (OpenMLS / libsignal-style double ratchet for per-message
  forward secrecy and group chats) compiled to WebAssembly for the web app and to native libraries for
  Android (JNI) and iOS/Windows.
- **Ringing when the app is closed**: native wrappers (reuse the Connect Android/Windows shells) + push
  (FCM / Web Push) carrying only a sealed "wake up" envelope.
- Group chats and group calls (SFU that forwards encrypted frames without decrypting them).
- Very-low-bitrate neural voice codec for 2G-grade lines (≈ 3–6 kb/s).
- Local database encryption with a key held in the OS keystore (native apps).
