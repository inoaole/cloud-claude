import { useEffect, useState } from 'react';
import { Group } from '../components/Group';
import { Cell } from '../components/Cell';
import { getHealth, getPushKey, logout, savePushSubscription } from '../lib/api';
import { useAuth } from '../lib/auth';

type PushState = 'checking' | 'on' | 'off' | 'blocked' | 'unsupported' | 'hub-off' | 'failed';
const PUSH_LABEL: Record<PushState, string> = {
  checking: '…',
  on: 'On',
  off: 'Off',
  blocked: 'Blocked',
  unsupported: 'Needs Home Screen app',
  'hub-off': 'Not set up on the hub',
  failed: "Couldn't turn on",
};

// iOS only exposes web push to the app added to the Home Screen.
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = atob((base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

export function Settings() {
  const { signOut } = useAuth();
  const [version, setVersion] = useState<string | null>(null);
  const [push, setPush] = useState<PushState>('checking');

  useEffect(() => {
    let alive = true;
    (async () => {
      if (!pushSupported()) return setPush('unsupported');
      if (Notification.permission === 'denied') return setPush('blocked');
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      if (alive) setPush(existing ? 'on' : 'off');
      // Re-send it: a save that failed once, or new hub keys, must not leave a silent "On".
      if (existing) await savePushSubscription(existing.toJSON()).catch(() => {});
    })().catch(() => { if (alive) setPush('off'); });
    return () => { alive = false; };
  }, []);

  async function enablePush() {
    if (push !== 'off' && push !== 'failed') return;
    try {
      // Ask first, inside the tap: iOS only shows the prompt for a user gesture.
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') return setPush(permission === 'denied' ? 'blocked' : 'off');
      const key = await getPushKey();
      if (!key) return setPush('hub-off');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
      await savePushSubscription(sub.toJSON());
      setPush('on');
    } catch {
      setPush('failed');
    }
  }

  useEffect(() => {
    let alive = true;
    getHealth().then((h) => { if (alive) setVersion(h.ok ? (h.version ?? null) : null); });
    return () => { alive = false; };
  }, []);

  async function handleLock() {
    await logout();
    signOut();
  }

  return (
    <>
      <Group header="Hub">
        <Cell title="Connection" value={version ? 'Online' : 'Offline'} disclosure={false} />
        <Cell title="Version" value={version ? `v${version}` : '—'} disclosure={false} />
      </Group>

      <Group header="Notifications">
        <Cell
          title="Task finished"
          subtitle="When a background task finishes or fails"
          value={PUSH_LABEL[push]}
          onClick={push === 'off' || push === 'failed' ? enablePush : undefined}
        />
      </Group>

      <Group header="Session">
        <Cell title="Lock" subtitle="End this session and require the PIN again" onClick={handleLock} />
      </Group>
    </>
  );
}
