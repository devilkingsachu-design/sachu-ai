export type AIProvider = 'gemini' | 'openrouter';

export type GeminiModelId = 'gemini-3.5-flash-lite' | 'gemini-3.5-flash';

export type UserHonorific = 'sir' | "ma'am";

export type AssistantStatus =
  | 'READY'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'API KEY REQUIRED';

export interface ChatAttachment {
  kind: 'image' | 'document';
  name: string;
  mimeType: string;
  dataUrl: string;
  sizeBytes?: number;
}

export interface ChatMessage {
  id: string;
  role: 'assistant' | 'user';
  text: string;
  timestamp: string;
  imageDataUrl?: string;
  attachment?: ChatAttachment;
}

export interface StoredSettings {
  geminiKey: string;
  openRouterKey: string;
  provider: AIProvider;
  geminiModel: GeminiModelId;
  floatingOrbEnabled: boolean;
  wakeWordEnabled: boolean;
  wallpaperFitnessHudEnabled: boolean;
  monochromeMode: boolean;
  honorific: UserHonorific;
}

export interface PermissionStatus {
  accessibility: boolean;
  notifications: boolean;
  allFiles: boolean;
  writeSettings: boolean;
  overlay: boolean;
  batteryOptimization: boolean;
  dndPolicy?: boolean;
  runtime: boolean;
}

export interface NotificationItem {
  key: string;
  packageName: string;
  app: string;
  title: string;
  text: string;
  timestamp: number;
  category: string;
  canReply: boolean;
}

export interface SmsMessage {
  id: string;
  sender: string;
  body: string;
  timestamp: number;
}

export interface UnwantedFileItem {
  path: string;
  name: string;
  sizeBytes: number;
  category: 'apk' | 'junk' | 'duplicate' | 'large';
}

export interface InstalledAppItem {
  name: string;
  packageName: string;
  isSystem: boolean;
  icon?: string;
}

export interface CalendarEventItem {
  title: string;
  start: number;
  location: string;
}

export interface DeviceStatus {
  batteryPct: number;
  charging: boolean;
  freeStorageGb?: number;
  networkType?: string;
  location?: { lat?: number; lng?: number };
}

export interface FitnessTelemetry {
  steps: number;
  calories: number;
}

export interface PendingConfirmation {
  id: string;
  kind: 'send_sms' | 'reply_notification' | 'delete_files' | 'call_contact' | 'uninstall_app';
  title: string;
  description: string;
  confirmLabel: string;
  files?: UnwantedFileItem[];
  selectedPaths?: string[];
  payload: Record<string, string>;
}

export interface AndroidBridgeAPI {
  // Core Gemini native HTTPS bridge
  httpPost?: (url: string, jsonBody: string) => string;

  // All-Access Permission Hub & lifecycle
  getPermissionStatusJson?: () => string;
  setDefaultAssistant: () => void;
  toggleFloatingOrb: (enable: boolean) => void;
  setLiveWallpaper: () => void;
  setWallpaperFitnessHud?: (enable: boolean) => void;
  getWallpaperFitnessHud?: () => boolean;
  getFitnessTelemetry?: () => string;
  setWakeWordEnabled?: (enable: boolean) => void;
  openAccessibilitySettings?: () => void;
  openNotificationAccessSettings?: () => void;
  openAllFilesAccessSettings?: () => void;
  openWriteSettings?: () => void;
  requestIgnoreBatteryOptimizations?: () => void;
  requestAllRuntimePermissions?: () => void;

  // Accessibility UI pilot
  performSystemAction?: (action: string) => boolean;
  runPilotAction?: (json: string) => string;

  // Communication, contacts & calendar
  getRecentNotifications?: () => string;
  replyToNotification?: (key: string, text: string) => string;
  getRecentSms?: (limit: number) => string;
  sendSms?: (number: string, body: string) => string;
  getContactsJson?: () => string;
  callContact?: (numberOrName: string) => string;
  controlCall?: (action: string) => string;
  getUpcomingEventsJson?: (days: number) => string;

  // Storage & app manager
  scanUnwantedFiles?: () => string;
  deleteFiles?: (pathsJson: string) => string;
  getInstalledApps?: () => string;
  launchApp?: (packageName: string) => boolean;
  uninstallApp?: (packageName: string) => boolean;
  openDefaultLauncherSettings?: () => void;

  // System, hardware, clipboard & navigation
  setSystemSetting?: (type: string, value: string) => string;
  getDeviceStatusJson?: () => string;
  navigateTo?: (place: string) => string;
  getClipboardText?: () => string;

  // Native Android TextToSpeech
  speak?: (text: string) => void;
  stopSpeaking?: () => void;
  isSpeaking?: () => boolean;
}

export interface LockscreenTelemetry {
  steps: number;
  calories: number;
  distanceKm: number;
  battery: number;
}

declare global {
  interface Window {
    AndroidBridge?: AndroidBridgeAPI;
    updateLockscreenTelemetry?: (data: Partial<LockscreenTelemetry>) => void;
    setLockscreenActive?: (active: boolean) => void;
    applyLockscreenGyro?: (rx: number, ry: number) => void;
    setLauncherHomeMode?: (enabled: boolean) => void;
  }
}
