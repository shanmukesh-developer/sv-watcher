import { useEffect, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { useApp } from './stores/app';
import { useSession } from './stores/session';
import { Sidebar, TitleBar, Toasts } from './components/Shell';
import { Splash } from './pages/Splash';
import { HomePage } from './pages/Home';
import { CreateRoomPage } from './pages/CreateRoom';
import { JoinRoomPage } from './pages/JoinRoom';
import { WatchPartyPage } from './pages/WatchParty';
import { LibraryPage } from './pages/Library';
import { FriendsPage } from './pages/Friends';
import { SettingsPage } from './pages/Settings';
import { AboutPage } from './pages/About';
import { api } from './lib/api';

export function App() {
  const { ready, init, route, profile, settings } = useApp();
  const [splashDone, setSplashDone] = useState(false);
  const [cinema, setCinema] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const inRoom = useSession((s) => !!s.room);

  useEffect(() => {
    void init();
  }, [init]);
  useEffect(() => api.win.onFullscreen((v) => setFullscreen(v)), []);
  useEffect(() => {
    document.body.dataset.theme = settings.theme;
  }, [settings.theme]);
  useEffect(() => {
    void api.win.titleBar(fullscreen);
  }, [fullscreen]);

  if (!ready || !splashDone || !profile) return <Splash ready={ready} needsProfile={ready && !profile} onDone={() => setSplashDone(true)} />;

  const immersive = route === 'watch' && (cinema || fullscreen);
  // keep the watch page mounted while in a room so playback continues when browsing other screens
  const keepWatch = inRoom || route === 'watch';

  return (
    <div className="ambient relative flex h-full flex-col">
      <TitleBar hidden={fullscreen} />
      <div className="relative flex min-h-0 flex-1">
        {!immersive && <Sidebar />}
        <main className="relative min-w-0 flex-1">
          {keepWatch && (
            <div className={route === 'watch' ? 'absolute inset-0' : 'pointer-events-none invisible absolute inset-0'} aria-hidden={route !== 'watch'}>
              <WatchPartyPage visible={route === 'watch'} cinema={cinema} setCinema={setCinema} fullscreen={fullscreen} />
            </div>
          )}
          <AnimatePresence mode="wait">
            {route === 'home' && <HomePage key="home" />}
            {route === 'create' && <CreateRoomPage key="create" />}
            {route === 'join' && <JoinRoomPage key="join" />}
            {route === 'library' && <LibraryPage key="library" />}
            {route === 'friends' && <FriendsPage key="friends" />}
            {route === 'settings' && <SettingsPage key="settings" />}
            {route === 'about' && <AboutPage key="about" />}
          </AnimatePresence>
        </main>
      </div>
      <Toasts />
    </div>
  );
}
