import { formatHonorificLabel, getStoredHonorific } from '../config/branding';
import type { RoutineMode, UserHonorific } from '../types/assistant';

export const ROUTINES_STORAGE_KEY = 'sachu_routines_v1';

export interface RoutineMacroConfig {
  id: Exclude<RoutineMode, 'normal'>;
  label: string;
  brightnessPct?: number;
  dnd: boolean;
  mediaVolumePct?: number;
  defaultAlarm?: string;
  powerOffAfter?: boolean;
}

export const DEFAULT_ROUTINES: Record<Exclude<RoutineMode, 'normal'>, RoutineMacroConfig> = {
  gaming: {
    id: 'gaming',
    label: 'Gaming Mode',
    brightnessPct: 100,
    dnd: true,
  },
  sleep: {
    id: 'sleep',
    label: 'Sleep Mode',
    brightnessPct: 5,
    dnd: true,
    defaultAlarm: '06:30',
    powerOffAfter: true,
  },
  focus: {
    id: 'focus',
    label: 'Focus Mode',
    dnd: true,
    mediaVolumePct: 0,
  },
};

export interface ParsedRoutineCommand {
  mode: RoutineMode;
  alarmTime?: { hour: number; minute: number; formatted: string };
}

export function loadCustomRoutines(): Record<Exclude<RoutineMode, 'normal'>, RoutineMacroConfig> {
  try {
    const raw =
      typeof window !== 'undefined' ? window.localStorage?.getItem(ROUTINES_STORAGE_KEY) : null;
    if (!raw) return DEFAULT_ROUTINES;
    const parsed = JSON.parse(raw) as Partial<Record<Exclude<RoutineMode, 'normal'>, Partial<RoutineMacroConfig>>>;
    return {
      gaming: { ...DEFAULT_ROUTINES.gaming, ...(parsed.gaming ?? {}) },
      sleep: { ...DEFAULT_ROUTINES.sleep, ...(parsed.sleep ?? {}) },
      focus: { ...DEFAULT_ROUTINES.focus, ...(parsed.focus ?? {}) },
    };
  } catch {
    return DEFAULT_ROUTINES;
  }
}

export function saveCustomRoutines(
  next: Partial<Record<Exclude<RoutineMode, 'normal'>, Partial<RoutineMacroConfig>>>
): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const current = loadCustomRoutines();
    const merged = {
      gaming: { ...current.gaming, ...(next.gaming ?? {}) },
      sleep: { ...current.sleep, ...(next.sleep ?? {}) },
      focus: { ...current.focus, ...(next.focus ?? {}) },
    };
    window.localStorage.setItem(ROUTINES_STORAGE_KEY, JSON.stringify(merged));
  } catch {
    // ignore storage errors
  }
}

