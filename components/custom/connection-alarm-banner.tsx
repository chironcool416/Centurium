'use client';

import { useSyncExternalStore } from 'react';
import { WifiOff, Volume2, VolumeX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ALARM_MAX_MS, ALARM_REPEAT_MS, getAlarmState, getIdleAlarmState, silenceAlarm, subscribeAlarm } from '@/lib/connection-alarm';

/** Red banner shown while the connection alarm is up, with a Silence button. */
export function ConnectionAlarmBanner({ className }: { className?: string }) {
  const alarm = useSyncExternalStore(subscribeAlarm, getAlarmState, getIdleAlarmState);
  if (!alarm.active) return null;
  const time = new Date(alarm.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-red-500/80 bg-red-950/90 p-4 shadow-lg backdrop-blur-md',
        className
      )}
    >
      <div className="flex items-center gap-3">
        <WifiOff className="h-6 w-6 shrink-0 text-red-400" />
        <div>
          <div className="text-base font-semibold text-red-200">{alarm.message}</div>
          <div className="flex items-center gap-1 text-sm text-red-100/80">
            At {time} ·{' '}
            {alarm.sounding ? (
              <>
                <Volume2 className="h-3.5 w-3.5" /> alarm sounding every {ALARM_REPEAT_MS / 1000} s
              </>
            ) : (
              <>alarm stopped after {ALARM_MAX_MS / 60000} min</>
            )}
          </div>
        </div>
      </div>
      <Button variant="destructive" size="sm" onClick={silenceAlarm}>
        <VolumeX className="mr-1.5 h-4 w-4" /> {alarm.sounding ? 'Silence' : 'Dismiss'}
      </Button>
    </div>
  );
}
