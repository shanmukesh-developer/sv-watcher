// Real WebRTC voice chat: peer-to-peer mesh over the LAN (no STUN/TURN, no cloud), Opus audio,
// echo cancellation / noise suppression / AGC from Chromium's audio processing.
// Signaling goes through the room WebSocket. Movie audio never touches this pipeline:
// the mic track is captured straight from the input device and the movie plays in a separate element/process.
import type { Participant, SignalData } from '../../../shared/protocol';
import type { RoomClient } from '../room/RoomClient';

export interface VoiceSettings {
  micId?: string;
  speakerId?: string;
  echoCancellation: boolean;
  noiseSuppression: boolean;
  autoGainControl: boolean;
  sensitivity: number; // 0..1 speaking threshold
}

export type PeerState = RTCPeerConnectionState | 'new';

interface Peer {
  id: string;
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  audio: HTMLAudioElement;
  analyser: AnalyserNode | null;
  volume: number;
}

export class VoiceMesh {
  private local: MediaStream | null = null;
  private peers = new Map<string, Peer>();
  private ctx: AudioContext | null = null;
  private localAnalyser: AnalyserNode | null = null;
  private levelTimer: number | null = null;
  private muted = true;
  private pttHeld = false;
  enabled = false;
  pushToTalk = false;
  onLevels?: (levels: Record<string, number>) => void;
  onPeerState?: (states: Record<string, PeerState>) => void;
  onError?: (code: 'MIC_DENIED' | 'MIC_UNAVAILABLE' | 'VOICE_FAILED', message: string) => void;

  /** LAN rooms use host candidates only; online rooms pass STUN (and optional TURN) servers. */
  constructor(private client: RoomClient, private myId: string, private settings: VoiceSettings, private iceServers: RTCIceServer[] = []) {}

  get micActive() {
    return this.enabled && !!this.local && this.local.getAudioTracks().some((t) => t.enabled && t.readyState === 'live');
  }
  get isMuted() {
    return this.muted;
  }

  async enable(): Promise<boolean> {
    if (this.enabled) return true;
    try {
      this.local = await navigator.mediaDevices.getUserMedia({ audio: this.constraints(), video: false });
    } catch (e) {
      const name = (e as DOMException).name;
      if (name === 'NotAllowedError' || name === 'SecurityError') this.onError?.('MIC_DENIED', 'Microphone access was blocked. Allow microphone access for SV Watcher in Windows Settings → Privacy → Microphone.');
      else this.onError?.('MIC_UNAVAILABLE', 'No working microphone was found. Plug one in or pick another in Audio settings.');
      return false;
    }
    this.enabled = true;
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    void this.ctx.resume().catch(() => {});
    this.localAnalyser = this.makeAnalyser(this.local);
    this.local.getAudioTracks()[0]?.addEventListener('ended', () => this.onError?.('MIC_UNAVAILABLE', 'Your microphone was disconnected.'));
    this.muted = false;
    this.applyTransmit();
    this.levelTimer = window.setInterval(() => this.pollLevels(), 100);
    this.announce();
    return true;
  }

  disable() {
    this.enabled = false;
    for (const id of [...this.peers.keys()]) this.closePeer(id);
    this.local?.getTracks().forEach((t) => t.stop()); // releases the mic: indicator in Windows goes off
    this.local = null;
    if (this.levelTimer) clearInterval(this.levelTimer);
    this.levelTimer = null;
    void this.ctx?.close();
    this.ctx = null;
    this.localAnalyser = null;
    this.muted = true;
    this.announce();
    this.onLevels?.({});
  }

  setMuted(m: boolean) {
    this.muted = m;
    this.applyTransmit();
    this.announce();
  }
  setPushToTalk(on: boolean) {
    this.pushToTalk = on;
    this.applyTransmit();
  }
  setPttHeld(held: boolean) {
    this.pttHeld = held;
    this.applyTransmit();
  }
  private applyTransmit() {
    const on = !this.muted && (!this.pushToTalk || this.pttHeld);
    this.local?.getAudioTracks().forEach((t) => (t.enabled = on));
  }
  private announce() {
    this.client.send({ t: 'voice', enabled: this.enabled, muted: this.muted || (this.pushToTalk && !this.pttHeld) });
  }

  private constraints(): MediaTrackConstraints {
    return {
      deviceId: this.settings.micId ? { exact: this.settings.micId } : undefined,
      echoCancellation: this.settings.echoCancellation,
      noiseSuppression: this.settings.noiseSuppression,
      autoGainControl: this.settings.autoGainControl,
      channelCount: 1,
      sampleRate: 48_000,
    };
  }

