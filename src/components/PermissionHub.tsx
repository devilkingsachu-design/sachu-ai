import { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ShieldCheck } from 'lucide-react';
import type { PermissionStatus } from '../types/assistant';

interface PermissionHubProps {
  onNotice: (message: string) => void;
  onEnableOverlay: () => void;
}

interface PermissionEntry {
  key: keyof PermissionStatus;
  title: string;
  description: string;
  action: () => void;
}

const DEFAULT_STATUS: PermissionStatus = {
  accessibility: false,
  notifications: false,
  allFiles: false,
  writeSettings: false,
  overlay: false,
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
export function PermissionHub({ onNotice, onEnableOverlay }: PermissionHubProps) {
  const [status, setStatus] = useState<PermissionStatus>(() => readLiveStatus());
  const hasBridge = Boolean(window.AndroidBridge);

  const refreshStatus = useCallback(() => {
    setStatus(readLiveStatus());
  }, []);

  useEffect(() => {
    const onFocus = () => refreshStatus();
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
    };
  }, [refreshStatus]);

  const invoke = (
    methodExists: boolean,
    callBridge: () => void,
    fallbackMsg: string
  ) => {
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
  };

  const entries: PermissionEntry[] = [
    {
      key: 'accessibility',
      title: 'Accessibility Screen Pilot',
      description: 'Cross-app navigation, scrolling, tapping, and text input automation.',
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
      action: () =>
        invoke(
          typeof window.AndroidBridge?.openWriteSettings === 'function',
          () => window.AndroidBridge?.openWriteSettings?.(),
          'Install the Android APK to grant Modify System Settings.'
        ),
    },
    {
      key: 'overlay',
      title: 'Display Over Other Apps',
      description: 'Render the floating holographic orb over every app.',
      action: () => {
        onEnableOverlay();
        window.setTimeout(refreshStatus, 1000);
      },
    },
    {
      key: 'batteryOptimization',
      title: 'Battery Optimization Exemption',
      description: 'Keep Sachu AI alive in the background without aggressive sleep.',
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
      action: () =>
        invoke(
          typeof window.AndroidBridge?.requestAllRuntimePermissions === 'function',
          () => window.AndroidBridge?.requestAllRuntimePermissions?.(),
          'Install the Android APK to request the full runtime permission bundle.'
        ),
    },
  ];

  const grantedCount = entries.filter((e) => status[e.key]).length;

  return (
    <section className="rounded-2xl border border-cyan-400/25 bg-[#0E1218] p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
          <div>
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
        <button
          type="button"
          onClick={refreshStatus}
          aria-label="Refresh permission statuses"
          className="inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-white/15 bg-black/50 text-slate-300 transition-colors hover:border-cyan-300/50 hover:text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="mt-4 space-y-2.5">
        {entries.map((entry) => {
          const granted = status[entry.key];
          return (
            <div
              key={entry.key}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/45 px-3.5 py-3"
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
    </section>
  );
}
