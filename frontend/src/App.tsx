import { useCallback, useEffect, useState } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import { AuthContext, type AuthStatus } from './lib/auth';
import { checkAuth, setUnauthorizedHandler } from './lib/api';
import { AppShell } from './components/AppShell';
import { Splash } from './components/Splash';
import { Unlock } from './screens/Unlock';
import { Home } from './screens/Home';
import { Code } from './screens/Code';
import { NewTask } from './screens/NewTask';
import { Stocks } from './screens/Stocks';
import { Research } from './screens/Research';
import { StocksBriefing } from './screens/StocksBriefing';
import { Me } from './screens/Me';
import { Machines } from './screens/Machines';
import { DeviceConsole } from './screens/DeviceConsole';
import { StockScreen } from './screens/StockScreen';
import { AskScreen } from './screens/AskScreen';
import { Verdicts, VerdictDetail } from './screens/Verdicts';
import { MeProvider } from './lib/me';

const OldVerdict = () => <Navigate to={`/stocks/verdicts/${encodeURIComponent(useParams().id!)}`} replace />;

/** Everything behind the PIN. Old paths (home-screen bookmarks) land on their new tab. */
export function AuthedRoutes() {
  return (
    <Routes>
      {/* Device console (Agent/Terminal) is full-screen — no tab bar. */}
      <Route path="/machines/:id" element={<DeviceConsole />} />
      <Route path="/" element={<Home />} />
      <Route path="/code" element={<AppShell><Code /></AppShell>} />
      <Route path="/code/new" element={<AppShell><NewTask /></AppShell>} />
      <Route path="/stocks" element={<AppShell><Stocks /></AppShell>} />
      <Route path="/stocks/briefing" element={<AppShell><StocksBriefing /></AppShell>} />
      <Route path="/stocks/verdicts" element={<AppShell><Verdicts /></AppShell>} />
      <Route path="/stocks/verdicts/:id" element={<VerdictDetail />} />
      <Route path="/stocks/research" element={<AppShell><Research /></AppShell>} />
      <Route path="/stocks/research/:id" element={<AppShell><Research /></AppShell>} />
      <Route path="/stocks/:symbol" element={<StockScreen />} />
      <Route path="/stocks/:symbol/ask" element={<AskScreen />} />
      <Route path="/verdicts" element={<Navigate to="/stocks/verdicts" replace />} />
      <Route path="/verdicts/:id" element={<OldVerdict />} />
      <Route path="/me" element={<AppShell><Me /></AppShell>} />
      <Route path="/machines" element={<AppShell><Machines /></AppShell>} />
      <Route path="/market" element={<Navigate to="/stocks" replace />} />
      <Route path="/settings" element={<Navigate to="/me" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  const [status, setStatus] = useState<AuthStatus>('checking');

  const runCheck = useCallback(() => {
    let cancelled = false;
    setStatus('checking');
    checkAuth()
      .then((ok) => { if (!cancelled) setStatus(ok ? 'authed' : 'unauthed'); })
      .catch(() => { if (!cancelled) setStatus('error'); });
    return () => { cancelled = true; };
  }, []);

  // Boot: is there already a live session?
  useEffect(() => runCheck(), [runCheck]);

  // Any protected 401 during the session drops us back to the unlock gate.
  useEffect(() => {
    setUnauthorizedHandler(() => setStatus('unauthed'));
    return () => setUnauthorizedHandler(null);
  }, []);

  const ctx = {
    status,
    onAuthed: () => setStatus('authed'),
    signOut: () => setStatus('unauthed'),
    retry: runCheck,
  };

  return (
    <AuthContext.Provider value={ctx}>
      {status === 'checking' && <Splash />}
      {status === 'error' && (
        <Splash
          message="Can't reach the hub."
          action={{ label: 'Retry', onClick: runCheck }}
        />
      )}
      {status === 'unauthed' && <Unlock onAuthed={ctx.onAuthed} />}
      {status === 'authed' && <MeProvider><AuthedRoutes /></MeProvider>}
    </AuthContext.Provider>
  );
}