  async updateSettings(s: Partial<VoiceSettings>) {
    const micChanged = s.micId !== undefined && s.micId !== this.settings.micId;
    const procChanged = (['echoCancellation', 'noiseSuppression', 'autoGainControl'] as const).some((k) => s[k] !== undefined && s[k] !== this.settings[k]);
    Object.assign(this.settings, s);
    if (s.speakerId !== undefined) for (const p of this.peers.values()) await this.setSink(p.audio);
    if (this.enabled && (micChanged || procChanged)) {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: this.constraints() });
      const track = fresh.getAudioTracks()[0];
      for (const p of this.peers.values()) {
        const sender = p.pc.getSenders().find((x) => x.track?.kind === 'audio');
        await sender?.replaceTrack(track);
      }
      this.local?.getTracks().forEach((t) => t.stop());
      this.local = fresh;
      this.localAnalyser = this.makeAnalyser(fresh);
      this.applyTransmit();
    }
  }

  /** Reconcile the mesh with the room's participant list. */
  sync(participants: Participant[]) {
    const want = new Set(this.enabled ? participants.filter((p) => p.id !== this.myId && p.connected && p.voice.enabled).map((p) => p.id) : []);
    for (const id of [...this.peers.keys()]) if (!want.has(id)) this.closePeer(id);
    for (const id of want) if (!this.peers.has(id)) this.createPeer(id);
  }

  private createPeer(id: string): Peer {
    const pc = new RTCPeerConnection({ iceServers: this.iceServers, bundlePolicy: 'max-bundle' });
    const audio = new Audio();
    audio.autoplay = true;
    const peer: Peer = { id, pc, polite: this.myId > id, makingOffer: false, ignoreOffer: false, audio, analyser: null, volume: 1 };
    this.peers.set(id, peer);
    void this.setSink(audio);
    this.local?.getAudioTracks().forEach((t) => {
      const sender = pc.addTrack(t, this.local!);
      const params = sender.getParameters();
      params.encodings = [{ ...(params.encodings?.[0] ?? {}), maxBitrate: 64_000 }];
      void sender.setParameters(params).catch(() => {});
    });
    pc.ontrack = (ev) => {
      const stream = ev.streams[0] ?? new MediaStream([ev.track]);
      audio.srcObject = stream;
      audio.volume = peer.volume;
      void audio.play().catch(() => {});
      peer.analyser = this.makeAnalyser(stream);
    };
    pc.onicecandidate = (ev) => this.signal(id, { kind: 'candidate', candidate: ev.candidate ? { candidate: ev.candidate.candidate, sdpMid: ev.candidate.sdpMid, sdpMLineIndex: ev.candidate.sdpMLineIndex } : null });
    pc.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        this.signal(id, { kind: 'description', description: { type: pc.localDescription!.type as 'offer' | 'answer', sdp: pc.localDescription!.sdp } });
      } catch {
        /* retried by next negotiation */
      } finally {
        peer.makingOffer = false;
      }
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') pc.restartIce();
      this.emitStates();
    };
    this.emitStates();
    return peer;
  }

  /** Perfect-negotiation signaling handler. */
  async handleSignal(from: string, data: SignalData) {
    if (!this.enabled) return;
    const peer = this.peers.get(from) ?? this.createPeer(from);
    const pc = peer.pc;
    try {
      if (data.kind === 'description') {
        const d = data.description;
        const collision = d.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable');
        peer.ignoreOffer = !peer.polite && collision;
        if (peer.ignoreOffer) return;
        await pc.setRemoteDescription(d);
        if (d.type === 'offer') {
          await pc.setLocalDescription();
          this.signal(from, { kind: 'description', description: { type: pc.localDescription!.type as 'offer' | 'answer', sdp: pc.localDescription!.sdp } });
        }
      } else {
        try {
          await pc.addIceCandidate(data.candidate ?? undefined);
        } catch (e) {
          if (!peer.ignoreOffer) throw e;
        }
      }
    } catch {
      this.onError?.('VOICE_FAILED', 'A voice connection failed. It will retry automatically.');
    }
  }

  private signal(to: string, data: SignalData) {
    this.client.send({ t: 'signal', to, data });
  }

  private closePeer(id: string) {
    const p = this.peers.get(id);
    if (!p) return;
    p.pc.close();
    p.audio.srcObject = null;
    this.peers.delete(id);
    this.emitStates();
  }

  setPeerVolume(id: string, v: number) {
    const p = this.peers.get(id);
    if (!p) return;
    p.volume = Math.min(1, Math.max(0, v));
    p.audio.volume = p.volume;
  }
  setAllVolume(v: number) {
    for (const p of this.peers.values()) p.audio.volume = p.volume * Math.min(1, Math.max(0, v));
  }

  private async setSink(a: HTMLAudioElement) {
    const el = a as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (this.settings.speakerId && el.setSinkId) await el.setSinkId(this.settings.speakerId).catch(() => {});
  }

  private makeAnalyser(stream: MediaStream): AnalyserNode | null {
    if (!this.ctx) return null;
    try {
      const src = this.ctx.createMediaStreamSource(stream);
      const an = this.ctx.createAnalyser();
      an.fftSize = 512;
      an.smoothingTimeConstant = 0.4;
      src.connect(an); // analysis only; not routed to speakers
      return an;
    } catch {
      return null;
    }
  }

  private level(an: AnalyserNode | null): number {
    if (!an) return 0;
    const buf = new Float32Array(an.fftSize);
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const x of buf) sum += x * x;
    return Math.min(1, Math.sqrt(sum / buf.length) * 6);
  }

  private pollLevels() {
    const levels: Record<string, number> = {};
    const localOn = this.local?.getAudioTracks().some((t) => t.enabled);
    levels[this.myId] = localOn ? this.level(this.localAnalyser) : 0;
    for (const p of this.peers.values()) levels[p.id] = this.level(p.analyser);
    this.onLevels?.(levels);
  }

  get threshold() {
    return 0.05 + (1 - this.settings.sensitivity) * 0.25;
  }

  private emitStates() {
    const s: Record<string, PeerState> = {};
    for (const p of this.peers.values()) s[p.id] = p.pc.connectionState;
    this.onPeerState?.(s);
  }

  destroy() {
    this.disable();
  }
}
