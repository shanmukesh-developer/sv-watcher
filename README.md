# SV WATCHER

**Watch Together. Feel Together.**

### ⬇ [Download SV Watcher for Windows](https://github.com/shanmukesh-developer/sv-watcher/releases/latest) · [Website](https://shanmukesh-developer.github.io/sv-watcher/)

SV Watcher is a Windows desktop app for watch parties. Each friend plays **their own copy** of the movie from their own laptop. SV Watcher keeps everyone's playback in sync and adds live voice chat, text chat and reactions.

* **Online rooms** (new in 0.2.0): friends on different Wi-Fi or mobile data join with a 6-letter code. A small free relay server passes play/pause/seek, chat and the voice handshake. Movie files are never uploaded.
* **Same-Wi-Fi rooms**: everything stays on the local network, with no server at all.

## Download & install

1. Download `SV-Watcher-Setup-x.y.z.exe` from the [latest release](https://github.com/shanmukesh-developer/sv-watcher/releases/latest).
2. Run it. Windows SmartScreen may say "Windows protected your PC" because the app is not code-signed. Click **More info → Run anyway**.
3. The first time you create a room, Windows Firewall asks whether SV Watcher may use the network. Tick **Private and Public** and click **Allow**. If you skip this, friends cannot connect to your room.
4. Optional but recommended: install the [mpv player](https://mpv.io/installation/) (`winget install mpv`). This lets SV Watcher play MKV/AVI files, embedded subtitles and multiple audio tracks. Then pick **Settings → Video → Engine → MPV**.

## How to watch together

| Host | Friends |
| --- | --- |
| **Create room** → pick **Online** (friends anywhere) or **Same Wi-Fi**, give it a name and a password | **Join room** → type the 6-letter code (same-Wi-Fi rooms also appear under *Nearby rooms*) |
| Open the watch party → **Choose movie file** | Choose **their own copy** of the same movie |
| Wait until everyone shows **Matched** | |
| Press **Play** | Playback starts on every laptop at the same moment |

* **Space** play/pause · **← →** seek 10 s (Shift = 30 s) · **↑ ↓** volume · **F** fullscreen · **M** mute · **C** cinema mode · **Esc** exit
* Only the host controls playback unless the host turns on *Guests can control playback*. Guests can click a time in chat, such as `1:25:30`, to ask the host to jump there.
* **Join voice** turns on your microphone. Use headphones for the best experience. Push-to-talk is in **Settings → Audio**.

### Movie check

When you choose a file, SV Watcher computes a *sampled fingerprint* (SHA-256 of the file size plus 24 slices of 64 KiB spread across the file). It reads only about 1.5 MB even for a 50 GB file, and it ignores the file name.

* **MATCHED**: the same file version as the host's.
* **POTENTIAL MISMATCH**: a different file with about the same length (a different encode of the same cut). Sync works, but scenes may be off by a frame or two.
* **INCOMPATIBLE**: the length differs by more than 2 s (a different cut). Sync is paused for you until you choose another file or click *Sync anyway*.

## Online rooms: how they work

* The relay lives in [`server/relay.ts`](server/relay.ts) and runs on Render's free plan (`render.yaml`). It hosts each room with the same room logic the app uses on the LAN, so sync, chat and voice behave the same.
* The free server sleeps after 15 minutes without rooms. The first room after that takes up to a minute to create while it wakes up.
* Voice connects laptop to laptop using public STUN servers. On very strict networks voice may not connect: add a TURN server in **Settings → Network → Online rooms**. Sync and chat still work.
* Run your own relay: `cd server && npm install && npm run build && npm start`, then set the address in **Settings → Network**.

## If it does not connect

Open **Diagnostics**. It checks your network, the room port, whether your own room answers on your LAN address, and whether another laptop can be reached.

* **Timeout although both laptops are on the same Wi-Fi**: the network probably uses *client isolation* (AP isolation). Many campus networks block device-to-device traffic. SV Watcher does not try to bypass this. Use another network you are allowed to use, such as a phone hotspot.
* **"No room on that port"**: the room was closed, or it uses a different port. Ask the host for the current invite.
* **Discovery finds nothing, but joining by IP works**: the network blocks multicast (mDNS). Use the code or the IP:port shown on the host's screen.

## Architecture

```
electron/               Electron main process (Node)
  main.ts               window, strict CSP, permission handler, validated IPC, svmedia:// protocol
  preload.ts            the only bridge to the UI: a fixed list of named functions (contextIsolation, sandbox)
  services/
    roomServer.ts       LAN room server (HTTP + WebSocket on 0.0.0.0:47820+), authoritative playback timeline
    discovery.ts        mDNS/Bonjour advertise + browse (_svwatcher._tcp)
    fingerprint.ts      sampled SHA-256 file fingerprint
    netDiag.ts          interfaces, port check, reachability probe, client-isolation explanation
    mpv.ts              mpv.exe controller over JSON IPC (named pipe), embedded with --wid
    db.ts               SQLite (sql.js / WASM): users, settings, recent_rooms, recent_media, recent_participants
shared/                 code used by both sides (pure, unit-tested)
  protocol.ts           message types, validation, compatibility rules, room codes
  sync.ts               clock estimator, expected position, drift-correction policy, chat timestamps
  subtitles.ts          SRT / VTT / ASS parsing for the built-in engine
src/                    React + TypeScript + Tailwind + Motion UI
  modules/room/RoomClient.ts        join handshake, clock pings, auto-reconnect with resume token
  modules/sync/SyncController.ts    scheduled start, drift measurement and correction
  modules/player/engine.ts          Html5Engine (Chromium decoders) and MpvEngine behind one interface
  modules/voice/VoiceMesh.ts        WebRTC mesh voice (perfect negotiation, Opus, AEC/NS/AGC)
tests/                  Vitest: sync math + closed-loop simulation, room server integration, fingerprint, parsers
scripts/e2e-two-instances.mjs       end-to-end acceptance test driving two real app instances via CDP
```

### Playback synchronization

* The **host's room server holds the timeline**: at server time `T` the movie was at position `P`, playing at rate `R`, with a version number and a sequence number. PLAY, PAUSE, SEEK, RESUME and SPEED_CHANGE each create a new version. The server re-broadcasts the timeline every 2 s (PERIODIC_STATE). Clients report their position and drift every second (CLIENT_REPORT).
* **Clock sync**: NTP-style pings (a burst of 10, then one every 2 s). For each ping we compute `offset = ((s1−c0)+(s2−c3))/2` and `rtt = (c3−c0)−(s2−s1)`. The estimate is the median offset of the 5 lowest-RTT samples in a 30-sample window. Jitter is reported too. System clocks on different laptops are never assumed to match.
* **Scheduled start**: PLAY is stamped about 300 ms to 1 s in the future (150 ms + 2 × the worst client RTT). Every client pre-seeks to the target frame while paused, then starts at its own clock-corrected local time.
* **Drift control** runs every 200 ms on the median of 3 measurements:
  * under 40 ms: no change
  * 40 to 120 ms: speed change of ±3 %
  * 120 to 300 ms: speed change of ±8 %
  * over 300 ms: a seek, at most once every 2.5 s
  * Hysteresis keeps a correction going until the drift is under 20 ms.
  * The thresholds can be changed in **Settings → Network → Sync tuning**.
  * Pitch is preserved while the speed is adjusted.
* **Reconnection**: a dropped client reconnects automatically with exponential backoff. It resumes its identity with a resume token (valid for 90 s) and re-syncs from the current timeline without restarting the app.

Perfect frame-level sync across different laptops is not possible: displays, decoders, audio-device latency and file versions all differ. The goal is perceptually tight sync.

### Media quality

* There is no transcoding and no downscaling. Files are read from disk through a token-gated `svmedia://` protocol with byte-range support.
* **Built-in engine**: Chromium's decoders with GPU acceleration. It plays H.264, VP9 and AV1, plus HEVC where the GPU supports it, in MP4/WebM/MOV/M4V, along with MP3/AAC/FLAC/WAV/Opus/OGG. Subtitles: external SRT/VTT/ASS (ASS loses its styling). Embedded audio tracks can be selected where Chromium exposes them.
* **MPV engine**: mpv.exe (ffmpeg) rendered inside the window. It covers practically every container and codec, full ASS/SSA/PGS and embedded subtitles, audio-track switching, audio delay, aspect override and `hwdec=auto-safe` with a software fallback.
* Diagnostics lists which codecs this laptop's built-in engine can decode at 1080p.

### Voice

* WebRTC peer-to-peer mesh with no STUN/TURN servers (LAN host candidates only), using the Opus codec at up to 64 kbps.
* Chromium echo cancellation, noise suppression and AGC are switchable in Settings.
* Microphone and speaker selection, per-person volume, push-to-talk, a speaking indicator (voice activity detection), and a visible *mic active* indicator.
* The microphone is opened only after you click **Join voice**, and released when you leave voice.
* Movie audio never goes into the voice pipeline: the mic track comes straight from the input device.
* Signaling runs over the room WebSocket. The mesh suits 2–8 people. The signaling layer is generic, so a LAN-hosted SFU can be added later for larger rooms.

### Security & privacy

* `contextIsolation`, `sandbox`, no `nodeIntegration`, a strict CSP header, permissions limited to media, speaker selection and fullscreen, and blocked navigation and pop-ups.
* Every IPC handler checks the sender and validates its arguments. The UI cannot request arbitrary file paths: files come only from the native file dialog or the library (looked up by ID in the main process).
* Room protocol: every frame is validated, chat is sanitized (control characters and bidi overrides are stripped) and rendered as text, reactions come from an allow-list, and frames are capped at 256 KiB.
* Per-client token-bucket rate limits: 60 messages/s, 1 chat message/s with a burst of 5, and 4 playback controls/s.
* Passwords are compared with a constant-time hash comparison. The host is authenticated with a random host key. Reconnects use random resume tokens.
* Local media paths are never sent to other people (only the file name, size, duration and fingerprint). Voice and chat are never recorded or stored on disk.

## Build from source

Requirements: Windows 10/11, Node.js 22 or newer.

```powershell
npm install
npm run dev          # development (Vite + Electron); add `-- --profile=b` to start a second instance
npm test             # unit + integration tests (Vitest)
npm run typecheck
npm run dist         # builds release/SV-Watcher-Setup-<version>.exe
```

End-to-end acceptance test with two real instances (it uses a synthetic microphone):

```powershell
npm run build
node scripts/e2e-two-instances.mjs "C:\path\to\some-video.mp4"
```

To bundle mpv into the installer, put `mpv.exe` (from an mpv Windows build) into `resources/mpv/` before running `npm run dist`.

Releases are built by GitHub Actions (`.github/workflows/release.yml`) whenever a `v*` tag is pushed. The workflow runs the tests, builds the installer and attaches it to a GitHub Release. The download page in `site/` is published with GitHub Pages (`.github/workflows/pages.yml`).

## Status

See [TODO.md](TODO.md) for what is verified, what is not yet tested on real hardware, and known limitations.
