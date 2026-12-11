import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Play, Pause, Maximize, Minimize, Volume2, VolumeX, Subtitles, AudioLines, Film, FolderOpen, Mic, MicOff, PhoneOff, Phone, MessageSquare, Users,
  PanelRightClose, PanelRightOpen, LogOut, Gauge, RectangleHorizontal, Info, CheckCircle2, AlertTriangle, XCircle, Copy, Lock, Radio, Headphones, Clapperboard,
} from 'lucide-react';
import { useApp } from '../stores/app';
import { useSession, sessionRefs } from '../stores/session';
import { api, errMsg, type OpenedMedia } from '../lib/api';
import { Html5Engine, MpvEngine, engineErrorText, type PlayerEngine, type Track } from '../modules/player/engine';
import { ChatPanel } from '../components/watch/ChatPanel';
import { ParticipantsPanel } from '../components/watch/ParticipantsPanel';
import { Button, Card, ErrorPanel, IconButton, Pill, Kbd, Empty, cx } from '../components/ui';
import { formatTime } from '../../shared/sync';
import type { MediaInfo } from '../../shared/protocol';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export function WatchPartyPage({ visible, cinema, setCinema, fullscreen }: { visible: boolean; cinema: boolean; setCinema: (v: boolean) => void; fullscreen: boolean }) {
  const settings = useApp((s) => s.settings);
  const setSetting = useApp((s) => s.set);
  const go = useApp((s) => s.go);
  const toast = useApp((s) => s.toast);
  const s = useSession();
  const videoRef = useRef<HTMLVideoElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const engineRef = useRef<PlayerEngine | null>(null);
  const [engineKind, setEngineKind] = useState<'html5' | 'mpv' | null>(null);
  const [loading, setLoading] = useState(false);
  const [mediaError, setMediaError] = useState<{ title: string; detail: string; code: string } | null>(null);
  const [tick, setTick] = useState(0);
  const [panel, setPanel] = useState<'chat' | 'people'>('chat');
  const [sidebar, setSidebar] = useState(true);
  const [menu, setMenu] = useState<null | 'subs' | 'audio' | 'speed' | 'aspect'>(null);
  const [cue, setCue] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [subDelay, setSubDelay] = useState(0);
  const [syncOverride, setSyncOverride] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [recent, setRecent] = useState<Awaited<ReturnType<typeof api.db.recentMedia>>>([]);
  const hideTimer = useRef<number | null>(null);

  const me = s.participants.find((p) => p.id === s.you);
  const compat = me?.compat ?? 'no_media';
  const canControl = s.isHost || !!s.room?.guestControl;
  const immersive = cinema || fullscreen;

  // ------------------------------------------------------------------ engine lifecycle
  const loadMedia = useCallback(
    async (media: OpenedMedia) => {
      setMediaError(null);
      setLoading(true);
      engineRef.current?.destroy();
      engineRef.current = null;
      s.attachEngine(null);
      let kind: 'html5' | 'mpv' = settings.engine;
      if (kind === 'mpv' && !(await api.mpv.available())) {
        toast({ kind: 'info', title: 'MPV not found, using the built-in engine', detail: 'Install mpv or locate it in Settings → Video.' });
        kind = 'html5';
      }
      const engine: PlayerEngine = kind === 'mpv' ? new MpvEngine() : new Html5Engine(videoRef.current!);
      engineRef.current = engine;
      setEngineKind(kind);
      engine.on('tracks', () => setTick((t) => t + 1));
      engine.on('state', () => setTick((t) => t + 1));
      engine.on('cue', () => setCue(engine.currentCue()));
      engine.on('error', (code) => {
        const t = engineErrorText(String(code));
        setMediaError({ ...t, code: String(code) });
      });
      try {
        if (kind === 'mpv') reportRect();
        await engine.load(media);
        engine.setVolume(settings.movieVolume);
        engine.setAspect(settings.aspect);
        if (engine.supportsAudioDelay) engine.setAudioDelay(settings.audioDelay);
        const info = engine.info();
        const mi: MediaInfo = {
          fingerprint: media.fingerprint,
          fileName: media.fileName,
          fileSize: media.fileSize,
          durationMs: Math.round(info.durationMs),
          width: info.width,
          height: info.height,
          fps: info.fps,
          videoCodec: info.videoCodec,
          audioCodec: info.audioCodec,
          audioTracks: engine.audioTracks().length,
          subtitleTracks: engine.subtitleTracks().length,
        };
        void api.media.update(media.mediaId, { duration: mi.durationMs });
        s.attachEngine(engine);
        s.publishMediaInfo(mi);
      } catch (e) {
        const code = errMsg(e);
        setMediaError({ ...engineErrorText(code), code });
        engine.destroy();
        engineRef.current = null;
        setEngineKind(null);
      } finally {
        setLoading(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [settings.engine, settings.movieVolume, settings.aspect, settings.audioDelay],
  );

  useEffect(() => {
    if (s.media) void loadMedia(s.media);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.media]);

  useEffect(() => {
    if (!s.room) {
      engineRef.current?.destroy();
      engineRef.current = null;
      setEngineKind(null);
      s.attachEngine(null);
      if (s.media) s.setMedia(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.room]);

  useEffect(() => {
    if (visible) void api.db.recentMedia().then(setRecent);
  }, [visible, s.media]);

  // incompatible files: stop following the host unless the user explicitly accepts the risk
  useEffect(() => {
    const sync = sessionRefs.sync;
    if (!sync) return;
    sync.enabled = compat !== 'incompatible' || syncOverride;
    if (sync.enabled) sync.resync();
  }, [compat, syncOverride, s.sync === null]);

  // UI refresh for the time display
  useEffect(() => {
    if (!visible) return;
    const t = setInterval(() => setTick((x) => x + 1), 250);
    return () => clearInterval(t);
  }, [visible]);

  // persist resume position occasionally
  useEffect(() => {
    if (!s.media) return;
    const t = setInterval(() => {
      const p = engineRef.current?.positionMs();
      if (p) void api.media.update(s.media!.mediaId, { position: p });
    }, 10_000);
    return () => clearInterval(t);
  }, [s.media]);

  // ------------------------------------------------------------------ mpv window placement
  const reportRect = useCallback(() => {
    const el = stageRef.current;
    if (!el || engineRef.current?.kind !== 'mpv') return;
    const r = el.getBoundingClientRect();
    void api.mpv.rect({ x: r.left, y: r.top, width: r.width, height: r.height });
  }, []);
  useEffect(() => {
    if (engineKind !== 'mpv') return;
    const el = stageRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => reportRect());
    ro.observe(el);
    window.addEventListener('resize', reportRect);
    reportRect();
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', reportRect);
    };
  }, [engineKind, reportRect, sidebar, immersive]);
  useEffect(() => {
    if (engineKind === 'mpv') void api.mpv.visible(visible && !menu);
  }, [visible, engineKind, menu]);

  // ------------------------------------------------------------------ controls
  const engine = engineRef.current;
  const duration = s.mediaInfo?.durationMs || s.reference?.durationMs || 0;
  const shared = sessionRefs.sync?.sharedPositionMs() ?? null;
  const localPos = engine?.positionMs() ?? 0;
  const position = shared ?? localPos;
  const playing = s.playback?.playing ?? false;
  void tick;

  const togglePlay = () => {
    if (!s.room) return;
    if (playing) s.control('PAUSE', position);
    else s.control('PLAY', position >= duration - 500 && duration > 0 ? 0 : position);
  };
  const seekTo = (ms: number) => {
    const target = Math.max(0, Math.min(duration || Infinity, ms));
    if (canControl) s.control('SEEK', target);
    else s.requestSeek(target);
  };
  const setVolume = (v: number) => {
    setSetting('movieVolume', v);
    engine?.setVolume(v);
    if (v > 0 && muted) {
      setMuted(false);
      engine?.setMuted(false);
    }
  };
  const toggleMute = () => {
    setMuted(!muted);
    engine?.setMuted(!muted);
  };
  const toggleFullscreen = () => void api.win.toggleFullscreen();

  // keyboard shortcuts
  useEffect(() => {
    if (!visible) return;
    const down = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (settings.pushToTalk && e.code === settings.pttKey && !e.repeat) {
        s.setPtt(true);
        return;
      }
      switch (e.key) {
        case ' ':
          e.preventDefault();
          togglePlay();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          seekTo(position - (e.shiftKey ? 30_000 : 10_000));
          break;
        case 'ArrowRight':
          e.preventDefault();
          seekTo(position + (e.shiftKey ? 30_000 : 10_000));
          break;
        case 'ArrowUp':
          e.preventDefault();
          setVolume(Math.min(1, settings.movieVolume + 0.05));
          break;
        case 'ArrowDown':
          e.preventDefault();
          setVolume(Math.max(0, settings.movieVolume - 0.05));
          break;
        case 'f':
        case 'F':
          toggleFullscreen();
          break;
        case 'm':
        case 'M':
          toggleMute();
          break;
        case 'c':
        case 'C':
          setCinema(!cinema);
          break;
        case 'Escape':
          if (fullscreen) void api.win.setFullscreen(false);
          else if (cinema) setCinema(false);
          setMenu(null);
          break;
      }
    };
    const up = (e: KeyboardEvent) => {
      if (settings.pushToTalk && e.code === settings.pttKey) s.setPtt(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  });

  const nudgeControls = () => {
    setControlsVisible(true);
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = window.setTimeout(() => setControlsVisible(false), 2800);
  };

  const pickFile = async () => {
    try {
      const m = await api.media.open();
      if (m) s.setMedia(m);
    } catch (e) {
      setMediaError({ title: 'Could not open that file', detail: errMsg(e), code: 'OPEN' });
    }
  };
  const pickRecent = async (id: number) => {
    try {
      s.setMedia(await api.media.openRecent(id));
    } catch (e) {
      const t = engineErrorText(errMsg(e) === 'MEDIA_UNAVAILABLE' ? 'MEDIA_UNAVAILABLE' : 'OPEN');
      setMediaError({ ...t, code: 'MEDIA_UNAVAILABLE' });
    }
  };

  // ------------------------------------------------------------------ not in a room
  if (!s.room) {
    return (
      <div className="grid h-full place-items-center p-10">
        <div className="w-[520px]">
          {s.closeReason ? (
            <ErrorPanel title={/host/i.test(s.closeReason) ? 'Host disconnected' : 'You left the room'} detail={s.closeReason} onRetry={() => go('join')} retryLabel="Find a room">
              <Button size="sm" variant="ghost" onClick={() => go('home')}>
                Home
              </Button>
            </ErrorPanel>
          ) : (
            <Empty
              icon={<Clapperboard className="size-6" />}
              title="You are not in a room yet"
              detail="Create a room to host, or join a friend's room on the same Wi-Fi."
              action={
                <div className="flex gap-2">
                  <Button variant="primary" onClick={() => go('create')}>
                    Create room
                  </Button>
                  <Button onClick={() => go('join')}>Join room</Button>
                </div>
              }
            />
          )}
        </div>
      </div>
    );
  }

  const audioTracks: Track[] = engine?.audioTracks() ?? [];
  const subTracks: Track[] = engine?.subtitleTracks() ?? [];
  const syncPill = syncStatusPill(s.sync?.status, s.sync?.driftMs ?? null, compat, syncOverride);

  return (
    <div className="flex h-full flex-col">
      {!immersive && (
        <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line px-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 truncate text-[15px] font-semibold text-white">
              {s.room.name} {s.room.locked && <Lock className="size-3.5 text-mute" />}
            </div>
            <div className="text-[11.5px] text-mute">
              Host: {s.room.hostName} · Code <span className="font-mono text-soft">{s.room.code}</span> · {s.participants.filter((p) => p.connected).length}/{s.room.maxParticipants} watching
            </div>
          </div>
          <div className="ml-auto flex items-center gap-2">
            {s.status === 'reconnecting' && (
              <Pill tone="warn">
                <Radio className="size-3 animate-pulse" /> Reconnecting…
              </Pill>
            )}
            {syncPill}
            {s.isHost && (s.hostInfo || s.online) && (
              <Button
                size="sm"
                variant="ghost"
                icon={<Copy className="size-3.5" />}
                onClick={() => {
                  void navigator.clipboard.writeText(s.online ? `SV Watcher online room "${s.room!.name}" · Join room → code ${s.room!.code}` : `SV Watcher room "${s.room!.name}" · code ${s.room!.code} · ${s.hostInfo!.addresses[0]}:${s.hostInfo!.port}`);
                  toast({ kind: 'success', title: 'Invite copied' });
                }}
              >
                Invite
              </Button>
            )}
            <IconButton label={sidebar ? 'Hide sidebar' : 'Show sidebar'} onClick={() => setSidebar(!sidebar)}>
              {sidebar ? <PanelRightClose className="size-[18px]" /> : <PanelRightOpen className="size-[18px]" />}
            </IconButton>
            <IconButton label="Cinema mode (C)" onClick={() => setCinema(true)}>
              <RectangleHorizontal className="size-[18px]" />
            </IconButton>
            <Button size="sm" variant="danger" icon={<LogOut className="size-3.5" />} onClick={() => void s.leave()}>
              {s.isHost ? 'End room' : 'Leave'}
            </Button>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* ---------------- main player area ---------------- */}
        <div className="relative flex min-w-0 flex-1 flex-col bg-black" onMouseMove={nudgeControls}>
          <div ref={stageRef} className="relative min-h-0 flex-1 overflow-hidden">
            <video ref={videoRef} className={cx('absolute inset-0 size-full bg-black object-contain', engineKind !== 'html5' && 'hidden')} playsInline />
            {engineKind === 'html5' && cue && (
              <div className="pointer-events-none absolute inset-x-0 bottom-[9%] flex justify-center px-10">
                <div className="subtitle-cue rounded-md bg-black/35 px-3 py-1 text-center text-[clamp(16px,2.2vw,30px)] leading-snug font-medium whitespace-pre-line text-white">{cue}</div>
              </div>
            )}
            {s.media?.isAudio && engineKind === 'html5' && (
              <div className="absolute inset-0 grid place-items-center">
                <div className="flex flex-col items-center">
                  <AudioLines className="size-16 text-violet-soft" />
                  <div className="mt-3 text-[15px] text-white">{s.media.fileName}</div>
                </div>
              </div>
            )}

            {!s.media && (
              <div className="absolute inset-0 overflow-y-auto">
                <MediaPicker onPick={() => void pickFile()} recent={recent} onRecent={(id) => void pickRecent(id)} reference={s.reference} isHost={s.isHost} />
              </div>
            )}
            {loading && (
              <div className="absolute inset-0 grid place-items-center bg-black/60">
                <div className="flex items-center gap-3 text-[14px] text-soft">
                  <span className="size-4 animate-spin rounded-full border-2 border-violet-soft border-t-transparent" /> Opening movie, checking the file…
                </div>
              </div>
            )}
            {mediaError && (
              <div className="absolute inset-0 grid place-items-center bg-black/80 p-10">
                <div className="w-[520px]">
                  <ErrorPanel title={mediaError.title} detail={mediaError.detail} onRetry={() => void pickFile()} retryLabel="Choose another file">
                    {mediaError.code.includes('CODEC') && settings.engine === 'html5' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setSetting('engine', 'mpv');
                          setMediaError(null);
                          setTimeout(() => s.media && void loadMedia(s.media), 50);
                        }}
                      >
                        Try MPV engine
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setMediaError(null)}>
                      Dismiss
                    </Button>
                  </ErrorPanel>
                </div>
              </div>
            )}

            {/* reactions float above the video (built-in engine draws in-page; with MPV they show in the strip below) */}
            <div className="pointer-events-none absolute inset-x-0 bottom-16 h-0">
              {s.reactions.map((r) => (
                <div key={r.id} className="float-up absolute bottom-0 flex flex-col items-center" style={{ left: `${r.x}%` }}>
                  <span className="text-[38px] drop-shadow-lg">{r.emoji}</span>
                  <span className="rounded-full bg-black/50 px-2 text-[10.5px] text-white/80">{r.name}</span>
                </div>
              ))}
            </div>

            {s.media && !mediaError && compat === 'incompatible' && !syncOverride && (
              <div className="absolute inset-x-0 top-0 flex justify-center p-4">
                <div className="flex max-w-[640px] items-start gap-3 rounded-2xl border border-bad/30 bg-black/80 p-4 backdrop-blur">
                  <XCircle className="mt-0.5 size-5 shrink-0 text-bad" />
                  <div className="text-[13px] text-soft">
                    <div className="font-semibold text-white">INCOMPATIBLE — your movie's length differs a lot from the host's</div>
                    It is probably a different cut or release, so syncing would put you at the wrong scenes. Sync is paused for you.
                    <div className="mt-3 flex gap-2">
                      <Button size="sm" onClick={() => void pickFile()}>
                        Choose another file
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setSyncOverride(true)}>
                        Sync anyway
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ---------------- control bar ---------------- */}
          {s.media && (
            <div className={cx('relative z-10 shrink-0 border-t border-white/5 bg-gradient-to-t from-black to-[#09090c] px-5 pt-2 pb-3 transition-opacity duration-300', immersive && !controlsVisible && 'opacity-0')}>
              <SeekBar position={position} duration={duration} onSeek={seekTo} canControl={canControl} />
              <div className="mt-1.5 flex items-center gap-1.5">
                <IconButton label={playing ? 'Pause (Space)' : 'Play (Space)'} onClick={togglePlay} disabled={!engine} className="size-11 bg-white/[0.06] text-white">
                  {playing ? <Pause className="size-5" fill="currentColor" /> : <Play className="size-5 translate-x-px" fill="currentColor" />}
                </IconButton>
                <div className="ml-2 font-mono text-[12.5px] text-soft tabular-nums">
                  {formatTime(position)} <span className="text-mute">/ {formatTime(duration)}</span>
                </div>
                <div className="ml-4 flex items-center gap-1">
                  <IconButton label={muted ? 'Unmute (M)' : 'Mute (M)'} onClick={toggleMute}>
                    {muted || settings.movieVolume === 0 ? <VolumeX className="size-[18px]" /> : <Volume2 className="size-[18px]" />}
                  </IconButton>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={muted ? 0 : settings.movieVolume}
                    onChange={(e) => setVolume(Number(e.target.value))}
                    aria-label="Movie volume"
                    className="w-24"
                    style={{ ['--fill' as string]: `${(muted ? 0 : settings.movieVolume) * 100}%` }}
                  />
                </div>
                <div className="ml-auto flex items-center gap-1">
                  {engineKind && (
                    <Pill tone={engineKind === 'mpv' ? 'cyan' : 'neutral'} className="mr-1">
                      {engineKind === 'mpv' ? `MPV${engine?.info().hwdec && engine.info().hwdec !== 'no' ? ' · HW ' + engine.info().hwdec : ''}` : 'Built-in'}
                      {s.mediaInfo?.height ? ` · ${s.mediaInfo.height}p` : ''}
                    </Pill>
                  )}
                  <Menu open={menu === 'speed'} onToggle={() => setMenu(menu === 'speed' ? null : 'speed')} icon={<Gauge className="size-[18px]" />} label="Playback speed">
                    {SPEEDS.map((r) => (
                      <MenuItem key={r} selected={(s.playback?.rate ?? 1) === r} onClick={() => { s.control('SPEED_CHANGE', position, r); setMenu(null); }}>
                        {r === 1 ? 'Normal' : `${r}×`}
                      </MenuItem>
                    ))}
                  </Menu>
                  <Menu open={menu === 'subs'} onToggle={() => setMenu(menu === 'subs' ? null : 'subs')} icon={<Subtitles className="size-[18px]" />} label="Subtitles">
                    <MenuItem selected={!subTracks.some((t) => t.selected)} onClick={() => engine?.selectSubtitle(null)}>
                      Off
                    </MenuItem>
                    {subTracks.map((t) => (
                      <MenuItem key={t.id} selected={t.selected} onClick={() => engine?.selectSubtitle(t.id)}>
                        {t.label}
                      </MenuItem>
                    ))}
                    <div className="my-1 h-px bg-line" />
                    <MenuItem onClick={() => void engine?.addSubtitle().catch((e) => toast({ kind: 'error', title: errMsg(e) }))}>Load subtitle file…</MenuItem>
                    <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-soft">
                      Delay
                      <div className="flex items-center gap-1">
                        <button className="rounded-md bg-white/[0.06] px-2 py-0.5" onClick={() => { const d = subDelay - 100; setSubDelay(d); engine?.setSubDelay(d); }}>−</button>
                        <span className="w-16 text-center font-mono">{(subDelay / 1000).toFixed(1)}s</span>
                        <button className="rounded-md bg-white/[0.06] px-2 py-0.5" onClick={() => { const d = subDelay + 100; setSubDelay(d); engine?.setSubDelay(d); }}>+</button>
                      </div>
                    </div>
                  </Menu>
                  <Menu open={menu === 'audio'} onToggle={() => setMenu(menu === 'audio' ? null : 'audio')} icon={<AudioLines className="size-[18px]" />} label="Audio track">
                    {audioTracks.length === 0 && <div className="px-3 py-2 text-[12.5px] text-mute">Default track{engineKind === 'html5' ? ' (switch to MPV to choose embedded tracks)' : ''}</div>}
                    {audioTracks.map((t) => (
                      <MenuItem key={t.id} selected={t.selected} onClick={() => engine?.selectAudio(t.id)}>
                        {t.label}
                      </MenuItem>
                    ))}
                    {engine?.supportsAudioDelay && (
                      <div className="flex items-center justify-between gap-2 px-3 py-2 text-[12.5px] text-soft">
                        Audio delay
                        <div className="flex items-center gap-1">
                          <button className="rounded-md bg-white/[0.06] px-2 py-0.5" onClick={() => { const d = settings.audioDelay - 50; setSetting('audioDelay', d); engine.setAudioDelay(d); }}>−</button>
                          <span className="w-16 text-center font-mono">{settings.audioDelay}ms</span>
                          <button className="rounded-md bg-white/[0.06] px-2 py-0.5" onClick={() => { const d = settings.audioDelay + 50; setSetting('audioDelay', d); engine.setAudioDelay(d); }}>+</button>
                        </div>
                      </div>
                    )}
                  </Menu>
                  <Menu open={menu === 'aspect'} onToggle={() => setMenu(menu === 'aspect' ? null : 'aspect')} icon={<RectangleHorizontal className="size-[18px]" />} label="Aspect ratio">
                    {(['auto', '16:9', '21:9', '4:3', 'fill'] as const).map((a) => (
                      <MenuItem key={a} selected={settings.aspect === a} onClick={() => { setSetting('aspect', a); engine?.setAspect(a); setMenu(null); }}>
                        {a === 'auto' ? 'Original' : a === 'fill' ? 'Stretch to fill' : a}
                      </MenuItem>
                    ))}
                  </Menu>
                  <IconButton label="Change movie file" onClick={() => void pickFile()}>
                    <FolderOpen className="size-[18px]" />
                  </IconButton>
                  <IconButton label={fullscreen ? 'Exit fullscreen (Esc)' : 'Fullscreen (F)'} onClick={toggleFullscreen}>
                    {fullscreen ? <Minimize className="size-[18px]" /> : <Maximize className="size-[18px]" />}
                  </IconButton>
                  {immersive && !fullscreen && (
                    <IconButton label="Exit cinema mode (Esc)" onClick={() => setCinema(false)}>
                      <PanelRightOpen className="size-[18px]" />
                    </IconButton>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* ---------------- right sidebar ---------------- */}
        {sidebar && !immersive && (
          <aside className="flex w-[340px] shrink-0 flex-col border-l border-line bg-panel">
            <div className="flex gap-1 border-b border-line p-2">
              {(['chat', 'people'] as const).map((p) => (
                <button key={p} onClick={() => setPanel(p)} className={cx('flex h-9 flex-1 items-center justify-center gap-2 rounded-lg text-[13px] transition', panel === p ? 'bg-white/[0.07] text-white' : 'text-mute hover:text-white')}>
                  {p === 'chat' ? <MessageSquare className="size-4" /> : <Users className="size-4" />}
                  {p === 'chat' ? 'Chat' : `People · ${s.participants.filter((x) => x.connected).length}`}
                </button>
              ))}
            </div>
            {panel === 'chat' ? <ChatPanel onTimestamp={(ms) => seekTo(ms)} positionMs={() => position} /> : <div className="min-h-0 flex-1 overflow-y-auto"><ParticipantsPanel /><CompatHelp /></div>}
          </aside>
        )}
      </div>

      {/* ---------------- bottom bar ---------------- */}
      {!immersive && <VoiceBar onChat={() => { setSidebar(true); setPanel('chat'); }} />}

      {/* seek requests for the host */}
      <div className="fixed top-16 right-6 z-50 space-y-2">
        <AnimatePresence>
          {s.seekRequests.map((r) => (
            <motion.div key={r.id} initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} className="w-[320px] rounded-2xl border border-cyan/30 bg-[#12141a]/95 p-4 shadow-2xl backdrop-blur">
              <div className="text-[13.5px] text-white">
                <b>{r.fromName}</b> wants everyone to jump to <span className="font-mono text-cyan">{formatTime(r.positionMs)}</span>
              </div>
              <div className="mt-3 flex gap-2">
                <Button size="sm" variant="primary" onClick={() => s.resolveSeekRequest(r.id, true)}>
                  Jump for everyone
                </Button>
                <Button size="sm" variant="ghost" onClick={() => s.resolveSeekRequest(r.id, false)}>
                  Ignore
                </Button>
              </div>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ pieces
function syncStatusPill(status: string | undefined, drift: number | null, compat: string, override: boolean) {
  if (compat === 'incompatible' && !override)
    return (
      <Pill tone="bad">
        <XCircle className="size-3" /> Not synced
      </Pill>
    );
  if (!status || status === 'idle')
    return (
      <Pill>
        <CheckCircle2 className="size-3" /> Ready
      </Pill>
    );
  const d = drift === null ? '' : ` · ${drift > 0 ? '+' : ''}${Math.round(drift)} ms`;
  if (status === 'in_sync')
    return (
      <Pill tone="good">
        <CheckCircle2 className="size-3" /> In sync{d}
      </Pill>
    );
  if (status === 'scheduled') return <Pill tone="violet">Starting together…</Pill>;
  if (status === 'correcting')
    return (
      <Pill tone="cyan">
        <Gauge className="size-3" /> Adjusting{d}
      </Pill>
    );
  if (status === 'seeking') return <Pill tone="warn">Catching up…</Pill>;
  if (status === 'ended') return <Pill>Ended</Pill>;
  return (
    <Pill tone="warn">
      <AlertTriangle className="size-3" /> {status}
    </Pill>
  );
}

function SeekBar({ position, duration, onSeek, canControl }: { position: number; duration: number; onSeek: (ms: number) => void; canControl: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const pct = duration ? Math.min(100, (position / duration) * 100) : 0;
  const at = (e: React.MouseEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * duration;
  };
  return (
    <div
      ref={ref}
      className="group relative flex h-5 cursor-pointer items-center"
      onMouseMove={(e) => setHover(at(e))}
      onMouseLeave={() => setHover(null)}
      onClick={(e) => duration && onSeek(at(e))}
      title={canControl ? 'Seek for everyone' : 'Ask the host to jump here'}
    >
      <div className="relative h-1 w-full overflow-hidden rounded-full bg-white/10 transition-all group-hover:h-1.5">
        <div className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-violet to-violet-soft" style={{ width: `${pct}%` }} />
        {hover !== null && <div className="absolute inset-y-0 left-0 bg-white/10" style={{ width: `${(hover / duration) * 100}%` }} />}
      </div>
      <div className="absolute size-3 -translate-x-1/2 rounded-full bg-white opacity-0 shadow transition group-hover:opacity-100" style={{ left: `${pct}%` }} />
      {hover !== null && duration > 0 && (
        <div className="absolute -top-8 -translate-x-1/2 rounded-md bg-black/90 px-2 py-0.5 font-mono text-[11px] text-white" style={{ left: `${(hover / duration) * 100}%` }}>
          {formatTime(hover)}
        </div>
      )}
    </div>
  );
}

function Menu({ open, onToggle, icon, label, children }: { open: boolean; onToggle: () => void; icon: React.ReactNode; label: string; children: React.ReactNode }) {
  return (
    <div className="relative">
      <IconButton label={label} active={open} onClick={onToggle}>
        {icon}
      </IconButton>
      <AnimatePresence>
        {open && (
          <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 6 }} className="absolute right-0 bottom-12 z-30 max-h-[50vh] w-[280px] overflow-y-auto rounded-2xl border border-line-strong bg-[#15151c]/98 py-1.5 shadow-2xl backdrop-blur-xl">
            <div className="px-3 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-mute">{label}</div>
            {children}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
function MenuItem({ selected, onClick, children }: { selected?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button onClick={onClick} className={cx('flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[13px] hover:bg-white/[0.06]', selected ? 'text-violet-soft' : 'text-white/90')}>
      <span className="truncate">{children}</span>
      {selected && <CheckCircle2 className="size-3.5 shrink-0" />}
    </button>
  );
}

function MediaPicker({ onPick, recent, onRecent, reference, isHost }: { onPick: () => void; recent: { id: number; file_name: string; duration: number }[]; onRecent: (id: number) => void; reference: MediaInfo | null; isHost: boolean }) {
  return (
    <div className="mx-auto flex min-h-full max-w-[640px] flex-col justify-center px-8 py-10">
      <div className="text-center">
        <div className="mx-auto grid size-16 place-items-center rounded-3xl bg-violet/15 text-violet-soft">
          <Film className="size-8" />
        </div>
        <div className="mt-5 font-display text-[24px] font-semibold text-white">Choose your copy of the movie</div>
        <p className="mx-auto mt-2 max-w-md text-[13.5px] leading-relaxed text-mute">Everyone plays the file from their own laptop — nothing is uploaded or shared. SV Watcher checks that your copy matches the host's.</p>
        {reference && !isHost && (
          <div className="mx-auto mt-5 inline-flex items-center gap-2 rounded-xl border border-line bg-white/[0.03] px-3 py-2 text-[12.5px] text-soft">
            <Info className="size-3.5 text-cyan" /> Host is playing <b className="text-white">{reference.fileName}</b> · {formatTime(reference.durationMs)}
          </div>
        )}
        <Button variant="primary" size="lg" className="mt-6" icon={<FolderOpen className="size-4" />} onClick={onPick}>
          Choose movie file
        </Button>
      </div>
      {recent.length > 0 && (
        <Card className="mt-8 divide-y divide-line">
          {recent.slice(0, 5).map((m) => (
            <button key={m.id} onClick={() => onRecent(m.id)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-white/[0.03]">
              <Film className="size-4 text-violet-soft" />
              <span className="min-w-0 flex-1 truncate text-[13.5px] text-white">{m.file_name}</span>
              <span className="font-mono text-[12px] text-mute">{m.duration ? formatTime(m.duration) : ''}</span>
            </button>
          ))}
        </Card>
      )}
      <div className="mt-6 flex justify-center gap-4 text-[11.5px] text-mute">
        <span><Kbd>Space</Kbd> play/pause</span>
        <span><Kbd>←</Kbd><Kbd>→</Kbd> seek</span>
        <span><Kbd>F</Kbd> fullscreen</span>
        <span><Kbd>C</Kbd> cinema</span>
      </div>
    </div>
  );
}

function CompatHelp() {
  return (
    <div className="m-3 rounded-xl border border-line bg-white/[0.02] p-3 text-[11.5px] leading-relaxed text-mute">
      <div className="mb-1 font-semibold text-soft">Movie check</div>
      <b className="text-good">Matched</b>: same file version. <b className="text-warn">Maybe different</b>: same length but different file — usually fine. <b className="text-bad">Incompatible</b>: length differs by more than 2 s.
    </div>
  );
}

function VoiceBar({ onChat }: { onChat: () => void }) {
  const s = useSession();
  const settings = useApp((x) => x.settings);
  const setSetting = useApp((x) => x.set);
  const go = useApp((x) => x.go);
  const mine = s.voice.levels[s.you ?? ''] ?? 0;
  const peers = Object.values(s.voice.peers);
  const connected = peers.filter((p) => p === 'connected').length;
  const voiceUsers = s.participants.filter((p) => p.voice.enabled && p.id !== s.you && p.connected).length;
  return (
    <div className="flex h-14 shrink-0 items-center gap-2 border-t border-line bg-base px-4">
      {s.voice.enabled ? (
        <>
          <IconButton label={s.voice.muted ? 'Unmute microphone' : 'Mute microphone'} onClick={() => s.setMuted(!s.voice.muted)} className={s.voice.muted ? 'bg-bad/15 text-bad hover:bg-bad/25 hover:text-bad' : 'bg-good/10 text-good'}>
            {s.voice.muted ? <MicOff className="size-[18px]" /> : <Mic className="size-[18px]" />}
          </IconButton>
          <div className="flex h-6 w-16 items-end gap-0.5" title="Your microphone level">
            {Array.from({ length: 8 }).map((_, i) => (
              <span key={i} className={cx('w-1.5 rounded-sm transition-all duration-75', mine * 8 > i && !s.voice.muted ? 'bg-good' : 'bg-white/10')} style={{ height: `${30 + i * 9}%` }} />
            ))}
          </div>
          <div className="text-[12px]">
            <div className="flex items-center gap-1.5 font-medium text-good">
              <span className="relative flex size-2">
                <span className="absolute inline-flex size-full animate-ping rounded-full bg-bad opacity-60" />
                <span className="relative inline-flex size-2 rounded-full bg-bad" />
              </span>
              Mic {s.voice.muted ? 'on, muted' : settings.pushToTalk ? 'push-to-talk' : 'live'}
            </div>
            <div className="text-mute">
              Voice: {connected}/{voiceUsers} connected{settings.pushToTalk ? ` · hold ${settings.pttKey.replace('Key', '')}` : ''}
            </div>
          </div>
          <IconButton label="Leave voice" onClick={() => void s.toggleVoice()} className="text-bad hover:text-bad">
            <PhoneOff className="size-[18px]" />
          </IconButton>
        </>
      ) : (
        <Button size="sm" variant={s.room?.voiceAllowed ? 'subtle' : 'ghost'} icon={<Phone className="size-3.5" />} disabled={!s.room?.voiceAllowed} onClick={() => void s.toggleVoice()}>
          {s.room?.voiceAllowed ? 'Join voice' : 'Voice off in this room'}
        </Button>
      )}
      <div className="mx-2 h-6 w-px bg-line" />
      <Headphones className="size-4 text-mute" />
      <input type="range" min={0} max={1} step={0.05} value={settings.voiceVolume} aria-label="Voice volume" className="w-24" style={{ ['--fill' as string]: `${settings.voiceVolume * 100}%` }} onChange={(e) => { const v = Number(e.target.value); setSetting('voiceVolume', v); sessionRefs.voice?.setAllVolume(v); }} />
      <button className="text-[12px] text-mute hover:text-white" onClick={() => go('settings', 'audio')}>
        Audio settings
      </button>
      <div className="ml-auto flex items-center gap-3 text-[12px] text-mute">
        {s.sync && (
          <span className="font-mono" title="Clock sync with host: round trip and jitter">
            RTT {s.sync.rttMs === null ? '–' : s.sync.rttMs < 1 ? '<1' : Math.round(s.sync.rttMs)} ms · jitter {s.sync.jitterMs === null ? '–' : s.sync.jitterMs.toFixed(1)} ms
          </span>
        )}
        <span className="hidden lg:inline">{s.joinedAddress}</span>
        <IconButton label="Chat" onClick={onChat}>
          <MessageSquare className="size-[18px]" />
          {s.unread > 0 && <span className="absolute -mt-5 ml-5 rounded-full bg-violet px-1 text-[10px] text-white">{s.unread}</span>}
        </IconButton>
      </div>
    </div>
  );
}
