'use client';

import { Activity } from 'lucide-react';
import type { RealtimeConnectionState } from './use-realtime';

export function RealtimeBadge({
  state,
  label = 'Realtime SSE',
}: {
  state: RealtimeConnectionState;
  label?: string;
}) {
  const isLive = state === 'live';
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${
        isLive
          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
          : 'border-amber-200 bg-amber-50 text-amber-800'
      }`}
    >
      <span
        className={`h-2 w-2 rounded-full ${
          isLive ? 'bg-emerald-500 animate-pulse' : 'bg-amber-500'
        }`}
      />
      <Activity className="h-3 w-3" />
      {label}: {isLive ? 'En vivo (<500ms)' : 'Sincronizando...'}
    </span>
  );
}
