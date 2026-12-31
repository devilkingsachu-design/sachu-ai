import { useState } from 'react';
import { ChevronDown, ChevronRight, Clock, Mail, MessageSquare, ShieldAlert } from 'lucide-react';
import type { BriefingData } from '../types/assistant';

interface BriefingCardProps {
  briefing: BriefingData;
  onRefreshUsage?: () => void;
}

export function BriefingCard({ briefing, onRefreshUsage }: BriefingCardProps) {
  const [expandedApps, setExpandedApps] = useState<Record<string, boolean>>({});

  const toggleApp = (appKey: string) => {
    setExpandedApps((prev) => ({ ...prev, [appKey]: !prev[appKey] }));
  };

  const maxUsageMins = Math.max(
    1,
    ...briefing.usage.apps.map((a) => (typeof a.minutes === 'number' ? a.minutes : 1))
  );

  return (
    <div className="mt-3 space-y-3">
      {/* 1. Today's Messages (All Received Today — Read & Unread) */}
      <div className="rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-3.5 shadow-[0_0_24px_rgba(34,211,238,0.12)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
          <div className="flex items-center gap-2">
            <MessageSquare className="h-4 w-4 text-cyan-300" aria-hidden="true" />
            <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
              Today&apos;s Messages (Read &amp; Unread)
            </span>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="rounded-md border border-cyan-300/35 bg-cyan-400/15 px-2 py-0.5 font-semibold text-cyan-100 tabular-nums">
              {briefing.messages.totalReceivedToday} today
            </span>
            <span className="rounded-md border border-white/15 bg-black/50 px-2 py-0.5 text-slate-300 tabular-nums">
              {briefing.messages.unreadNow} unread now
            </span>
          </div>
        </div>

        {briefing.messages.byApp.length === 0 ? (
          <p className="mt-2.5 text-xs text-slate-400">
            No chat messages logged since midnight today.
          </p>
        ) : (
          <div className="mt-2.5 space-y-2">
            {briefing.messages.byApp.map((group) => {
              const key = group.packageName || group.appLabel;
              const isOpen = !!expandedApps[key];
              return (
                <div
                  key={key}
                  className="overflow-hidden rounded-xl border border-white/10 bg-black/45"
                >
                  <button
                    type="button"
                    onClick={() => toggleApp(key)}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left transition-colors hover:bg-white/5"
                  >
                    <div className="flex items-center gap-2">
                      {isOpen ? (
                        <ChevronDown className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                      )}
                      <span className="text-xs font-semibold text-white">{group.appLabel}</span>
                    </div>
                    <span className="text-[11px] font-semibold text-cyan-200 tabular-nums">
                      {group.totalToday} received today
                    </span>
                  </button>

                  {isOpen && (
                    <div className="divide-y divide-white/8 border-t border-white/10 px-3 py-1.5">
                      {group.messages.slice(0, 10).map((m, idx) => (
                        <div key={`${m.sender}-${idx}`} className="py-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[11px] font-semibold text-cyan-200">
                              {m.sender}
                            </span>
                            {m.time && (
                              <span className="text-[10px] text-slate-400 tabular-nums">
                                {m.time}
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs leading-snug text-slate-200 line-clamp-2">
                            {m.text}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* 2. Priority Mails (Non-Spam) */}
      <div className="rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-3.5 shadow-[0_0_24px_rgba(34,211,238,0.12)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
          <div className="flex items-center gap-2">
            <Mail className="h-4 w-4 text-sky-300" aria-hidden="true" />
            <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
              Priority Mails (Non-Spam)
            </span>
          </div>
          <span className="rounded-md border border-sky-300/35 bg-sky-400/15 px-2 py-0.5 text-[11px] font-semibold text-sky-100 tabular-nums">
            {briefing.priorityEmails.length} important / {briefing.totalEmailsToday} today
          </span>
        </div>

        {briefing.priorityEmails.length === 0 ? (
          <p className="mt-2.5 text-xs text-slate-400">
            {briefing.totalEmailsToday > 0
              ? `Filtered out ${briefing.totalEmailsToday} automated/OTP/promotional email${briefing.totalEmailsToday === 1 ? '' : 's'}. No urgent personal mails today.`
              : 'No incoming emails logged today.'}
          </p>
        ) : (
          <div className="mt-2.5 space-y-2">
            {briefing.priorityEmails.map((em, idx) => (
              <div
                key={`${em.sender}-${idx}`}
                className="rounded-xl border border-white/12 bg-black/45 px-3 py-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white">{em.sender}</span>
                  {em.time && (
                    <span className="text-[10px] text-slate-400 tabular-nums">{em.time}</span>
                  )}
                </div>
                <p className="mt-0.5 text-xs font-medium text-cyan-200">{em.subject}</p>
                {em.reason && (
                  <p className="mt-1 text-[11px] text-slate-400 italic">{em.reason}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Today's App Usage */}
      <div className="rounded-2xl border border-cyan-300/35 bg-[#07111C]/95 p-3.5 shadow-[0_0_24px_rgba(34,211,238,0.12)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5">
          <div className="flex items-center gap-2">
            <Clock className="h-4 w-4 text-emerald-300" aria-hidden="true" />
            <span className="text-xs font-semibold tracking-[0.08em] text-cyan-100 uppercase">
              Today&apos;s App Usage
            </span>
          </div>
          {!briefing.usage.permissionRequired && (
            <span className="rounded-md border border-emerald-300/35 bg-emerald-400/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-100 tabular-nums">
              Total: {briefing.usage.totalFormatted || `${briefing.usage.totalMinutes}m`}
            </span>
          )}
        </div>

        {briefing.usage.permissionRequired ? (
          <div className="mt-3 flex flex-col gap-2.5 rounded-xl border border-amber-300/35 bg-amber-500/10 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-start gap-2">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
              <p className="text-xs text-amber-100">
                Usage Access permission is required to rank today&apos;s app screen time.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                window.AndroidBridge?.openUsageAccessSettings?.();
                onRefreshUsage?.();
              }}
              className="shrink-0 cursor-pointer rounded-lg border border-amber-300/60 bg-amber-400/20 px-3 py-1.5 text-[11px] font-semibold text-amber-50 transition-colors hover:bg-amber-400/30"
            >
              Grant Usage Access
            </button>
          </div>
        ) : briefing.usage.apps.length === 0 ? (
          <p className="mt-2.5 text-xs text-slate-400">
            No foreground app usage over 1 minute recorded today.
          </p>
        ) : (
          <div className="mt-2.5 space-y-2">
            {briefing.usage.apps.map((app, idx) => {
              const pct = Math.max(8, Math.round((app.minutes / maxUsageMins) * 100));
              return (
                <div key={`${app.appLabel}-${idx}`} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-white">
                      {idx + 1}. {app.appLabel}
                    </span>
                    <span className="font-semibold text-cyan-200 tabular-nums">
                      {app.formatted}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                    <div
                      className="h-full rounded-full bg-gradient-to-r from-cyan-400 to-sky-400"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
