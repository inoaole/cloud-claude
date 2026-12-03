import { createContext, type ReactNode, useCallback, useContext, useEffect, useState } from 'react';
import { getMe, updateMe, type CharacterColor, type MeSettings } from './api';

interface MeContext extends MeSettings {
  /** Saves on the hub; rejects (and keeps the old value) when the hub refuses it. */
  save: (patch: Partial<MeSettings>) => Promise<void>;
}

const DEFAULTS: MeSettings = { name: '자비스', color: 'butter' };
const Ctx = createContext<MeContext>({ ...DEFAULTS, save: async () => {} });

/** The assistant's name and color, shared by every character on every screen. */
export function MeProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<MeSettings>(DEFAULTS);
  useEffect(() => {
    let alive = true;
    getMe().then((m) => { if (alive) setMe(m); }).catch(() => { /* keep defaults */ });
    return () => { alive = false; };
  }, []);
  const save = useCallback(async (patch: Partial<MeSettings>) => {
    const next = await updateMe(patch);
    setMe((prev) => ({ ...prev, ...next }));
  }, []);
  return <Ctx.Provider value={{ ...me, save }}>{children}</Ctx.Provider>;
}

export const useMe = () => useContext(Ctx);
export type { CharacterColor };
