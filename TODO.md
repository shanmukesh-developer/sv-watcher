# SV Watcher: status & TODO

## Verified (v0.1.0)

Automated, on one Windows 11 PC:

* 31 unit/integration tests (`npm test`):
  * sync math, including a closed-loop drift simulation
  * the real room server over WebSockets: join, passwords, room full, version mismatch, host-only control, scheduled PLAY/PAUSE/SEEK/SPEED, chat sanitizing and rate limits, signaling relay, compatibility, resume after a drop, kick, end of room, probe
  * fingerprinting, subtitle parsers and protocol validation
* 18/18 end-to-end checks with **two real app instances** (separate processes and profiles), both on the dev build and on the packaged `win-unpacked` build. Covered:
  * mDNS discovery by code, and joining over the LAN IP
  * fingerprint MATCHED
  * scheduled PLAY with a measured drift of 0–13 ms between players
  * chat
  * PAUSE on the same frame (under 10 ms apart)
  * SEEK to the exact position
  * a guest's seek request reaching the host
  * WebRTC voice connected both ways with audio levels received
  * mute stopping audio
  * ending the room notifying the guest

## Not yet verified (needs real hardware)

- [ ] Two or more **physical laptops** on real college Wi-Fi (so far both instances ran on one PC, which shares one clock and one network stack)
- [ ] 4 and 8 participants, mixed CPUs and GPUs, different screen refresh rates
- [ ] Real microphones and headsets: echo with laptop speakers, Bluetooth latency
- [ ] **MPV engine**: the code is written (JSON IPC, `--wid` embedding, track/sub/delay control) but has not been run, because mpv is not installed on the build PC
- [ ] HEVC/AV1 hardware decoding on specific GPUs; 4K files
- [ ] Client-isolation detection on a network that really isolates clients (only the logic is unit-tested)
- [ ] Wi-Fi drop and reconnect on a laptop (resume is integration-tested in Node)

## Known limitations

* The built-in engine cannot play some MKV/AVI files or codecs. It cannot show embedded subtitles, and its ASS subtitles lose their styling. Use the MPV engine for those.
* Audio delay is MPV-only. Speaker selection applies to voice chat; movie audio uses the Windows default output.
* With the MPV engine the video is a native child window, so floating reactions are drawn over the built-in engine only.
* The voice mesh is intended for up to about 8 people. Beyond that, a LAN SFU would be needed (not built).
* The installer is not code-signed, so Windows SmartScreen shows a warning. There is no auto-updater.
* Playback rate correction relies on the decoder honouring small rate changes. The sync status pill shows when correction is active.

## Next

- [ ] Bundle mpv in the release workflow and test the MPV engine end to end
- [ ] Optional LAN SFU for rooms larger than 8
- [ ] Code signing
