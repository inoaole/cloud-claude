import { act, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  getHealth: vi.fn().mockResolvedValue({ ok: true, version: '0.11.0' }),
  logout: vi.fn(),
  getPushKey: vi.fn().mockResolvedValue('BPUBLICKEY'),
  savePushSubscription: vi.fn().mockResolvedValue(undefined),
  getMe: vi.fn(),
  updateMe: vi.fn(),
  getDevices: vi.fn(),
  ApiError: class extends Error { constructor(public status: number) { super(String(status)); } },
}));
vi.mock('../lib/api', () => api);
vi.mock('../lib/auth', () => ({ useAuth: () => ({ signOut: vi.fn() }) }));
import { Me } from './Me';
import { MeProvider } from '../lib/me';

const Where = () => <div>AT {useLocation().pathname}</div>;
const Settings = () => (
  <MemoryRouter initialEntries={['/me']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <MeProvider>
      <Routes><Route path="/me" element={<Me />} /><Route path="*" element={<Where />} /></Routes>
    </MeProvider>
  </MemoryRouter>
);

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

beforeEach(() => {
  api.savePushSubscription.mockClear();
  api.getMe.mockResolvedValue({ name: '자비스', color: 'butter' });
  api.updateMe.mockImplementation(async (p: Record<string, string>) => ({ name: '자비스', color: 'butter', ...p }));
  api.getDevices.mockResolvedValue([
    { id: 'hub', label: 'Ubuntu hub', os: 'linux', isHub: true, status: 'online', reason: null, detail: null },
    { id: 'macbook-pro', label: 'MacBook Pro', os: 'macos', isHub: false, status: 'offline', reason: 'tailnet', detail: '14시간째 안 보임' },
  ]);
});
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

describe('나', () => {
  it('shows the character, its name and five colors with the current one ringed', async () => {
    render(<Settings />);
    expect(await screen.findByRole('img', { name: '자비스' })).toBeInTheDocument();
    const swatches = screen.getAllByRole('button', { name: /^색:/ });
    expect(swatches).toHaveLength(5);
    expect(swatches.filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.getAttribute('aria-label'))).toEqual(['색: 노랑']);
  });

  it('picking a color saves it and recolors every character', async () => {
    const user = userEvent.setup();
    const { container } = render(<Settings />);
    await user.click(await screen.findByRole('button', { name: '색: 민트' }));
    expect(api.updateMe).toHaveBeenCalledWith({ color: 'mint' });
    expect(screen.getByRole('button', { name: '색: 민트' })).toHaveAttribute('aria-pressed', 'true');
    const big = container.querySelector('svg[role="img"] [data-part="body"]')!;
    const id = big.getAttribute('fill')!.match(/url\(#(.+)\)/)![1];
    expect(container.querySelector(`[id="${id}"] stop[offset=".5"]`)).toHaveAttribute('stop-color', '#8FDDB6');
  });

  it('Review Focus 4: a rejected name goes back to the old one and says why', async () => {
    api.updateMe.mockRejectedValueOnce(new api.ApiError(400));
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(await screen.findByRole('button', { name: '이름 바꾸기: 자비스' }));
    const input = screen.getByRole('textbox', { name: '이름' });
    await user.clear(input);
    await user.type(input, 'x'.repeat(13) + '{Enter}');
    expect(await screen.findByText('이름은 1–12자로 해주세요.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '이름 바꾸기: 자비스' })).toBeInTheDocument();
  });

  it('saves a new name on Enter', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    await user.click(await screen.findByRole('button', { name: '이름 바꾸기: 자비스' }));
    const input = screen.getByRole('textbox', { name: '이름' });
    await user.clear(input);
    await user.type(input, '나비{Enter}');
    expect(api.updateMe).toHaveBeenCalledWith({ name: '나비' });
    expect(await screen.findByRole('button', { name: '이름 바꾸기: 나비' })).toBeInTheDocument();
  });

  it('lists the four abilities; 새로 가르치기 says 준비 중 and does nothing', async () => {
    render(<Settings />);
    const abilities = await screen.findByRole('region', { name: '할 수 있는 일' });
    expect(within(abilities).getAllByRole('listitem').map((li) => li.querySelector('b')!.textContent))
      .toEqual(['내 기기에서 찾아오기', '코드 고치고 올리기', '주식 브리핑', '새로 가르치기']);
    expect(within(abilities).getByText('말로 설명하면 직접 만들어 붙여요 · 준비 중')).toBeInTheDocument();
    expect(within(abilities).queryByRole('button')).toBeNull();
    expect(within(abilities).queryByRole('link')).toBeNull();
  });

  it('lists devices with their state and opens one on tap', async () => {
    const user = userEvent.setup();
    render(<Settings />);
    const devices = await screen.findByRole('region', { name: '내 기기' });
    expect(await within(devices).findByText('연결됨')).toBeInTheDocument();
    expect(within(devices).getByText('14시간째 안 보임')).toBeInTheDocument();
    await user.click(within(devices).getByText('MacBook Pro'));
    expect(screen.getByText('AT /machines/macbook-pro')).toBeInTheDocument();
  });

  it('shows the hub version and locks', async () => {
    render(<Settings />);
    expect(await screen.findByText('허브 v0.11.0')).toBeInTheDocument();
    await act(async () => { screen.getByRole('button', { name: '잠그기' }).click(); });
    expect(api.logout).toHaveBeenCalled();
  });
});

describe('나 — final review fixes', () => {
  it('I6: arriving at #notifications scrolls the 알림 section into view', async () => {
    const spy = vi.fn();
    Element.prototype.scrollIntoView = spy;
    render(
      <MemoryRouter initialEntries={['/me#notifications']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <MeProvider><Routes><Route path="/me" element={<Me />} /></Routes></MeProvider>
      </MemoryRouter>,
    );
    await screen.findByText('Ubuntu hub');
    expect(spy).toHaveBeenCalled();
    expect(spy.mock.contexts.some((el) => (el as Element).id === 'notifications')).toBe(true);
  });
});
