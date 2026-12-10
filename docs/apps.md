# Racky apps (Windows, Linux, Android)

The apps are the Racky web app inside a small [Tauri 2](https://tauri.app) shell (`app/`).
They talk to your Racky server with an API token and keep a copy of your notes on the device,
so you can read, search and write while offline.

## Using them

1. Start the app and enter your server's address, e.g. `https://notes.sgiu.net`.
2. Sign in with the Racky password (the app gets its own API token, listed in Settings as
   `App: Racky app on Windows`; revoke it there to sign the device out remotely).
   If the server only uses Tinyauth, create an API token in Settings in the browser and paste it.
3. Notes sync in the background every minute, when the network comes back and when the app
   comes to the front. The sidebar shows **Synced**, **Offline** or how many changes are waiting.

Offline you can read and search every note, write memos and notes, edit, pin, move and trash.
Pictures in your notes are kept on the device too (newest notes first, up to about 300 MB), and any
file you've opened once stays available offline. Uploading new files needs the server. When two devices edit the same note, the last edit to reach
the server wins and the other version is kept in the note's history (the app says so).

Desktop extras: closing the window keeps Racky in the tray (quit from the tray menu),
**Ctrl+Alt+N** opens a quick note from anywhere, a second launch focuses the open window,
and the window remembers its size and position.

## Server side

- `POST /api/login/app {username, password, device}` returns `{user, token}` (password sign-in only).
- CORS is allowed for the app origins only (`tauri://localhost`, `http(s)://tauri.localhost`),
  never with cookies.
- Reverse proxy: requests from the apps carry `Authorization: Bearer rk_...`, including
  `OPTIONS` preflights without it. Tinyauth must let `/api/*` through (see deploy-unraid.md).

## Building

Needs Node 22 and Rust (rustup). Windows also needs the Visual Studio C++ build tools
and WebView2 (built into Windows 11). Linux needs `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev`.

```bash
npm install            # repo root: server + web
cd app && npm install  # Tauri CLI
npm run dev            # app window with hot reload (runs the web dev server)
npm run build          # installers in app/src-tauri/target/release/bundle/
```

Windows gives an `.msi` and a setup `.exe` (nsis); Linux gives an AppImage and a `.deb`.

### Releases

Push a version tag and the Forgejo runner builds the Linux AppImage and `.deb` and attaches them
to a release on git.sgiu.net (the `app-linux` job in `.forgejo/workflows/ci.yml`):

```bash
git tag v0.7.0 && git push origin v0.7.0
```

Windows installers come from `npm run build` on a Windows PC; upload the `.exe`/`.msi` from
`app/src-tauri/target/release/bundle/` to the same release.

### Android

Needs the Android SDK and NDK (Android Studio, or the command-line tools), a JDK 17+ and the Rust Android targets:

```bash
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
cd app
npm run android:init     # once: creates src-tauri/gen/android (commit it)
npm run android:dev      # run on a connected phone or emulator
npm run android:build    # APK in src-tauri/gen/android/app/build/outputs/apk/
```

Android only allows `https://` servers in release builds; use your public Racky address.

#### Signed release APK

Phones only install updates signed with the same key, so one keystore signs every release. Make it once
(it asks for a password; keep the file and password backed up, outside the repo):

```powershell
& "$env:USERPROFILE\.jdks\jdk-21.0.12.1+1\bin\keytool.exe" -genkeypair -v -keystore "$env:USERPROFILE\racky-release.jks" -alias racky -keyalg RSA -keysize 4096 -validity 10000
```

Then build a signed APK; the script asks for the password and keeps it only in that PowerShell window:

```powershell
powershell -ExecutionPolicy Bypass -File app\scripts\android-release.ps1
```

The script looks for the SDK in `ANDROID_HOME`, then `C:\Android\Sdk`, then `%LOCALAPPDATA%\Android\Sdk`. Install the
SDK from your own terminal or Android Studio: tools started from a packaged app (such as the Claude desktop app) write
`AppData\Local` into that app's private copy, which a normal terminal can't see.

The signed APK lands in `app/src-tauri/gen/android/app/build/outputs/apk/universal/release/`. Other machines or CI
can set `RACKY_KEYSTORE`, `RACKY_KEYSTORE_PASSWORD`, `RACKY_KEY_ALIAS` (default `racky`) and `RACKY_KEY_PASSWORD`
(default: same as the keystore's) instead; `app/src-tauri/gen/android/app/build.gradle.kts` reads them. Without a
password the release APK is built unsigned.

`src-tauri/gen/android` is committed. Racky's own Android code lives there too:
`MainActivity.kt` handles **Share to Racky** (text and links shared from other apps open in the
memo box) and `AndroidManifest.xml` registers the share target. If you ever re-run
`android:init`, keep those two changes.

## How offline works (for developers)

`web/src/offline.ts` keeps notebooks and notes in IndexedDB, filled from `GET /api/sync`
(see Handoff.md, "Sync protocol"). `web/src/api.ts` tries the server first and answers from the
offline copy when the server can't be reached. Offline writes are applied locally and queued;
the queue is replayed in order with client-made note ids and `baseVersion`, edits to the same
note are folded together, and notes with unsent edits are not overwritten by incoming sync.
Attachments are cached in the `files` store (they never change, so it's cache-first); after each
sync, pictures referenced by notes are fetched in the background within a size budget.
In a browser the offline copy is off unless the user turns it on in **Settings > This device**
(stored as `localStorage["racky.offline"] = "1"`) or Racky runs as an installed app (PWA).
