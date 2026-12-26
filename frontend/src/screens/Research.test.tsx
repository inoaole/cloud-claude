import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { App, AuthedRoutes } from '../App';

// Leave the Stocks and auth routes live. Unrelated screens need terminal/canvas APIs in jsdom.
vi.mock('./DeviceConsole', () => ({ DeviceConsole: () => null }));
vi.mock('./StockScreen', () => ({ StockScreen: () => null }));
vi.mock('./Home', () => ({ Home: () => null }));

const api = '/api/research/reports';
const inbox = '/stocks/research';
const report = {
  id: 'ssd', revision: 2, previous: 1, kind: 'deep', at: 1_700_000_000,
  title: 'SSD 추적', summary: '가격 판단은 보류해요', next: '분기 매출을 확인해요',
  sections: [{
    label: '수량', text: '<script>test</script>',
    evidence: [{ id: 'e', root: 'SEC', url: 'https://example.org/', locator: 'p.1', published: 1_699_913_600 }],
  }],
};
const { id, revision, at, title, summary } = report;
const rows = { items: [{ id, revision, at, title, summary }] };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function show(path: string, research: (url: string, options: RequestInit) => Response | Promise<Response>, gate = false) {
  const request = vi.fn(async (url: string, options: RequestInit) => {
    if (url.startsWith(api)) return research(url, options);
    if (url === '/api/now') return json({ jobs: [] });
    if (url === '/api/stocks/overview') return json({ source: 'briefing', holdings: [] });
    if (url === '/api/qos/inbox') return json({ pending: [], audit: [] });
    return json({});
  });
  vi.stubGlobal('fetch', request);
  render(
    <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      {gate ? <App /> : <AuthedRoutes />}
    </MemoryRouter>,
  );
  return request;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('opens the private list from Stocks and returns from a report to its list', async () => {
  const user = userEvent.setup();
  const request = show('/stocks', (url) => json(url === api ? rows : report));
  await user.click(await screen.findByRole('link', { name: '리서치 보고서' }));
  expect(screen.getByRole('link', { name: '주식' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: '주식으로' })).toHaveAttribute('href', '/stocks');
  const row = await screen.findByRole('link', { name: /SSD 추적/ });
  expect(row).toHaveAttribute('href', inbox + '/ssd');
  expect(row).toHaveTextContent(summary);
  expect(row).toHaveTextContent('2판');
  expect(request).toHaveBeenCalledWith(api, expect.objectContaining({ credentials: 'include', cache: 'no-store' }));
  await user.click(row);
  expect(await screen.findByText(report.next)).toBeInTheDocument();
  await user.click(screen.getByRole('link', { name: '목록으로' }));
  expect(await screen.findByRole('link', { name: /SSD 추적/ })).toBeInTheDocument();
});

it('opens a push path directly and renders source, publication age, and next check as text', async () => {
  vi.spyOn(Date, 'now').mockReturnValue((at + 2 * 86400) * 1000);
  const request = show(inbox + '/ssd', () => json(report), true);
  const line = await screen.findByText('<script>test</script>');
  expect(line.querySelector('script')).toBeNull();
  expect(screen.getByText('심층')).toBeInTheDocument();
  expect(screen.getByText(/2일 전/)).toHaveTextContent('KST');
  expect(screen.getByText(/3일 전/)).toBeInTheDocument();
  expect(screen.getByText('다음 확인')).toBeInTheDocument();
  expect(screen.getByText(report.next)).toBeInTheDocument();
  const source = screen.getByRole('link', { name: /SEC/ });
  expect(source).toHaveTextContent('p.1');
  expect(source).toHaveTextContent('example.org');
  expect(source).toHaveAttribute('href', 'https://example.org/');
  expect(source).toHaveAttribute('target', '_blank');
  expect(source).toHaveAttribute('rel', 'noopener noreferrer');
  expect(request).toHaveBeenCalledWith(api + '/ssd', expect.objectContaining({ credentials: 'include', cache: 'no-store' }));
  expect(request.mock.calls.map(([url]) => url)).not.toContain('/api/stocks/overview');
});

it('never makes an unsafe or broken source clickable', async () => {
  const section = report.sections[0];
  const evidence = ['javascript:alert(1)', 'https://user:password@example.org', 'not a URL'].map((url, i) => ({
    ...section.evidence[0], id: String(i), url,
  }));
  show(inbox + '/ssd', () => json({ ...report, sections: [{ ...section, evidence }] }));
  expect(await screen.findByText(report.next)).toBeInTheDocument();
  expect(screen.queryByRole('link', { name: /SEC/ })).toBeNull();
  expect(screen.getAllByText('원문 링크를 확인할 수 없어요')).toHaveLength(3);
});

it('routes an expired PIN session back to unlock', async () => {
  show(inbox, () => json({}, 401), true);
  expect(await screen.findByText('Enter PIN to unlock')).toBeInTheDocument();
  expect(screen.queryByRole('navigation')).toBeNull();
});

it('distinguishes loading, failure, retry and an empty inbox', async () => {
  const user = userEvent.setup();
  let attempt = 0;
  show(inbox, () => ++attempt === 1 ? json({}, 503) : json({ items: [] }));
  expect(screen.getByRole('status')).toHaveTextContent('불러오는 중');
  expect(await screen.findByRole('alert')).toHaveTextContent('불러오지 못했어요');
  await user.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(await screen.findByText('아직 발행된 보고서가 없어요')).toBeInTheDocument();
});

it('distinguishes missing reports from a network error', async () => {
  show(inbox + '/ssd', () => json({}, 404));
  expect(await screen.findByText('보고서를 찾을 수 없어요')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: '목록으로' })).toHaveAttribute('href', inbox);
});

it('rechecks on resume and ignores late responses after switching to the list', async () => {
  const user = userEvent.setup();
  let finish!: (r: Response) => void;
  let reads = 0;
  const request = show(inbox + '/ssd', (url) => {
    if (url === api) return json({ items: [] });
    if (++reads === 1) return json(report);
    return new Promise((resolve) => { finish = resolve; });
  });
  await screen.findByText(report.next);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(reads).toBe(2);
  await user.click(screen.getByRole('link', { name: '목록으로' }));
  expect(await screen.findByText('아직 발행된 보고서가 없어요')).toBeInTheDocument();
  const calls = request.mock.calls.filter(([url]) => url === api + '/ssd');
  expect(calls[1][1].signal?.aborted).toBe(true);
  await act(async () => finish(json(report)));
  expect(screen.queryByText(report.next)).toBeNull();
});

it('shows the corrected edition on resume and flags a broken report instead of inventing evidence', async () => {
  const result = [
    report,
    { ...report, revision: 3, previous: 2, kind: 'correction', title: '수량 정정' },
    { ...report, sections: [] },
  ];
  show(inbox + '/ssd', () => json(result.shift()));
  expect(await screen.findByText(title)).toBeInTheDocument();
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(await screen.findByText('수량 정정')).toBeInTheDocument();
  expect(screen.getByText('정정')).toBeInTheDocument();
  expect(screen.getByText('3판')).toBeInTheDocument();
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(await screen.findByRole('alert')).toHaveTextContent('불러오지 못했어요');
  expect(screen.queryByText('수량 정정')).toBeNull();
});
