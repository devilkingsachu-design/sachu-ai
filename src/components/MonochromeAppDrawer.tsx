import { useEffect, useMemo, useState } from 'react';
import { LayoutGrid, List, Search, X } from 'lucide-react';
import type { InstalledAppItem } from '../types/assistant';

interface MonochromeAppDrawerProps {
  onClose: () => void;
  onNotice: (message: string) => void;
}

/**
 * Pure black-and-white App Drawer listing all installed phone apps fetched
 * from AndroidBridge.getInstalledApps(). Apps launch strictly on explicit tap.
 */
export function MonochromeAppDrawer({ onClose, onNotice }: MonochromeAppDrawerProps) {
  const [apps, setApps] = useState<InstalledAppItem[]>([]);
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [hasNativeBridge] = useState(
    () => typeof window !== 'undefined' && typeof window.AndroidBridge?.getInstalledApps === 'function'
  );

  useEffect(() => {
    if (!hasNativeBridge) return;
    try {
      const raw = window.AndroidBridge?.getInstalledApps?.() ?? '[]';
      const parsed = JSON.parse(raw) as InstalledAppItem[];
      if (Array.isArray(parsed)) {
        const sorted = [...parsed].sort((a, b) => a.name.localeCompare(b.name));
        setApps(sorted);
      }
    } catch {
      onNotice('Unable to load installed apps from Android.');
    }
  }, [hasNativeBridge, onNotice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return apps;
    return apps.filter(
      (app) =>
        app.name.toLowerCase().includes(q) || app.packageName.toLowerCase().includes(q)
    );
  }, [apps, query]);

  const handleLaunch = (app: InstalledAppItem) => {
    if (window.AndroidBridge?.launchApp) {
      const ok = window.AndroidBridge.launchApp(app.packageName);
      if (!ok) {
        onNotice(`Unable to launch ${app.name}.`);
      } else {
        onClose();
      }
    } else {
      onNotice(`Install the Android APK to launch ${app.name}.`);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Monochrome App Drawer"
      className="fixed inset-0 z-40 flex flex-col bg-black/95 text-white backdrop-blur-xl"
    >
      {/* Header + Search */}
      <header className="shrink-0 border-b border-white/10 px-5 pt-6 pb-4 sm:px-7">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
          <div>
            <h2 className="text-xs font-semibold tracking-[0.26em] text-white">
              ALL APPS
            </h2>
            <p
              className="mt-0.5 text-[10px] tracking-[0.14em] text-white/45"
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {hasNativeBridge ? `${filtered.length} INSTALLED` : 'ANDROID APK REQUIRED'}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}
              aria-label={viewMode === 'grid' ? 'Switch to list view' : 'Switch to grid view'}
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-white/75 transition-colors hover:border-white/40 hover:text-white"
            >
              {viewMode === 'grid' ? (
                <List className="h-4 w-4" />
              ) : (
                <LayoutGrid className="h-4 w-4" />
              )}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close app drawer"
              className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-white/15 bg-white/[0.04] text-white/75 transition-colors hover:border-white/40 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="relative mx-auto mt-4 max-w-2xl">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-white/40"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search installed apps…"
            autoFocus={false}
            className="h-11 w-full rounded-xl border border-white/15 bg-white/[0.04] pr-10 pl-10 text-sm text-white placeholder:text-white/35 focus:border-white/45 focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute top-1/2 right-2.5 flex h-7 w-7 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full text-white/45 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </header>

      {/* Apps list / grid */}
      <div className="flex-1 overflow-y-auto px-5 py-6 sm:px-7">
        <div className="mx-auto max-w-2xl">
          {!hasNativeBridge ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-white/10 bg-white/[0.03] px-6 py-16 text-center">
              <p className="text-xs font-medium tracking-[0.18em] text-white/80">
                MONOCHROME APP DRAWER
              </p>
              <p className="mt-2 max-w-sm text-xs leading-relaxed text-white/45">
                Install the compiled Android APK and set Sachu AI as your Default Home app to browse and launch every installed app in pure black and white.
              </p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="py-16 text-center text-xs tracking-[0.14em] text-white/45">
              NO MATCHING APPS
            </div>
          ) : viewMode === 'grid' ? (
            <div className="grid grid-cols-4 gap-x-3 gap-y-5 sm:grid-cols-5">
              {filtered.map((app) => (
                <button
                  key={app.packageName}
                  type="button"
                  onClick={() => handleLaunch(app)}
                  className="group flex cursor-pointer flex-col items-center gap-2 rounded-xl px-1 py-2 text-center transition-colors hover:bg-white/[0.06]"
                >
                  <div className="flex h-13 w-13 items-center justify-center overflow-hidden rounded-2xl border border-white/15 bg-white/[0.06] transition-transform group-active:scale-95">
                    {app.icon ? (
                      <img
                        src={app.icon}
                        alt=""
                        draggable={false}
                        className="h-10 w-10 object-contain"
                        style={{ filter: 'grayscale(100%) contrast(1.15)' }}
                      />
                    ) : (
                      <span className="text-sm font-semibold text-white/80">
                        {app.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </div>
                  <span className="line-clamp-2 text-[11px] leading-tight text-white/80 group-hover:text-white">
                    {app.name}
                  </span>
                </button>
              ))}
            </div>
          ) : (
            <div className="space-y-1.5">
              {filtered.map((app) => (
                <button
                  key={app.packageName}
                  type="button"
                  onClick={() => handleLaunch(app)}
                  className="flex w-full cursor-pointer items-center gap-3.5 rounded-xl border border-transparent px-3 py-2.5 text-left transition-colors hover:border-white/15 hover:bg-white/[0.06]"
                >
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-white/15 bg-white/[0.06]">
                    {app.icon ? (
                      <img
                        src={app.icon}
                        alt=""
                        draggable={false}
                        className="h-7 w-7 object-contain"
                        style={{ filter: 'grayscale(100%) contrast(1.15)' }}
                      />
                    ) : (
                      <span className="text-xs font-semibold text-white/80">
                        {app.name.slice(0, 1).toUpperCase()}
                      </span>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm text-white/90">{app.name}</div>
                    <div
                      className="truncate text-[10px] text-white/35"
                      style={{ fontFamily: "'JetBrains Mono', monospace" }}
                    >
                      {app.packageName}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
