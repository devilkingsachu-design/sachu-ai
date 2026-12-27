import { useState } from 'react';
import { Eye, EyeOff, ExternalLink, Loader2, ShieldCheck } from 'lucide-react';
import { BRANDING, STORAGE_KEYS } from '../config/branding';
import { validateApiKey } from '../services/aiClient';
import type { AIProvider, GeminiModelId, UserHonorific } from '../types/assistant';
import { OrbAvatar } from './OrbAvatar';

interface InitializeCoreModalProps {
  initialProvider: AIProvider;
  initialHonorific: UserHonorific;
  geminiModel: GeminiModelId;
  onActivate: (
    provider: AIProvider,
    apiKey: string,
    honorific: UserHonorific,
    infoNote?: string
  ) => void;
}

/**
 * First-launch onboarding modal displayed whenever neither personal API key is
 * present in device localStorage.
 */
export function InitializeCoreModal({
  initialProvider,
  initialHonorific,
  geminiModel,
  onActivate,
}: InitializeCoreModalProps) {
  const [provider, setProvider] = useState<AIProvider>(initialProvider);
  const [honorific, setHonorific] = useState<UserHonorific>(initialHonorific);
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [validating, setValidating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = apiKey.trim();
    if (!trimmed) {
      setError('Please enter your personal API key to activate the core.');
      return;
    }

    setValidating(true);
    setError(null);
    const result = await validateApiKey(provider, trimmed, geminiModel);
    setValidating(false);

    if (!result.ok) {
      setError(result.message);
      return;
    }

    localStorage.setItem(STORAGE_KEYS.USER_HONORIFIC, honorific);
    onActivate(provider, trimmed, honorific, result.savedInPreview ? result.message : undefined);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="init-core-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 px-5 py-6"
    >
      <div className="w-full max-w-md rounded-2xl border border-cyan-200/20 bg-[#0A0E15]/96 p-6 shadow-[0_24px_80px_rgba(0,0,0,0.9)] sm:p-7">
        <div className="mb-5 flex items-center gap-3.5">
          <OrbAvatar size={46} />
          <div>
            <h2
              id="init-core-title"
              className="text-base font-semibold tracking-[0.2em] text-white"
            >
              INITIALIZE CORE
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Your personal API key stays strictly on this device.
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="space-y-5">
          <div>
            <span className="mb-2 block text-[11px] font-medium tracking-[0.14em] text-slate-400">
              HOW SHOULD SACHU AI ADDRESS YOU?
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                aria-pressed={honorific === 'sir'}
                onClick={() => {
                  setHonorific('sir');
                  localStorage.setItem(STORAGE_KEYS.USER_HONORIFIC, 'sir');
                }}
                className={`h-11 cursor-pointer rounded-xl border px-3 text-xs font-medium transition-colors ${
                  honorific === 'sir'
                    ? 'border-cyan-200/80 bg-cyan-400/20 text-cyan-100'
                    : 'border-white/15 bg-[#111722] text-slate-300 hover:border-white/30'
                }`}
              >
                Male (Sir)
              </button>
              <button
                type="button"
                aria-pressed={honorific === "ma'am"}
                onClick={() => {
                  setHonorific("ma'am");
                  localStorage.setItem(STORAGE_KEYS.USER_HONORIFIC, "ma'am");
                }}
                className={`h-11 cursor-pointer rounded-xl border px-3 text-xs font-medium transition-colors ${
                  honorific === "ma'am"
                    ? 'border-cyan-200/80 bg-cyan-400/20 text-cyan-100'
                    : 'border-white/15 bg-[#111722] text-slate-300 hover:border-white/30'
                }`}
              >
                Female (Ma&apos;am)
              </button>
            </div>
          </div>

          <div>
            <span className="mb-2 block text-[11px] font-medium tracking-[0.14em] text-slate-400">
              SELECT AI PROVIDER
            </span>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setProvider('gemini');
                  setError(null);
                }}
                className={`h-11 cursor-pointer rounded-xl border px-3 text-xs font-medium transition-colors ${
                  provider === 'gemini'
                    ? 'border-white bg-white text-black'
                    : 'border-white/15 bg-[#111722] text-slate-300 hover:border-white/30'
                }`}
              >
                Google Gemini
              </button>
              <button
                type="button"
                onClick={() => {
                  setProvider('openrouter');
                  setError(null);
                }}
                className={`h-11 cursor-pointer rounded-xl border px-3 text-xs font-medium transition-colors ${
                  provider === 'openrouter'
                    ? 'border-white bg-white text-black'
                    : 'border-white/15 bg-[#111722] text-slate-300 hover:border-white/30'
                }`}
              >
                OpenRouter (Free)
              </button>
            </div>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <label
                htmlFor="init-api-key"
                className="text-[11px] font-medium tracking-[0.14em] text-slate-400"
              >
                {provider === 'gemini' ? 'GOOGLE GEMINI API KEY' : 'OPENROUTER API KEY'}
              </label>
              <a
                href={BRANDING.GEMINI_KEY_HELP_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-cyan-300 hover:text-cyan-200"
              >
                <span>Get free Gemini key</span>
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
              </a>
            </div>
            <div className="relative">
              <input
                id="init-api-key"
                type={showKey ? 'text' : 'password'}
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  if (error) setError(null);
                }}
                placeholder={
                  provider === 'gemini' ? 'Paste AIza… key' : 'Paste sk-or-… key'
                }
                autoComplete="off"
                spellCheck={false}
                className="h-12 w-full rounded-xl border border-white/15 bg-[#05080D] pr-11 pl-4 text-sm text-white placeholder:text-slate-500 focus:border-cyan-300/60 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((s) => !s)}
                aria-label={showKey ? 'Hide API key' : 'Show API key'}
                className="absolute top-1/2 right-2.5 flex h-8 w-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-lg text-slate-400 hover:text-white"
              >
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div
              role="alert"
              className="rounded-xl border border-rose-400/30 bg-rose-500/10 px-3.5 py-2.5 text-xs text-rose-200"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={validating}
            className="flex h-12 w-full cursor-pointer items-center justify-center gap-2 rounded-xl bg-white text-xs font-semibold tracking-[0.18em] text-black transition-colors hover:bg-cyan-50 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {validating ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>VALIDATING…</span>
              </>
            ) : (
              <>
                <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                <span>ACTIVATE CORE</span>
              </>
            )}
          </button>

          <p className="text-center text-[11px] leading-relaxed text-slate-500">
            Stored locally in device storage ({provider === 'gemini' ? 'user_gemini_api_key' : 'user_openrouter_api_key'}). Zero keys are bundled in this app.
          </p>
        </form>
      </div>
    </div>
  );
}
