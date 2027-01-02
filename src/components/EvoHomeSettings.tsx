import { useState } from 'react';
import {
  ArrowLeft,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  Headphones,
  Loader2,
  MessageCircle,
  Mic,
  Plus,
  Smartphone,
  Sparkles,
  SunMedium,
  Trash2,
} from 'lucide-react';
import { BRANDING, GEMINI_MODELS, getActiveVoiceId } from '../config/branding';
import { normalizePhoneKey, validateApiKey } from '../services/aiClient';
import {
  addMemoryFact,
  deleteMemoryById,
  loadMemoryVault,
  type MemoryVaultEntry,
} from '../services/memoryVault';
import type {
  AIProvider,
  GeminiModelId,
  StoredSettings,
  UserHonorific,
  VoiceLanguage,
  WhatsAppWhitelistEntry,
} from '../types/assistant';
import { PermissionHub } from './PermissionHub';

interface EvoHomeSettingsProps {
  settings: StoredSettings;
  onUpdateSettings: (patch: Partial<StoredSettings>) => void;
  onClearKeys: () => void;
  onBack: () => void;
  onNotice: (message: string) => void;
  onRunDailyBriefing: () => void;
}

/**
 * Full-screen "SACHU EVO HOME" management & settings interface.
 */
export function EvoHomeSettings({
  settings,
  onUpdateSettings,
  onClearKeys,
  onBack,
  onNotice,
  onRunDailyBriefing,
}: EvoHomeSettingsProps) {
  const [activeTab, setActiveTab] = useState<'devices' | 'settings'>('settings');
  const [showGeminiKey, setShowGeminiKey] = useState(false);
  const [showOpenRouterKey, setShowOpenRouterKey] = useState(false);
  const [showElevenLabsKey, setShowElevenLabsKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [waNumberInput, setWaNumberInput] = useState('');
  const [waLabelInput, setWaLabelInput] = useState('');
  const [waBulkInput, setWaBulkInput] = useState('');
  const [memoryVaultOpen, setMemoryVaultOpen] = useState(false);
  const [memoryInput, setMemoryInput] = useState('');
  const [memoryItems, setMemoryItems] = useState<MemoryVaultEntry[]>(() => loadMemoryVault());
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    savedInPreview?: boolean;
  } | null>(null);

  const handleAddMemoryItem = () => {
    const clean = memoryInput.trim();
    if (clean.length < 2) {
      onNotice('Enter a fact or note to save.');
      return;
    }
    addMemoryFact(clean);
    setMemoryItems(loadMemoryVault());
    setMemoryInput('');
    onNotice(`Saved to Memory Vault 🧠: ${clean}`);
  };

  const handleDeleteMemoryItem = (id: string) => {
    const next = deleteMemoryById(id);
    setMemoryItems(next);
    onNotice('Memory deleted and synced.');
  };

  const handleAddSingleWhitelistNumber = () => {
    const rawNum = waNumberInput.trim();
    const key = normalizePhoneKey(rawNum);
    if (!key) {
      onNotice('Enter a valid phone number (at least 7–10 digits).');
      return;
    }
    const current = settings.whatsappAutoReplyWhitelist ?? [];
    if (current.some((e) => normalizePhoneKey(e.number) === key)) {
      onNotice('That number is already in your allowed list.');
      return;
    }
    const label = waLabelInput.trim();
    const next: WhatsAppWhitelistEntry[] = [
      ...current,
      label ? { number: rawNum, label } : { number: rawNum },
    ];
    onUpdateSettings({ whatsappAutoReplyWhitelist: next });
    setWaNumberInput('');
    setWaLabelInput('');
    onNotice(`Added ${label ? `${label} (${rawNum})` : rawNum} to WhatsApp auto-reply list.`);
  };

  const handleAddBulkWhitelistNumbers = () => {
    const raw = waBulkInput.trim();
    if (!raw) return;
    const tokens = raw
      .split(/[\n,;]+/)
      .map((t) => t.trim())
      .filter(Boolean);
    const current = settings.whatsappAutoReplyWhitelist ?? [];
    const seen = new Set(current.map((e) => normalizePhoneKey(e.number)).filter(Boolean));
    const additions: WhatsAppWhitelistEntry[] = [];
    for (const token of tokens) {
      const key = normalizePhoneKey(token);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      additions.push({ number: token });
    }
    if (additions.length === 0) {
      onNotice('No new valid phone numbers found in bulk input.');
      return;
    }
    const next = [...current, ...additions];
    onUpdateSettings({ whatsappAutoReplyWhitelist: next });
    setWaBulkInput('');
    onNotice(`Added ${additions.length} number${additions.length === 1 ? '' : 's'} to WhatsApp auto-reply list.`);
  };

  const handleDeleteWhitelistNumber = (index: number) => {
    const current = settings.whatsappAutoReplyWhitelist ?? [];
    const next = current.filter((_, idx) => idx !== index);
    onUpdateSettings({ whatsappAutoReplyWhitelist: next });
  };

  const handleClearWhitelist = () => {
    onUpdateSettings({ whatsappAutoReplyWhitelist: [] });
    onNotice('Cleared all WhatsApp auto-reply allowed numbers.');
  };

  const handleSetDefaultAssistant = () => {
    if (window.AndroidBridge?.setDefaultAssistant) {
      window.AndroidBridge.setDefaultAssistant();
    } else {
      onNotice('Available inside the Android APK wrapper. Open Settings -> Default apps -> Digital assistant app.');
    }
  };

  const handleSetLiveWallpaper = () => {
    if (window.AndroidBridge?.setLiveWallpaper) {
      onNotice('Select "Lock screen" (not Home screen) when Android asks where to apply the wallpaper.');
      window.AndroidBridge.setLiveWallpaper();
    } else {
      onNotice('Install the Android APK and choose "Lock screen" in the wallpaper picker to display the 3D core & live HUD.');
    }
  };

  const handleTestConnection = async () => {
    const provider: AIProvider = settings.provider;
    const key = provider === 'gemini' ? settings.geminiKey : settings.openRouterKey;
    setTesting(true);
    setTestResult(null);
    const res = await validateApiKey(provider, key, settings.geminiModel);
    setTesting(false);
    setTestResult(res);
  };

  const handleClear = () => {
    setTestResult(null);
    onClearKeys();
  };

  return (
    <div className="fixed inset-0 z-30 flex flex-col bg-black text-white">
      {/* Header */}
      <header className="shrink-0 border-b border-white/10 bg-[#05070A] px-4 pt-5 sm:px-6">
        <div className="mx-auto flex max-w-2xl items-center gap-3 pb-4">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to assistant"
            className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#0E1218] text-slate-200 transition-colors hover:border-white/25 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <h1 className="text-sm font-semibold tracking-[0.22em] text-white sm:text-base">
            {BRANDING.EVO_HOME_TITLE}
          </h1>
        </div>

        {/* Tabs */}
        <div className="mx-auto flex max-w-2xl items-center gap-7">
          <button
            type="button"
            onClick={() => setActiveTab('devices')}
            className={`relative cursor-pointer pb-3 text-xs font-medium tracking-[0.16em] transition-colors ${
              activeTab === 'devices' ? 'text-white' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            DEVICES (0)
            {activeTab === 'devices' && (
              <span className="absolute inset-x-0 bottom-0 h-0.5 bg-white" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('settings')}
            className={`relative cursor-pointer pb-3 text-xs font-medium tracking-[0.16em] transition-colors ${
              activeTab === 'settings' ? 'text-white' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            SETTINGS
            {activeTab === 'settings' && (
              <span className="absolute inset-x-0 bottom-0 h-0.5 bg-white" />
            )}
          </button>
        </div>
      </header>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-6">
        {activeTab === 'devices' ? (
          <div className="mx-auto flex max-w-2xl flex-col items-center justify-center rounded-2xl border border-white/10 bg-[#0E1218] px-6 py-16 text-center">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-white/15 bg-black/60 text-slate-400">
              <Smartphone className="h-5 w-5" />
            </div>
            <h2 className="text-sm font-medium tracking-[0.12em] text-white">
              No Linked Devices Yet
            </h2>
            <p className="mt-2 max-w-sm text-xs leading-relaxed text-slate-400">
              Pair additional displays or wearable companions running {BRANDING.APP_NAME} to synchronize your assistant experience.
            </p>
          </div>
        ) : (
          <div className="mx-auto max-w-2xl space-y-4 pb-10">
            {/* a) PRIMARY DEVICE BRAIN */}
            <section className="rounded-2xl border border-white/10 bg-[#0E1218] p-5">
              <h2 className="text-xs font-semibold tracking-[0.18em] text-white">
                PRIMARY DEVICE BRAIN
              </h2>
              <p className="mt-1 text-xs text-slate-400">
                Replace Google Assistant with {BRANDING.ASSISTANT_FULL_NAME}
              </p>

              <div className="mt-4 rounded-xl border border-cyan-400/25 bg-cyan-950/25 p-4">
                <div className="text-[11px] font-semibold tracking-[0.14em] text-cyan-300">
                  ACTIVATION STEPS
                </div>
                <ol className="mt-2 space-y-1.5 text-xs text-cyan-50/90">
                  <li>1. Tap &apos;Set Default Assistant&apos; below</li>
                  <li>2. Tap &apos;Default assist app&apos;</li>
                  <li>3. Select &apos;{BRANDING.ASSISTANT_FULL_NAME}&apos;</li>
                </ol>
              </div>

              <button
                type="button"
                onClick={handleSetDefaultAssistant}
                className="mt-4 h-12 w-full cursor-pointer rounded-xl bg-white text-xs font-semibold tracking-[0.16em] text-black transition-colors hover:bg-slate-200"
              >
                SET DEFAULT ASSISTANT
              </button>
            </section>

            {/* b) Quantum Core Live Wallpaper */}
            <section className="rounded-2xl border border-cyan-400/45 bg-[#0E1218] p-5 shadow-[0_0_32px_rgba(34,211,238,0.08)]">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h2 className="text-sm font-semibold text-white">
                    {BRANDING.WALLPAPER_TITLE}
                  </h2>
                  <p className="mt-1 text-xs text-slate-400">
                    {BRANDING.WALLPAPER_SUBTITLE}
                  </p>
                </div>
                <span className="shrink-0 rounded-full border border-teal-400/40 bg-teal-500/15 px-2.5 py-0.5 text-[10px] font-semibold tracking-[0.14em] text-teal-300">
                  LOCK SCREEN
                </span>
              </div>

              <div className="mt-3.5 rounded-xl border border-cyan-400/20 bg-cyan-950/20 px-3.5 py-2.5 text-[11px] leading-relaxed text-cyan-100/90">
                When Android&apos;s wallpaper picker opens, select <strong className="font-semibold text-white">Lock screen</strong> (not Home screen) so the 3D core and telemetry HUD appear only when locked and stay dark/battery-friendly on your Home screen.
              </div>

              <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-black/40 px-3.5 py-3">
                <div className="min-w-0">
                  <div className="text-xs font-medium text-white">
                    Show Steps &amp; Calories HUD on Lockscreen
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    Displays live daily step count and calories burned beneath the hologram.
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.wallpaperFitnessHudEnabled}
                  aria-label="Show Steps and Calories HUD on Lockscreen"
                  onClick={() => {
                    const next = !settings.wallpaperFitnessHudEnabled;
                    onUpdateSettings({ wallpaperFitnessHudEnabled: next });
                    window.AndroidBridge?.setWallpaperFitnessHud?.(next);
                    onNotice(
                      next
                        ? 'Lockscreen Steps & Calories HUD enabled.'
                        : 'Lockscreen Steps & Calories HUD hidden.'
                    );
                  }}
                  className={`flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full p-1 ring-1 ring-inset transition-colors ${
                    settings.wallpaperFitnessHudEnabled
                      ? 'bg-cyan-500/35 ring-cyan-300/70'
                      : 'bg-black/60 ring-white/15'
                  }`}
                >
                  <span
                    className={`pointer-events-none block h-5 w-5 rounded-full transition-transform duration-200 ${
                      settings.wallpaperFitnessHudEnabled
                        ? 'translate-x-5 bg-cyan-200 shadow-[0_0_10px_rgba(34,211,238,0.8)]'
                        : 'translate-x-0 bg-slate-400'
                    }`}
                  />
                </button>
              </div>

              <button
                type="button"
                onClick={handleSetLiveWallpaper}
                className="mt-4 flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-cyan-400 text-xs font-semibold tracking-[0.16em] text-black transition-colors hover:bg-cyan-300"
              >
                <Sparkles className="h-4 w-4" aria-hidden="true" />
                <span>SET AS LIVE WALLPAPER</span>
              </button>
            </section>

            {/* c) ALL-ACCESS PERMISSION HUB */}
            <PermissionHub onNotice={onNotice} />

            {/* c3) ALWAYS-ON WAKE WORD & DAILY BRIEFING */}
            <section className="rounded-2xl border border-white/10 bg-[#0E1218] p-5 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-start gap-2.5">
                  <Mic className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
                  <div>
                    <h2 className="text-xs font-semibold tracking-[0.18em] text-white">
                      ALWAYS-ON &quot;HEY SACHU&quot;
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">
                      Battery-safe background hotword loop (auto-pauses during calls and active voice chat)
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.wakeWordEnabled}
                  aria-label="Toggle Always-On Hey Sachu"
                  onClick={() => {
                    const next = !settings.wakeWordEnabled;
                    onUpdateSettings({ wakeWordEnabled: next });
                    onNotice(next ? 'Always-On "Hey Sachu" enabled.' : 'Always-On "Hey Sachu" paused.');
                  }}
                  className={`flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full p-1 ring-1 ring-inset transition-colors ${
                    settings.wakeWordEnabled
                      ? 'bg-cyan-500/35 ring-cyan-300/70'
                      : 'bg-black/60 ring-white/15'
                  }`}
                >
                  <span
                    className={`pointer-events-none block h-5 w-5 rounded-full transition-transform duration-200 ${
                      settings.wakeWordEnabled
                        ? 'translate-x-5 bg-cyan-200 shadow-[0_0_10px_rgba(34,211,238,0.8)]'
                        : 'translate-x-0 bg-slate-400'
                    }`}
                  />
                </button>
              </div>

              <div className="border-t border-white/10 pt-4">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-start gap-2.5">
                    <Headphones className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
                    <div>
                      <h3 className="text-xs font-semibold tracking-[0.16em] text-white">
                        WHISPER NOTIFICATIONS ON EARPHONES
                      </h3>
                      <p className="mt-1 text-xs text-slate-400">
                        Quietly read incoming WhatsApp, SMS, and call alerts only when wired or Bluetooth earphones are connected.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={settings.whisperNotificationsEnabled}
                    aria-label="Toggle Whisper Notifications on Earphones"
                    onClick={() => {
                      const next = !settings.whisperNotificationsEnabled;
                      onUpdateSettings({ whisperNotificationsEnabled: next });
                      onNotice(
                        next
                          ? 'Earphone notification whisperer enabled.'
                          : 'Earphone notification whisperer disabled.'
                      );
                    }}
                    className={`flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full p-1 ring-1 ring-inset transition-colors ${
                      settings.whisperNotificationsEnabled
                        ? 'bg-cyan-500/35 ring-cyan-300/70'
                        : 'bg-black/60 ring-white/15'
                    }`}
                  >
                    <span
                      className={`pointer-events-none block h-5 w-5 rounded-full transition-transform duration-200 ${
                        settings.whisperNotificationsEnabled
                          ? 'translate-x-5 bg-cyan-200 shadow-[0_0_10px_rgba(34,211,238,0.8)]'
                          : 'translate-x-0 bg-slate-400'
                      }`}
                    />
                  </button>
                </div>
              </div>

              <div className="border-t border-white/10 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <SunMedium className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                    <div>
                      <h3 className="text-xs font-semibold tracking-[0.16em] text-white">
                        DAILY BRIEFING ROUTINE
                      </h3>
                      <p className="mt-0.5 text-xs text-slate-400">
                        Battery, location context, unread messages/emails, and today&apos;s calendar.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onBack();
                      onRunDailyBriefing();
                    }}
                    className="h-10 shrink-0 cursor-pointer rounded-xl bg-white px-4 text-[11px] font-semibold tracking-[0.14em] text-black transition-colors hover:bg-cyan-100"
                  >
                    RUN BRIEFING
                  </button>
                </div>
              </div>
            </section>

            {/* c3b) WHATSAPP AUTO-REPLY (PERSONAL CHATS ONLY, UNLIMITED WHITELIST) */}
            <section className="rounded-2xl border border-emerald-400/25 bg-[#0E1218] p-5 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-start gap-2.5">
                  <MessageCircle className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" aria-hidden="true" />
                  <div>
                    <h2 className="text-xs font-semibold tracking-[0.18em] text-white">
                      WHATSAPP AUTO-REPLY: {settings.whatsappAutoReplyEnabled ? 'ON' : 'OFF'}
                    </h2>
                    <p className="mt-1 text-xs text-slate-400">
                      Silently auto-replies ONLY to 1-on-1 personal chats from your allowed numbers below. All group chats are strictly blocked.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.whatsappAutoReplyEnabled}
                  aria-label="Toggle WhatsApp Auto-Reply"
                  onClick={() => {
                    const next = !settings.whatsappAutoReplyEnabled;
                    onUpdateSettings({ whatsappAutoReplyEnabled: next });
                    onNotice(
                      next
                        ? 'WhatsApp Auto-Reply turned ON (personal whitelisted chats only).'
                        : 'WhatsApp Auto-Reply turned OFF.'
                    );
                  }}
                  className={`flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full p-1 ring-1 ring-inset transition-colors ${
                    settings.whatsappAutoReplyEnabled
                      ? 'bg-emerald-500/40 ring-emerald-300/75'
                      : 'bg-black/60 ring-white/15'
                  }`}
                >
                  <span
                    className={`pointer-events-none block h-5 w-5 rounded-full transition-transform duration-200 ${
                      settings.whatsappAutoReplyEnabled
                        ? 'translate-x-5 bg-emerald-200 shadow-[0_0_10px_rgba(52,211,153,0.85)]'
                        : 'translate-x-0 bg-slate-400'
                    }`}
                  />
                </button>
              </div>

              <div className="border-t border-white/10 pt-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[11px] font-semibold tracking-[0.16em] text-emerald-200">
                    AUTO-REPLY ALLOWED NUMBERS ({(settings.whatsappAutoReplyWhitelist ?? []).length})
                  </h3>
                  {(settings.whatsappAutoReplyWhitelist ?? []).length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearWhitelist}
                      className="cursor-pointer text-[11px] font-medium text-rose-300 transition-colors hover:text-rose-200"
                    >
                      Clear All
                    </button>
                  )}
                </div>

                {/* Single-number entry with optional label */}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="tel"
                    value={waNumberInput}
                    onChange={(e) => setWaNumberInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddSingleWhitelistNumber();
                      }
                    }}
                    placeholder="Phone number (e.g. +91 9876543210)"
                    autoComplete="off"
                    className="h-10 flex-1 rounded-xl border border-white/15 bg-black/60 px-3.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-300/60 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={waLabelInput}
                    onChange={(e) => setWaLabelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddSingleWhitelistNumber();
                      }
                    }}
                    placeholder="Label (optional)"
                    autoComplete="off"
                    className="h-10 w-full rounded-xl border border-white/15 bg-black/60 px-3.5 text-xs text-white placeholder:text-slate-500 focus:border-emerald-300/60 focus:outline-none sm:w-36"
                  />
                  <button
                    type="button"
                    onClick={handleAddSingleWhitelistNumber}
                    className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-emerald-300/40 bg-emerald-500/15 px-3.5 text-xs font-semibold text-emerald-100 transition-colors hover:bg-emerald-500/25"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Add</span>
                  </button>
                </div>

                {/* Comma / newline-separated bulk entry (unlimited 20-100+ numbers) */}
                <div className="space-y-2">
                  <textarea
                    rows={2}
                    value={waBulkInput}
                    onChange={(e) => setWaBulkInput(e.target.value)}
                    placeholder="Bulk add: paste comma or newline-separated numbers (no limit)…"
                    className="w-full rounded-xl border border-white/15 bg-black/60 px-3.5 py-2 text-xs text-white placeholder:text-slate-500 focus:border-emerald-300/60 focus:outline-none"
                  />
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={handleAddBulkWhitelistNumbers}
                      disabled={!waBulkInput.trim()}
                      className="inline-flex h-8 cursor-pointer items-center justify-center rounded-lg border border-white/15 bg-white/5 px-3 text-[11px] font-medium text-slate-200 transition-colors hover:border-emerald-300/40 hover:bg-emerald-500/15 hover:text-emerald-100 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      Add Bulk Numbers
                    </button>
                  </div>
                </div>

                {/* Scrollable list of allowed numbers */}
                {(settings.whatsappAutoReplyWhitelist ?? []).length === 0 ? (
                  <div className="rounded-xl border border-dashed border-white/10 bg-black/30 px-3.5 py-3 text-center text-[11px] text-slate-500">
                    No numbers added yet. Auto-reply stays dormant until you add allowed numbers.
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto divide-y divide-white/8 rounded-xl border border-white/10 bg-black/45">
                    {(settings.whatsappAutoReplyWhitelist ?? []).map((entry, idx) => (
                      <div
                        key={`${normalizePhoneKey(entry.number)}-${idx}`}
                        className="flex items-center justify-between gap-2 px-3.5 py-2"
                      >
                        <div className="min-w-0 truncate">
                          {entry.label && (
                            <span className="mr-2 text-xs font-medium text-white">
                              {entry.label}
                            </span>
                          )}
                          <span className="font-mono text-[11px] text-emerald-200/90">
                            {entry.number}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteWhitelistNumber(idx)}
                          aria-label={`Remove ${entry.label || entry.number}`}
                          className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-rose-500/15 hover:text-rose-300"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </section>

            {/* c4) USER PROFILE HONORIFIC & LINKED VOICE */}
            <section className="rounded-2xl border border-white/10 bg-[#0E1218] p-5">
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <h2 className="text-xs font-semibold tracking-[0.18em] text-white">
                  USER PROFILE HONORIFIC &amp; VOICE LANGUAGE
                </h2>
                {/* Sleek EN | Tanglish (Rajan) toggle pill */}
                <div
                  role="group"
                  aria-label="Voice language mode"
                  className="inline-flex items-center rounded-full border border-white/15 bg-black/70 p-0.5"
                >
                  {(['en', 'ta'] as VoiceLanguage[]).map((lang) => {
                    const active = settings.voiceLanguage === lang;
                    return (
                      <button
                        key={lang}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          onUpdateSettings({ voiceLanguage: lang });
                          onNotice(
                            lang === 'ta'
                              ? 'Tanglish (Rajan) voice active — natural Chennai Tanglish mode enabled.'
                              : 'English (EN) voice active.'
                          );
                        }}
                        className={`cursor-pointer rounded-full px-3 py-1 text-[11px] font-semibold tracking-[0.06em] transition-colors ${
                          active
                            ? 'bg-cyan-400 text-black shadow-[0_0_12px_rgba(34,211,238,0.45)]'
                            : 'text-slate-300 hover:text-white'
                        }`}
                      >
                        {lang === 'en' ? 'English (Villain)' : 'Tanglish (Rajan)'}
                      </button>
                    );
                  })}
                </div>
              </div>
              <p className="mt-1.5 text-xs text-slate-400">
                Choose how {BRANDING.ASSISTANT_FULL_NAME} addresses you and switch between English (Villain) or natural Chennai Tanglish (Rajan). Incoming call rejection always stays strictly in English.
              </p>
              <div className="mt-3.5 grid grid-cols-2 gap-3">
                {(['sir', "ma'am"] as UserHonorific[]).map((option) => {
                  const selected = settings.honorific === option;
                  const voiceLabel =
                    settings.voiceLanguage === 'ta'
                      ? 'Rajan · Chennai Tanglish'
                      : option === 'sir'
                        ? 'Male · Deep English'
                        : 'Female · English';
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        onUpdateSettings({ honorific: option });
                        onNotice(
                          option === 'sir'
                            ? 'Switched to "Sir" — Deep Male voice active.'
                            : 'Switched to "Ma\'am" — Female voice active.'
                        );
                      }}
                      className={`flex h-14 cursor-pointer flex-col items-center justify-center rounded-xl border px-3 transition-colors ${
                        selected
                          ? 'border-cyan-200/80 bg-cyan-400/20 text-cyan-100'
                          : 'border-white/15 bg-black/50 text-slate-300 hover:border-white/30'
                      }`}
                    >
                      <span className="text-xs font-semibold">
                        {option === 'sir' ? 'Sir' : "Ma'am"}
                      </span>
                      <span className="mt-0.5 text-[10px] opacity-80">{voiceLabel}</span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-3 text-[11px] text-slate-400">
                Active Voice ID:{' '}
                <span className="font-mono text-cyan-200/90">
                  {getActiveVoiceId(settings.honorific, settings.voiceLanguage)}
                </span>
                {' · '}
                <span className="text-slate-300">
                  {settings.voiceLanguage === 'ta' ? 'Chennai Tanglish (Rajan)' : 'English'}
                </span>
              </p>
            </section>

            {/* d) PRIMARY AI PROVIDER */}
            <section className="rounded-2xl border border-white/10 bg-[#0E1218] p-5">
              <h2 className="text-xs font-semibold tracking-[0.18em] text-white">
                PRIMARY AI PROVIDER
              </h2>
              <div className="mt-3.5 grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    onUpdateSettings({ provider: 'gemini' });
                    setTestResult(null);
                  }}
                  className={`h-11 cursor-pointer rounded-xl border px-3 text-xs font-medium transition-colors ${
                    settings.provider === 'gemini'
                      ? 'border-white bg-white text-black'
                      : 'border-white/15 bg-black/50 text-slate-300 hover:border-white/30'
                  }`}
                >
                  Google Gemini
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onUpdateSettings({ provider: 'openrouter' });
                    setTestResult(null);
                  }}
                  className={`h-11 cursor-pointer rounded-xl border px-3 text-xs font-medium transition-colors ${
                    settings.provider === 'openrouter'
                      ? 'border-white bg-white text-black'
                      : 'border-white/15 bg-black/50 text-slate-300 hover:border-white/30'
                  }`}
                >
                  OpenRouter (Free)
                </button>
              </div>
            </section>

            {/* e) API KEYS */}
            <section className="rounded-2xl border border-white/10 bg-[#0E1218] p-5 space-y-4">
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <label
                    htmlFor="settings-gemini-key"
                    className="block text-[11px] font-semibold tracking-[0.16em] text-white"
                  >
                    GOOGLE GEMINI API KEY
                  </label>
                  <div className="flex items-center gap-3">
                    {settings.geminiKey && (
                      <button
                        type="button"
                        onClick={() => {
                          onUpdateSettings({ geminiKey: '' });
                          setTestResult(null);
                          onNotice('Gemini API key cleared.');
                        }}
                        className="cursor-pointer text-[11px] font-medium text-rose-300 transition-colors hover:text-rose-200"
                      >
                        Clear
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => window.open('https://google.com', '_blank', 'noopener,noreferrer')}
                      className="cursor-pointer text-[11px] font-medium text-cyan-300 transition-colors hover:text-cyan-200"
                    >
                      Get Free Key ↗
                    </button>
                  </div>
                </div>
                <div className="relative">
                  <input
                    id="settings-gemini-key"
                    type={showGeminiKey ? 'text' : 'password'}
                    value={settings.geminiKey}
                    onChange={(e) => {
                      onUpdateSettings({ geminiKey: e.target.value });
                      setTestResult(null);
                    }}
                    placeholder="Paste your Gemini API key (AIza...)"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-11 w-full rounded-xl border border-white/15 bg-black/60 pr-11 pl-4 text-sm text-white placeholder:text-slate-500 focus:border-cyan-300/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowGeminiKey((v) => !v)}
                    aria-label={showGeminiKey ? 'Hide Gemini API key' : 'Show Gemini API key'}
                    className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-slate-400 hover:text-white"
                  >
                    {showGeminiKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

               <div>
                <label
                  htmlFor="settings-openrouter-key"
                  className="mb-2 block text-[11px] font-semibold tracking-[0.16em] text-slate-300"
                >
                  OPENROUTER API KEY (OPTIONAL)
                </label>
                <div className="relative">
                  <input
                    id="settings-openrouter-key"
                    type={showOpenRouterKey ? 'text' : 'password'}
                    value={settings.openRouterKey}
                    onChange={(e) => {
                      onUpdateSettings({ openRouterKey: e.target.value });
                      setTestResult(null);
                    }}
                    placeholder="Paste your OpenRouter API key…"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-11 w-full rounded-xl border border-white/15 bg-black/60 pr-11 pl-4 text-sm text-white placeholder:text-slate-500 focus:border-cyan-300/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowOpenRouterKey((v) => !v)}
                    aria-label={showOpenRouterKey ? 'Hide OpenRouter API key' : 'Show OpenRouter API key'}
                    className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-slate-400 hover:text-white"
                  >
                    {showOpenRouterKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>

              <div>
                <label
                  htmlFor="settings-openrouter-engine-mode"
                  className="mb-2 block text-[11px] font-semibold tracking-[0.16em] text-slate-300"
                >
                  AI ENGINE MODE (OPENROUTER)
                </label>
                <select
                  id="settings-openrouter-engine-mode"
                  value={settings.openRouterEngineMode || 'Amazon Ergo (amazon/ergo-1.0) + Free Auto-Fallback'}
                  onChange={(e) => {
                    onUpdateSettings({ openRouterEngineMode: e.target.value });
                    onNotice(`OpenRouter engine mode set to: ${e.target.value}`);
                  }}
                  className="h-11 w-full rounded-xl border border-white/15 bg-black/60 px-4 text-xs font-medium text-white focus:border-cyan-300/60 focus:outline-none"
                >
                  <option value="Amazon Ergo (amazon/ergo-1.0) + Free Auto-Fallback">Amazon Ergo (amazon/ergo-1.0) + Free Auto-Fallback</option>
                  <option value="100% Free Models Only ($0.00)">100% Free Models Only ($0.00)</option>
                  <option value="Gemini Search + OpenRouter Hybrid">Gemini Search + OpenRouter Hybrid</option>
                </select>
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Defaulting to Amazon Ergo with automatic free model and Gemini fallback.
                </p>
              </div>

              <div>
                <label
                  htmlFor="settings-elevenlabs-key"
                  className="mb-2 block text-[11px] font-semibold tracking-[0.16em] text-cyan-200"
                >
                  ELEVENLABS API KEY (VOICE &amp; CALL RELAY)
                </label>
                <div className="relative">
                  <input
                    id="settings-elevenlabs-key"
                    type={showElevenLabsKey ? 'text' : 'password'}
                    value={settings.elevenLabsApiKey}
                    onChange={(e) => {
                      onUpdateSettings({ elevenLabsApiKey: e.target.value });
                    }}
                    placeholder="Paste your ElevenLabs API key…"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-11 w-full rounded-xl border border-white/15 bg-black/60 pr-11 pl-4 text-sm text-white placeholder:text-slate-500 focus:border-cyan-300/60 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowElevenLabsKey((v) => !v)}
                    aria-label={showElevenLabsKey ? 'Hide ElevenLabs API key' : 'Show ElevenLabs API key'}
                    className="absolute top-1/2 right-2 flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-slate-400 hover:text-white"
                  >
                    {showElevenLabsKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <p className="mt-1.5 text-[11px] text-slate-400">
                  Stored locally and synced to Android for speakerphone call relays. Falls back to device voice if blank or offline.
                </p>
              </div>

              {/* Independent Dual API Key Status Badges */}
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {(() => {
                  const hasGemini = Boolean(
                    (settings.geminiKey || import.meta.env?.VITE_GEMINI_API_KEY || '').trim()
                  );
                  const hasOpenRouter = Boolean((settings.openRouterKey || '').trim());
                  return (
                    <>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold tracking-[0.04em] ${
                          hasGemini
                            ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                            : 'border-white/10 bg-black/40 text-slate-500'
                        }`}
                      >
                        <span>{hasGemini ? '✅ Gemini Key Active' : 'Gemini Key Not Set'}</span>
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold tracking-[0.04em] ${
                          hasOpenRouter
                            ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-200'
                            : 'border-white/10 bg-black/40 text-slate-500'
                        }`}
                      >
                        <span>{hasOpenRouter ? '✅ OpenRouter Key Active' : 'OpenRouter Key Not Set'}</span>
                      </span>
                    </>
                  );
                })()}
              </div>

              <div className="flex flex-wrap items-center gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    const cleanOpenRouter = (settings.openRouterKey || '').trim();
                    const cleanGemini = (
                      settings.geminiKey ||
                      import.meta.env?.VITE_GEMINI_API_KEY ||
                      ''
                    ).trim();
                    onUpdateSettings({
                      openRouterKey: cleanOpenRouter,
                      geminiKey: (settings.geminiKey || '').trim(),
                    });
                    try {
                      window.AndroidBridge?.syncApiKeys?.(cleanOpenRouter, cleanGemini);
                    } catch {
                      // ignore outside APK
                    }
                    onNotice('API keys saved and synced.');
                  }}
                  className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-xl border border-emerald-400/45 bg-emerald-500/15 px-4 text-xs font-semibold tracking-[0.12em] text-emerald-200 transition-colors hover:bg-emerald-500/25"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>SAVE KEYS</span>
                </button>

                <button
                  type="button"
                  onClick={handleTestConnection}
                  disabled={testing}
                  className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-xl border border-cyan-300/40 bg-cyan-500/12 px-4 text-xs font-medium tracking-[0.12em] text-cyan-200 transition-colors hover:bg-cyan-500/20 disabled:opacity-60"
                >
                  {testing ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      <span>TESTING…</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>TEST CONNECTION</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleClear}
                  className="inline-flex h-10 cursor-pointer items-center justify-center gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-4 text-xs font-medium tracking-[0.12em] text-rose-200 transition-colors hover:bg-rose-500/20"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>CLEAR / RESET KEYS</span>
                </button>
              </div>

              {testResult && (
                <div
                  role="status"
                  className={`rounded-xl border px-3.5 py-2.5 text-xs ${
                    testResult.savedInPreview
                      ? 'border-amber-300/35 bg-amber-500/10 text-amber-100'
                      : testResult.ok
                        ? 'border-teal-400/35 bg-teal-500/10 text-teal-200'
                        : 'border-rose-400/35 bg-rose-500/10 text-rose-200'
                  }`}
                >
                  {testResult.message}
                </div>
              )}
            </section>

            {/* f) ACTIVE MODEL ENGINE */}
            <section className="rounded-2xl border border-white/10 bg-[#0E1218] p-5">
              <h2 className="text-xs font-semibold tracking-[0.18em] text-white">
                ACTIVE MODEL ENGINE
              </h2>
              <div className="mt-3.5 space-y-2.5">
                {GEMINI_MODELS.map((model) => {
                  const selected = settings.geminiModel === model.id;
                  return (
                    <label
                      key={model.id}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors ${
                        selected
                          ? 'border-white/40 bg-white/[0.06]'
                          : 'border-white/10 bg-black/40 hover:border-white/25'
                      }`}
                    >
                      <input
                        type="radio"
                        name="gemini-model"
                        value={model.id}
                        checked={selected}
                        onChange={() =>
                          onUpdateSettings({ geminiModel: model.id as GeminiModelId })
                        }
                        className="mt-0.5 h-4 w-4 accent-white"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-white">{model.label}</div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          {model.description}
                        </div>
                      </div>
                    </label>
                  );
                })}
              </div>
            </section>

            {/* g) SECRET DIALER CODE (PRIVATE EARPIECE VOICE LINK) */}
            <section className="rounded-2xl border border-white/10 bg-[#0E1218] p-5">
              <label
                htmlFor="settings-secret-dial-code"
                className="block text-xs font-semibold tracking-[0.18em] text-cyan-200"
              >
                SECRET DIALER CODE
              </label>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                Dial this code from your Phone app to open a private earpiece voice link with Sachu AI without placing a cellular call.
              </p>
              <div className="mt-3 flex flex-col gap-2.5 sm:flex-row sm:items-center">
                <input
                  id="settings-secret-dial-code"
                  type="text"
                  inputMode="numeric"
                  maxLength={12}
                  value={settings.secretDialCode}
                  onChange={(e) => {
                    const cleaned = e.target.value.replace(/[^0-9*#]/g, '');
                    onUpdateSettings({ secretDialCode: cleaned || '77777' });
                  }}
                  placeholder="77777"
                  autoComplete="off"
                  spellCheck={false}
                  className="h-11 w-full rounded-xl border border-white/15 bg-black/60 px-4 font-mono text-sm tracking-[0.22em] text-white placeholder:text-slate-500 focus:border-cyan-300/60 focus:outline-none sm:max-w-[160px]"
                />
                <button
                  type="button"
                  onClick={() => {
                    window.AndroidBridge?.requestCallRedirectionRole?.();
                  }}
                  className="h-11 flex-1 rounded-xl border border-cyan-300/40 bg-cyan-500/15 px-4 text-xs font-semibold tracking-[0.08em] text-cyan-100 transition hover:bg-cyan-500/25 active:scale-[0.99]"
                >
                  Enable Dialer Interception
                </button>
              </div>
              <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
                Sets Sachu AI as your Call Redirecting App on Android 10–15. Accessibility dialer-screen backup is also active.
              </p>
            </section>

            {/* h) LONG-TERM MEMORY VAULT (COLLAPSIBLE) */}
            <section className="rounded-2xl border border-cyan-400/25 bg-[#0E1218] p-5">
              <button
                type="button"
                onClick={() => {
                  if (!memoryVaultOpen) {
                    setMemoryItems(loadMemoryVault());
                  }
                  setMemoryVaultOpen((v) => !v);
                }}
                className="flex w-full cursor-pointer items-center justify-between gap-2 text-left"
              >
                <span className="flex items-center gap-2 text-xs font-semibold tracking-[0.18em] text-cyan-200">
                  <Brain className="h-4 w-4 text-cyan-300" aria-hidden="true" />
                  <span>LONG-TERM MEMORY VAULT ({memoryItems.length})</span>
                </span>
                {memoryVaultOpen ? (
                  <ChevronUp className="h-4 w-4 text-slate-400" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400" aria-hidden="true" />
                )}
              </button>
              <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">
                Synced across Sachu AI chats and WhatsApp auto-replies. Say &ldquo;remember ...&rdquo; anytime or add facts below.
              </p>

              {memoryVaultOpen && (
                <div className="mt-4 space-y-3">
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <input
                      type="text"
                      value={memoryInput}
                      onChange={(e) => setMemoryInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddMemoryItem();
                        }
                      }}
                      placeholder="Add a fact (e.g., My blood group is O+, exam on Friday)…"
                      className="h-10 flex-1 rounded-xl border border-white/15 bg-black/60 px-3.5 text-xs text-white placeholder:text-slate-500 focus:border-cyan-300/60 focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleAddMemoryItem}
                      className="inline-flex h-10 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-cyan-300/40 bg-cyan-500/15 px-3.5 text-xs font-semibold text-cyan-100 transition hover:bg-cyan-500/25"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Add Memory</span>
                    </button>
                  </div>

                  {memoryItems.length === 0 ? (
                    <div className="rounded-xl border border-white/10 bg-black/40 px-3.5 py-3 text-center text-xs text-slate-500">
                      No saved memories yet.
                    </div>
                  ) : (
                    <ul className="max-h-60 space-y-2 overflow-y-auto pr-1">
                      {memoryItems.map((entry) => (
                        <li
                          key={entry.id}
                          className="flex items-start justify-between gap-2.5 rounded-xl border border-white/10 bg-black/45 px-3 py-2.5"
                        >
                          <div className="min-w-0 flex-1">
                            <p className="text-xs leading-relaxed text-slate-100 break-words">
                              {entry.text || entry.fact}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleDeleteMemoryItem(entry.id)}
                            aria-label={`Delete memory ${entry.fact}`}
                            className="shrink-0 cursor-pointer rounded-lg border border-rose-400/25 bg-rose-500/10 p-1.5 text-rose-200 transition hover:bg-rose-500/25"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
