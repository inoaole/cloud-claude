// The app's one user lives in Korea, and "today", night (22:00–06:00) and the briefing's
// morning are all Korean local time. Pin it so tests read the same on a UTC CI runner.
process.env.TZ = 'Asia/Seoul';
import '@testing-library/jest-dom/vitest';
