import { useEffect, useState } from 'react';
import {
  BatteryCharging,
  Check,
  CloudSun,
  Flame,
  Footprints,
  HardDrive,
  Pencil,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { STORAGE_KEYS } from '../config/branding';
import type { DeviceStatus, FitnessTelemetry } from '../types/assistant';

const DEFAULT_PREVIEW_STEPS = 4820;

interface TelemetrySnapshot {
  batteryLabel: string;
  storageLabel: string;
  networkLabel: string;
  online: boolean;
  weatherLabel: string;
  steps: number;
  calories: number;
  fitnessSource: 'native' | 'preview';
}

function readPreviewSteps(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.MANUAL_STEPS);
    if (raw !== null) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_PREVIEW_STEPS;
}

function readFitnessTelemetry(): { steps: number; calories: number; source: 'native' | 'preview' } {
  if (typeof window !== 'undefined' && window.AndroidBridge?.getFitnessTelemetry) {
    try {
      const parsed = JSON.parse(window.AndroidBridge.getFitnessTelemetry()) as FitnessTelemetry;
      const steps = Math.max(0, Math.round(Number(parsed.steps) || 0));
      const calories =
        typeof parsed.calories === 'number' && Number.isFinite(parsed.calories)
          ? Math.max(0, Math.round(parsed.calories))
          : Math.round(steps * 0.04);
      return { steps, calories, source: 'native' };
    } catch {
      // Fall through to preview fallback
    }
  }
  const steps = readPreviewSteps();
  return { steps, calories: Math.round(steps * 0.04), source: 'preview' };
}

function weatherCodeLabel(code: number): string {
  if (code === 0) return 'Clear';
  if (code <= 3) return 'Cloudy';
  if (code <= 49) return 'Fog';
  if (code <= 69) return 'Rain';
  if (code <= 79) return 'Snow';
  if (code <= 99) return 'Storm';
  return 'Fair';
}

