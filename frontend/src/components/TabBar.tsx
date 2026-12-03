import { NavLink } from 'react-router-dom';
import { TABS } from '../lib/tabs';
import styles from './TabBar.module.css';

/** The icon-only white pill (mockup .tabs). The active tab gets a fill and filled glyph parts. */
export function TabBar() {
  return (
    <nav className={styles.tabs} aria-label="탭">
      {TABS.map(({ path, label, Icon }) => (
        <NavLink
          key={path}
          to={path}
          end={path === '/'}
          aria-label={label}
          className={({ isActive }) => `${styles.tab} ${isActive ? styles.on : ''}`}
        >
          <Icon />
        </NavLink>
      ))}
    </nav>
  );
}
