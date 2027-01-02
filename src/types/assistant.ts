export type AIProvider = 'gemini' | 'openrouter';

export type GeminiModelId = 'gemini-3-flash' | 'gemini-3.5-flash-lite' | 'gemini-3.5-flash';

export type UserHonorific = 'sir' | "ma'am";

export type VoiceLanguage = 'en' | 'ta';

export type RoutineMode = 'normal' | 'gaming' | 'sleep' | 'focus';

export type AssistantStatus =
  | 'READY'
  | 'LISTENING'
  | 'THINKING'
  | 'SPEAKING'
  | 'API KEY REQUIRED'
  | 'SYSTEM OFFLINE';

export interface ChatAttachment {
  kind: 'image' | 'video' | 'document';
  name: string;
  mimeType: string;
  dataUrl: string;
  sizeBytes?: number;
  frameCount?: number;
  durationSec?: number;
}

export interface UnreadMessageItem {
  id: string;
  sender: string;
  text: string;
  time: string;
  hasDirectReply: boolean;
}

export interface UnreadAppGroup {
  appLabel: string;
  packageName: string;
  unreadCount: number;
  messages: UnreadMessageItem[];
}

export interface SelectedUnreadTarget {
  id: string;
  appLabel: string;
  packageName: string;
  sender: string;
  text: string;
}

export interface ReferenceImage {
  title: string;
  thumbnailUrl: string;
  fullUrl: string;
  pageUrl?: string;
}

export type VisionScanMode = 'explain' | 'notes';

export interface QuizQuestion {
  question: string;
  options: [string, string, string, string];
  correctIndex: number;
  explanation: string;
}

export interface QuizSessionData {
  topic: string;
  questions: QuizQuestion[];
}

export interface FoodCardItem {
  name: string;
  dish: string;
  priceInr: number;
  distanceKm: number;
  area?: string;
  rating?: string;
}

export interface BusCardItem {
  operator: string;
  busType: string;
  departure: string;
  arrival: string;
  departureMinutes: number;
  priceInr: number;
  routeNote: string;
}

export interface TrainCardItem {
  trainNumber: string;
  trainName: string;
  departure: string;
  arrival: string;
  departureMinutes: number;
  fares: string;
  minPriceInr: number;
}

export type DiscoveryCardType = 'food' | 'bus' | 'train' | 'bus_choice';

export interface DiscoveryPayload {
  type: DiscoveryCardType;
  title?: string;
  locationLabel?: string;
  origin?: string;
  destination?: string;
  foodItems?: FoodCardItem[];
  busItems?: BusCardItem[];
  trainItems?: TrainCardItem[];
  busMode?: 'private' | 'government';
}

export interface TodayMessageEntry {
  sender: string;
  text: string;
  time: string;
  timestamp?: number;
}

export interface TodayMessageAppGroup {
  appLabel: string;
  packageName?: string;
  totalToday: number;
  messages: TodayMessageEntry[];
}

export interface TodayAllMessagesPayload {
  totalReceivedToday: number;
  unreadNow: number;
  byApp: TodayMessageAppGroup[];
}

export interface TodayEmailItem {
  appLabel: string;
  packageName?: string;
  sender: string;
  subject: string;
  snippet?: string;
  time: string;
  timestamp?: number;
}

export interface PriorityEmailItem {
  sender: string;
  subject: string;
  time: string;
  appLabel?: string;
  reason?: string;
}

export interface TodayEmailsPayload {
  totalToday: number;
  emails: TodayEmailItem[];
}

export interface AppUsageItem {
  appLabel: string;
  packageName?: string;
  minutes: number;
  formatted: string;
}

export interface TodayAppUsagePayload {
  permissionRequired: boolean;
  totalMinutes: number;
  totalFormatted?: string;
  apps: AppUsageItem[];
}

export interface BriefingData {
  batteryPct?: number;
  charging?: boolean;
  locationArea?: string;
  weatherSummary?: string;
  messages: TodayAllMessagesPayload;
  totalEmailsToday: number;
  priorityEmails: PriorityEmailItem[];
  usage: TodayAppUsagePayload;
}