function formatFreeGb(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / (1024 * 1024))} MB`;
}

/**
 * Sleek translucent system & fitness telemetry HUD bar displayed beneath the top header
 * when toggled by the top-right expand/collapse icon.
 */
export function TelemetryBar() {
  const [data, setData] = useState<TelemetrySnapshot>(() => {
    const fitness = readFitnessTelemetry();
    return {
      batteryLabel: '—',
      storageLabel: '—',
      networkLabel: navigator.onLine ? 'Online' : 'Offline',
      online: navigator.onLine,
      weatherLabel: '—',
      steps: fitness.steps,
      calories: fitness.calories,
      fitnessSource: fitness.source,
    };
  });
  const [editingSteps, setEditingSteps] = useState(false);
  const [stepDraft, setStepDraft] = useState('');

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      let batteryLabel = '—';
      let storageLabel = '—';
      let networkLabel = navigator.onLine ? 'Online' : 'Offline';
      const online = navigator.onLine;
      let lat: number | undefined;
      let lng: number | undefined;
      const fitness = readFitnessTelemetry();

      // 1. Prefer native AndroidBridge telemetry when running inside the APK
      if (window.AndroidBridge?.getDeviceStatusJson) {
        try {
          const parsed = JSON.parse(window.AndroidBridge.getDeviceStatusJson()) as DeviceStatus;
          if (parsed.batteryPct >= 0) {
            batteryLabel = `${parsed.batteryPct}%${parsed.charging ? ' ⚡' : ''}`;
          }
          if (typeof parsed.freeStorageGb === 'number' && parsed.freeStorageGb >= 0) {
            storageLabel = `${parsed.freeStorageGb.toFixed(1)} GB`;
          }
          if (parsed.networkType) {
            networkLabel = parsed.networkType;
          }
          lat = parsed.location?.lat;
          lng = parsed.location?.lng;
        } catch {
          // Fall back to web APIs below
        }
      }

      // 2. Web API fallbacks for browser preview
      if (batteryLabel === '—') {
        try {
          const nav = navigator as Navigator & {
            getBattery?: () => Promise<{ level: number; charging: boolean }>;
          };
          if (nav.getBattery) {
            const b = await nav.getBattery();
            batteryLabel = `${Math.round(b.level * 100)}%${b.charging ? ' ⚡' : ''}`;
          }
        } catch {
          // Not supported
        }
      }

      if (storageLabel === '—') {
        try {
          if (navigator.storage?.estimate) {
            const est = await navigator.storage.estimate();
            if (typeof est.quota === 'number' && typeof est.usage === 'number') {
              storageLabel = formatFreeGb(Math.max(0, est.quota - est.usage));
            }
          }
        } catch {
          // Not supported
        }
      }

      if (!window.AndroidBridge?.getDeviceStatusJson) {
        const conn = (navigator as Navigator & {
          connection?: { effectiveType?: string; type?: string };
        }).connection;
        if (!online) {
          networkLabel = 'Offline';
        } else if (conn?.type && conn.type !== 'unknown') {
          networkLabel = conn.type.toUpperCase();
        } else if (conn?.effectiveType) {
          networkLabel = conn.effectiveType.toUpperCase();
        }
      }

      if (!cancelled) {
        setData((prev) => ({
          ...prev,
          batteryLabel,
          storageLabel,
          networkLabel,
          online,
          steps: fitness.steps,
          calories: fitness.calories,
          fitnessSource: fitness.source,
        }));
      }

      // 3. Optional keyless local weather summary via Open-Meteo (if coords available)
      if (!online) {
        if (!cancelled) setData((prev) => ({ ...prev, weatherLabel: 'Offline' }));
        return;
      }

      const fetchWeather = async (la: number, lo: number) => {
        try {
          const res = await fetch(
            `https://api.open-meteo.com/v1/forecast?latitude=${la.toFixed(3)}&longitude=${lo.toFixed(3)}&current=temperature_2m,weather_code`
          );
          if (!res.ok) return;
          const json = (await res.json()) as {
            current?: { temperature_2m?: number; weather_code?: number };
          };
          const temp = json.current?.temperature_2m;
          const code = json.current?.weather_code;
          if (!cancelled && typeof temp === 'number') {
            setData((prev) => ({
              ...prev,
              weatherLabel: `${Math.round(temp)}°C ${typeof code === 'number' ? weatherCodeLabel(code) : ''}`.trim(),
            }));
          }
        } catch {
          if (!cancelled) setData((prev) => ({ ...prev, weatherLabel: 'Unavailable' }));
        }
      };

      if (typeof lat === 'number' && typeof lng === 'number') {
        await fetchWeather(lat, lng);
      } else if (navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            void fetchWeather(pos.coords.latitude, pos.coords.longitude);
          },
          () => {
            if (!cancelled) setData((prev) => ({ ...prev, weatherLabel: 'Loc off' }));
          },
          { timeout: 4000, maximumAge: 600_000 }
        );
      } else if (!cancelled) {
        setData((prev) => ({ ...prev, weatherLabel: 'N/A' }));
      }
    };

    void load();
    const timer = window.setInterval(() => void load(), 15_000);
    const onNetChange = () => void load();
    window.addEventListener('online', onNetChange);
    window.addEventListener('offline', onNetChange);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('online', onNetChange);
      window.removeEventListener('offline', onNetChange);
    };
  }, []);

  const handleSaveManualSteps = () => {
    const parsed = Number.parseInt(stepDraft.replace(/[^0-9]/g, ''), 10);
    const nextSteps = Number.isFinite(parsed) ? Math.max(0, Math.min(250_000, parsed)) : 0;
    try {
      localStorage.setItem(STORAGE_KEYS.MANUAL_STEPS, String(nextSteps));
    } catch {
      // Ignore storage errors
    }
    setData((prev) => ({
      ...prev,
      steps: nextSteps,
      calories: Math.round(nextSteps * 0.04),
    }));
    setEditingSteps(false);
  };

  return (
    <div
      role="region"
      aria-label="System and fitness telemetry bar"
      className="fixed inset-x-0 top-[72px] z-20 flex flex-col items-center gap-2 px-4 sm:px-6"
    >
      <div className="grid w-full max-w-2xl grid-cols-2 gap-2 rounded-2xl border border-cyan-200/20 bg-[#0A0F17]/92 px-3.5 py-2.5 shadow-[0_12px_36px_rgba(0,0,0,0.85)] sm:grid-cols-4">
        <div className="flex items-center gap-2 min-w-0">
          <BatteryCharging className="h-3.5 w-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
          <div className="min-w-0">
            <div className="text-[9px] tracking-[0.16em] text-slate-500">BATTERY</div>
            <div className="truncate text-xs font-medium text-white tabular-nums">
              {data.batteryLabel}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 min-w-0">
          <HardDrive className="h-3.5 w-3.5 shrink-0 text-cyan-300" aria-hidden="true" />
          <div className="min-w-0">
            <div className="text-[9px] tracking-[0.16em] text-slate-500">STORAGE FREE</div>
            <div className="truncate text-xs font-medium text-white tabular-nums">
              {data.storageLabel}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 min-w-0">
          {data.online ? (
            <Wifi className="h-3.5 w-3.5 shrink-0 text-teal-300" aria-hidden="true" />
          ) : (
            <WifiOff className="h-3.5 w-3.5 shrink-0 text-rose-300" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <div className="text-[9px] tracking-[0.16em] text-slate-500">NETWORK</div>
            <div className="truncate text-xs font-medium text-white">{data.networkLabel}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 min-w-0">
          <CloudSun className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <div className="min-w-0">
            <div className="text-[9px] tracking-[0.16em] text-slate-500">WEATHER</div>
            <div className="truncate text-xs font-medium text-white">{data.weatherLabel}</div>
          </div>
        </div>
      </div>

      {/* Matching Steps & Calories Burned HUD pill */}
      <div
        className="inline-flex max-w-full items-center gap-2.5 rounded-full border border-cyan-200/30 bg-[#0A1018]/88 px-4 py-1.5 text-[11px] tracking-[0.12em] text-cyan-100 shadow-[0_0_20px_rgba(34,211,238,0.16)]"
        style={{ fontFamily: "'JetBrains Mono', monospace" }}
      >
        {editingSteps ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleSaveManualSteps();
            }}
            className="flex items-center gap-2"
          >
            <span className="text-[10px] text-slate-400">STEPS</span>
            <input
              type="number"
              min={0}
              max={250000}
              inputMode="numeric"
              autoFocus
              value={stepDraft}
              onChange={(e) => setStepDraft(e.target.value)}
              aria-label="Manual daily step count"
              className="w-24 rounded-md border border-cyan-300/40 bg-black/80 px-2 py-0.5 text-[11px] text-white focus:border-cyan-200 focus:outline-none"
            />
            <button
              type="submit"
              aria-label="Save manual steps"
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-cyan-400/20 text-cyan-200 hover:bg-cyan-400/35"
            >
              <Check className="h-3 w-3" />
            </button>
            <button
              type="button"
              onClick={() => setEditingSteps(false)}
              aria-label="Cancel editing steps"
              className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-slate-400 hover:text-white"
            >
              <X className="h-3 w-3" />
            </button>
          </form>
        ) : (
          <>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Footprints className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              <span className="text-slate-400">STEPS</span>
              <span className="font-semibold text-white tabular-nums">
                {data.steps.toLocaleString('en-US')}
              </span>
            </span>
            <span aria-hidden="true" className="text-cyan-200/35">
              |
            </span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <Flame className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
              <span className="text-slate-400">BURNED</span>
              <span className="font-semibold text-white tabular-nums">
                {data.calories.toLocaleString('en-US')} KCAL
              </span>
            </span>
            {data.fitnessSource === 'preview' && (
              <button
                type="button"
                onClick={() => {
                  setStepDraft(String(data.steps));
                  setEditingSteps(true);
                }}
                aria-label="Edit preview step count"
                title="Browser preview fallback — click to set steps manually"
                className="ml-0.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-white/10 hover:text-cyan-200"
              >
                <Pencil className="h-2.5 w-2.5" />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}
