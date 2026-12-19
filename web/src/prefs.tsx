import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ThemeProvider, type Density, type ThemePreference } from '@enterprise-ui/react';

interface Prefs { theme: ThemePreference; density: Density }
interface PrefsApi extends Prefs { setTheme(t: ThemePreference): void; setDensity(d: Density): void }
const KEY = 'vmcc.prefs';
const Ctx = createContext<PrefsApi>(null as never);
export const usePrefs = () => useContext(Ctx);

function load(): Prefs {
  try { return { theme: 'dark', density: 'cozy', ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch { return { theme: 'dark', density: 'cozy' }; }
}

/** Theme and density preferences (stored in the browser) feeding the library's ThemeProvider. */
export function PrefsProvider({ children }: { children: ReactNode }) {
  const [p, setP] = useState<Prefs>(load);
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(p)), [p]);
  return (
    <Ctx.Provider value={{ ...p, setTheme: (theme) => setP((x) => ({ ...x, theme })), setDensity: (density) => setP((x) => ({ ...x, density })) }}>
      <ThemeProvider theme={p.theme} density={p.density} style={{ minHeight: '100%' }}>{children}</ThemeProvider>
    </Ctx.Provider>
  );
}