export interface GeneratedImageData {
  url: string;
  prompt: string;
  source: 'pollinations' | 'gemini';
}

export interface ChatMessage {
  id: string;
  role: 'assistant' | 'user';
  text: string;
  timestamp: string;
  imageDataUrl?: string;
  attachment?: ChatAttachment;
  unreadAppGroups?: UnreadAppGroup[];
  referenceImages?: ReferenceImage[];
  generatedImage?: GeneratedImageData;
  quiz?: QuizSessionData;
  discovery?: DiscoveryPayload;
  briefing?: BriefingData;
}

export interface WhatsAppWhitelistEntry {
  number: string;
  label?: string;
}

export interface UrgentAlertPayload {
  sender: string;
  phone: string;
  text: string;
  timestamp: number;
}

export interface StoredSettings {
  geminiKey: string;
  openRouterKey: string;
  openRouterEngineMode: string;
  elevenLabsApiKey: string;
  provider: AIProvider;
  geminiModel: GeminiModelId;
  wakeWordEnabled: boolean;
  whisperNotificationsEnabled: boolean;
  whatsappAutoReplyEnabled: boolean;
  whatsappAutoReplyWhitelist: WhatsAppWhitelistEntry[];
  wallpaperFitnessHudEnabled: boolean;
  honorific: UserHonorific;
  voiceLanguage: VoiceLanguage;
  secretDialCode: string;
}

export interface PermissionStatus {
  accessibility: boolean;
  notifications: boolean;
  allFiles: boolean;
  writeSettings: boolean;
  batteryOptimization: boolean;
  dndPolicy?: boolean;
  runtime: boolean;
  callPhone?: boolean;
  readContacts?: boolean;
  camera?: boolean;
  modifyAudioSettings?: boolean;
  readPhoneState?: boolean;
  overlay?: boolean;
  fineLocation?: boolean;
  coarseLocation?: boolean;
  backgroundLocation?: boolean;
  exactAlarm?: boolean;
  postNotifications?: boolean;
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
  hasRemoteInput?: boolean;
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
  unreadPriorityCount?: number;
  location?: { lat?: number; lng?: number };
}

export interface FitnessTelemetry {
  steps: number;
  calories: number;
}

export type ActionStepType =
  | 'open_app'
  | 'tap_search_and_type'
  | 'click_nth_result'
  | 'seek_video_seconds'
  | 'click_text'
  | 'type_text'
  | 'scroll'
  | 'wait_ms'
  | 'prepare_delete_recent_file'
  | 'OPEN_CAMERA'
  | 'SWITCH_SELFIE'
  | 'CAPTURE_PHOTO'
  | 'OPEN_APP'
  | 'YOUTUBE_SEARCH'
  | 'YOUTUBE_CLICK_VIDEO'
  | 'YOUTUBE_SKIP_SECONDS'
  | 'TOGGLE_SETTING'
  | 'SET_ALARM_TIMER'
  | 'SYSTEM_BACK_HOME'
  | 'SEND_WHATSAPP_MESSAGE'
  | 'SEND_WHATSAPP_MEDIA'
  | 'SEND_SMS'
  | 'SEND_EMAIL'
  | 'CAPTURE_GALLERY_PHOTO'
  | 'CALL_AND_SPEAK_RELAY'
  | 'SEND_WHATSAPP_VOICE_NOTE'
  | 'ORDER_FOOD_OR_PRODUCT'
  | 'UI_INTERACT'
  | 'READ_SCREEN_AND_DECIDE'
  | 'ANALYZE_CURRENT_SCREEN'
  | 'EXECUTE_ROUTINE'
  | 'DAILY_BRIEFING'
  | 'SET_SMART_REMINDER'
  | 'BOOK_TRAVEL_OR_RIDE'
  | 'SEND_WHATSAPP_DIRECT';

