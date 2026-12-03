import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

vi.mock('./screens/Home', () => ({ Home: () => <div>HOME</div> }));
vi.mock('./screens/Code', () => ({ Code: () => <div>CODE</div> }));
vi.mock('./screens/Stocks', () => ({ Stocks: () => <div>STOCKS</div> }));
vi.mock('./screens/Me', () => ({ Me: () => <div>ME</div> }));
vi.mock('./screens/Machines', () => ({ Machines: () => <div>MACHINES</div> }));
vi.mock('./screens/DeviceConsole', () => ({ DeviceConsole: () => <div>CONSOLE</div> }));
vi.mock('./screens/StocksBriefing', () => ({ StocksBriefing: () => <div>BRIEFING</div> }));
import { AuthedRoutes } from './App';

const at = (path: string) => render(
  <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AuthedRoutes /></MemoryRouter>,
);

describe('routes', () => {
  it.each([
    ['/', 'HOME'], ['/code', 'CODE'], ['/stocks', 'STOCKS'], ['/me', 'ME'],
    ['/today', 'HOME'], ['/timeline', 'HOME'], ['/projects/x', 'HOME'], ['/market', 'STOCKS'], ['/settings', 'ME'],
    ['/stocks/briefing', 'BRIEFING'], ['/machines', 'MACHINES'], ['/nowhere', 'HOME'],
  ])('%s shows %s', (path, text) => {
    at(path);
    expect(screen.getByText(text)).toBeInTheDocument();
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
