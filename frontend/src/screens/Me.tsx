import { useEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Character, CHARACTER_COLORS, type CharacterColor } from '../components/Character';
import { IconChart, IconMac, IconPlus, IconTerm } from '../components/icons';
import { getDevices, getHealth, logout, type Device } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useMe } from '../lib/me';
import { usePushToggle } from '../lib/push';
import styles from './Me.module.css';

const COLOR_NAME: Record<CharacterColor, string> = { butter: '노랑', sky: '하늘', mint: '민트', peach: '복숭아', lilac: '라일락' };

const ABILITIES = [
  { Icon: IconMac, title: '내 기기에서 찾아오기', sub: '파일 · 상태 · 돌고 있는 것' },
  { Icon: IconTerm, title: '코드 고치고 올리기', sub: '뒤에서 돌고 끝나면 알려줘요' },
  { Icon: IconChart, title: '주식 브리핑', sub: '매일 06:30' },
  { Icon: IconPlus, title: '새로 가르치기', sub: '말로 설명하면 직접 만들어 붙여요 · 준비 중', ink: true },
];

/** 나 (mockup "ME"): the assistant made mine — name and color — what it can do, my devices,
    notifications, version and lock. */
export function Me() {
  const { name, color, save } = useMe();
  const { signOut } = useAuth();
  const push = usePushToggle();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const [nameError, setNameError] = useState('');
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const { hash } = useLocation();
  // The home bell links to #notifications; it sits below the fold, so bring it into view once the
  // device list (which pushes it down) has loaded.
  useEffect(() => {
    if (hash === '#notifications' && devices) document.getElementById('notifications')?.scrollIntoView({ block: 'start' });
  }, [hash, devices]);

  useEffect(() => {
    let alive = true;
    getDevices().then((d) => { if (alive) setDevices(d); }).catch(() => { if (alive) setDevices([]); });
    getHealth().then((h) => { if (alive) setVersion(h.ok ? (h.version ?? null) : null); });
    return () => { alive = false; };
  }, []);
  useEffect(() => { if (editing) inputRef.current?.focus(); }, [editing]);

  async function commitName() {
    if (!editing) return;
    setEditing(false);
    if (draft.trim() === name) return;
    try {
      await save({ name: draft.trim() });
      setNameError('');
    } catch {
      setNameError('이름은 1–12자로 해주세요.');
    }
  }

  return (
    <>
      <header className={styles.head}>
        <Character color={color} size={104} label={name} />
        {editing ? (
          <input
            ref={inputRef}
            className={styles.nameInput}
            aria-label="이름"
            value={draft}
            maxLength={24}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void commitName(); } }}
          />
        ) : (
          <button type="button" className={styles.name} aria-label={`이름 바꾸기: ${name}`} onClick={() => { setDraft(name); setEditing(true); }}>
            {name}
          </button>
        )}
        {nameError && <p className={styles.err}>{nameError}</p>}
        <div className={styles.cols}>
          {CHARACTER_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              className={`${styles.sw} ${c === color ? styles.on : ''}`}
              aria-label={`색: ${COLOR_NAME[c]}`}
              aria-pressed={c === color}
              onClick={() => { void save({ color: c }).catch(() => {}); }}
            >
              <Character color={c} size={29} />
            </button>
          ))}
        </div>
      </header>

      <section aria-label="할 수 있는 일">
        <h2 className={styles.lab}>할 수 있는 일</h2>
        <ul className={styles.card}>
          {ABILITIES.map(({ Icon, title, sub, ink }) => (
            <li key={title} className={`${styles.row} ${styles.withTile}`}>
              <span className={`${styles.tile} ${ink ? styles.ink : ''}`}><Icon /></span>
              <span className={styles.x}><b>{title}</b><span>{sub}</span></span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-label="내 기기">
        <h2 className={styles.lab}>내 기기</h2>
        <div className={styles.card}>
          {devices?.length === 0 && <p className={styles.row}><span className={styles.x}><span>기기 목록을 받지 못했어요.</span></span></p>}
          {devices?.map((d) => (
            <Link key={d.id} to={`/machines/${encodeURIComponent(d.id)}`} state={{ label: d.label }} className={styles.row}>
              <span className={styles.x}><b>{d.label}</b><span>{d.status === 'online' ? d.id : d.detail ?? '연결 안 됨'}</span></span>
              <span className={styles.v}>
                {d.status === 'online' ? <><i className={styles.dot} />연결됨</> : d.status === 'disabled' ? '꺼둠' : '안 보임'}
              </span>
            </Link>
          ))}
        </div>
      </section>

      <section aria-label="알림" id="notifications">
        <h2 className={styles.lab}>알림</h2>
        <div className={styles.card}>
          <button type="button" className={styles.row} onClick={push.canEnable ? push.enable : undefined} disabled={!push.canEnable}>
            <span className={styles.x}><b>Task finished</b><span>뒤에서 돈 작업이 끝나거나 실패하면</span></span>
            <span className={styles.v}>{push.label}</span>
          </button>
        </div>
      </section>

      <footer className={styles.foot}>
        <span>{version ? `허브 v${version}` : '허브에 못 붙었어요'}</span>
        <button type="button" className={styles.lock} onClick={async () => { await logout(); signOut(); }}>잠그기</button>
      </footer>
    </>
  );
}
