import { useEffect, useRef, useState } from 'react';
import { BatteryCharging, Grid2x2, MessageSquare, Settings } from 'lucide-react';

interface MonochromeHomeHudProps {
  onOpenDrawer: () => void;
  onOpenAssistant: () => void;
  onOpenSettings: () => void;
}

/**
 * Minimal pure black, white & silver Holographic Home Screen overlay.
 * Leaves the entire 3D hologram unobstructed for free 360-degree rotation
 * with ZERO accidental app launches; apps open exclusively via the bottom
 * APPS pill (or intentional upward swipe on the bottom bar).
 */
export function MonochromeHomeHud({
  onOpenDrawer,
  onOpenAssistant,
  onOpenSettings,
}: MonochromeHomeHudProps) {
  const [now, setNow] = useState(() => new Date());
  const [batteryPct, setBatteryPct] = useState<number | null>(null);
  const swipeStartY = useRef<number | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const readBattery = () => {
      const raw = window.AndroidBridge?.getDeviceStatusJson?.();
      if (raw) {
        try {
          const parsed = JSON.parse(raw) as { batteryPct?: number };
          if (typeof parsed.batteryPct === 'number' && parsed.batteryPct >= 0) {
            setBatteryPct(parsed.batteryPct);
            return;
          }
        } catch {
          // fallback below
        }
      }
      const nav = navigator as Navigator & {
        getBattery?: () => Promise<{ level: number }>;
      };
      nav
        .getBattery?.()
        .then((bat) => {
          if (typeof bat?.level === 'number') {
            setBatteryPct(Math.round(bat.level * 100));
          }
        })
        .catch(() => {});
    };

    readBattery();
    const timer = window.setInterval(readBattery, 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const timeLabel = now.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  const dateLabel = now
    .toLocaleDateString([], {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })
    .toUpperCase();

  const handleBarTouchStart = (e: React.TouchEvent) => {
    swipeStartY.current = e.touches[0]?.clientY ?? null;
  };

  const handleBarTouchEnd = (e: React.TouchEvent) => {
    const startY = swipeStartY.current;
    swipeStartY.current = null;
    const endY = e.changedTouches[0]?.clientY;
    if (startY !== null && typeof endY === 'number' && startY - endY > 44) {
      onOpenDrawer();
    }
  };

  return (
    <>
      {/* Minimal monochrome top clock, date & battery bar */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-start justify-between px-6 pt-7 sm:px-8 sm:pt-8">
        <div>
          <div
            className="text-4xl font-light tracking-[0.08em] text-white tabular-nums sm:text-5xl"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            {timeLabel}
          </div>
          <div
            className="mt-1 flex items-center gap-3 text-[11px] font-medium tracking-[0.2em] text-white/60"
            style={{ fontFamily: "'JetBrains Mono', monospace" }}
          >
            <span>{dateLabel}</span>
            {batteryPct !== null && (
              <>
                <span className="text-white/25">·</span>
                <span className="inline-flex items-center gap-1 text-white/75 tabular-nums">
                  <BatteryCharging className="h-3 w-3 text-white/70" aria-hidden="true" />
                  {batteryPct}%
                </span>
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Open settings"
          className="pointer-events-auto flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-black/70 text-white/70 transition-colors hover:border-white/40 hover:text-white"
        >
          <Settings className="h-4 w-4" />
        </button>
      </header>

      {/* Subtle intentional bottom launcher dock (swipe up on this zone OR tap APPS) */}
      <div
        onTouchStart={handleBarTouchStart}
        onTouchEnd={handleBarTouchEnd}
        className="pointer-events-auto fixed inset-x-0 bottom-0 z-20 flex flex-col items-center gap-3 px-6 pt-4 pb-8"
      >
        <div className="h-1 w-9 rounded-full bg-white/20" aria-hidden="true" />
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={onOpenDrawer}
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-full border border-white/25 bg-black/80 px-6 text-[11px] font-semibold tracking-[0.24em] text-white backdrop-blur-md transition-colors hover:border-white/60 hover:bg-white/10"
          >
            <Grid2x2 className="h-3.5 w-3.5 text-white/85" aria-hidden="true" />
            <span>APPS</span>
          </button>

          <button
            type="button"
            onClick={onOpenAssistant}
            aria-label="Open Sachu AI assistant"
            className="inline-flex h-11 cursor-pointer items-center gap-2 rounded-full border border-white/15 bg-black/70 px-4 text-[11px] font-medium tracking-[0.18em] text-white/75 backdrop-blur-md transition-colors hover:border-white/40 hover:text-white"
          >
            <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
            <span>AI</span>
          </button>
        </div>
      </div>
    </>
  );
}
