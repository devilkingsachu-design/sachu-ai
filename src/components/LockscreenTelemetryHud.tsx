import { BatteryCharging, Flame, Footprints } from 'lucide-react';
import type { LockscreenTelemetry } from '../types/assistant';

interface LockscreenTelemetryHudProps {
  telemetry: LockscreenTelemetry;
}

/**
 * Minimal futuristic cyan/ice-blue glassmorphic telemetry HUD bar rendered
 * beneath the 3D holographic core on the Lock Screen (?wallpaper=1).
 */
export function LockscreenTelemetryHud({ telemetry }: LockscreenTelemetryHudProps) {
  const safeSteps = Math.max(0, Math.round(telemetry.steps || 0));
  const safeCalories = Math.max(0, Number.isFinite(telemetry.calories) ? telemetry.calories : safeSteps * 0.04);
  const safeDistanceKm = Math.max(
    0,
    Number.isFinite(telemetry.distanceKm) ? telemetry.distanceKm : safeSteps * 0.00076
  );
  const batteryLabel =
    Number.isFinite(telemetry.battery) && telemetry.battery >= 0
      ? `${Math.min(100, Math.round(telemetry.battery))}%`
      : '--%';

  return (
    <div
      aria-label="Lock screen fitness and battery telemetry"
      className="pointer-events-none fixed inset-x-0 top-[72vh] z-10 flex justify-center px-5"
    >
      <div
        className="grid w-full max-w-md grid-cols-3 divide-x divide-cyan-200/15 rounded-2xl border border-cyan-300/30 bg-[#07101A]/72 px-2 py-3 shadow-[0_0_32px_rgba(34,211,238,0.14),inset_0_1px_0_rgba(207,250,254,0.14)] backdrop-blur-md"
        style={{ fontFamily: "'JetBrains Mono', monospace" }}
      >
        {/* Daily Steps */}
        <div className="flex flex-col items-center justify-center px-2 text-center">
          <div className="flex items-center gap-1 text-[9px] font-medium tracking-[0.16em] text-cyan-200/75">
            <Footprints className="h-3 w-3 text-cyan-300" aria-hidden="true" />
            <span>STEPS</span>
          </div>
          <div className="mt-1 text-base font-semibold tracking-[0.04em] text-cyan-50 tabular-nums sm:text-lg">
            {safeSteps.toLocaleString()}
          </div>
          <div className="mt-0.5 text-[9px] tracking-[0.1em] text-cyan-200/50 tabular-nums">
            {safeDistanceKm.toFixed(2)} km
          </div>
        </div>

        {/* Calories Burned */}
        <div className="flex flex-col items-center justify-center px-2 text-center">
          <div className="flex items-center gap-1 text-[9px] font-medium tracking-[0.16em] text-cyan-200/75">
            <Flame className="h-3 w-3 text-cyan-300" aria-hidden="true" />
            <span>BURNED</span>
          </div>
          <div className="mt-1 text-base font-semibold tracking-[0.04em] text-cyan-50 tabular-nums sm:text-lg">
            {Math.round(safeCalories).toLocaleString()}
          </div>
          <div className="mt-0.5 text-[9px] tracking-[0.1em] text-cyan-200/50">
            kcal
          </div>
        </div>

        {/* Battery % */}
        <div className="flex flex-col items-center justify-center px-2 text-center">
          <div className="flex items-center gap-1 text-[9px] font-medium tracking-[0.16em] text-cyan-200/75">
            <BatteryCharging className="h-3 w-3 text-cyan-300" aria-hidden="true" />
            <span>BATTERY</span>
          </div>
          <div className="mt-1 text-base font-semibold tracking-[0.04em] text-cyan-50 tabular-nums sm:text-lg">
            {batteryLabel}
          </div>
          <div className="mt-0.5 text-[9px] tracking-[0.1em] text-cyan-200/50">
            charge
          </div>
        </div>
      </div>
    </div>
  );
}
