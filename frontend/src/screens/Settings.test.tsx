import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getHealth: vi.fn().mockResolvedValue({ ok: true, version: '0.11.0' }),
  logout: vi.fn(),
  getPushKey: vi.fn().mockResolvedValue('BPUBLICKEY'),
  savePushSubscription: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../lib/api', () => api);
vi.mock('../lib/auth', () => ({ useAuth: () => ({ signOut: vi.fn() }) }));
import { Settings } from './Settings';

const subJson = { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } };
let subscribe: ReturnType<typeof vi.fn>;

function installPush({ permission = 'default', existing = null as unknown } = {}) {
  subscribe = vi.fn().mockResolvedValue({ toJSON: () => subJson });
  vi.stubGlobal('PushManager', class {});
  vi.stubGlobal('Notification', { permission, requestPermission: vi.fn().mockResolvedValue('granted') });
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { ready: Promise.resolve({ pushManager: { getSubscription: vi.fn().mockResolvedValue(existing), subscribe } }) },
  });
}

beforeEach(() => { api.savePushSubscription.mockClear(); });
afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'serviceWorker');
});

describe('Settings — notifications', () => {
  it('offers notifications and saves the subscription after permission is granted', async () => {
    installPush();
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(await screen.findByText('Task finished'));
    expect(await screen.findByText('On')).toBeInTheDocument();
    expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
    expect(api.savePushSubscription).toHaveBeenCalledWith(subJson);
  });

  it('shows On when this device is already subscribed', async () => {
    installPush({ existing: { toJSON: () => subJson } });
    render(<Settings />);
    expect(await screen.findByText('On')).toBeInTheDocument();
    // Re-sent every time: a save that failed once, or new hub keys, must not leave a silent "On".
    expect(api.savePushSubscription).toHaveBeenCalledWith(subJson);
  });

  it('shows Blocked when notifications were denied', async () => {
    installPush({ permission: 'denied' });
    render(<Settings />);
    expect(await screen.findByText('Blocked')).toBeInTheDocument();
  });

  it('says notifications need the Home Screen app when PushManager is missing', async () => {
    render(<Settings />);
    expect(await screen.findByText('Needs Home Screen app')).toBeInTheDocument();
  });
});
