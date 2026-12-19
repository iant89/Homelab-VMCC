import type { AppSettings } from '../../shared/types.js';
import { JsonStore } from './store.js';

export const settingsStore = new JsonStore<AppSettings>('settings.json', { refreshIntervalSec: 60, urlTemplates: [] });