export interface ActionStep {
  type: ActionStepType;
  action?: string;
  camera?: 'front' | 'rear';
  contact?: string;
  contactName?: string;
  spokenMessage?: string;
  lens?: 'front' | 'back';
  saveToGallery?: boolean;
  shareToWhatsAppContact?: string;
  intent?: 'CLICK' | 'TYPE' | 'SCROLL' | 'BACK' | 'HOME' | 'RECENTS';
  targetText?: string;
  inputText?: string;
  goal?: string;
  platform?: 'swiggy' | 'zomato' | 'amazon' | 'flipkart' | 'auto';
  itemQuery?: string;
  appName?: string;
  packageName?: string;
  query?: string;
  submit?: boolean;
  index?: number;
  seconds?: number;
  secondsFromNow?: number;
  hour?: number;
  minute?: number;
  label?: string;
  setting?: string;
  state?: string;
  mediaType?: 'photo' | 'file';
  recipient?: string;
  subject?: string;
  body?: string;
  text?: string;
  direction?: 'down' | 'up';
  ms?: number;
  category?: 'video' | 'any';
  folder?: string;
  mode?: RoutineMode | 'alarm' | 'timer';
  alarmTime?: string;
  reminderKind?: 'time' | 'location';
  reminderTask?: string;
  triggerAtMs?: number;
  placeQuery?: string;
  locationMode?: 'arrive' | 'leave';
  travelMode?: 'bus' | 'train' | 'cab' | 'bike';
  origin?: string;
  destination?: string;
  travelDate?: string;
  preferredPackage?: string;
  passengerJson?: string;
}

export interface ActionPlan {
  isActionPlan: boolean;
  spokenSummary: string;
  steps: ActionStep[];
}

export interface PrepareDeleteResult {
  ok: boolean;
  found?: boolean;
  needsPermission?: boolean;
  allFilesEnabled?: boolean;
  accessibilityEnabled?: boolean;
  missingPermissions?: string[];
  path?: string;
  fileName?: string;
  size?: string;
  sizeBytes?: number;
  category?: string;
  message?: string;
  speak?: string;
}

export interface ActionPlanStatusEvent {
  phase?:
    | 'step_done'
    | 'step_failed'
    | 'plan_complete'
    | 'cancelled'
    | 'approval_required'
    | 'screen_decide_request'
    | 'entity_update'
    | 'analyze_screen_request'
    | 'screen_vision_ready';
  step?: number;
  total?: number;
  type?: string;
  ok?: boolean;
  offlineStopped?: boolean;
  message?: string;
  speak?: string;
  app?: string;
  recipient?: string;
  subject?: string;
  mediaType?: string;
  attachmentLabel?: string;
  approvalType?: MessageApprovalType;
  goal?: string;
  requestId?: string;
  screenNodes?: string;
  imageBase64?: string;
  shopName?: string;
  itemQuery?: string;
  distance?: string;
  found?: boolean;
  needsPermission?: boolean;
  missingPermissions?: string[];
  fileName?: string;
  size?: string;
  path?: string;
}

export interface ContactCandidateItem {
  name: string;
  number: string;
  formattedNumber: string;
  score: number;
}

export interface PendingConfirmation {
  id: string;
  kind:
    | 'send_sms'
    | 'reply_notification'
    | 'delete_files'
    | 'delete_pending_file'
    | 'open_permission_settings'
    | 'call_contact'
    | 'schedule_call'
    | 'call_disambiguation'
    | 'uninstall_app';
  title: string;
  description: string;
  confirmLabel: string;
  files?: UnwantedFileItem[];
  selectedPaths?: string[];
  candidates?: ContactCandidateItem[];
  payload: Record<string, string>;
}

export type MessageApprovalType =
  | 'text'
  | 'reply'
  | 'voice_note'
  | 'sms'
  | 'media'
  | 'email'
  | 'whatsapp';

