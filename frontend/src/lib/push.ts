import { useEffect, useState } from 'react';
import { getPushKey, savePushSubscription } from './api';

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

/** The stage 1 "Task finished" push toggle, as a hook: its label and the tap action. */
export function usePushToggle(): { label: string; canEnable: boolean; enable: () => Promise<void> } {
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

  async function enable() {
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

  return { label: PUSH_LABEL[push], canEnable: push === 'off' || push === 'failed', enable };
}
