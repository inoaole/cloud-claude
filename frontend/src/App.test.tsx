import { render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./screens/Home', () => ({ Home: () => <div>HOME</div> }));
vi.mock('./screens/Code', () => ({ Code: () => <div>CODE</div> }));
vi.mock('./screens/Stocks', () => ({ Stocks: () => <div>STOCKS</div> }));
vi.mock('./screens/Me', () => ({ Me: () => <div>ME</div> }));
vi.mock('./screens/Machines', () => ({ Machines: () => <div>MACHINES</div> }));
vi.mock('./screens/DeviceConsole', () => ({ DeviceConsole: () => <div>CONSOLE</div> }));
vi.mock('./screens/StocksBriefing', () => ({ StocksBriefing: () => <div>BRIEFING</div> }));
vi.mock('./screens/Verdicts', () => ({ Verdicts: () => <div>VERDICTS</div>, VerdictDetail: () => { const { pathname } = useLocation(); return <div>DETAIL {pathname}</div>; } }));
vi.mock('./screens/StockScreen', () => ({ StockScreen: () => <div>STOCK</div> }));
import { AuthedRoutes } from './App';

const at = (path: string) => render(
  <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AuthedRoutes /></MemoryRouter>,
);

describe('routes', () => {
  it.each([
    ['/', 'HOME'], ['/code', 'CODE'], ['/stocks', 'STOCKS'], ['/me', 'ME'],
    ['/today', 'HOME'], ['/timeline', 'HOME'], ['/projects/x', 'HOME'], ['/market', 'STOCKS'], ['/settings', 'ME'],
    ['/stocks/briefing', 'BRIEFING'], ['/machines', 'MACHINES'], ['/nowhere', 'HOME'],
    ['/stocks/verdicts', 'VERDICTS'], ['/verdicts', 'VERDICTS'], ['/stocks/NVDA', 'STOCK'],
  ])('%s shows %s', (path, text) => {
    at(path);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('an old push link keeps its id', () => {
    at('/verdicts/prop%3A01JABC');
    expect(screen.getByText('DETAIL /stocks/verdicts/prop%3A01JABC')).toBeInTheDocument();
  });

  it('주식 is the active tab on the verdict list', () => {
    at('/stocks/verdicts');
    expect(screen.getByRole('link', { name: '주식' })).toHaveAttribute('aria-current', 'page');
  });

  it('device console stays full-screen without the tab bar', () => {
    at('/machines/hub');
    expect(screen.getByText('CONSOLE')).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('the tabs show on a tab screen', () => {
    at('/code');
    expect(screen.getByRole('navigation')).toBeInTheDocument();
  });
});