export interface PendingMessageApproval {
  id: string;
  app: string;
  recipient: string;
  message: string;
  type: MessageApprovalType;
  notificationKey?: string;
  replyTarget?: string;
  strictUnreadLock?: boolean;
  attachmentLabel?: string;
  subject?: string;
  pipelineResume?: boolean;
}

export interface AndroidBridgeAPI {
  // Core Gemini native HTTPS bridge
  httpPost?: (url: string, jsonBody: string) => string;

  // All-Access Permission Hub & lifecycle
  getPermissionStatusJson?: () => string;
  setDefaultAssistant: () => void;
  setLiveWallpaper: () => void;
  setWallpaperFitnessHud?: (enable: boolean) => void;
  getWallpaperFitnessHud?: () => boolean;
  getFitnessTelemetry?: () => string;
  setWakeWordEnabled?: (enable: boolean) => void;
  setWhisperNotificationsEnabled?: (enable: boolean) => void;
  getWhisperNotificationsEnabled?: () => boolean;
  openAccessibilitySettings?: () => void;
  openNotificationAccessSettings?: () => void;
  openAllFilesAccessSettings?: () => void;
  openWriteSettings?: () => void;
  requestIgnoreBatteryOptimizations?: () => void;
  openOverlaySettings?: () => void;
  requestAllRuntimePermissions?: () => void;
  requestBackgroundLocationPermission?: () => void;
  openExactAlarmSettings?: () => void;
  openAppNotificationSettings?: () => void;

  // Accessibility UI pilot & autonomous multi-step agent
  performSystemAction?: (action: string) => boolean;
  runPilotAction?: (json: string) => string;
  executeActionPipeline?: (stepsJson: string) => string;
  resumeActionPipeline?: (approved: boolean) => string;
  executeActionPlan?: (stepsJson: string) => string;
  executeSequence?: (stepsJson: string) => string;
  executeAutonomousTask?: (taskPlanJson: string) => string;
  getScreenNodesJson?: () => string;
  captureScreenSnapshotAsync?: (requestId: string) => void;
  performDynamicAction?: (actionJson: string) => string;
  prepareDeleteRecentFile?: (category: string) => string;
  confirmDeletePendingFile?: () => string;
  cancelDeletePendingFile?: () => string;

  // Offline-capable telemetry, connectivity & native speech recognition
  isNetworkAvailable?: () => boolean;
  getCurrentLocation?: () => string;
  getLiveLocationJson?: () => string;
  isDeviceLocked?: () => boolean;
  isMasterPowerOn?: () => boolean;
  setMasterPower?: (enabled: boolean) => boolean;
  getDeviceStorage?: () => string;
  readLatestMessages?: () => string;
  startNativeListening?: () => boolean;
  stopNativeListening?: () => void;

  // Communication, contacts & calendar
  getRecentNotifications?: () => string;
  getUnreadMessagesByAppJson?: () => string;
  getTodayAllMessagesJson?: () => string;
  getTodayEmailsSummaryJson?: () => string;
  getTodayAppUsageJson?: () => string;
  openUsageAccessSettings?: () => void;
  requestCameraPermission?: () => boolean;
  replyToNotification?: (key: string, text: string) => string;
  replyToSpecificNotification?: (notifId: string, sender: string, replyText: string) => string;
  getLastIncomingNotificationJson?: () => string;
  getPendingVoiceApprovalJson?: () => string;
  resolvePendingVoiceApproval?: (granted: boolean) => string;
  replyToUniversalNotification?: (targetSenderOrApp: string, replyText: string) => string;
  getCatchUpSummaryJson?: () => string;
  getRecentSms?: (limit: number) => string;
  sendSms?: (number: string, body: string) => string;
  getContactsJson?: () => string;
  resolveContactByName?: (queryName: string) => string;
  scheduleNativeCall?: (contactName: string, phoneNumber: string, delayMillis: number) => string;
  callContact?: (numberOrName: string) => string;
  sendWhatsAppDirect?: (contactName: string, messageText: string) => string;
  sendWhatsAppText?: (contactName: string, message: string) => string;
  sendWhatsAppVoiceNote?: (contactName: string, spokenMessage: string) => string;
  startAutonomousOrder?: (platform: string, query: string) => string;
  startTravelBooking?: (
    mode: string,
    origin: string,
    destination: string,
    travelDate: string,
    preferredPackage: string,
    passengerJson: string
  ) => string;
  stopViewingHologram?: () => string;
  respondToPendingOrder?: (answer: string) => string;
  controlCall?: (action: string) => string;
  getUpcomingEventsJson?: (days: number) => string;

