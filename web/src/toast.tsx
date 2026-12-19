import { useMemo } from 'react';
import { useToast as useLibraryToast, type Tone } from '@enterprise-ui/react';

type Kind = 'info' | 'success' | 'error' | 'progress';
const TONE: Record<Kind, Tone> = { info: 'information', success: 'success', error: 'error', progress: 'information' };

/**
 * Thin adapter over the library's toasts. A `progress` toast stays until it is replaced
 * (pass its id as `replaceId`) with the outcome.
 */
export function useToast() {
  const t = useLibraryToast();
  return useMemo(() => ({
    show(kind: Kind, title: string, detail?: string, replaceId?: string): string {
      return t.show({ id: replaceId, title, description: detail, tone: TONE[kind], duration: kind === 'progress' ? 0 : kind === 'error' ? 10000 : undefined });
    },
    dismiss: t.dismiss,
  }), [t]);
}
