import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Play, RefreshCw, ShieldCheck, Square } from 'lucide-react';
import type { PermissionStatus } from '../types/assistant';

interface PermissionHubProps {
  onNotice: (message: string) => void;
}

interface PermissionEntry {
  key: keyof PermissionStatus;
  title: string;
  description: string;
  hasBridgeMethod: () => boolean;
  action: () => void;
}

const DEFAULT_STATUS: PermissionStatus = {
  accessibility: false,
  notifications: false,
  allFiles: false,
  writeSettings: false,
  batteryOptimization: false,
  runtime: false,
};

function readLiveStatus(): PermissionStatus {
  const raw = window.AndroidBridge?.getPermissionStatusJson?.();
  if (!raw) return DEFAULT_STATUS;
  try {
    return { ...DEFAULT_STATUS, ...(JSON.parse(raw) as Partial<PermissionStatus>) };
  } catch {
    return DEFAULT_STATUS;
  }
}

/**
 * Expanded All-Access Permission Hub checklist inside SACHU EVO HOME -> SETTINGS.
 */
export function PermissionHub({ onNotice }: PermissionHubProps) {
  const [status, setStatus] = useState<PermissionStatus>(() => readLiveStatus());
  const [grantAllActive, setGrantAllActive] = useState(false);
  const [activeStepKey, setActiveStepKey] = useState<keyof PermissionStatus | null>(null);
  const [remainingCount, setRemainingCount] = useState(0);

  const hasBridge = Boolean(window.AndroidBridge);
  const grantAllActiveRef = useRef(false);
  const queueRef = useRef<Array<keyof PermissionStatus>>([]);
  const waitingForReturnRef = useRef(false);
  const advanceTimerRef = useRef<number | null>(null);

  const refreshStatus = useCallback(() => {
    const latest = readLiveStatus();
    setStatus(latest);
    return latest;
  }, []);

  const invoke = useCallback(
    (methodExists: boolean, callBridge: () => void, fallbackMsg: string) => {
      if (methodExists) {
        try {
          callBridge();
        } catch (err) {
          const msg = err instanceof Error ? err.message : fallbackMsg;
          onNotice(msg);
        }
        window.setTimeout(refreshStatus, 1000);
      } else {
        onNotice(fallbackMsg);
      }
    },
    [onNotice, refreshStatus]
  );

  const entries = useMemo<PermissionEntry[]>(
    () => [
      {
        key: 'accessibility',
        title: 'Accessibility Screen Pilot',
        description: 'Cross-app navigation, scrolling, tapping, and text input automation.',
        hasBridgeMethod: () => typeof window.AndroidBridge?.openAccessibilitySettings === 'function',
        action: () =>
          invoke(
            typeof window.AndroidBridge?.openAccessibilitySettings === 'function',
            () => window.AndroidBridge?.openAccessibilitySettings?.(),
            'Install the Android APK to enable Accessibility Screen Pilot.'
          ),
      },
      {
        key: 'notifications',
        title: 'Notification & Mail Listener',
        description: 'Read and reply to WhatsApp, Gmail, Telegram, and SMS notifications.',
        hasBridgeMethod: () => typeof window.AndroidBridge?.openNotificationAccessSettings === 'function',
        action: () =>
          invoke(
            typeof window.AndroidBridge?.openNotificationAccessSettings === 'function',
            () => window.AndroidBridge?.openNotificationAccessSettings?.(),
            'Install the Android APK to grant Notification & Mail Listener access.'
          ),
      },
      {
        key: 'allFiles',
        title: 'All Files & Storage Manager',
        description: 'Scan junk, duplicates, old APKs, and large files across storage.',
        hasBridgeMethod: () => typeof window.AndroidBridge?.openAllFilesAccessSettings === 'function',
        action: () =>
          invoke(
            typeof window.AndroidBridge?.openAllFilesAccessSettings === 'function',
            () => window.AndroidBridge?.openAllFilesAccessSettings?.(),
            'Install the Android APK to grant All Files access.'
          ),
      },
      {
        key: 'writeSettings',
        title: 'Modify System Settings',
        description: 'Adjust screen brightness and hardware setting controls directly.',
        hasBridgeMethod: () => typeof window.AndroidBridge?.openWriteSettings === 'function',
        action: () =>
          invoke(
            typeof window.AndroidBridge?.openWriteSettings === 'function',
            () => window.AndroidBridge?.openWriteSettings?.(),
            'Install the Android APK to grant Modify System Settings.'
          ),
      },
      {
        key: 'batteryOptimization',
        title: 'Battery Optimization Exemption',
        description: 'Keep Sachu AI alive in the background without aggressive sleep.',
        hasBridgeMethod: () =>
          typeof window.AndroidBridge?.requestIgnoreBatteryOptimizations === 'function',
        action: () =>
          invoke(
            typeof window.AndroidBridge?.requestIgnoreBatteryOptimizations === 'function',
            () => window.AndroidBridge?.requestIgnoreBatteryOptimizations?.(),
            'Install the Android APK to disable battery optimization for Sachu AI.'
          ),
      },
      {
        key: 'runtime',
        title: 'Runtime Permissions Bundle',
        description: 'Mic, Camera, Contacts, SMS, Phone/Call Log, Calendar, Location, Bluetooth.',
        hasBridgeMethod: () => typeof window.AndroidBridge?.requestAllRuntimePermissions === 'function',
        action: () =>
          invoke(
            typeof window.AndroidBridge?.requestAllRuntimePermissions === 'function',
            () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
            'Install the Android APK to request the full runtime permission bundle.'
          ),
      },
    ],
    [invoke]
  );

  const stopGrantAll = useCallback((notice?: string) => {
    if (advanceTimerRef.current !== null) {
      window.clearTimeout(advanceTimerRef.current);
      advanceTimerRef.current = null;
    }
    grantAllActiveRef.current = false;
    waitingForReturnRef.current = false;
    queueRef.current = [];
    setGrantAllActive(false);
    setActiveStepKey(null);
    setRemainingCount(0);
    if (notice) onNotice(notice);
  }, [onNotice]);

  const launchNextInQueue = useCallback(
    (latest: PermissionStatus) => {
      // Filter out any permissions already granted
      const filtered = queueRef.current.filter((key) => !latest[key]);
      queueRef.current = filtered;

      while (queueRef.current.length > 0) {
        const nextKey = queueRef.current[0];
        const entry = entries.find((e) => e.key === nextKey);
        if (!entry || !entry.hasBridgeMethod()) {
          queueRef.current = queueRef.current.slice(1);
          continue;
        }
        // Remove this step now so returning without granting advances instead of looping forever
        queueRef.current = queueRef.current.slice(1);
        setActiveStepKey(nextKey);
        setRemainingCount(queueRef.current.length);
        waitingForReturnRef.current = true;
        entry.action();
        return;
      }

      const totalGranted = entries.filter((e) => latest[e.key]).length;
      stopGrantAll(
        totalGranted === entries.length
          ? `All ${entries.length} permissions granted.`
          : `Setup complete — ${totalGranted} of ${entries.length} permissions granted.`
      );
    },
    [entries, stopGrantAll]
  );

  const handleStartGrantAll = useCallback(() => {
    if (grantAllActiveRef.current) {
      stopGrantAll('Sequential permission setup stopped.');
      return;
    }
    if (!window.AndroidBridge) {
      onNotice('Install the Android APK to grant permissions sequentially.');
      return;
    }

    const latest = refreshStatus();
    const ungranted = entries.filter((e) => !latest[e.key]).map((e) => e.key);
    if (ungranted.length === 0) {
      onNotice(`All ${entries.length} permissions are already granted.`);
      return;
    }

    grantAllActiveRef.current = true;
    queueRef.current = ungranted;
    setGrantAllActive(true);
    setRemainingCount(ungranted.length - 1);
    launchNextInQueue(latest);
  }, [entries, launchNextInQueue, onNotice, refreshStatus, stopGrantAll]);

  useEffect(() => {
    const handleReturn = () => {
      if (document.visibilityState === 'hidden') return;
      refreshStatus();
      if (!grantAllActiveRef.current || !waitingForReturnRef.current) return;

      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
      }
      waitingForReturnRef.current = false;
      advanceTimerRef.current = window.setTimeout(() => {
        advanceTimerRef.current = null;
        if (!grantAllActiveRef.current) return;
        const fresh = refreshStatus();
        launchNextInQueue(fresh);
      }, 450);
    };

    window.addEventListener('focus', handleReturn);
    document.addEventListener('visibilitychange', handleReturn);
    return () => {
      window.removeEventListener('focus', handleReturn);
      document.removeEventListener('visibilitychange', handleReturn);
      if (advanceTimerRef.current !== null) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }
    };
  }, [launchNextInQueue, refreshStatus]);

  const grantedCount = entries.filter((e) => status[e.key]).length;
  const allGranted = grantedCount === entries.length;
  const activeStepTitle = activeStepKey
    ? entries.find((e) => e.key === activeStepKey)?.title ?? ''
    : '';

  return (
    <section className="rounded-2xl border border-cyan-400/25 bg-[#0E1218] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
          <div className="min-w-0">
            <h2 className="text-xs font-semibold tracking-[0.18em] text-white">
              ALL-ACCESS PERMISSION HUB
            </h2>
            <p className="mt-1 text-xs text-slate-400">
              {hasBridge
                ? `${grantedCount} of ${entries.length} permissions active on this device.`
                : 'Preview mode — connect inside the Android APK to grant live device permissions.'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {allGranted && hasBridge ? (
            <span className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-teal-400/40 bg-teal-500/15 px-3 text-[10.5px] font-semibold tracking-[0.14em] text-teal-300">
              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
              ALL GRANTED
            </span>
          ) : (
            <button
              type="button"
              onClick={handleStartGrantAll}
              className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-[10.5px] font-semibold tracking-[0.14em] transition-colors ${
                grantAllActive
                  ? 'border border-amber-300/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                  : 'bg-cyan-400 text-black hover:bg-cyan-300'
              }`}
            >
              {grantAllActive ? (
                <>
                  <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                  <span>STOP</span>
                </>
              ) : (
                <>
                  <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                  <span>GRANT ALL</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={refreshStatus}
            aria-label="Refresh permission statuses"
            className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/15 bg-black/50 text-slate-300 transition-colors hover:border-cyan-300/50 hover:text-white"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {grantAllActive && (
        <div
          role="status"
          className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-cyan-400/30 bg-cyan-950/30 px-3.5 py-2 text-[11px] text-cyan-100"
        >
          <span>
            Guiding setup: <strong className="font-semibold text-white">{activeStepTitle}</strong>
            {remainingCount > 0 ? ` (${remainingCount} more queued on return)` : ' (last step)'}
          </span>
        </div>
      )}

      <div className="mt-4 space-y-2.5">
        {entries.map((entry) => {
          const granted = status[entry.key];
          const isCurrent = grantAllActive && activeStepKey === entry.key;
          return (
            <div
              key={entry.key}
              className={`flex items-center justify-between gap-3 rounded-xl border px-3.5 py-3 ${
                isCurrent
                  ? 'border-cyan-300/55 bg-cyan-950/20'
                  : 'border-white/10 bg-black/45'
              }`}
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-white">{entry.title}</span>
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold tracking-[0.12em] ${
                      granted
                        ? 'border-teal-400/40 bg-teal-500/15 text-teal-300'
                        : hasBridge
                          ? 'border-amber-300/35 bg-amber-500/12 text-amber-200'
                          : 'border-white/15 bg-white/5 text-slate-400'
                    }`}
                  >
                    {granted ? 'GRANTED' : hasBridge ? 'REQUIRED' : 'APK'}
                  </span>
                </div>
                <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                  {entry.description}
                </p>
              </div>
              <button
                type="button"
                onClick={entry.action}
                className={`h-8 shrink-0 cursor-pointer rounded-lg px-3 text-[10.5px] font-semibold tracking-[0.14em] transition-colors ${
                  granted
                    ? 'border border-white/15 bg-white/5 text-slate-300 hover:border-white/30 hover:text-white'
                    : 'bg-cyan-400 text-black hover:bg-cyan-300'
                }`}
              >
                {granted ? 'MANAGE' : 'GRANT'}
              </button>
            </div>
          );
        })}
      </div>

      <div className="mt-4 rounded-xl border border-white/10 bg-black/35 px-3.5 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[10.5px] font-semibold tracking-[0.16em] text-cyan-200">
            AUTONOMOUS AGENT PERMISSIONS
          </span>
          <button
            type="button"
            onClick={() =>
              invoke(
                typeof window.AndroidBridge?.requestAllRuntimePermissions === 'function',
                () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
                'Install the Android APK to request these runtime permissions.'
              )
            }
            className="h-6 cursor-pointer rounded-md border border-cyan-400/35 bg-cyan-500/10 px-2.5 text-[9.5px] font-semibold tracking-[0.14em] text-cyan-200 transition-colors hover:bg-cyan-500/20"
          >
            REQUEST ALL
          </button>
        </div>
        <div className="mt-2.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {(
            [
              {
                key: 'callPhone',
                label: 'CALL_PHONE (Speakerphone relay)',
                grant: () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
              },
              {
                key: 'readContacts',
                label: 'READ_CONTACTS (Contact lookup)',
                grant: () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
              },
              {
                key: 'camera',
                label: 'CAMERA (Direct gallery capture)',
                grant: () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
              },
              {
                key: 'modifyAudioSettings',
                label: 'MODIFY_AUDIO_SETTINGS (Speakerphone)',
                grant: () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
              },
              {
                key: 'readPhoneState',
                label: 'READ_PHONE_STATE (Call answer detection)',
                grant: () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
              },
              {
                key: 'overlay',
                label: 'SYSTEM_ALERT_WINDOW (Hologram overlay)',
                grant: () => window.AndroidBridge?.openOverlaySettings?.(),
              },
              {
                key: 'fineLocation',
                label: 'ACCESS_FINE_LOCATION (GPS reminders)',
                grant: () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
              },
              {
                key: 'backgroundLocation',
                label: 'ACCESS_BACKGROUND_LOCATION (Geofencing)',
                grant: () => window.AndroidBridge?.requestBackgroundLocationPermission?.(),
              },
              {
                key: 'exactAlarm',
                label: 'SCHEDULE_EXACT_ALARM (Timed reminders)',
                grant: () => window.AndroidBridge?.openExactAlarmSettings?.(),
              },
              {
                key: 'postNotifications',
                label: 'POST_NOTIFICATIONS (Reminder alerts)',
                grant: () => window.AndroidBridge?.openAppNotificationSettings?.(),
              },
            ] as const
          ).map((perm) => {
            const ok = Boolean(status[perm.key]);
            return (
              <div
                key={perm.key}
                className="flex items-center justify-between gap-2 rounded-lg border border-white/8 bg-black/45 px-2.5 py-1.5"
              >
                <span className="truncate text-[10.5px] text-slate-300">{perm.label}</span>
                {!ok && hasBridge ? (
                  <button
                    type="button"
                    onClick={() =>
                      invoke(
                        true,
                        perm.grant,
                        `Install the Android APK to grant ${perm.key}.`
                      )
                    }
                    className="shrink-0 cursor-pointer rounded-full border border-cyan-400/40 bg-cyan-500/15 px-1.5 py-0.5 text-[8.5px] font-semibold tracking-[0.1em] text-cyan-200 hover:bg-cyan-500/25"
                  >
                    GRANT
                  </button>
                ) : (
                  <span
                    className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[8.5px] font-semibold tracking-[0.1em] ${
                      ok
                        ? 'border-teal-400/40 bg-teal-500/15 text-teal-300'
                        : hasBridge
                          ? 'border-amber-300/35 bg-amber-500/12 text-amber-200'
                          : 'border-white/15 bg-white/5 text-slate-400'
                    }`}
                  >
                    {ok ? 'GRANTED' : hasBridge ? 'REQUIRED' : 'APK'}
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