  // Storage & app manager
  scanUnwantedFiles?: () => string;
  deleteFiles?: (pathsJson: string) => string;
  getInstalledApps?: () => string;
  launchApp?: (packageName: string) => boolean;
  uninstallApp?: (packageName: string) => boolean;

  // System, hardware, clipboard, reminders & navigation
  setSystemSetting?: (type: string, value: string) => string;
  executeRoutine?: (mode: string) => string;
  setAlarmOrTimer?: (
    type: string,
    secondsFromNow: number,
    hour: number,
    minute: number,
    label: string
  ) => boolean;
  getLastAlarmError?: () => string;
  setMorningAlarm?: (hour: number, minute: number, label: string) => string;
  scheduleTimeReminder?: (id: string, task: string, triggerAtMs: number) => string;
  scheduleLocationReminder?: (id: string, task: string, placeQuery: string, mode: string) => string;
  cancelSmartReminder?: (id: string) => string;
  getDeviceStatusJson?: () => string;
  navigateTo?: (place: string) => string;
  getClipboardText?: () => string;

  // Native Android TextToSpeech & ElevenLabs voice config sync
  setHonorific?: (honorific: string) => void;
  setVoiceLanguage?: (lang: string) => void;
  syncElevenLabsApiKey?: (apiKey: string) => void;
  syncVoiceConfig?: (apiKey: string, voiceId: string, honorific: string) => void;
  syncGeminiApiKey?: (apiKey: string) => void;
  syncOpenRouterApiKey?: (apiKey: string) => void;
  syncApiKeys?: (openRouterKey: string, geminiKey: string) => void;
  syncMemoryVault?: (memoriesJson: string) => void;
  consumeLatestUrgentAlert?: () => string;
  setWhatsAppAutoReplyConfig?: (enabled: boolean, numbersJson: string) => void;
  getWhatsAppAutoReplyConfigJson?: () => string;
  openExternalUrl?: (url: string) => void;
  saveAndSharePdf?: (fileName: string, base64Data: string) => string;
  speak?: (text: string) => void;
  speakNativeTts?: (text: string, voiceMode: string) => void;
  stopNativeTts?: () => void;
  stopSpeaking?: () => void;
  isSpeaking?: () => boolean;
  setMasterPowerState?: (isOn: boolean) => void;

  // Secret "77777" private earpiece voice-call mode
  setPrivateEarpieceCallMode?: (enabled: boolean) => void;
  setPrivateCallSpeakerphone?: (enabled: boolean) => void;
  isPrivateCallSpeakerphoneOn?: () => boolean;
  isNativeEarpieceCallActive?: () => boolean;
  playCallEndTone?: () => void;
  getSecretDialCode?: () => string;
  setSecretDialCode?: (code: string) => string;
  requestCallRedirectionRole?: () => void;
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
    onActionPlanStatus?: (payload: ActionPlanStatusEvent) => void;
    onNativeSpeechInterim?: (text: string) => void;
    onNativeSpeechFinal?: (text: string) => void;
    onNativeSpeechError?: (message: string) => void;
    onNativeSpeechEnd?: () => void;
    onWakeTriggered?: (isLocked: boolean) => void;
    onDeviceUnlocked?: () => void;
    onDeviceLockBlocked?: (message: string) => void;
    onMasterPowerChanged?: (enabled: boolean) => void;
    onStartEarpieceAiCall?: () => void;
    onEarpieceCallEnded?: () => void;
    onSachuUrgentAlert?: (json: string) => void;
  }
}