export function parseAlarmTimeFromText(
  text: string
): { hour: number; minute: number; formatted: string } | undefined {
  const m = text.match(/(?:alarm(?:\s+for|\s+at)?|wake\s+me\s+(?:up\s+)?at|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (!m) return undefined;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const meridiem = (m[3] ?? '').toLowerCase();
  if (Number.isNaN(hour) || Number.isNaN(minute) || minute < 0 || minute > 59) return undefined;
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour < 0 || hour > 23) return undefined;
  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  return { hour, minute, formatted: `${hh}:${mm}` };
}

export function parseRoutineCommand(rawInput: string): ParsedRoutineCommand | null {
  const input = rawInput.trim();
  const lower = input.toLowerCase().replace(/[.,!?]+$/g, '').trim();

  if (
    /\b(exit|stop|disable|deactivate|turn off|cancel)\s+(gaming|sleep|work|focus)\s*(mode|protocol|protocols)?\b/.test(
      lower
    ) ||
    /\b(normal mode|standard mode|default mode|reset mode)\b/.test(lower)
  ) {
    return { mode: 'normal' };
  }

  if (
    /\b(gaming mode|game mode|start gaming|enable gaming|activate gaming|gaming protocol)\b/.test(
      lower
    ) ||
    lower === 'gaming'
  ) {
    return { mode: 'gaming' };
  }

  if (
    /\b(sleep mode|bedtime mode|good\s*night mode|night mode|going to sleep|enable sleep|activate sleep)\b/.test(
      lower
    ) ||
    lower === 'sleep' ||
    /^good\s*night(?:\s+sachu)?$/i.test(lower)
  ) {
    return {
      mode: 'sleep',
      alarmTime: parseAlarmTimeFromText(input),
    };
  }

  if (
    /\b(work mode|focus mode|work\s*\/\s*focus mode|deep work|study mode|enable focus|activate focus|start focus|work protocol)\b/.test(
      lower
    ) ||
    lower === 'focus' ||
    lower === 'work'
  ) {
    return { mode: 'focus' };
  }

  return null;
}

export interface RoutineExecutionResult {
  mode: RoutineMode;
  reply: string;
  triggerSleepWindDown: boolean;
  awaitingSleepAlarmConfirm: boolean;
}

export function executeRoutineMacro(
  mode: RoutineMode,
  options: {
    alarmTime?: { hour: number; minute: number; formatted: string };
    honorific?: UserHonorific;
  } = {}
): RoutineExecutionResult {
  const honorific = options.honorific ?? getStoredHonorific();
  const label = formatHonorificLabel(honorific);
  const bridge = typeof window !== 'undefined' ? window.AndroidBridge : undefined;

  if (mode === 'normal') {
    if (bridge?.executeRoutine) {
      bridge.executeRoutine('normal');
    } else if (bridge?.setSystemSetting) {
      bridge.setSystemSetting('dnd', 'off');
    }
    return {
      mode: 'normal',
      reply: `Standard protocols restored, ${label}. Hologram returning to cyan baseline.`,
      triggerSleepWindDown: false,
      awaitingSleepAlarmConfirm: false,
    };
  }

  if (mode === 'gaming') {
    if (bridge?.executeRoutine) {
      bridge.executeRoutine('gaming');
    } else if (bridge?.setSystemSetting) {
      bridge.setSystemSetting('brightness', '100');
      bridge.setSystemSetting('dnd', 'on');
    }
    return {
      mode: 'gaming',
      reply: `Gaming protocols engaged, ${label}. Brightness maximized, Do Not Disturb active, crimson-amber alert core online.`,
      triggerSleepWindDown: false,
      awaitingSleepAlarmConfirm: false,
    };
  }

  if (mode === 'focus') {
    if (bridge?.executeRoutine) {
      bridge.executeRoutine('focus');
    } else if (bridge?.setSystemSetting) {
      bridge.setSystemSetting('dnd', 'on');
      bridge.setSystemSetting('volume_media', '0');
    }
    return {
      mode: 'focus',
      reply: `Focus mode engaged, ${label}. Do Not Disturb enabled, media silenced, standing by in calm low-pulse mode.`,
      triggerSleepWindDown: false,
      awaitingSleepAlarmConfirm: false,
    };
  }

  // Sleep Mode
  if (bridge?.executeRoutine) {
    bridge.executeRoutine('sleep');
  } else if (bridge?.setSystemSetting) {
    bridge.setSystemSetting('brightness', '5');
    bridge.setSystemSetting('dnd', 'on');
  }

  if (options.alarmTime) {
    let alarmOk = false;
    let alarmErr = '';
    if (bridge?.setAlarmOrTimer) {
      alarmOk = bridge.setAlarmOrTimer(
        'alarm',
        0,
        options.alarmTime.hour,
        options.alarmTime.minute,
        'Sachu Morning Alarm'
      );
      if (!alarmOk) {
        alarmErr = bridge.getLastAlarmError?.()?.trim() || 'Unable to set morning alarm.';
      }
    } else if (bridge?.setMorningAlarm) {
      try {
        const res = JSON.parse(
          bridge.setMorningAlarm(
            options.alarmTime.hour,
            options.alarmTime.minute,
            'Sachu Morning Alarm'
          ) || '{}'
        ) as { ok?: boolean; message?: string };
        alarmOk = res.ok === true;
        if (!alarmOk) {
          alarmErr = res.message || 'Unable to set morning alarm.';
        }
      } catch {
        alarmErr = 'Unable to verify morning alarm status.';
      }
    } else {
      alarmErr = 'Native Android APK bridge is required to set alarms.';
    }

    const alarmSummary = alarmOk
      ? `morning alarm set for ${options.alarmTime.formatted}`
      : `could not set morning alarm (${alarmErr})`;

    return {
      mode: 'sleep',
      reply: `Sleep mode engaged, ${label}. Screen dimmed, Do Not Disturb enabled, ${alarmSummary}. Initiating wind-down.`,
      triggerSleepWindDown: true,
      awaitingSleepAlarmConfirm: false,
    };
  }

  const routines = loadCustomRoutines();
  const defaultAlarm = routines.sleep.defaultAlarm || '06:30';
  return {
    mode: 'sleep',
    reply: `Sleep mode engaged, ${label}. Screen dimmed and Do Not Disturb enabled. What time should I set your morning alarm (for example, say "set alarm ${defaultAlarm}" or "no alarm") before I power down?`,
    triggerSleepWindDown: false,
    awaitingSleepAlarmConfirm: true,
  };
}
