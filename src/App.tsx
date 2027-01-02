/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUp,
  Camera,
  Download,
  ExternalLink,
  FileDown,
  FileText,
  Film,
  Gamepad2,
  Image as ImageIcon,
  Lock,
  Maximize2,
  MessageCircle,
  Minimize2,
  Mic,
  MicOff,
  Moon,
  PhoneCall,
  PhoneOff,
  Plus,
  Power,
  Radio,
  ScanEye,
  Settings,
  Sparkles,
  Target,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { BRANDING, formatHonorificLabel, getGreetingMessage } from './config/branding';
import { mountEnergyCoreScene, type CoreSceneController } from './core/scene';
import {
  analyzeVisionScan,
  clearStoredKeys,
  detectExamAnswerSpec,
  detectScienceOrAnimationIntent,
  fetchMedicalDiagrams,
  formatCloudCongestedReply,
  generateFreeAiImage,
  generateQuizFromContent,
  isAllGeminiModelsBusyError,
  isCloudBusyOrUnavailableError,
  isMedicalDiagramTopic,
  loadStoredSettings,
  parseImageGenerationPrompt,
  parseImageSearchQuery,
  saveStoredSettings,
  searchGroundedDiscovery,
  searchWikimediaReferenceImages,
  sendAssistantMessage,
  syncCurrentVoiceConfig,
} from './services/aiClient';
import {
  RichMessageContent,
  extractSubjectTitleFromMessage,
  isDetailedAnswer,
  stripExamAndMermaidForQuiz,
} from './components/RichMessageContent';
import { VisionScannerModal } from './components/VisionScannerModal';
import { QuizCard, type ActiveQuizHandle } from './components/QuizCard';
import { DiscoveryCards } from './components/DiscoveryCards';
import { BriefingCard } from './components/BriefingCard';
import { exportMessageToPdf } from './utils/pdfExport';
import {
  compressImageToJpegBase64,
  extractVideoStoryboardFrames,
} from './utils/mediaProcessor';
import { SachuVoiceEngine } from './services/voiceEngine';
import { SachuWakeWordListener } from './services/wakeWord';
import {
  buildDailyBriefing,
  buildLocalScreenSummary,
  buildRichDailyBriefing,
  executeConfirmedAction,
  executePendingMessageApproval,
  formatMessageApprovalPrompt,
  generateOfflineContextualReply,
  isDeviceOnline,
  isLikelyGroupChatName,
  isMessageApprovalCancelCommand,
  isMessageApprovalGrantCommand,
  isQuizStopCommand,
  isRepeatLastResponseCommand,
  parseBusDiscoveryIntent,
  parseDirectWhatsAppChainCommand,
  parseFoodDiscoveryIntent,
  parseQuizVoiceCommand,
  parseSpokenQuizAnswer,
  parseTrainDiscoveryIntent,
  parseVisionScanVoiceCommand,
  resolveFreshLiveGpsLocation,
  routeAutonomousCommand,
} from './services/agentRouter';
import {
  buildDeleteConfirmationFromResult,
  executeActionPlanWithBridge,
  isCompoundMultiStepCommand,
  looksLikeActionCommand,
  parseOfflineActionPlan,
  planCommandWithAI,
  runDynamicScreenLoop,
} from './services/actionPlanner';
import {
  extractAndRememberEntities,
  formatSessionEntitiesContext,
  loadSessionEntities,
  saveSessionEntities,
} from './services/sessionMemory';
import { executeRoutineMacro } from './services/routines';
import { syncMemoryVaultToNative } from './services/memoryVault';
import { buildOfflineCatchUpBriefing } from './services/reminders';
import { ScreenWakeLockManager } from './audio/wakeLock';
import type {
  AIProvider,
  AssistantStatus,
  BusCardItem,
  ChatAttachment,
  ChatMessage,
  DiscoveryPayload,
  FoodCardItem,
  GeneratedImageData,
  LockscreenTelemetry,
  PendingConfirmation,
  ReferenceImage,
  PendingMessageApproval,
  RoutineMode,
  SelectedUnreadTarget,
  StoredSettings,
  TrainCardItem,
  UrgentAlertPayload,
  UserHonorific,
  VisionScanMode,
  VoiceLanguage,
} from './types/assistant';
import { OrbAvatar } from './components/OrbAvatar';
import { EvoHomeSettings } from './components/EvoHomeSettings';
import { TelemetryBar } from './components/TelemetryBar';
import { LockscreenTelemetryHud } from './components/LockscreenTelemetryHud';

function formatTimestamp(date = new Date()): string {
  return date.toLocaleTimeString([], {
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function resolveDocumentMimeType(file: File): string {
  if (file.type) return file.type;
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'application/pdf';
  if (lower.endsWith('.md')) return 'text/markdown';
  if (lower.endsWith('.txt')) return 'text/plain';
  return 'application/octet-stream';
}

const MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_ATTACHMENT_BYTES = 100 * 1024 * 1024;

function createGreetingMessage(
  honorific?: UserHonorific,
  voiceLanguage?: VoiceLanguage
): ChatMessage {
  return {
    id: `greet-${Date.now()}`,
    role: 'assistant',
    text: getGreetingMessage(honorific, voiceLanguage),
    timestamp: formatTimestamp(),
  };
}

export default function App() {
  const isWallpaperMode =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('wallpaper') === '1';

  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const sceneControllerRef = useRef<CoreSceneController | null>(null);
  const voiceEngineRef = useRef<SachuVoiceEngine | null>(null);
  const wakeWordRef = useRef<SachuWakeWordListener | null>(null);
  const wakeLockRef = useRef<ScreenWakeLockManager | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const attachMenuRef = useRef<HTMLDivElement | null>(null);

  const [settings, setSettings] = useState<StoredSettings>(() => loadStoredSettings());
  const hasAnyKey = Boolean(settings.geminiKey || settings.openRouterKey);

  const [showSettings, setShowSettings] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [liveCallActive, setLiveCallActive] = useState(false);
  const [earpieceCallActive, setEarpieceCallActive] = useState(false);
  const [earpieceSpeakerOn, setEarpieceSpeakerOn] = useState(false);
  const [earpieceCallSeconds, setEarpieceCallSeconds] = useState(0);
  const [muted, setMuted] = useState(false);
  const [status, setStatus] = useState<AssistantStatus>('READY');
  const [messages, setMessages] = useState<ChatMessage[]>(() => [createGreetingMessage()]);
  const [inputText, setInputText] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [attachedFile, setAttachedFile] = useState<ChatAttachment | null>(null);
  const [processingMedia, setProcessingMedia] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [previewInfoNote, setPreviewInfoNote] = useState<string | null>(null);
  const [pendingConfirmation, setPendingConfirmation] = useState<PendingConfirmation | null>(null);
  const pendingConfirmationRef = useRef<PendingConfirmation | null>(null);
  const [pendingMessageApproval, setPendingMessageApproval] = useState<PendingMessageApproval | null>(null);
  const [urgentAlert, setUrgentAlert] = useState<UrgentAlertPayload | null>(null);
  const [expandedUnreadApp, setExpandedUnreadApp] = useState<Record<string, string | null>>({});
  const [selectedUnreadTarget, setSelectedUnreadTarget] = useState<SelectedUnreadTarget | null>(null);
  const selectedUnreadTargetRef = useRef<SelectedUnreadTarget | null>(null);
  const [exportingPdfId, setExportingPdfId] = useState<string | null>(null);
  const [visionScannerOpen, setVisionScannerOpen] = useState(false);
  const [visionScannerMode, setVisionScannerMode] = useState<VisionScanMode>('explain');
  const [activeQuizId, setActiveQuizId] = useState<string | null>(null);
  const [quizGenerating, setQuizGenerating] = useState(false);
  const activeQuizHandleRef = useRef<ActiveQuizHandle | null>(null);
  const quizRelistenTimerRef = useRef<number | null>(null);
  const pendingBusRouteRef = useRef<{ origin: string; destination: string } | null>(null);
  const [zoomPreview, setZoomPreview] = useState<{
    kind: 'image' | 'svg';
    src: string;
    title: string;
    fullUrl?: string;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [deviceLocked, setDeviceLocked] = useState(false);
  const [routineMode, setRoutineMode] = useState<RoutineMode>('normal');
  const [masterPowerOn, setMasterPowerOn] = useState<boolean>(() => {
    try {
      if (typeof window !== 'undefined' && typeof window.AndroidBridge?.isMasterPowerOn === 'function') {
        return window.AndroidBridge.isMasterPowerOn() !== false;
      }
      if (typeof localStorage !== 'undefined') {
        return localStorage.getItem('sachu_master_power_on') !== 'false';
      }
    } catch {
      // ignore
    }
    return true;
  });
  const [lockscreenActive, setLockscreenActive] = useState(true);
  const [lockscreenTelemetry, setLockscreenTelemetry] = useState<LockscreenTelemetry>(() => ({
    steps: 0,
    calories: 0,
    distanceKm: 0,
    battery: -1,
  }));

  const toastTimerRef = useRef<number | null>(null);
  const liveCallTimerRef = useRef<number | null>(null);
  const earpieceTimerRef = useRef<number | null>(null);
  const sleepWindDownTimerRef = useRef<number | null>(null);
  const pendingVoiceDeleteRef = useRef(false);
  const pendingSleepAlarmRef = useRef(false);
  const routineModeRef = useRef<RoutineMode>('normal');
  const pendingScreenVisionRef = useRef<
    Map<string, (snap: { screenNodes: string; imageBase64?: string }) => void>
  >(new Map());
  const deviceLockedRef = useRef(deviceLocked);
  const masterPowerRef = useRef(masterPowerOn);
  const settingsRef = useRef(settings);
  const messagesRef = useRef(messages);
  const mutedRef = useRef(muted);
  const liveCallRef = useRef(liveCallActive);
  const earpieceCallRef = useRef(earpieceCallActive);
  const pendingMessageApprovalRef = useRef(pendingMessageApproval);
  const statusRef = useRef(status);

  useEffect(() => {
    pendingMessageApprovalRef.current = pendingMessageApproval;
  }, [pendingMessageApproval]);

  useEffect(() => {
    selectedUnreadTargetRef.current = selectedUnreadTarget;
  }, [selectedUnreadTarget]);

  useEffect(() => {
    deviceLockedRef.current = deviceLocked;
  }, [deviceLocked]);

  useEffect(() => {
    masterPowerRef.current = masterPowerOn;
    sceneControllerRef.current?.setMasterPower(masterPowerOn);
    try {
      window.AndroidBridge?.setMasterPowerState?.(masterPowerOn);
    } catch {
      // ignore outside APK
    }
    if (!masterPowerOn) {
      try {
        window.AndroidBridge?.stopNativeTts?.();
      } catch {
        // ignore outside APK
      }
      try {
        document.querySelectorAll('audio').forEach((audio) => {
          audio.pause();
          audio.currentTime = 0;
        });
      } catch {
        // ignore
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
      if (liveCallTimerRef.current) {
        window.clearTimeout(liveCallTimerRef.current);
        liveCallTimerRef.current = null;
      }
      if (sleepWindDownTimerRef.current) {
        window.clearTimeout(sleepWindDownTimerRef.current);
        sleepWindDownTimerRef.current = null;
      }
      if (earpieceCallRef.current) {
        earpieceCallRef.current = false;
        setEarpieceCallActive(false);
        setEarpieceSpeakerOn(false);
        setEarpieceCallSeconds(0);
        if (earpieceTimerRef.current) {
          window.clearInterval(earpieceTimerRef.current);
          earpieceTimerRef.current = null;
        }
        voiceEngineRef.current?.setForceNativeTts(false);
        window.AndroidBridge?.setPrivateEarpieceCallMode?.(false);
      }
      setLiveCallActive(false);
      liveCallRef.current = false;
      setPendingMessageApproval(null);
      pendingMessageApprovalRef.current = null;
      voiceEngineRef.current?.stopListening();
      voiceEngineRef.current?.stopSpeaking();
      wakeWordRef.current?.stop();
      void wakeLockRef.current?.disable();
      setInterimTranscript('');
      setAttachMenuOpen(false);
      setStatus('SYSTEM OFFLINE');
      statusRef.current = 'SYSTEM OFFLINE';
    } else {
      setRoutineMode((prev) => (prev === 'sleep' ? 'normal' : prev));
    }
  }, [masterPowerOn]);

  useEffect(() => {
    settingsRef.current = settings;
    voiceEngineRef.current?.setVoiceConfig({
      apiKey: settings.elevenLabsApiKey,
      honorific: settings.honorific,
      voiceLanguage: settings.voiceLanguage,
    });
    syncCurrentVoiceConfig(settings);
    try {
      window.AndroidBridge?.syncApiKeys?.(
        (settings.openRouterKey || '').trim(),
        (settings.geminiKey || import.meta.env?.VITE_GEMINI_API_KEY || '').trim()
      );
      syncMemoryVaultToNative();
    } catch {
      // ignore outside APK
    }
  }, [settings]);

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    liveCallRef.current = liveCallActive;
  }, [liveCallActive]);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    pendingConfirmationRef.current = pendingConfirmation;
  }, [pendingConfirmation]);

  // Close attachment popup menu when tapping outside or pressing Escape
  useEffect(() => {
    if (!attachMenuOpen) return;
    const handlePointerDown = (e: MouseEvent | TouchEvent) => {
      if (attachMenuRef.current && !attachMenuRef.current.contains(e.target as Node)) {
        setAttachMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAttachMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('touchstart', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('touchstart', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [attachMenuOpen]);

  const showNotice = useCallback((message: string) => {
    setToast(message);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3600);
  }, []);

  // Mount Three.js harmonic particle sphere & voice/wake-lock engines once
  useEffect(() => {
    const voiceEngine = new SachuVoiceEngine();
    voiceEngine.setVoiceConfig({
      apiKey: settingsRef.current.elevenLabsApiKey,
      honorific: settingsRef.current.honorific,
      voiceLanguage: settingsRef.current.voiceLanguage,
    });
    syncCurrentVoiceConfig(settingsRef.current);
    const wakeWord = new SachuWakeWordListener();
    const wakeLock = new ScreenWakeLockManager();
    voiceEngineRef.current = voiceEngine;
    wakeWordRef.current = wakeWord;
    wakeLockRef.current = wakeLock;

    const host = canvasHostRef.current;
    const controller = host
      ? mountEnergyCoreScene(
          host,
          (out) => {
            voiceEngine.sampleTelemetry(out);
          },
          { wallpaperMode: isWallpaperMode }
        )
      : null;
    sceneControllerRef.current = controller;
    controller?.setMasterPower(masterPowerRef.current);

    return () => {
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
      if (liveCallTimerRef.current) window.clearTimeout(liveCallTimerRef.current);
      wakeWord.stop();
      voiceEngine.dispose();
      void wakeLock.disable();
      controller?.dispose();
      sceneControllerRef.current = null;
      voiceEngineRef.current = null;
      wakeWordRef.current = null;
      wakeLockRef.current = null;
    };
  }, []);

  // Keep full-screen hologram centered in lock-screen wallpaper mode, upper-center in chat mode
  useEffect(() => {
    sceneControllerRef.current?.setExpanded(isWallpaperMode);
  }, [isWallpaperMode]);

  // Register live telemetry, lock-screen active state, and gyro hooks in ?wallpaper=1 mode
  useEffect(() => {
    if (!isWallpaperMode) return;

    window.updateLockscreenTelemetry = (data) => {
      setLockscreenTelemetry((prev) => {
        const nextSteps =
          typeof data.steps === 'number' && Number.isFinite(data.steps)
            ? Math.max(0, Math.round(data.steps))
            : prev.steps;
        const nextCalories =
          typeof data.calories === 'number' && Number.isFinite(data.calories)
            ? Math.max(0, data.calories)
            : nextSteps * 0.04;
        const nextDistanceKm =
          typeof data.distanceKm === 'number' && Number.isFinite(data.distanceKm)
            ? Math.max(0, data.distanceKm)
            : nextSteps * 0.00076;
        const nextBattery =
          typeof data.battery === 'number' && Number.isFinite(data.battery)
            ? data.battery
            : prev.battery;
        return {
          steps: nextSteps,
          calories: nextCalories,
          distanceKm: nextDistanceKm,
          battery: nextBattery,
        };
      });
    };

    window.setLockscreenActive = (active) => {
      const next = Boolean(active);
      setLockscreenActive(next);
      sceneControllerRef.current?.setPaused(!next);
    };

    window.applyLockscreenGyro = (rx, ry) => {
      sceneControllerRef.current?.applyGyroDelta(rx, ry);
    };

    // Best-effort initial browser preview telemetry (real values are pushed by Android native service)
    const navWithBattery = navigator as Navigator & {
      getBattery?: () => Promise<{ level: number }>;
    };
    navWithBattery.getBattery?.().then((bat) => {
      if (typeof bat?.level === 'number') {
        setLockscreenTelemetry((prev) =>
          prev.battery >= 0 ? prev : { ...prev, battery: Math.round(bat.level * 100) }
        );
      }
    }).catch(() => {});

    return () => {
      delete window.updateLockscreenTelemetry;
      delete window.setLockscreenActive;
      delete window.applyLockscreenGyro;
    };
  }, [isWallpaperMode]);

  // Listen for live step-by-step execution updates from native SachuAccessibilityService
  useEffect(() => {
    if (isWallpaperMode) return;
    window.onActionPlanStatus = (payload) => {
      const msg = (payload.speak || payload.message || '').trim();
      if (payload.type === 'prepare_delete_recent_file') {
        const outcome = buildDeleteConfirmationFromResult({
          ok: Boolean(payload.ok),
          found: payload.found,
          needsPermission: payload.needsPermission,
          missingPermissions: payload.missingPermissions,
          fileName: payload.fileName,
          size: payload.size,
          path: payload.path,
          message: payload.message,
          speak: payload.speak,
        });
        pendingVoiceDeleteRef.current = Boolean(outcome.awaitingVerbalDelete);
        if (outcome.pendingConfirmation) {
          setPendingConfirmation(outcome.pendingConfirmation);
        }
        setMessages((prev) => [
          ...prev,
          {
            id: `plan-${Date.now()}`,
            role: 'assistant',
            text: outcome.spokenReply,
            timestamp: formatTimestamp(),
          },
        ]);
        if (msg) showNotice(msg);
        return;
      }

      if (payload.phase === 'screen_decide_request' && payload.goal) {
        void (async () => {
          const resultMsg = await runDynamicScreenLoop(
            payload.goal ?? '',
            settingsRef.current,
            (stepMsg) => showNotice(stepMsg)
          );
          if (resultMsg) {
            showNotice(resultMsg);
            window.AndroidBridge?.speak?.(resultMsg);
            setMessages((prev) => [
              ...prev,
              {
                id: `copilot-${Date.now()}`,
                role: 'assistant',
                text: resultMsg,
                timestamp: formatTimestamp(),
              },
            ]);
          }
        })();
        return;
      }

      if (payload.phase === 'screen_vision_ready' && payload.requestId) {
        const resolver = pendingScreenVisionRef.current.get(payload.requestId);
        if (resolver) {
          pendingScreenVisionRef.current.delete(payload.requestId);
          resolver({
            screenNodes: payload.screenNodes ?? '{}',
            imageBase64: payload.imageBase64,
          });
        }
        return;
      }

      if (payload.phase === 'analyze_screen_request') {
        void handleSendRef.current('Analyze my screen and summarize what is visible.', null, true);
        return;
      }

      if (payload.phase === 'entity_update') {
        saveSessionEntities({
          lastRestaurantName: payload.shopName,
          lastItemQuery: payload.itemQuery,
          lastDistance: payload.distance,
        });
        return;
      }

      if (payload.phase === 'approval_required') {
        const appLabel = (payload.app || 'WhatsApp').trim();
        const recipient = (payload.recipient || 'Recipient').trim();
        const rawMsg = (payload.message || '').trim();
        const attachmentLabel = payload.attachmentLabel?.trim();
        const subject = payload.subject?.trim();
        const approvalType =
          payload.approvalType ||
          (payload.mediaType ? 'media' : payload.type === 'send_email' ? 'email' : 'whatsapp');

        const approval: PendingMessageApproval = {
          id: `pipe-${Date.now()}`,
          app: appLabel,
          recipient,
          message: rawMsg || (attachmentLabel ? `[${attachmentLabel}]` : ''),
          type: approvalType,
          subject,
          attachmentLabel,
          pipelineResume: true,
        };
        pendingMessageApprovalRef.current = approval;
        setPendingMessageApproval(approval);

        const honorificLabel = formatHonorificLabel(settingsRef.current.honorific);
        const itemNoun =
          approvalType === 'media'
            ? payload.mediaType === 'file'
              ? 'this file'
              : 'this photo'
            : approvalType === 'email'
              ? 'this email'
              : 'this message';
        const stepBadge =
          payload.step && payload.total ? ` (Step ${payload.step} / ${payload.total})` : '';
        const speakPrompt = `${honorificLabel}, permission to send ${itemNoun} to ${recipient} on ${appLabel}? Tap Grant & Send or say granted to proceed.${stepBadge}`;

        showNotice(speakPrompt);
        setMessages((prev) => [
          ...prev,
          {
            id: `pipe-ask-${Date.now()}`,
            role: 'assistant',
            text: speakPrompt,
            timestamp: formatTimestamp(),
          },
        ]);
        if (!mutedRef.current && voiceEngineRef.current) {
          setStatus('SPEAKING');
          voiceEngineRef.current.speak(speakPrompt, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (liveCallRef.current) scheduleLiveCallRelisten();
              else setStatus('READY');
            },
          });
        } else {
          window.AndroidBridge?.speak?.(speakPrompt);
        }
        return;
      }

      if (payload.phase === 'step_done' && msg) {
        const prefix =
          payload.step && payload.total ? `Step ${payload.step} / ${payload.total}: ` : '';
        showNotice(`${prefix}${msg}`);
      } else if (payload.phase === 'step_failed' && msg) {
        showNotice(msg);
        setMessages((prev) => [
          ...prev,
          {
            id: `plan-err-${Date.now()}`,
            role: 'assistant',
            text: msg,
            timestamp: formatTimestamp(),
          },
        ]);
      } else if (payload.phase === 'cancelled' && msg) {
        showNotice(msg);
        setMessages((prev) => [
          ...prev,
          {
            id: `plan-cancel-${Date.now()}`,
            role: 'assistant',
            text: msg,
            timestamp: formatTimestamp(),
          },
        ]);
      } else if (payload.phase === 'plan_complete' && msg) {
        showNotice(msg);
        if (payload.ok || payload.offlineStopped) {
          setMessages((prev) => [
            ...prev,
            {
              id: `plan-ok-${Date.now()}`,
              role: 'assistant',
              text: msg,
              timestamp: formatTimestamp(),
            },
          ]);
        }
      }
    };
    return () => {
      delete window.onActionPlanStatus;
    };
  }, [isWallpaperMode, showNotice]);

  // Listen for native WakeWordService launch & lock-screen unlock/block events
  useEffect(() => {
    if (isWallpaperMode) return;

    const isInitiallyLocked = (() => {
      try {
        return window.AndroidBridge?.isDeviceLocked?.() === true;
      } catch {
        return false;
      }
    })();
    if (isInitiallyLocked) {
      deviceLockedRef.current = true;
      setDeviceLocked(true);
    }

    window.onWakeTriggered = (isLocked) => {
      const locked = Boolean(isLocked) || window.AndroidBridge?.isDeviceLocked?.() === true;
      if (locked) {
        deviceLockedRef.current = true;
        setDeviceLocked(true);
        if (liveCallTimerRef.current) {
          window.clearTimeout(liveCallTimerRef.current);
          liveCallTimerRef.current = null;
        }
        setLiveCallActive(false);
        liveCallRef.current = false;
        voiceEngineRef.current?.stopListening();
        setInterimTranscript('');
        setStatus((prev) => (prev === 'API KEY REQUIRED' ? prev : 'READY'));
        setMessages((prev) => [
          ...prev,
          {
            id: `wake-lock-${Date.now()}`,
            role: 'assistant',
            text: 'Sachu AI is online. Please unlock your phone to continue.',
            timestamp: formatTimestamp(),
          },
        ]);
        showNotice('Device locked — unlock your phone to continue.');
        return;
      }

      deviceLockedRef.current = false;
      setDeviceLocked(false);
      // Trigger 1.2s Power-On ignition animation if woken from dormant/powered-off state
      if (!masterPowerRef.current) {
        try {
          window.AndroidBridge?.setMasterPower?.(true);
        } catch {
          // ignore outside APK
        }
        try {
          localStorage.setItem('sachu_master_power_on', 'true');
        } catch {
          // ignore
        }
        masterPowerRef.current = true;
        setMasterPowerOn(true);
      }
      showNotice(`Yes, ${settingsRef.current.honorific}? Listening…`);
      window.setTimeout(() => {
        if (!deviceLockedRef.current && masterPowerRef.current) {
          void handleToggleMicRef.current();
        }
      }, 450);
    };

    window.onDeviceUnlocked = () => {
      deviceLockedRef.current = false;
      setDeviceLocked(false);
      showNotice('Device unlocked — Sachu AI ready.');
    };

    window.onDeviceLockBlocked = (message) => {
      deviceLockedRef.current = true;
      setDeviceLocked(true);
      const notice = (message || 'LOCKED: Please unlock your device first.').trim();
      showNotice(notice);
    };

    window.onMasterPowerChanged = (enabled) => {
      const next = Boolean(enabled);
      masterPowerRef.current = next;
      setMasterPowerOn(next);
      try {
        localStorage.setItem('sachu_master_power_on', next ? 'true' : 'false');
      } catch {
        // ignore
      }
      if (!next) {
        setStatus('SYSTEM OFFLINE');
      } else {
        setStatus(
          settingsRef.current.geminiKey || settingsRef.current.openRouterKey
            ? 'READY'
            : 'API KEY REQUIRED'
        );
      }
    };

    const parseAndShowUrgentAlert = (rawJson?: string | null) => {
      const raw = (rawJson ?? '').trim();
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as Partial<UrgentAlertPayload>;
        if (parsed && (parsed.sender || parsed.text)) {
          setUrgentAlert({
            sender: (parsed.sender || 'Unknown sender').trim(),
            phone: (parsed.phone || '').trim(),
            text: (parsed.text || '').trim(),
            timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now(),
          });
        }
      } catch {
        // ignore malformed alert json
      }
    };

    const consumePendingUrgentAlert = () => {
      try {
        const raw = window.AndroidBridge?.consumeLatestUrgentAlert?.();
        if (raw) parseAndShowUrgentAlert(raw);
      } catch {
        // ignore outside APK
      }
    };

    window.onSachuUrgentAlert = (json) => {
      parseAndShowUrgentAlert(json);
    };

    consumePendingUrgentAlert();
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        consumePendingUrgentAlert();
      }
    };
    window.addEventListener('focus', consumePendingUrgentAlert);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      delete window.onWakeTriggered;
      delete window.onDeviceUnlocked;
      delete window.onDeviceLockBlocked;
      delete window.onMasterPowerChanged;
      delete window.onSachuUrgentAlert;
      window.removeEventListener('focus', consumePendingUrgentAlert);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isWallpaperMode, showNotice]);

  // Accelerate 360-degree hologram rotation smoothly during THINKING & SPEAKING
  useEffect(() => {
    sceneControllerRef.current?.setStatus(status);
  }, [status]);

  // Keep latest message visible in chat HUD
  useEffect(() => {
    const el = chatScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, interimTranscript, expanded]);

  // Sync status whenever master power changes while idle (never override SYSTEM OFFLINE)
  useEffect(() => {
    if (!masterPowerOn) {
      setStatus('SYSTEM OFFLINE');
      return;
    }
    if (status === 'API KEY REQUIRED' || status === 'SYSTEM OFFLINE') {
      setStatus('READY');
    }
  }, [masterPowerOn, status]);

  const handleUpdateSettings = useCallback((patch: Partial<StoredSettings>) => {
    saveStoredSettings(patch);
    setSettings((prev) => ({ ...prev, ...patch }));
    if (patch.honorific !== undefined || patch.voiceLanguage !== undefined) {
      const nextHonorific = patch.honorific ?? settingsRef.current.honorific;
      const nextLanguage = patch.voiceLanguage ?? settingsRef.current.voiceLanguage;
      setMessages((prev) =>
        prev.map((msg) =>
          msg.id.startsWith('greet-')
            ? { ...msg, text: getGreetingMessage(nextHonorific, nextLanguage) }
            : msg
        )
      );
    }
  }, []);

  const handleClearKeys = useCallback(() => {
    if (liveCallTimerRef.current) {
      window.clearTimeout(liveCallTimerRef.current);
      liveCallTimerRef.current = null;
    }
    setLiveCallActive(false);
    liveCallRef.current = false;
    clearStoredKeys();
    setSettings((prev) => ({
      ...prev,
      geminiKey: '',
      openRouterKey: '',
      elevenLabsApiKey: '',
    }));
    voiceEngineRef.current?.setVoiceConfig({ apiKey: '' });
    setPreviewInfoNote(null);
    voiceEngineRef.current?.stopListening();
    voiceEngineRef.current?.stopSpeaking();
    void wakeLockRef.current?.disable();
    setStatus('API KEY REQUIRED');
    setShowSettings(false);
    showNotice('API keys cleared from this device.');
  }, [showNotice]);

  const startLiveCallListening = useCallback(async () => {
    const engine = voiceEngineRef.current;
    if (!engine || !liveCallRef.current) return false;

    let handledFinal = false;
    statusRef.current = 'LISTENING';
    setStatus('LISTENING');
    setInterimTranscript('');

    const started = await engine.startListening({
      onInterim: (text) => setInterimTranscript(text),
      onFinal: (text) => {
        handledFinal = true;
        setInterimTranscript('');
        void handleSendRef.current(text, null, true);
      },
      onEnd: () => {
        setInterimTranscript('');
        if (handledFinal || !liveCallRef.current || statusRef.current !== 'LISTENING') {
          if (!liveCallRef.current) {
            setStatus((prev) => (prev === 'LISTENING' ? 'READY' : prev));
          }
          return;
        }
        if (liveCallTimerRef.current) window.clearTimeout(liveCallTimerRef.current);
        liveCallTimerRef.current = window.setTimeout(() => {
          liveCallTimerRef.current = null;
          if (!liveCallRef.current || statusRef.current !== 'LISTENING') return;
          void startLiveCallListening();
        }, 320);
      },
      onError: (msg) => {
        setInterimTranscript('');
        if (liveCallTimerRef.current) {
          window.clearTimeout(liveCallTimerRef.current);
          liveCallTimerRef.current = null;
        }
        setLiveCallActive(false);
        liveCallRef.current = false;
        setStatus('READY');
        void wakeLockRef.current?.disable();
        showNotice(msg);
      },
    });

    if (!started && liveCallRef.current) {
      setLiveCallActive(false);
      liveCallRef.current = false;
      setStatus('READY');
      await wakeLockRef.current?.disable();
    }
    return started;
  }, [showNotice]);

  const scheduleLiveCallRelisten = useCallback(() => {
    if (!liveCallRef.current) {
      setStatus('READY');
      void wakeLockRef.current?.disable();
      return;
    }
    if (liveCallTimerRef.current) window.clearTimeout(liveCallTimerRef.current);
    const delayMs = earpieceCallRef.current ? 350 : 320;
    liveCallTimerRef.current = window.setTimeout(() => {
      liveCallTimerRef.current = null;
      if (!liveCallRef.current || !voiceEngineRef.current) return;
      void startLiveCallListening();
    }, delayMs);
  }, [startLiveCallListening]);

  const endEarpieceCall = useCallback(async () => {
    if (liveCallTimerRef.current) {
      window.clearTimeout(liveCallTimerRef.current);
      liveCallTimerRef.current = null;
    }
    if (earpieceTimerRef.current) {
      window.clearInterval(earpieceTimerRef.current);
      earpieceTimerRef.current = null;
    }
    const wasActive = earpieceCallRef.current;
    earpieceCallRef.current = false;
    liveCallRef.current = false;
    setEarpieceCallActive(false);
    setEarpieceSpeakerOn(false);
    setEarpieceCallSeconds(0);
    setLiveCallActive(false);
    setInterimTranscript('');

    const engine = voiceEngineRef.current;
    engine?.stopListening();
    engine?.stopSpeaking();
    engine?.setForceNativeTts(false);

    try {
      if (wasActive) {
        window.AndroidBridge?.playCallEndTone?.();
      }
      window.AndroidBridge?.setPrivateEarpieceCallMode?.(false);
    } catch {
      // ignore outside APK
    }

    setStatus(
      masterPowerRef.current
        ? settingsRef.current.geminiKey || settingsRef.current.openRouterKey
          ? 'READY'
          : 'API KEY REQUIRED'
        : 'SYSTEM OFFLINE'
    );
    await wakeLockRef.current?.disable();
    showNotice('Secure voice link ended.');
  }, [showNotice]);

  const toggleEarpieceSpeaker = useCallback(() => {
    setEarpieceSpeakerOn((prev) => {
      const next = !prev;
      try {
        window.AndroidBridge?.setPrivateCallSpeakerphone?.(next);
      } catch {
        // ignore outside APK
      }
      return next;
    });
  }, []);

  const startEarpieceCall = useCallback(async () => {
    if (isWallpaperMode) return;
    const engine = voiceEngineRef.current;
    if (!engine) return;

    if (liveCallTimerRef.current) {
      window.clearTimeout(liveCallTimerRef.current);
      liveCallTimerRef.current = null;
    }
    if (earpieceTimerRef.current) {
      window.clearInterval(earpieceTimerRef.current);
      earpieceTimerRef.current = null;
    }

    if (!masterPowerRef.current) {
      masterPowerRef.current = true;
      setMasterPowerOn(true);
      try {
        window.AndroidBridge?.setMasterPower?.(true);
        localStorage.setItem('sachu_master_power_on', 'true');
      } catch {
        // ignore
      }
    }

    setShowSettings(false);
    if (mutedRef.current) {
      setMuted(false);
      engine.setMuted(false);
    }

    try {
      window.AndroidBridge?.setPrivateEarpieceCallMode?.(true);
    } catch {
      // ignore outside APK
    }

    engine.stopListening();
    engine.stopSpeaking();
    engine.setForceNativeTts(true);

    earpieceCallRef.current = true;
    liveCallRef.current = true;
    setEarpieceSpeakerOn(false);
    setEarpieceCallSeconds(0);
    setEarpieceCallActive(true);
    setLiveCallActive(true);
    setInterimTranscript('');

    await wakeLockRef.current?.enable();

    earpieceTimerRef.current = window.setInterval(() => {
      setEarpieceCallSeconds((s) => s + 1);
    }, 1000);

    const hasNativeEarpieceLoop = Boolean(window.AndroidBridge?.setPrivateEarpieceCallMode);
    if (hasNativeEarpieceLoop) {
      setStatus('SPEAKING');
      return;
    }

    const label = formatHonorificLabel(settingsRef.current.honorific);
    const greeting = `Hello, ${label}. Sachu AI secure voice link connected. How can I assist you?`;
    setStatus('SPEAKING');
    engine.speak(greeting, {
      onStart: () => {
        if (earpieceCallRef.current) setStatus('SPEAKING');
      },
      onEnd: () => {
        if (!earpieceCallRef.current || !liveCallRef.current) return;
        scheduleLiveCallRelisten();
      },
    });
  }, [isWallpaperMode, scheduleLiveCallRelisten]);

  useEffect(() => {
    if (isWallpaperMode) return;
    window.onStartEarpieceAiCall = () => {
      void startEarpieceCall();
    };
    window.onEarpieceCallEnded = () => {
      if (earpieceTimerRef.current) {
        window.clearInterval(earpieceTimerRef.current);
        earpieceTimerRef.current = null;
      }
      if (liveCallTimerRef.current) {
        window.clearTimeout(liveCallTimerRef.current);
        liveCallTimerRef.current = null;
      }
      earpieceCallRef.current = false;
      liveCallRef.current = false;
      setEarpieceCallActive(false);
      setEarpieceSpeakerOn(false);
      setEarpieceCallSeconds(0);
      setLiveCallActive(false);
      setInterimTranscript('');
      voiceEngineRef.current?.setForceNativeTts(false);
      setStatus(masterPowerRef.current ? 'READY' : 'SYSTEM OFFLINE');
      void wakeLockRef.current?.disable();
      showNotice('Secure voice link ended.');
    };
    return () => {
      delete window.onStartEarpieceAiCall;
      delete window.onEarpieceCallEnded;
    };
  }, [isWallpaperMode, showNotice, startEarpieceCall]);

  useEffect(() => {
    return () => {
      if (earpieceTimerRef.current) {
        window.clearInterval(earpieceTimerRef.current);
        earpieceTimerRef.current = null;
      }
      if (earpieceCallRef.current) {
        earpieceCallRef.current = false;
        voiceEngineRef.current?.setForceNativeTts(false);
        try {
          window.AndroidBridge?.setPrivateEarpieceCallMode?.(false);
        } catch {
          // ignore
        }
      }
    };
  }, []);

  const clearQuizRelistenTimer = useCallback(() => {
    if (quizRelistenTimerRef.current !== null) {
      window.clearTimeout(quizRelistenTimerRef.current);
      quizRelistenTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearQuizRelistenTimer(), [clearQuizRelistenTimer]);

  const handleQuizRegisterHandle = useCallback((handle: ActiveQuizHandle | null) => {
    activeQuizHandleRef.current = handle;
  }, []);

  const speakQuizLine = useCallback(
    (text: string, onEnd?: () => void, allowRelistenAfter = false) => {
      clearQuizRelistenTimer();
      const engine = voiceEngineRef.current;
      if (mutedRef.current || !engine || !masterPowerRef.current) {
        onEnd?.();
        return;
      }
      setStatus('SPEAKING');
      engine.speak(text, {
        onStart: () => setStatus('SPEAKING'),
        onEnd: () => {
          onEnd?.();
          if (allowRelistenAfter && activeQuizHandleRef.current && masterPowerRef.current) {
            quizRelistenTimerRef.current = window.setTimeout(() => {
              if (!activeQuizHandleRef.current || !masterPowerRef.current) return;
              if (statusRef.current === 'LISTENING' || statusRef.current === 'THINKING') return;
              void handleToggleMicRef.current?.();
            }, 350);
          } else if (!onEnd) {
            setStatus('READY');
          }
        },
      });
    },
    [clearQuizRelistenTimer]
  );

  const handleQuizComplete = useCallback(
    (score: number, total: number, topic: string) => {
      clearQuizRelistenTimer();
      setActiveQuizId(null);
      activeQuizHandleRef.current = null;
      const summary = `Quiz complete on ${topic}! You scored ${score} out of ${total}, ${formatHonorificLabel(settingsRef.current.honorific)}.`;
      showNotice(`Quiz complete: ${score}/${total}`);
      speakQuizLine(summary, () => {
        if (liveCallRef.current) scheduleLiveCallRelisten();
        else setStatus('READY');
      });
    },
    [clearQuizRelistenTimer, scheduleLiveCallRelisten, showNotice, speakQuizLine]
  );

  const handleQuizStop = useCallback(() => {
    clearQuizRelistenTimer();
    setActiveQuizId(null);
    activeQuizHandleRef.current = null;
    voiceEngineRef.current?.stopSpeaking();
    setStatus('READY');
    showNotice('Quiz ended.');
  }, [clearQuizRelistenTimer, showNotice]);

  const handleStartQuizFromMessage = useCallback(
    async (topicTitle: string, cleanedAnswerText: string) => {
      if (!masterPowerRef.current) return;
      const currentSettings = settingsRef.current;
      if (!currentSettings.geminiKey && !currentSettings.openRouterKey) {
        setStatus('API KEY REQUIRED');
        return;
      }
      if (quizGenerating || sending) return;

      const sanitizedContext = cleanedAnswerText
        ? stripExamAndMermaidForQuiz(cleanedAnswerText)
        : '';
      const resolvedTopic =
        topicTitle.trim() ||
        (sanitizedContext ? extractSubjectTitleFromMessage(sanitizedContext) : '') ||
        'Selected Topic';

      setQuizGenerating(true);
      setSending(true);
      statusRef.current = 'THINKING';
      setStatus('THINKING');
      voiceEngineRef.current?.stopListening();
      voiceEngineRef.current?.stopSpeaking();
      void wakeLockRef.current?.enable();

      try {
        const quizData = await generateQuizFromContent(
          sanitizedContext || resolvedTopic,
          currentSettings,
          resolvedTopic
        );
        const newQuizId = `quiz-${Date.now()}`;
        setActiveQuizId(newQuizId);
        setMessages((prev) => [
          ...prev,
          {
            id: newQuizId,
            role: 'assistant',
            text: `Starting a 5-question quiz on **${quizData.topic}**. Tap an option or speak your answer hands-free.`,
            timestamp: formatTimestamp(),
            quiz: quizData,
          },
        ]);
        setStatus('READY');
      } catch (err) {
        const msg =
          err instanceof Error && err.message.trim()
            ? err.message
            : 'Could not generate quiz questions. Please check your connection or API key.';
        showNotice(`Quiz error: ${msg}`);
        setMessages((prev) => [
          ...prev,
          {
            id: `quiz-err-${Date.now()}`,
            role: 'assistant',
            text: `Could not generate quiz: ${msg}`,
            timestamp: formatTimestamp(),
          },
        ]);
        setStatus('READY');
        void wakeLockRef.current?.disable();
      } finally {
        setQuizGenerating(false);
        setSending(false);
      }
    },
    [quizGenerating, sending, showNotice]
  );

  const handleVisionCaptured = useCallback(
    async (imageDataUrl: string, mode: VisionScanMode) => {
      setVisionScannerOpen(false);
      if (!masterPowerRef.current) return;
      const currentSettings = settingsRef.current;
      if (!currentSettings.geminiKey && !currentSettings.openRouterKey) {
        setStatus('API KEY REQUIRED');
        return;
      }
      if (sending) return;

      const userLabel =
        mode === 'notes'
          ? 'Scan these notes into a clean study guide.'
          : 'Explain and identify what is in front of the camera.';

      setMessages((prev) => [
        ...prev,
        {
          id: `v-u-${Date.now()}`,
          role: 'user',
          text: userLabel,
          timestamp: formatTimestamp(),
          imageDataUrl,
          attachment: {
            kind: 'image',
            name: mode === 'notes' ? 'scanned-notes.jpg' : 'vision-capture.jpg',
            mimeType: 'image/jpeg',
            dataUrl: imageDataUrl,
          },
        },
      ]);

      setSending(true);
      statusRef.current = 'THINKING';
      setStatus('THINKING');
      voiceEngineRef.current?.stopListening();
      voiceEngineRef.current?.stopSpeaking();
      void wakeLockRef.current?.enable();

      try {
        const replyText = await analyzeVisionScan({
          settings: currentSettings,
          mode,
          imageDataUrl,
        });
        extractAndRememberEntities(replyText);
        setMessages((prev) => [
          ...prev,
          {
            id: `v-a-${Date.now()}`,
            role: 'assistant',
            text: replyText,
            timestamp: formatTimestamp(),
          },
        ]);

        const spokenSummary =
          mode === 'notes'
            ? `Notes scanned and organized into a clean study guide, ${formatHonorificLabel(currentSettings.honorific)}. You can save it as a PDF or tap Quiz Me anytime.`
            : replyText;

        if (!mutedRef.current && voiceEngineRef.current) {
          setStatus('SPEAKING');
          voiceEngineRef.current.speak(spokenSummary, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (liveCallRef.current) scheduleLiveCallRelisten();
              else setStatus('READY');
            },
          });
        } else {
          setStatus('READY');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Vision scan failed. Please try again.';
        showNotice(msg);
        setMessages((prev) => [
          ...prev,
          {
            id: `v-e-${Date.now()}`,
            role: 'assistant',
            text: msg,
            timestamp: formatTimestamp(),
          },
        ]);
        setStatus('READY');
        void wakeLockRef.current?.disable();
      } finally {
        setSending(false);
      }
    },
    [scheduleLiveCallRelisten, sending, showNotice]
  );

  const resolveLiveLocationData = async (): Promise<{
    area: string;
    lat?: number;
    lng?: number;
    error?: string;
  }> => {
    const live = await resolveFreshLiveGpsLocation();
    return {
      area: live.area,
      lat: live.lat,
      lng: live.lng,
      error: live.error,
    };
  };

  const handleFoodDiscovery = useCallback(
    async (dishQuery: string) => {
      if (!masterPowerRef.current) return;
      const currentSettings = settingsRef.current;
      if (!currentSettings.geminiKey && !currentSettings.openRouterKey) {
        setStatus('API KEY REQUIRED');
        return;
      }
      if (sending) return;

      setSending(true);
      statusRef.current = 'THINKING';
      setStatus('THINKING');
      voiceEngineRef.current?.stopListening();
      voiceEngineRef.current?.stopSpeaking();
      void wakeLockRef.current?.enable();

      try {
        // Always query window.AndroidBridge?.getLiveLocationJson() fresh at this exact moment
        const locData = await resolveFreshLiveGpsLocation();
        if (!locData.ok || locData.lat === undefined || locData.lng === undefined) {
          const errText =
            locData.error ||
            `Could not obtain a fresh live GPS fix, ${formatHonorificLabel(currentSettings.honorific)}. Please enable GPS/Location and try again.`;
          showNotice(errText);
          setMessages((prev) => [
            ...prev,
            {
              id: `food-gps-err-${Date.now()}`,
              role: 'assistant',
              text: errText,
              timestamp: formatTimestamp(),
            },
          ]);
          if (!mutedRef.current && voiceEngineRef.current) {
            setStatus('SPEAKING');
            voiceEngineRef.current.speak(errText, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => {
                if (liveCallRef.current) scheduleLiveCallRelisten();
                else setStatus('READY');
              },
            });
          } else {
            setStatus('READY');
          }
          return;
        }

        const latStr = locData.lat.toFixed(5);
        const lngStr = locData.lng.toFixed(5);
        const areaText = locData.area || `${latStr}, ${lngStr}`;
        const userPrompt =
          `Find real restaurants and biryani shops currently open within 10 km of ${areaText} (coordinates ${latStr}, ${lngStr}). ` +
          `Strictly return shops near these live coordinates only—never from a different city. ` +
          `Dish/food query: "${dishQuery}". ` +
          `Return ONLY places within 10 km wrapped inside <SACHU_JSON>...</SACHU_JSON>: ` +
          `[{"name": "Shop Name", "dish": "${dishQuery}", "priceInr": 180, "distanceKm": 1.5, "rating": "4.3", "area": "${areaText}"}]`;
        const schemaDesc =
          'Array of objects with name (string), dish (string), priceInr (number), distanceKm (number <= 10), rating (string), area (string).';

        const rawResult = await searchGroundedDiscovery({
          settings: currentSettings,
          userPrompt,
          expectedSchemaDescription: schemaDesc,
        });

        const rawItems = Array.isArray(rawResult) ? rawResult : [];
        const validItems: FoodCardItem[] = [];
        for (const rawIt of rawItems) {
          if (!rawIt || typeof rawIt !== 'object') continue;
          const rec = rawIt as Record<string, unknown>;
          const name = typeof rec.name === 'string' ? rec.name.trim() : '';
          if (!name) continue;
          const dish =
            typeof rec.dish === 'string' && rec.dish.trim() ? rec.dish.trim() : dishQuery;
          const rawPrice =
            typeof rec.priceInr === 'number'
              ? rec.priceInr
              : parseFloat(String(rec.priceInr ?? '').replace(/[^\d.]/g, ''));
          const priceInr = Number.isFinite(rawPrice) && rawPrice > 0 ? Math.round(rawPrice) : 180;
          const rawDist =
            typeof rec.distanceKm === 'number'
              ? rec.distanceKm
              : parseFloat(String(rec.distanceKm ?? '').replace(/[^\d.]/g, ''));
          const distanceKm =
            Number.isFinite(rawDist) && rawDist >= 0 ? Math.round(rawDist * 10) / 10 : 2.5;
          if (distanceKm > 10) continue;
          const rating =
            rec.rating !== undefined && rec.rating !== null && String(rec.rating).trim()
              ? String(rec.rating).trim()
              : undefined;
          const itemArea =
            typeof rec.area === 'string' && rec.area.trim() ? rec.area.trim() : areaText;
          validItems.push({
            name,
            dish,
            priceInr,
            distanceKm,
            rating,
            area: itemArea,
          });
        }

        const replyText =
          validItems.length > 0
            ? `Found ${validItems.length} nearby spots for ${dishQuery} within 10 km of ${areaText}, ${formatHonorificLabel(currentSettings.honorific)}. Tap any card to open in Swiggy or Zomato.`
            : `Could not find open restaurant listings for ${dishQuery} within 10 km of ${areaText}, ${formatHonorificLabel(currentSettings.honorific)}.`;

        setMessages((prev) => [
          ...prev,
          {
            id: `food-${Date.now()}`,
            role: 'assistant',
            text: replyText,
            timestamp: formatTimestamp(),
            discovery: {
              type: 'food',
              title: `${dishQuery} (Within 10 km)`,
              locationLabel: areaText,
              foodItems: validItems,
            },
          },
        ]);

        if (!mutedRef.current && voiceEngineRef.current) {
          setStatus('SPEAKING');
          voiceEngineRef.current.speak(replyText, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (liveCallRef.current) scheduleLiveCallRelisten();
              else setStatus('READY');
            },
          });
        } else {
          setStatus('READY');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Food search failed.';
        showNotice(msg);
        setMessages((prev) => [
          ...prev,
          {
            id: `food-err-${Date.now()}`,
            role: 'assistant',
            text: msg,
            timestamp: formatTimestamp(),
          },
        ]);
        setStatus('READY');
        void wakeLockRef.current?.disable();
      } finally {
        setSending(false);
      }
    },
    [scheduleLiveCallRelisten, sending, showNotice]
  );

  const handleBusDiscovery = useCallback(
    async (origin: string, destination: string, mode: 'private' | 'government') => {
      if (!masterPowerRef.current) return;
      const currentSettings = settingsRef.current;
      if (!currentSettings.geminiKey && !currentSettings.openRouterKey) {
        setStatus('API KEY REQUIRED');
        return;
      }
      if (sending) return;

      const modeTitle = mode === 'government' ? 'Government Buses (TNSTC / SETC / MTC)' : 'Private Buses';
      const userPrompt = `Find real ${mode === 'government' ? 'government (TNSTC/SETC/MTC)' : 'private'} bus schedules and fares from ${origin} to ${destination} (include via major connecting hubs like Tambaram / Koyambedu / Guindy if needed). Return JSON array in <SACHU_JSON>: [{"operator": "Parveen Travels", "busType": "A/C Seater", "departure": "06:30 AM", "arrival": "09:15 AM", "departureMinutes": 390, "priceInr": 220, "routeNote": "Direct / Via Tambaram"}]`;
      const schemaDesc = 'Array of objects with operator (string), busType (string), departure (string), arrival (string), departureMinutes (number), priceInr (number), routeNote (string).';

      setSending(true);
      statusRef.current = 'THINKING';
      setStatus('THINKING');
      voiceEngineRef.current?.stopListening();
      voiceEngineRef.current?.stopSpeaking();
      void wakeLockRef.current?.enable();

      try {
        const rawResult = await searchGroundedDiscovery({
          settings: currentSettings,
          userPrompt,
          expectedSchemaDescription: schemaDesc,
        });

        const items = Array.isArray(rawResult) ? (rawResult as BusCardItem[]) : [];
        const validItems = items.filter((it) => it && typeof it.operator === 'string');

        const replyText =
          validItems.length > 0
            ? `Found ${validItems.length} ${mode} bus options from ${origin} to ${destination}, ${formatHonorificLabel(currentSettings.honorific)}. Tap any bus card to book on ${mode === 'government' ? 'TNSTC' : 'RedBus or MakeMyTrip'}.`
            : `Could not find live bus routes from ${origin} to ${destination}, ${formatHonorificLabel(currentSettings.honorific)}.`;

        setMessages((prev) => [
          ...prev,
          {
            id: `bus-${Date.now()}`,
            role: 'assistant',
            text: replyText,
            timestamp: formatTimestamp(),
            discovery: {
              type: 'bus',
              title: `${modeTitle}: ${origin} → ${destination}`,
              busItems: validItems,
              busMode: mode,
              origin,
              destination,
            },
          },
        ]);

        if (!mutedRef.current && voiceEngineRef.current) {
          setStatus('SPEAKING');
          voiceEngineRef.current.speak(replyText, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (liveCallRef.current) scheduleLiveCallRelisten();
              else setStatus('READY');
            },
          });
        } else {
          setStatus('READY');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Bus search failed.';
        showNotice(msg);
        setMessages((prev) => [
          ...prev,
          {
            id: `bus-err-${Date.now()}`,
            role: 'assistant',
            text: msg,
            timestamp: formatTimestamp(),
          },
        ]);
        setStatus('READY');
        void wakeLockRef.current?.disable();
      } finally {
        setSending(false);
      }
    },
    [scheduleLiveCallRelisten, sending, showNotice]
  );

  const handleTrainDiscovery = useCallback(
    async (originStation: string, destinationStation: string) => {
      if (!masterPowerRef.current) return;
      const currentSettings = settingsRef.current;
      if (!currentSettings.geminiKey && !currentSettings.openRouterKey) {
        setStatus('API KEY REQUIRED');
        return;
      }
      if (sending) return;

      const userPrompt = `Find real Indian Railways trains from ${originStation} to ${destinationStation}. Return JSON array in <SACHU_JSON>: [{"trainNumber": "12636", "trainName": "Vaigai Express", "departure": "07:10 AM", "arrival": "09:45 AM", "departureMinutes": 430, "fares": "2S ₹95 | CC ₹360", "minPriceInr": 95}]`;
      const schemaDesc = 'Array of objects with trainNumber (string), trainName (string), departure (string), arrival (string), departureMinutes (number), fares (string), minPriceInr (number).';

      setSending(true);
      statusRef.current = 'THINKING';
      setStatus('THINKING');
      voiceEngineRef.current?.stopListening();
      voiceEngineRef.current?.stopSpeaking();
      void wakeLockRef.current?.enable();

      try {
        const rawResult = await searchGroundedDiscovery({
          settings: currentSettings,
          userPrompt,
          expectedSchemaDescription: schemaDesc,
        });

        const items = Array.isArray(rawResult) ? (rawResult as TrainCardItem[]) : [];
        const validItems = items.filter((it) => it && typeof it.trainName === 'string');

        const replyText =
          validItems.length > 0
            ? `Found ${validItems.length} trains from ${originStation} to ${destinationStation}, ${formatHonorificLabel(currentSettings.honorific)}. Tap any train to book on Ixigo.`
            : `Could not find live train listings from ${originStation} to ${destinationStation}, ${formatHonorificLabel(currentSettings.honorific)}.`;

        setMessages((prev) => [
          ...prev,
          {
            id: `train-${Date.now()}`,
            role: 'assistant',
            text: replyText,
            timestamp: formatTimestamp(),
            discovery: {
              type: 'train',
              title: `Trains: ${originStation} → ${destinationStation}`,
              trainItems: validItems,
              origin: originStation,
              destination: destinationStation,
            },
          },
        ]);

        if (!mutedRef.current && voiceEngineRef.current) {
          setStatus('SPEAKING');
          voiceEngineRef.current.speak(replyText, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (liveCallRef.current) scheduleLiveCallRelisten();
              else setStatus('READY');
            },
          });
        } else {
          setStatus('READY');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Train search failed.';
        showNotice(msg);
        setMessages((prev) => [
          ...prev,
          {
            id: `train-err-${Date.now()}`,
            role: 'assistant',
            text: msg,
            timestamp: formatTimestamp(),
          },
        ]);
        setStatus('READY');
        void wakeLockRef.current?.disable();
      } finally {
        setSending(false);
      }
    },
    [scheduleLiveCallRelisten, sending, showNotice]
  );

  const handleSend = useCallback(
    async (
      overridePrompt?: string,
      overrideAttachment?: ChatAttachment | null,
      isVoiceInput = false
    ) => {
      if (!masterPowerRef.current) return;
      const currentSettings = settingsRef.current;
      if (deviceLockedRef.current || window.AndroidBridge?.isDeviceLocked?.() === true) {
        const lockMsg = 'LOCKED: Please unlock your device first.';
        deviceLockedRef.current = true;
        setDeviceLocked(true);
        setMessages((prev) => [
          ...prev,
          {
            id: `lock-${Date.now()}`,
            role: 'assistant',
            text: lockMsg,
            timestamp: formatTimestamp(),
          },
        ]);
        showNotice(lockMsg);
        return;
      }
      if (!currentSettings.geminiKey && !currentSettings.openRouterKey) {
        setStatus('API KEY REQUIRED');
        return;
      }

      const rawText = (overridePrompt ?? inputText).trim();
      const fileAttachment = overrideAttachment !== undefined ? overrideAttachment : attachedFile;
      if (!rawText && !fileAttachment) return;
      if (sending) return;

      // Support natural voice/text hang-up during continuous Live Voice Call or Private Earpiece Call mode
      const normalizedCmd = rawText.toLowerCase().replace(/[.!?,]/g, '').trim();
      if (
        liveCallRef.current &&
        (normalizedCmd === 'end call' ||
          normalizedCmd === 'stop call' ||
          normalizedCmd === 'hang up' ||
          normalizedCmd === 'goodbye' ||
          normalizedCmd === 'good bye' ||
          normalizedCmd === 'call cut pannu' ||
          normalizedCmd === 'call end pannu')
      ) {
        if (overridePrompt === undefined) setInputText('');
        setMessages((prev) => [
          ...prev,
          { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
          {
            id: `a-${Date.now() + 1}`,
            role: 'assistant',
            text: normalizedCmd.includes('pannu')
              ? `Live call cut panniten, ${settingsRef.current.honorific}. Epothum ready-ah irukken.`
              : `Live voice call ended. Standing by, ${settingsRef.current.honorific}.`,
            timestamp: formatTimestamp(),
          },
        ]);
        if (earpieceCallRef.current) {
          await endEarpieceCall();
          return;
        }
        if (liveCallTimerRef.current) {
          window.clearTimeout(liveCallTimerRef.current);
          liveCallTimerRef.current = null;
        }
        setLiveCallActive(false);
        liveCallRef.current = false;
        voiceEngineRef.current?.stopListening();
        voiceEngineRef.current?.stopSpeaking();
        setInterimTranscript('');
        setStatus('READY');
        void wakeLockRef.current?.disable();
        return;
      }

      // 0. If an interactive Quiz Card is active, intercept "stop quiz" or spoken option answers hands-free
      if (!fileAttachment && activeQuizHandleRef.current) {
        const quizHandle = activeQuizHandleRef.current;
        if (isQuizStopCommand(rawText)) {
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          quizHandle.stop();
          return;
        }
        const spokenIdx = parseSpokenQuizAnswer(rawText, quizHandle.getOptions());
        if (spokenIdx !== null) {
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          clearQuizRelistenTimer();
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
          ]);
          quizHandle.submitAnswer(spokenIdx);
          return;
        }
      }

      // 0b. Intercept voice commands to open Live Camera Vision / Notes Scanner
      if (!fileAttachment) {
        const visionMode = parseVisionScanVoiceCommand(rawText);
        if (visionMode) {
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          setVisionScannerMode(visionMode);
          setVisionScannerOpen(true);
          const openMsg =
            visionMode === 'notes'
              ? `Opening the notes scanner, ${formatHonorificLabel(currentSettings.honorific)}. Point the camera at your notes.`
              : `Opening the camera scanner, ${formatHonorificLabel(currentSettings.honorific)}. Point at what you want me to explain.`;
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
            { id: `a-${Date.now() + 1}`, role: 'assistant', text: openMsg, timestamp: formatTimestamp() },
          ]);
          if (!mutedRef.current && voiceEngineRef.current) {
            setStatus('SPEAKING');
            voiceEngineRef.current.speak(openMsg, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => setStatus('READY'),
            });
          }
          return;
        }
      }

      // 0c. Intercept voice commands to launch Instant Interactive Quiz Mode
      if (!fileAttachment) {
        const quizCmd = parseQuizVoiceCommand(rawText);
        if (quizCmd) {
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
          ]);
          let lastDetailedIdx = -1;
          for (let i = messagesRef.current.length - 1; i >= 0; i--) {
            const candidate = messagesRef.current[i];
            if (
              candidate.role === 'assistant' &&
              !candidate.quiz &&
              isDetailedAnswer(candidate.text, candidate.referenceImages)
            ) {
              lastDetailedIdx = i;
              break;
            }
          }
          if (quizCmd.topic) {
            void handleStartQuizFromMessage(quizCmd.topic, '');
          } else if (lastDetailedIdx !== -1) {
            const lastDetailed = messagesRef.current[lastDetailedIdx];
            const prevUserMsg =
              lastDetailedIdx > 0 && messagesRef.current[lastDetailedIdx - 1]?.role === 'user'
                ? messagesRef.current[lastDetailedIdx - 1].text
                : undefined;
            const topicTitle = extractSubjectTitleFromMessage(lastDetailed.text, prevUserMsg);
            const cleanedAnswerText = stripExamAndMermaidForQuiz(lastDetailed.text);
            void handleStartQuizFromMessage(topicTitle, cleanedAnswerText);
          } else {
            const askTopicMsg =
              currentSettings.voiceLanguage === 'ta'
                ? `${formatHonorificLabel(currentSettings.honorific)}, எந்த topic-ல quiz வேணும்னு சொல்லுங்க — இல்ல முதல்ல ஒரு question கேட்டுட்டு Quiz Me tap பண்ணுங்க.`
                : `Tell me which topic you want to be quizzed on, ${formatHonorificLabel(currentSettings.honorific)}, or ask me to explain a subject first and tap Quiz Me.`;
            setMessages((prev) => [
              ...prev,
              {
                id: `quiz-ask-${Date.now()}`,
                role: 'assistant',
                text: askTopicMsg,
                timestamp: formatTimestamp(),
              },
            ]);
            if (!mutedRef.current && voiceEngineRef.current) {
              voiceEngineRef.current.speak(askTopicMsg, {
                onStart: () => setStatus('SPEAKING'),
                onEnd: () => setStatus('READY'),
              });
            }
          }
          return;
        }
      }

      // 0d. Intercept In-App Food Discovery ("I'm hungry", "find biryani nearby", etc.)
      if (!fileAttachment) {
        const foodQuery = parseFoodDiscoveryIntent(rawText);
        if (foodQuery) {
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
          ]);
          void handleFoodDiscovery(foodQuery);
          return;
        }
      }

      // 0e. Intercept Bus Discovery ("find bus" / "find bus from A to B")
      if (!fileAttachment) {
        const busRoute = parseBusDiscoveryIntent(rawText);
        if (busRoute) {
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');

          const defaultOrigin = busRoute.origin
            ? busRoute.origin
            : (await resolveLiveLocationData()).area;

          const resolvedRoute = {
            origin: defaultOrigin,
            destination: busRoute.destination,
          };

          pendingBusRouteRef.current =
            resolvedRoute.origin && resolvedRoute.destination ? resolvedRoute : null;

          const label = formatHonorificLabel(settingsRef.current.honorific);
          const promptBusText =
            resolvedRoute.origin && resolvedRoute.destination
              ? `Confirm your Boarding and Dropping points below and choose Private Bus or Government Bus (TNSTC / SETC) from ${resolvedRoute.origin} to ${resolvedRoute.destination}, ${label}.`
              : `Enter your Boarding and Dropping points below and choose Private Bus or Government Bus (TNSTC / SETC), ${label}.`;

          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
            {
              id: `bus-choice-${Date.now() + 1}`,
              role: 'assistant',
              text: promptBusText,
              timestamp: formatTimestamp(),
              discovery: {
                type: 'bus_choice',
                title: 'Boarding & Dropping Bus Finder',
                origin: resolvedRoute.origin,
                destination: resolvedRoute.destination,
              },
            },
          ]);
          if (!mutedRef.current && voiceEngineRef.current) {
            setStatus('SPEAKING');
            voiceEngineRef.current.speak(promptBusText, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => setStatus('READY'),
            });
          }
          return;
        }
      }

      // 0f. Intercept Train Discovery ("find train from A to B")
      if (!fileAttachment) {
        const trainRoute = parseTrainDiscoveryIntent(rawText);
        if (trainRoute) {
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
          ]);
          void handleTrainDiscovery(trainRoute.originStation, trainRoute.destinationStation);
          return;
        }
      }

      // Check if user replies "private" or "government" when `pendingBusRouteRef.current` is set:
      if (!fileAttachment && pendingBusRouteRef.current) {
        const lower = rawText.toLowerCase();
        if (/\b(?:private|private\s+bus|private\s+travels)\b/.test(lower)) {
          const route = pendingBusRouteRef.current;
          pendingBusRouteRef.current = null;
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
          ]);
          void handleBusDiscovery(route.origin, route.destination, 'private');
          return;
        }
        if (/\b(?:government|govt|tnstc|setc|mtc|government\s+bus)\b/.test(lower)) {
          const route = pendingBusRouteRef.current;
          pendingBusRouteRef.current = null;
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
          ]);
          void handleBusDiscovery(route.origin, route.destination, 'government');
          return;
        }
      }

      // 1. Intercept "say it again" / "repeat" / "pardon" — ALWAYS re-speak last assistant reply, NEVER send it anywhere
      if (!fileAttachment && isRepeatLastResponseCommand(rawText)) {
        const lastAssistantMsg = [...messagesRef.current]
          .reverse()
          .find((m) => m.role === 'assistant' && m.text.trim());
        const textToRepeat =
          lastAssistantMsg?.text.trim() ||
          `I have not said anything yet, ${formatHonorificLabel(currentSettings.honorific)}.`;
        if (overridePrompt === undefined) setInputText('');
        setInterimTranscript('');
        if (!mutedRef.current && voiceEngineRef.current) {
          setStatus('SPEAKING');
          voiceEngineRef.current.speak(textToRepeat, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (liveCallRef.current) scheduleLiveCallRelisten();
              else setStatus('READY');
            },
          });
        } else {
          showNotice(textToRepeat);
          setStatus('READY');
        }
        return;
      }

      // 1b. Intercept voice/text "send this as a PDF" / "save as PDF" / "export PDF"
      if (
        !fileAttachment &&
        /^(?:please\s+)?(?:send|save|export|share|make|generate|create|download)\s+(?:this|that|it|the\s+(?:last|previous)?\s*(?:answer|reply|response|notes?|explanation|diagram))?\s*(?:as\s+)?(?:a\s+)?pdf\b|\bexport\s+(?:as\s+)?pdf\b|\bsave\s+(?:as\s+)?pdf\b|\bshare\s+(?:as\s+)?pdf\b/i.test(
          rawText
        )
      ) {
        if (overridePrompt === undefined) setInputText('');
        setInterimTranscript('');
        const targetMsg =
          [...messagesRef.current]
            .reverse()
            .find((m) => m.role === 'assistant' && isDetailedAnswer(m.text, m.referenceImages)) ??
          [...messagesRef.current].reverse().find((m) => m.role === 'assistant' && m.text.trim());

        if (!targetMsg) {
          const noMsgReply = `There is no detailed explanation to export yet, ${formatHonorificLabel(currentSettings.honorific)}.`;
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
            { id: `a-${Date.now() + 1}`, role: 'assistant', text: noMsgReply, timestamp: formatTimestamp() },
          ]);
          showNotice(noMsgReply);
          return;
        }

        setExportingPdfId(targetMsg.id);
        setMessages((prev) => [
          ...prev,
          { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
        ]);
        const result = await exportMessageToPdf(targetMsg);
        setExportingPdfId(null);
        const replyMsg = result.ok
          ? `Saved PDF to Downloads and opened the share menu, ${formatHonorificLabel(currentSettings.honorific)}.`
          : `Could not export PDF: ${result.message}`;
        setMessages((prev) => [
          ...prev,
          { id: `a-${Date.now() + 1}`, role: 'assistant', text: replyMsg, timestamp: formatTimestamp() },
        ]);
        showNotice(result.message);
        if (!mutedRef.current && voiceEngineRef.current) {
          setStatus('SPEAKING');
          voiceEngineRef.current.speak(replyMsg, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (liveCallRef.current) scheduleLiveCallRelisten();
              else setStatus('READY');
            },
          });
        } else {
          setStatus('READY');
        }
        return;
      }

      // 1b. Intercept verbal "granted" / "cancel" for a pending Grant & Schedule Call card
      if (
        !fileAttachment &&
        pendingConfirmationRef.current?.kind === 'schedule_call'
      ) {
        if (isMessageApprovalGrantCommand(rawText)) {
          const currentConfirm = pendingConfirmationRef.current;
          pendingConfirmationRef.current = null;
          setPendingConfirmation(null);
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          const resultText = executeConfirmedAction(currentConfirm);
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
            { id: `a-${Date.now() + 1}`, role: 'assistant', text: resultText, timestamp: formatTimestamp() },
          ]);
          if (!mutedRef.current && voiceEngineRef.current) {
            setStatus('SPEAKING');
            voiceEngineRef.current.speak(resultText, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => {
                if (liveCallRef.current) scheduleLiveCallRelisten();
                else setStatus('READY');
              },
            });
          } else {
            setStatus('READY');
          }
          return;
        }
        if (isMessageApprovalCancelCommand(rawText)) {
          pendingConfirmationRef.current = null;
          setPendingConfirmation(null);
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          const cancelText = `Scheduled call cancelled, ${formatHonorificLabel(currentSettings.honorific)}.`;
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
            { id: `a-${Date.now() + 1}`, role: 'assistant', text: cancelText, timestamp: formatTimestamp() },
          ]);
          if (!mutedRef.current && voiceEngineRef.current) {
            setStatus('SPEAKING');
            voiceEngineRef.current.speak(cancelText, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => {
                if (liveCallRef.current) scheduleLiveCallRelisten();
                else setStatus('READY');
              },
            });
          } else {
            setStatus('READY');
          }
          return;
        }
      }

      // 2. Intercept verbal "grant" / "confirm send" / "cancel" for a pending outgoing message approval
      if (!fileAttachment && pendingMessageApprovalRef.current) {
        if (isMessageApprovalGrantCommand(rawText)) {
          const approval = pendingMessageApprovalRef.current;
          pendingMessageApprovalRef.current = null;
          setPendingMessageApproval(null);
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');

          let resultText = '';
          if (approval.pipelineResume) {
            window.AndroidBridge?.resumeActionPipeline?.(true);
            resultText = `Permission granted, ${formatHonorificLabel(currentSettings.honorific)}. Dispatching to ${approval.recipient} via ${approval.app} now.`;
          } else {
            resultText = executePendingMessageApproval(approval);
          }

          if (
            approval.strictUnreadLock ||
            (approval.notificationKey &&
              selectedUnreadTargetRef.current?.id === approval.notificationKey)
          ) {
            selectedUnreadTargetRef.current = null;
            setSelectedUnreadTarget(null);
          }
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
            { id: `a-${Date.now() + 1}`, role: 'assistant', text: resultText, timestamp: formatTimestamp() },
          ]);
          if (!mutedRef.current && voiceEngineRef.current) {
            setStatus('SPEAKING');
            voiceEngineRef.current.speak(resultText, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => {
                if (liveCallRef.current) scheduleLiveCallRelisten();
                else setStatus('READY');
              },
            });
          } else {
            setStatus('READY');
          }
          return;
        }
        if (isMessageApprovalCancelCommand(rawText)) {
          const approval = pendingMessageApprovalRef.current;
          pendingMessageApprovalRef.current = null;
          setPendingMessageApproval(null);
          if (overridePrompt === undefined) setInputText('');
          setInterimTranscript('');
          if (approval.pipelineResume) {
            window.AndroidBridge?.resumeActionPipeline?.(false);
          }
          const cancelText = `Cancelled sending to ${approval.recipient} on ${approval.app}, ${formatHonorificLabel(currentSettings.honorific)}.`;
          setMessages((prev) => [
            ...prev,
            { id: `u-${Date.now()}`, role: 'user', text: rawText, timestamp: formatTimestamp() },
            { id: `a-${Date.now() + 1}`, role: 'assistant', text: cancelText, timestamp: formatTimestamp() },
          ]);
          if (!mutedRef.current && voiceEngineRef.current) {
            setStatus('SPEAKING');
            voiceEngineRef.current.speak(cancelText, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => {
                if (liveCallRef.current) scheduleLiveCallRelisten();
                else setStatus('READY');
              },
            });
          } else {
            setStatus('READY');
          }
          return;
        }
      }

      const defaultLabel =
        fileAttachment?.kind === 'document'
          ? 'Explain and solve the questions in this document step by step.'
          : fileAttachment?.kind === 'video'
            ? 'Analyze this 16-frame chronological video trajectory grid (F1 to F16) and reconstruct what happens.'
            : 'Solve and explain this uploaded question step by step.';

      const userMessage: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        text: rawText || defaultLabel,
        timestamp: formatTimestamp(),
        imageDataUrl:
          fileAttachment?.kind === 'image' || fileAttachment?.kind === 'video'
            ? fileAttachment.dataUrl
            : undefined,
        attachment: fileAttachment ?? undefined,
      };

      const historySnapshot = [...messagesRef.current];
      setMessages((prev) => [...prev, userMessage]);
      if (overridePrompt === undefined) setInputText('');
      if (overrideAttachment === undefined) setAttachedFile(null);
      setAttachMenuOpen(false);
      setInterimTranscript('');
      setSending(true);
      statusRef.current = 'THINKING';
      setStatus('THINKING');

      const voiceEngine = voiceEngineRef.current;
      voiceEngine?.stopListening();
      voiceEngine?.stopSpeaking();
      void wakeLockRef.current?.enable();

      const triggerSleepPowerDown = () => {
        if (sleepWindDownTimerRef.current) {
          window.clearTimeout(sleepWindDownTimerRef.current);
          sleepWindDownTimerRef.current = null;
        }
        try {
          window.AndroidBridge?.setMasterPower?.(false);
        } catch {
          // ignore outside APK
        }
        try {
          localStorage.setItem('sachu_master_power_on', 'false');
        } catch {
          // ignore
        }
        setMasterPowerOn(false);
        masterPowerRef.current = false;
      };

      const speakAndAppend = (
        replyText: string,
        powerDownAfter = false,
        referenceImages?: ReferenceImage[]
      ) => {
        const assistantMsg: ChatMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          text: replyText,
          timestamp: formatTimestamp(),
          ...(referenceImages && referenceImages.length > 0 ? { referenceImages } : {}),
        };
        setMessages((prev) => [...prev, assistantMsg]);

        if (!mutedRef.current && voiceEngine) {
          setStatus('SPEAKING');
          voiceEngine.speak(replyText, {
            onStart: () => setStatus('SPEAKING'),
            onEnd: () => {
              if (powerDownAfter) {
                triggerSleepPowerDown();
                return;
              }
              scheduleLiveCallRelisten();
            },
          });
          if (powerDownAfter) {
            sleepWindDownTimerRef.current = window.setTimeout(triggerSleepPowerDown, 9500);
          }
        } else if (powerDownAfter) {
          sleepWindDownTimerRef.current = window.setTimeout(triggerSleepPowerDown, 600);
        } else {
          scheduleLiveCallRelisten();
        }
      };

      let localActionHandled = false;
      try {
        // 1. Check fast offline-capable local intents & verbal confirmation gate ("Permission granted")
        let deviceContext: string | undefined;
        const online = isDeviceOnline();
        if (!fileAttachment && rawText) {
          extractAndRememberEntities(rawText);
          const routed = await routeAutonomousCommand(rawText, {
            hasPendingVoiceDelete: pendingVoiceDeleteRef.current,
            hasPendingSleepAlarm: pendingSleepAlarmRef.current,
            selectedUnreadTarget: selectedUnreadTargetRef.current,
          });
          if (routed.clearedVerbalDelete) {
            pendingVoiceDeleteRef.current = false;
            setPendingConfirmation((prev) =>
              prev?.kind === 'delete_pending_file' ? null : prev
            );
          }
          if (routed.awaitingVerbalDelete) {
            pendingVoiceDeleteRef.current = true;
          }
          if (routed.clearedSleepAlarmConfirm) {
            pendingSleepAlarmRef.current = false;
          }
          if (routed.awaitingSleepAlarmConfirm) {
            pendingSleepAlarmRef.current = true;
          }
          if (routed.routineMode) {
            routineModeRef.current = routed.routineMode;
            setRoutineMode(routed.routineMode);
          }
          if (routed.repeatLastResponse) {
            localActionHandled = true;
            const lastAssistantMsg = [...historySnapshot]
              .reverse()
              .find((m) => m.role === 'assistant' && m.text.trim());
            speakAndAppend(
              lastAssistantMsg?.text.trim() ||
                `I have not said anything yet, ${formatHonorificLabel(currentSettings.honorific)}.`
            );
            return;
          }
          if (routed.pendingConfirmation) {
            setPendingConfirmation(routed.pendingConfirmation);
          }
          if (routed.pendingMessageApproval) {
            pendingMessageApprovalRef.current = routed.pendingMessageApproval;
            setPendingMessageApproval(routed.pendingMessageApproval);
            localActionHandled = true;
            speakAndAppend(
              routed.reply ||
                formatMessageApprovalPrompt(
                  routed.pendingMessageApproval.app,
                  routed.pendingMessageApproval.recipient,
                  routed.pendingMessageApproval.message,
                  currentSettings.honorific
                )
            );
            return;
          }
          if (routed.honorificChanged) {
            const nextHonorific = routed.honorificChanged;
            handleUpdateSettings({ honorific: nextHonorific });
            voiceEngine?.setVoiceConfig({
              honorific: nextHonorific,
              voiceLanguage: settingsRef.current.voiceLanguage,
            });
            syncCurrentVoiceConfig({
              elevenLabsApiKey: settingsRef.current.elevenLabsApiKey,
              honorific: nextHonorific,
              voiceLanguage: settingsRef.current.voiceLanguage,
            });
          }
          if (routed.relayPlan) {
            localActionHandled = true;
            const outcome = executeActionPlanWithBridge(routed.relayPlan);
            if (outcome.awaitingVerbalDelete !== undefined) {
              pendingVoiceDeleteRef.current = outcome.awaitingVerbalDelete;
            }
            if (outcome.pendingConfirmation) {
              setPendingConfirmation(outcome.pendingConfirmation);
            }
            if (outcome.pendingMessageApproval) {
              pendingMessageApprovalRef.current = outcome.pendingMessageApproval;
              setPendingMessageApproval(outcome.pendingMessageApproval);
            }
            speakAndAppend(outcome.spokenReply);
            return;
          }
          if (routed.unreadAppGroups && routed.unreadAppGroups.length > 0 && routed.reply) {
            localActionHandled = true;
            const summaryText = routed.reply;
            setMessages((prev) => [
              ...prev,
              {
                id: `unread-${Date.now()}`,
                role: 'assistant',
                text: summaryText,
                timestamp: formatTimestamp(),
                unreadAppGroups: routed.unreadAppGroups,
              },
            ]);
            if (!mutedRef.current && voiceEngineRef.current) {
              setStatus('SPEAKING');
              voiceEngineRef.current.speak(summaryText, {
                onStart: () => setStatus('SPEAKING'),
                onEnd: () => {
                  if (liveCallRef.current) scheduleLiveCallRelisten();
                  else setStatus('READY');
                },
              });
            } else {
              setStatus('READY');
            }
            return;
          }
          if (routed.briefing && routed.reply) {
            localActionHandled = true;
            const briefText = routed.reply;
            setMessages((prev) => [
              ...prev,
              {
                id: `brief-${Date.now()}`,
                role: 'assistant',
                text: briefText,
                timestamp: formatTimestamp(),
                briefing: routed.briefing,
              },
            ]);
            if (!mutedRef.current && voiceEngine) {
              setStatus('SPEAKING');
              voiceEngine.speak(briefText, {
                onStart: () => setStatus('SPEAKING'),
                onEnd: () => scheduleLiveCallRelisten(),
              });
            } else {
              scheduleLiveCallRelisten();
            }
            return;
          }
          if (routed.handled && routed.reply) {
            localActionHandled = true;
            speakAndAppend(routed.reply, Boolean(routed.triggerSleepWindDown));
            return;
          }
          if (routed.analyzeScreenGoal) {
            const bridge = window.AndroidBridge;
            let screenNodes = '';
            let screenshotAttachment: ChatAttachment | undefined;
            if (bridge?.captureScreenSnapshotAsync) {
              const reqId = `vision-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              const snap = await new Promise<{ screenNodes: string; imageBase64?: string }>((resolve) => {
                const timer = window.setTimeout(() => {
                  pendingScreenVisionRef.current.delete(reqId);
                  resolve({ screenNodes: bridge.getScreenNodesJson?.() ?? '{}' });
                }, 2500);
                pendingScreenVisionRef.current.set(reqId, (data) => {
                  window.clearTimeout(timer);
                  resolve(data);
                });
                bridge.captureScreenSnapshotAsync?.(reqId);
              });
              screenNodes = snap.screenNodes;
              if (snap.imageBase64) {
                screenshotAttachment = {
                  kind: 'image',
                  name: 'active-screen.jpg',
                  mimeType: 'image/jpeg',
                  dataUrl: `data:image/jpeg;base64,${snap.imageBase64}`,
                };
              }
            } else if (bridge?.getScreenNodesJson) {
              screenNodes = bridge.getScreenNodesJson();
            }

            const localScreenText = screenNodes
              ? buildLocalScreenSummary(screenNodes, currentSettings.honorific)
              : '';

            if (!online) {
              speakAndAppend(
                localScreenText || formatCloudCongestedReply(currentSettings.honorific)
              );
              return;
            }

            const visionPrompt = screenNodes
              ? `${routed.analyzeScreenGoal}\n\n[Active Android screen UI hierarchy]\n${screenNodes.slice(0, 12000)}\n\nRespond concisely in 1 to 3 spoken Ultron-style sentences with the answer or suggested reply.`
              : `${routed.analyzeScreenGoal}\n\n(No live screen snapshot was returned — enable Accessibility Service inside the Android APK for instant screen reading.)`;

            try {
              const visionReply = await sendAssistantMessage({
                settings: currentSettings,
                history: historySnapshot,
                prompt: visionPrompt,
                attachment: screenshotAttachment,
              });
              extractAndRememberEntities(visionReply);
              speakAndAppend(visionReply);
            } catch (visionErr) {
              if (isCloudBusyOrUnavailableError(visionErr)) {
                speakAndAppend(
                  localScreenText || formatCloudCongestedReply(currentSettings.honorific)
                );
              } else {
                speakAndAppend(
                  localScreenText || formatCloudCongestedReply(currentSettings.honorific)
                );
              }
            }
            return;
          }
          if (routed.autoReplyRequest) {
            const { target, senderName, appLabel, messageText, notificationKey, strictUnreadLock } = routed.autoReplyRequest;
            const label = currentSettings.honorific === "ma'am" ? "Ma'am" : 'Sir';
            const lowerApp = appLabel.toLowerCase();
            const isEmail = lowerApp.includes('gmail') || lowerApp.includes('mail') || lowerApp.includes('outlook');
            const activeMode = routineModeRef.current;
            const isBusyMode = activeMode === 'gaming' || activeMode === 'focus' || activeMode === 'sleep';
            const localSmartReply = generateOfflineContextualReply(
              messageText,
              senderName,
              appLabel,
              activeMode
            );
            const isSimpleDeterministicRule =
              isBusyMode ||
              !messageText ||
              /\b(photo|photos|image|images|pic|pics|picture|pictures|selfie|video|videos|dinner|lunch|breakfast|food|eat|eating|hungry|biryani|coffee|tea|thanks|thank\s*you)\b/i.test(
                messageText
              ) ||
              /^(?:hi+|hello+|hey+|hlo+|yo+|sup+|good\s*(?:morning|afternoon|evening)|gm)\b[!.?]*$/i.test(
                messageText.trim()
              );

            let generatedReply = '';
            if (online && !isSimpleDeterministicRule) {
              const toneRule = isEmail
                ? 'Write a polite, clear, professional email reply (1-2 short sentences).'
                : 'Write a natural, casual, concise chat reply (1 short sentence, sounding like the user personally typing).';
              const draftPrompt = [
                `Draft ONLY the reply message text to send on ${appLabel} to ${senderName}.`,
                `Incoming message: "${messageText || '(no body preview)'}"`,
                toneRule,
                'Use any relevant facts from your Long-Term Memory Vault automatically if helpful.',
                'Write in first-person as the user (do NOT say "Sachu AI speaking").',
                'Return ONLY the exact reply text with no quotes, no labels, and no extra commentary.',
              ].join('\n');

              try {
                const rawDraft = await Promise.race([
                  sendAssistantMessage({
                    settings: currentSettings,
                    history: [],
                    prompt: draftPrompt,
                  }),
                  new Promise<string>((_, reject) =>
                    window.setTimeout(() => reject(new Error('timeout')), 2000)
                  ),
                ]);
                generatedReply = rawDraft
                  .trim()
                  .replace(/^["'“”]+|["'“”]+$/g, '')
                  .replace(/^(?:reply|message)\s*:\s*/i, '')
                  .trim();
              } catch {
                // Strictly fall back within 2s to deterministic local contextual reply
                generatedReply = '';
              }
            }

            if (!generatedReply) {
              generatedReply = localSmartReply;
            }

            // NEVER auto-reply to group chats unless the user explicitly named that group or tapped it directly
            if (!strictUnreadLock && !target.trim() && isLikelyGroupChatName(senderName)) {
              speakAndAppend(
                `Skipped auto-reply to group chat "${senderName}", ${label}. Name the group explicitly if you want me to draft a message for it.`
              );
              return;
            }

            const approval: PendingMessageApproval = {
              id: `msg-${Date.now()}`,
              app: appLabel || 'WhatsApp',
              recipient: senderName || target || 'Recent Sender',
              message: generatedReply,
              type: 'reply',
              notificationKey,
              replyTarget: target,
              strictUnreadLock,
            };
            pendingMessageApprovalRef.current = approval;
            setPendingMessageApproval(approval);
            speakAndAppend(
              formatMessageApprovalPrompt(
                approval.app,
                approval.recipient,
                approval.message,
                currentSettings.honorific
              )
            );
            return;
          }
          if (routed.catchUpRequest) {
            speakAndAppend(buildOfflineCatchUpBriefing(routed.catchUpRequest, currentSettings.honorific));
            return;
          }
          deviceContext = routed.deviceContext;

          // 2. Local deterministic single-step shortcut check (skipped when command is multi-step compound)
          const compoundCommand = isCompoundMultiStepCommand(rawText);
          if (!compoundCommand) {
            const offlinePlan = parseOfflineActionPlan(rawText);
            if (offlinePlan) {
              localActionHandled = true;
              const outcome = executeActionPlanWithBridge(offlinePlan);
              if (outcome.awaitingVerbalDelete !== undefined) {
                pendingVoiceDeleteRef.current = outcome.awaitingVerbalDelete;
              }
              if (outcome.pendingConfirmation) {
                setPendingConfirmation(outcome.pendingConfirmation);
              }
              if (outcome.pendingMessageApproval) {
                pendingMessageApprovalRef.current = outcome.pendingMessageApproval;
                setPendingMessageApproval(outcome.pendingMessageApproval);
              }
              speakAndAppend(outcome.spokenReply);
              return;
            }
          }

          // 3. Multi-Step Autonomous AI Action Pipeline (up to 15 atomic steps via gemini-3.5-flash-lite -> gemini-2.5-flash)
          if (online && (compoundCommand || looksLikeActionCommand(rawText))) {
            const aiPlan = await planCommandWithAI(rawText, currentSettings);
            if (aiPlan.isActionPlan && aiPlan.steps.length > 0) {
              localActionHandled = true;
              const outcome = executeActionPlanWithBridge(aiPlan);
              if (outcome.awaitingVerbalDelete !== undefined) {
                pendingVoiceDeleteRef.current = outcome.awaitingVerbalDelete;
              }
              if (outcome.pendingConfirmation) {
                setPendingConfirmation(outcome.pendingConfirmation);
              }
              if (outcome.pendingMessageApproval) {
                pendingMessageApprovalRef.current = outcome.pendingMessageApproval;
                setPendingMessageApproval(outcome.pendingMessageApproval);
              }
              speakAndAppend(outcome.spokenReply);
              return;
            }
          }

          if (compoundCommand) {
            const offlinePlan = parseOfflineActionPlan(rawText);
            if (offlinePlan) {
              localActionHandled = true;
              const outcome = executeActionPlanWithBridge(offlinePlan);
              if (outcome.awaitingVerbalDelete !== undefined) {
                pendingVoiceDeleteRef.current = outcome.awaitingVerbalDelete;
              }
              if (outcome.pendingConfirmation) {
                setPendingConfirmation(outcome.pendingConfirmation);
              }
              if (outcome.pendingMessageApproval) {
                pendingMessageApprovalRef.current = outcome.pendingMessageApproval;
                setPendingMessageApproval(outcome.pendingMessageApproval);
              }
              speakAndAppend(outcome.spokenReply);
              return;
            }
          }
        }

        if (!online) {
          speakAndAppend(formatCloudCongestedReply(currentSettings.honorific));
          return;
        }

        // 3.5. $0.00 AI Image Generation via Pollinations (Gemini fallback only if needed)
        const imageGenPrompt = !fileAttachment ? parseImageGenerationPrompt(rawText) : null;
        if (imageGenPrompt) {
          localActionHandled = true;
          const generated = await generateFreeAiImage(imageGenPrompt, currentSettings);
          const replyText =
            currentSettings.voiceLanguage === 'ta'
              ? `Sir, "${imageGenPrompt}" image ready-ஆ generate பண்ணிட்டேன். கீழ Save / Share பண்ணிக்கலாம்.`
              : `Here is your generated image of "${imageGenPrompt}", ${formatHonorificLabel(currentSettings.honorific)}. You can save or share it below.`;
          const assistantMsg: ChatMessage = {
            id: `a-${Date.now()}`,
            role: 'assistant',
            text: replyText,
            timestamp: formatTimestamp(),
            generatedImage: generated,
          };
          setMessages((prev) => [...prev, assistantMsg]);
          if (!mutedRef.current && voiceEngine) {
            setStatus('SPEAKING');
            voiceEngine.speak(replyText, {
              onStart: () => setStatus('SPEAKING'),
              onEnd: () => scheduleLiveCallRelisten(),
            });
          } else {
            scheduleLiveCallRelisten();
          }
          return;
        }

        // 4. Open-ended Q&A, MBBS Essays, 60fps Animations, Vision & Video (OpenRouter Ergo / Free Vision first, Gemini fallback)
        const sessionEntityContext = formatSessionEntitiesContext();
        const combinedContext = [deviceContext, sessionEntityContext].filter(Boolean).join('\n\n');
        const enrichedPrompt = combinedContext
          ? `${rawText}\n\n[Live device context]\n${combinedContext}`
          : rawText;

        const examSpec = !fileAttachment ? detectExamAnswerSpec(rawText) : null;
        const scienceAnimTopic = !fileAttachment ? detectScienceOrAnimationIntent(rawText) : null;
        const imageTopic = !fileAttachment ? parseImageSearchQuery(rawText) : null;
        const diagramQueryTopic =
          examSpec?.cleanTopic ||
          (scienceAnimTopic && isMedicalDiagramTopic(rawText) ? scienceAnimTopic : null);
        const [replyText, referenceImages] = await Promise.all([
          sendAssistantMessage({
            settings: currentSettings,
            history: historySnapshot,
            prompt: enrichedPrompt,
            attachment: fileAttachment ?? undefined,
          }),
          diagramQueryTopic
            ? fetchMedicalDiagrams(diagramQueryTopic)
            : imageTopic
              ? searchWikimediaReferenceImages(imageTopic)
              : Promise.resolve<ReferenceImage[]>([]),
        ]);

        extractAndRememberEntities(replyText);
        speakAndAppend(replyText, false, referenceImages);
      } catch (err) {
        // Never emit raw cloud error bubbles if a local action plan already handled the user's command
        if (localActionHandled) {
          setStatus('READY');
          void wakeLockRef.current?.disable();
          return;
        }
        const errText = err instanceof Error ? err.message : 'Unable to reach AI provider.';
        const isHighDemand =
          isAllGeminiModelsBusyError(err) ||
          isCloudBusyOrUnavailableError(err) ||
          /\bhigh\s+demand\b/i.test(errText);

        // Automatic fallback to local offline action router when cloud models are busy/unavailable
        if (!fileAttachment && rawText) {
          const directWa = parseDirectWhatsAppChainCommand(rawText);
          if (directWa) {
            const approval: PendingMessageApproval = {
              id: `msg-${Date.now()}`,
              app: 'WhatsApp',
              recipient: directWa.contactName,
              message: directWa.messageText,
              type: 'text',
            };
            pendingMessageApprovalRef.current = approval;
            setPendingMessageApproval(approval);
            speakAndAppend(
              formatMessageApprovalPrompt(
                approval.app,
                approval.recipient,
                approval.message,
                settingsRef.current.honorific
              )
            );
            return;
          }
          const fallbackPlan = parseOfflineActionPlan(rawText);
          if (fallbackPlan) {
            const outcome = executeActionPlanWithBridge(fallbackPlan);
            if (outcome.awaitingVerbalDelete !== undefined) {
              pendingVoiceDeleteRef.current = outcome.awaitingVerbalDelete;
            }
            if (outcome.pendingConfirmation) {
              setPendingConfirmation(outcome.pendingConfirmation);
            }
            if (outcome.pendingMessageApproval) {
              pendingMessageApprovalRef.current = outcome.pendingMessageApproval;
              setPendingMessageApproval(outcome.pendingMessageApproval);
            }
            speakAndAppend(outcome.spokenReply);
            return;
          }
        }

        if (isHighDemand) {
          speakAndAppend(formatCloudCongestedReply(settingsRef.current.honorific));
          return;
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `e-${Date.now()}`,
            role: 'assistant',
            text: errText,
            timestamp: formatTimestamp(),
          },
        ]);
        setStatus('READY');
        void wakeLockRef.current?.disable();
      } finally {
        setSending(false);
      }
    },
    [attachedFile, clearQuizRelistenTimer, endEarpieceCall, handleBusDiscovery, handleFoodDiscovery, handleStartQuizFromMessage, handleTrainDiscovery, inputText, scheduleLiveCallRelisten, sending]
  );

  const handleConfirmPending = useCallback(() => {
    if (!masterPowerRef.current) return;
    if (!pendingConfirmation) return;
    if (deviceLockedRef.current || window.AndroidBridge?.isDeviceLocked?.() === true) {
      const lockMsg = 'LOCKED: Please unlock your device first.';
      deviceLockedRef.current = true;
      setDeviceLocked(true);
      showNotice(lockMsg);
      return;
    }
    const current = pendingConfirmation;
    pendingConfirmationRef.current = null;
    setPendingConfirmation(null);
    if (current.kind === 'delete_pending_file') {
      pendingVoiceDeleteRef.current = false;
    }
    const outcome = executeConfirmedAction(current);
    setMessages((prev) => [
      ...prev,
      {
        id: `c-${Date.now()}`,
        role: 'assistant',
        text: outcome,
        timestamp: formatTimestamp(),
      },
    ]);
    if (!mutedRef.current && voiceEngineRef.current) {
      setStatus('SPEAKING');
      voiceEngineRef.current.speak(outcome, {
        onStart: () => setStatus('SPEAKING'),
        onEnd: () => setStatus('READY'),
      });
    }
  }, [pendingConfirmation, showNotice]);

  const handleSelectCallCandidate = useCallback(
    (candidate: { name: string; number: string; formattedNumber: string }) => {
      if (!masterPowerRef.current || !pendingConfirmation) return;
      const payload = pendingConfirmation.payload;
      if (payload.isDelayed === 'true') {
        const minuteText = payload.minuteText || `${payload.delayMinutes || '1'} minutes`;
        const scheduledTimeLabel = payload.scheduledTimeLabel || '';
        const nextConfirm: PendingConfirmation = {
          id: `sched-call-${Date.now()}`,
          kind: 'schedule_call',
          title: 'Grant & Schedule Call',
          description: `Contact: ${candidate.name} (${candidate.formattedNumber}) · In ${minuteText}${scheduledTimeLabel ? ` (at ${scheduledTimeLabel})` : ''}`,
          confirmLabel: 'Grant & Schedule',
          payload: {
            contactName: candidate.name,
            phoneNumber: candidate.number,
            formattedNumber: candidate.formattedNumber,
            delayMinutes: payload.delayMinutes || '1',
            delayMs: payload.delayMs || '60000',
            minuteText,
            scheduledTimeLabel,
          },
        };
        pendingConfirmationRef.current = nextConfirm;
        setPendingConfirmation(nextConfirm);
        return;
      }

      pendingConfirmationRef.current = null;
      setPendingConfirmation(null);
      const outcome = executeConfirmedAction({
        id: `call-${Date.now()}`,
        kind: 'call_contact',
        title: 'Confirm Phone Call',
        description: `Call ${candidate.name} (${candidate.formattedNumber})?`,
        confirmLabel: 'CALL NOW',
        payload: {
          target: candidate.number,
          contactName: candidate.name,
          formattedNumber: candidate.formattedNumber,
        },
      });
      setMessages((prev) => [
        ...prev,
        {
          id: `c-${Date.now()}`,
          role: 'assistant',
          text: outcome,
          timestamp: formatTimestamp(),
        },
      ]);
      if (!mutedRef.current && voiceEngineRef.current) {
        setStatus('SPEAKING');
        voiceEngineRef.current.speak(outcome, {
          onStart: () => setStatus('SPEAKING'),
          onEnd: () => setStatus('READY'),
        });
      }
    },
    [pendingConfirmation]
  );

  const handleGrantMessageApproval = useCallback(() => {
    if (!masterPowerRef.current) return;
    const current = pendingMessageApprovalRef.current;
    if (!current) return;
    if (deviceLockedRef.current || window.AndroidBridge?.isDeviceLocked?.() === true) {
      const lockMsg = 'LOCKED: Please unlock your device first.';
      deviceLockedRef.current = true;
      setDeviceLocked(true);
      showNotice(lockMsg);
      return;
    }
    pendingMessageApprovalRef.current = null;
    setPendingMessageApproval(null);

    let outcome = '';
    if (current.pipelineResume) {
      window.AndroidBridge?.resumeActionPipeline?.(true);
      outcome = `Permission granted, ${formatHonorificLabel(settingsRef.current.honorific)}. Dispatching to ${current.recipient} via ${current.app} now.`;
    } else {
      outcome = executePendingMessageApproval(current);
    }

    if (
      current.strictUnreadLock ||
      (current.notificationKey &&
        selectedUnreadTargetRef.current?.id === current.notificationKey)
    ) {
      selectedUnreadTargetRef.current = null;
      setSelectedUnreadTarget(null);
    }
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-sent-${Date.now()}`,
        role: 'assistant',
        text: outcome,
        timestamp: formatTimestamp(),
      },
    ]);
    if (!mutedRef.current && voiceEngineRef.current) {
      setStatus('SPEAKING');
      voiceEngineRef.current.speak(outcome, {
        onStart: () => setStatus('SPEAKING'),
        onEnd: () => {
          if (liveCallRef.current) scheduleLiveCallRelisten();
          else setStatus('READY');
        },
      });
    }
  }, [scheduleLiveCallRelisten, showNotice]);

  const handleCancelMessageApproval = useCallback(() => {
    const current = pendingMessageApprovalRef.current;
    pendingMessageApprovalRef.current = null;
    setPendingMessageApproval(null);
    if (!current) return;
    if (current.pipelineResume) {
      window.AndroidBridge?.resumeActionPipeline?.(false);
    }
    const msg = `Cancelled sending to ${current.recipient} on ${current.app}, ${formatHonorificLabel(settingsRef.current.honorific)}.`;
    setMessages((prev) => [
      ...prev,
      {
        id: `msg-cancel-${Date.now()}`,
        role: 'assistant',
        text: msg,
        timestamp: formatTimestamp(),
      },
    ]);
    if (!mutedRef.current && voiceEngineRef.current) {
      setStatus('SPEAKING');
      voiceEngineRef.current.speak(msg, {
        onStart: () => setStatus('SPEAKING'),
        onEnd: () => {
          if (liveCallRef.current) scheduleLiveCallRelisten();
          else setStatus('READY');
        },
      });
    }
  }, [scheduleLiveCallRelisten]);

  const handleToggleConfirmedFile = useCallback((path: string) => {
    setPendingConfirmation((prev) => {
      if (!prev || prev.kind !== 'delete_files') return prev;
      const current = new Set(prev.selectedPaths ?? []);
      if (current.has(path)) current.delete(path);
      else current.add(path);
      return { ...prev, selectedPaths: Array.from(current) };
    });
  }, []);

  const handleRunDailyBriefing = useCallback(async () => {
    if (!masterPowerRef.current) return;
    if (deviceLockedRef.current || window.AndroidBridge?.isDeviceLocked?.() === true) {
      const lockMsg = 'LOCKED: Please unlock your device first.';
      deviceLockedRef.current = true;
      setDeviceLocked(true);
      showNotice(lockMsg);
      return;
    }
    setStatus('THINKING');
    const { summary, briefing } = await buildRichDailyBriefing();
    setMessages((prev) => [
      ...prev,
      {
        id: `b-${Date.now()}`,
        role: 'assistant',
        text: summary,
        timestamp: formatTimestamp(),
        briefing,
      },
    ]);
    if (!mutedRef.current && voiceEngineRef.current) {
      setStatus('SPEAKING');
      voiceEngineRef.current.speak(summary, {
        onStart: () => setStatus('SPEAKING'),
        onEnd: () => setStatus('READY'),
      });
    } else {
      setStatus('READY');
    }
  }, [showNotice]);

  // Background wake-word listener ("Hey Sachu") — pauses automatically while busy
  const handleSendRef = useRef(handleSend);
  useEffect(() => {
    handleSendRef.current = handleSend;
  }, [handleSend]);

  useEffect(() => {
    const ww = wakeWordRef.current;
    if (!ww) return;
    // Inside the Android APK, native WakeWordService handles background "Hey Sachu" detection
    const hasNativeWakeWord = typeof window.AndroidBridge?.setWakeWordEnabled === 'function';
    if (
      isWallpaperMode ||
      !masterPowerOn ||
      deviceLocked ||
      hasNativeWakeWord ||
      !settings.wakeWordEnabled ||
      !hasAnyKey
    ) {
      ww.stop();
      return;
    }
    const ok = ww.start((trailing) => {
      if (trailing) {
        void handleSendRef.current(trailing, null, true);
      } else {
        showNotice(`Yes, ${settingsRef.current.honorific}? Listening…`);
        void voiceEngineRef.current?.startListening({
          onInterim: (text) => setInterimTranscript(text),
          onFinal: (text) => {
            setInterimTranscript('');
            void handleSendRef.current(text, null, true);
          },
          onEnd: () => {
            setInterimTranscript('');
            setStatus((prev) => (prev === 'LISTENING' ? 'READY' : prev));
          },
          onError: () => {
            setInterimTranscript('');
            setStatus((prev) => (prev === 'LISTENING' ? 'READY' : prev));
          },
        });
        setStatus('LISTENING');
      }
    });
    if (!ok) {
      showNotice('Wake word listening is not supported in this browser.');
    }
    return () => ww.stop();
  }, [isWallpaperMode, masterPowerOn, deviceLocked, settings.wakeWordEnabled, hasAnyKey, showNotice]);

  useEffect(() => {
    const busy =
      !masterPowerOn ||
      deviceLocked ||
      liveCallActive ||
      status === 'LISTENING' ||
      status === 'THINKING' ||
      status === 'SPEAKING' ||
      showSettings;
    wakeWordRef.current?.setPaused(busy);
  }, [masterPowerOn, deviceLocked, liveCallActive, status, showSettings]);

  const handleToggleLiveCall = useCallback(async () => {
    if (!masterPowerRef.current) return;
    const engine = voiceEngineRef.current;
    if (!engine) return;

    if (deviceLockedRef.current || window.AndroidBridge?.isDeviceLocked?.() === true) {
      const lockMsg = 'LOCKED: Please unlock your device first.';
      deviceLockedRef.current = true;
      setDeviceLocked(true);
      showNotice(lockMsg);
      return;
    }

    if (!settingsRef.current.geminiKey && !settingsRef.current.openRouterKey) {
      setStatus('API KEY REQUIRED');
      return;
    }

    if (liveCallRef.current) {
      if (liveCallTimerRef.current) {
        window.clearTimeout(liveCallTimerRef.current);
        liveCallTimerRef.current = null;
      }
      setLiveCallActive(false);
      liveCallRef.current = false;
      engine.stopListening();
      engine.stopSpeaking();
      setInterimTranscript('');
      setStatus('READY');
      await wakeLockRef.current?.disable();
      showNotice('Live voice call ended.');
      return;
    }

    if (mutedRef.current) {
      setMuted(false);
      engine.setMuted(false);
    }

    setLiveCallActive(true);
    liveCallRef.current = true;
    await wakeLockRef.current?.enable();
    showNotice('Live voice call active — say "End call" to stop.');

    await startLiveCallListening();
  }, [showNotice, startLiveCallListening]);

  const handleToggleMic = useCallback(async () => {
    if (!masterPowerRef.current) return;
    const engine = voiceEngineRef.current;
    if (!engine) return;

    if (deviceLockedRef.current || window.AndroidBridge?.isDeviceLocked?.() === true) {
      const lockMsg = 'LOCKED: Please unlock your device first.';
      deviceLockedRef.current = true;
      setDeviceLocked(true);
      showNotice(lockMsg);
      return;
    }

    if (!settingsRef.current.geminiKey && !settingsRef.current.openRouterKey) {
      setStatus('API KEY REQUIRED');
      return;
    }

    if (status === 'LISTENING' || status === 'SPEAKING') {
      engine.stopSpeaking();
      engine.stopListening();
      setInterimTranscript('');
      setStatus('READY');
      if (!liveCallRef.current) {
        await wakeLockRef.current?.disable();
      }
      return;
    }

    if (mutedRef.current) {
      setMuted(false);
      engine.setMuted(false);
    }

    await wakeLockRef.current?.enable();
    setStatus('LISTENING');
    setInterimTranscript('');

    const started = await engine.startListening({
      onInterim: (text) => {
        setInterimTranscript(text);
      },
      onFinal: (text) => {
        setInterimTranscript('');
        void handleSend(text, attachedFile, true);
      },
      onEnd: () => {
        setInterimTranscript('');
        setStatus((prev) => (prev === 'LISTENING' ? 'READY' : prev));
        void wakeLockRef.current?.disable();
      },
      onError: (msg) => {
        setInterimTranscript('');
        setStatus('READY');
        void wakeLockRef.current?.disable();
        showNotice(msg);
      },
    });

    if (!started) {
      setStatus('READY');
      await wakeLockRef.current?.disable();
    }
  }, [attachedFile, handleSend, showNotice, status]);

  const handleToggleMicRef = useRef(handleToggleMic);
  useEffect(() => {
    handleToggleMicRef.current = handleToggleMic;
  }, [handleToggleMic]);

  const handleQuickRoutine = useCallback(
    (targetMode: Exclude<RoutineMode, 'normal'>) => {
      if (!masterPowerRef.current) return;
      const nextMode: RoutineMode = routineMode === targetMode ? 'normal' : targetMode;
      const outcome = executeRoutineMacro(nextMode, {
        honorific: settingsRef.current.honorific,
      });
      routineModeRef.current = outcome.mode;
      setRoutineMode(outcome.mode);
      pendingSleepAlarmRef.current = outcome.awaitingSleepAlarmConfirm;
      setMessages((prev) => [
        ...prev,
        {
          id: `routine-${Date.now()}`,
          role: 'assistant',
          text: outcome.reply,
          timestamp: formatTimestamp(),
        },
      ]);
      showNotice(
        outcome.mode === 'normal'
          ? 'Standard mode restored'
          : `${outcome.mode.toUpperCase()} MODE ACTIVE`
      );
      const voiceEngine = voiceEngineRef.current;
      if (!mutedRef.current && voiceEngine) {
        voiceEngine.stopSpeaking();
        setStatus('SPEAKING');
        voiceEngine.speak(outcome.reply, {
          onStart: () => setStatus('SPEAKING'),
          onEnd: () => {
            setStatus('READY');
          },
        });
      }
    },
    [routineMode, showNotice]
  );

  const handleQuickBriefing = useCallback(async () => {
    if (!masterPowerRef.current) return;
    setStatus('THINKING');
    showNotice('Compiling daily briefing...');
    const { summary, briefing } = await buildRichDailyBriefing();
    setMessages((prev) => [
      ...prev,
      {
        id: `brief-${Date.now()}`,
        role: 'assistant',
        text: summary,
        timestamp: formatTimestamp(),
        briefing,
      },
    ]);
    const voiceEngine = voiceEngineRef.current;
    if (!mutedRef.current && voiceEngine) {
      voiceEngine.stopSpeaking();
      setStatus('SPEAKING');
      voiceEngine.speak(summary, {
        onStart: () => setStatus('SPEAKING'),
        onEnd: () => setStatus('READY'),
      });
    } else {
      setStatus('READY');
    }
  }, [showNotice]);

  const handleToggleMasterPower = useCallback(() => {
    const nextPower = !masterPowerRef.current;
    masterPowerRef.current = nextPower;
    setMasterPowerOn(nextPower);
    try {
      localStorage.setItem('sachu_master_power_on', nextPower ? 'true' : 'false');
    } catch {
      // ignore
    }
    try {
      window.AndroidBridge?.setMasterPowerState?.(nextPower);
      if (!nextPower) {
        window.AndroidBridge?.stopNativeTts?.();
      }
    } catch {
      // ignore
    }

    if (liveCallTimerRef.current) {
      window.clearTimeout(liveCallTimerRef.current);
      liveCallTimerRef.current = null;
    }
    setLiveCallActive(false);
    liveCallRef.current = false;
    const engine = voiceEngineRef.current;
    engine?.stopListening();
    engine?.stopSpeaking();
    try {
      document.querySelectorAll('audio').forEach((audio) => {
        audio.pause();
        audio.currentTime = 0;
      });
    } catch {
      // ignore
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore
      }
    }
    wakeWordRef.current?.stop();
    void wakeLockRef.current?.disable();
    setAttachMenuOpen(false);
    setInterimTranscript('');

    if (!nextPower) {
      sceneControllerRef.current?.setMasterPower(false);
      setMuted(true);
      engine?.setMuted(true);
      setStatus('SYSTEM OFFLINE');
      statusRef.current = 'SYSTEM OFFLINE';
      setPendingConfirmation(null);
      setToast(null);
    } else {
      sceneControllerRef.current?.setMasterPower(true);
      setMuted(false);
      engine?.setMuted(false);
      const nextStatus: AssistantStatus = hasAnyKey ? 'READY' : 'API KEY REQUIRED';
      setStatus(nextStatus);
      statusRef.current = nextStatus;
      showNotice(`${BRANDING.ASSISTANT_SHORT_NAME} Master Power ON.`);
    }
  }, [hasAnyKey, showNotice]);

  const handleSaveOrShareImage = useCallback(
    async (img: GeneratedImageData) => {
      const safeName =
        img.prompt
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 40) || 'sachu-ai-image';
      const fileName = `${safeName}.png`;

      try {
        if (img.url.startsWith('data:')) {
          if (navigator.share && typeof File !== 'undefined') {
            const resp = await fetch(img.url);
            const blob = await resp.blob();
            const file = new File([blob], fileName, { type: blob.type || 'image/png' });
            if (navigator.canShare?.({ files: [file] })) {
              await navigator.share({ title: img.prompt, files: [file] });
              return;
            }
          }
          const a = document.createElement('a');
          a.href = img.url;
          a.download = fileName;
          a.click();
          showNotice('Image saved.');
          return;
        }

        // Try fetching blob for native share / download first
        try {
          const resp = await fetch(img.url);
          if (resp.ok) {
            const blob = await resp.blob();
            if (navigator.share && typeof File !== 'undefined') {
              const file = new File([blob], fileName, { type: blob.type || 'image/jpeg' });
              if (navigator.canShare?.({ files: [file] })) {
                await navigator.share({ title: img.prompt, files: [file] });
                return;
              }
            }
            const blobUrl = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = blobUrl;
            a.download = fileName;
            a.click();
            window.setTimeout(() => URL.revokeObjectURL(blobUrl), 4000);
            showNotice('Image saved.');
            return;
          }
        } catch {
          // Cross-origin fallback below
        }

        if (window.AndroidBridge?.openExternalUrl) {
          window.AndroidBridge.openExternalUrl(img.url);
          showNotice('Opened image in browser to save or share.');
        } else {
          window.open(img.url, '_blank', 'noopener,noreferrer');
          showNotice('Opened image in a new tab.');
        }
      } catch {
        showNotice('Could not save image automatically. Tap the image to open full size.');
      }
    },
    [showNotice]
  );

  const handleFilePick = async (
    e: React.ChangeEvent<HTMLInputElement>,
    kind: 'image' | 'document'
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setAttachMenuOpen(false);
    if (!file) return;

    const isVideo = file.type.startsWith('video/') || /\.(mp4|mov|webm|mkv|3gp|m4v)$/i.test(file.name);
    const isImage = file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|heic)$/i.test(file.name);

    if (kind === 'image') {
      if (!isImage && !isVideo) {
        showNotice('Please select a valid image or video file.');
        return;
      }
      if (isVideo) {
        if (file.size > MAX_VIDEO_ATTACHMENT_BYTES) {
          showNotice('Video is too large. Please select a video under 100 MB.');
          return;
        }
        setProcessingMedia(true);
        showNotice('Building 16-frame 4×4 trajectory grid…');
        try {
          const storyboard = await extractVideoStoryboardFrames(file, 16, 0.85);
          setAttachedFile({
            kind: 'video',
            name: file.name,
            mimeType: 'image/jpeg',
            dataUrl: storyboard.dataUrl,
            sizeBytes: storyboard.sizeBytes,
            frameCount: storyboard.frameCount,
            durationSec: storyboard.durationSec,
          });
          showNotice(`Video ready (${storyboard.frameCount}-frame F1–F16 grid).`);
        } catch (err) {
          showNotice(
            err instanceof Error ? err.message : 'Unable to extract frames from this video.'
          );
        } finally {
          setProcessingMedia(false);
        }
        return;
      }

      if (file.size > MAX_ATTACHMENT_BYTES) {
        showNotice('Image is too large. Please upload an image under 15 MB.');
        return;
      }
      setProcessingMedia(true);
      try {
        const compressed = await compressImageToJpegBase64(file, 1280);
        setAttachedFile({
          kind: 'image',
          name: file.name,
          mimeType: 'image/jpeg',
          dataUrl: compressed.dataUrl,
          sizeBytes: compressed.sizeBytes,
        });
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Unable to compress the selected image.');
      } finally {
        setProcessingMedia(false);
      }
      return;
    }

    if (file.size > MAX_ATTACHMENT_BYTES) {
      showNotice('File is too large. Please upload a file under 15 MB.');
      return;
    }

    const lower = file.name.toLowerCase();
    const allowed =
      lower.endsWith('.pdf') ||
      lower.endsWith('.txt') ||
      lower.endsWith('.md') ||
      file.type === 'application/pdf' ||
      file.type === 'text/plain' ||
      file.type === 'text/markdown';
    if (!allowed) {
      showNotice('Please select a PDF, TXT, or MD document.');
      return;
    }

    const mimeType = resolveDocumentMimeType(file);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setAttachedFile({
          kind: 'document',
          name: file.name,
          mimeType,
          dataUrl: reader.result,
          sizeBytes: file.size,
        });
      }
    };
    reader.onerror = () => {
      showNotice('Unable to read the selected file.');
    };
    reader.readAsDataURL(file);
  };

  return (
    <div
      className={`relative h-screen w-screen overflow-hidden text-white ${
        isWallpaperMode ? 'bg-[#050508]' : 'bg-black'
      }`}
      style={{
        fontFamily: "'Outfit', system-ui, -apple-system, sans-serif",
      }}
    >
      {/* Reusable TTS audio player for ElevenLabs Tanglish (Rajan) playback */}
      <audio id="sachu-tts-player" preload="auto" playsInline className="hidden" />
      {/* Unified full-screen starfield + 3D Harmonic Particle Core canvas (shaders untouched; routine glow applied via CSS layer only) */}
      <div
        ref={canvasHostRef}
        aria-label={`${BRANDING.APP_NAME} 3D harmonic particle sphere`}
        className={`fixed inset-0 z-0 h-full w-full touch-none overflow-hidden transition-[opacity,filter] duration-700 ${
          isWallpaperMode
            ? `bg-[#050508] ${lockscreenActive ? 'opacity-100' : 'opacity-0'}`
            : routineMode === 'gaming' && masterPowerOn
              ? 'bg-black opacity-100 [filter:hue-rotate(155deg)_saturate(1.45)_contrast(1.08)]'
              : routineMode === 'focus' && masterPowerOn
                ? 'bg-black opacity-90 [filter:saturate(0.6)_brightness(0.76)] animate-pulse [animation-duration:4s]'
                : 'bg-black opacity-100'
        }`}
      />
      {!isWallpaperMode && masterPowerOn && routineMode === 'gaming' && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[1] bg-[radial-gradient(circle_at_50%_28%,rgba(239,68,68,0.22)_0%,rgba(245,158,11,0.12)_28%,transparent_62%)] transition-opacity duration-700"
        />
      )}
      {!isWallpaperMode && masterPowerOn && routineMode === 'focus' && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[1] bg-[radial-gradient(circle_at_50%_28%,rgba(56,189,248,0.08)_0%,rgba(15,23,42,0.28)_55%,rgba(0,0,0,0.4)_100%)] transition-opacity duration-700"
        />
      )}

      {isWallpaperMode && lockscreenActive && (
        <LockscreenTelemetryHud telemetry={lockscreenTelemetry} />
      )}

      {!isWallpaperMode && (
        <>
      {/* Top Header */}
      <header className="pointer-events-none fixed inset-x-0 top-0 z-20 flex items-center justify-between px-5 pt-5 sm:px-7 sm:pt-6">
        <div className="flex items-center gap-3 min-w-0">
          <div className="relative flex shrink-0 items-center justify-center">
            {liveCallActive && (
              <span
                aria-hidden="true"
                className="absolute inline-flex h-9 w-9 animate-ping rounded-full bg-cyan-300/45"
              />
            )}
            <OrbAvatar size={28} offline={!masterPowerOn} />
          </div>
          <div className="min-w-0">
            <h1
              className={`truncate text-sm font-medium tracking-[0.28em] sm:text-base ${
                masterPowerOn ? 'text-white' : 'text-slate-600'
              }`}
            >
              {BRANDING.APP_NAME_SPACED}
            </h1>
            <p
              className={`mt-0.5 text-[10px] font-medium tracking-[0.2em] ${
                masterPowerOn ? 'text-slate-400' : 'text-rose-400/75'
              }`}
              style={{ fontFamily: "'JetBrains Mono', monospace" }}
            >
              {!masterPowerOn
                ? 'SYSTEM OFFLINE'
                : liveCallActive
                  ? `LIVE CALL · ${status}`
                  : status}
            </p>
          </div>
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Compact 1-tap WhatsApp Auto-Reply status pill */}
          <button
            type="button"
            disabled={!masterPowerOn}
            onClick={() => {
              const next = !settings.whatsappAutoReplyEnabled;
              handleUpdateSettings({ whatsappAutoReplyEnabled: next });
              showNotice(
                next
                  ? 'WhatsApp Auto-Reply ON (personal whitelisted chats only).'
                  : 'WhatsApp Auto-Reply OFF.'
              );
            }}
            aria-pressed={settings.whatsappAutoReplyEnabled}
            aria-label={
              settings.whatsappAutoReplyEnabled
                ? 'Turn off WhatsApp Auto-Reply'
                : 'Turn on WhatsApp Auto-Reply'
            }
            title="1-tap toggle: WhatsApp Auto-Reply (personal whitelisted chats only)"
            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2 text-[10px] font-semibold tracking-[0.04em] transition-colors disabled:cursor-not-allowed disabled:opacity-30 sm:px-2.5 ${
              settings.whatsappAutoReplyEnabled
                ? 'border-emerald-300/70 bg-emerald-500/20 text-emerald-200 shadow-[0_0_12px_rgba(52,211,153,0.3)]'
                : 'border-white/12 bg-[#0B0F16]/80 text-slate-400 hover:border-white/25 hover:text-slate-200'
            }`}
          >
            <MessageCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">
              {settings.whatsappAutoReplyEnabled ? 'Auto-Reply ON' : 'Auto-Reply OFF'}
            </span>
          </button>

          <button
            type="button"
            disabled={!masterPowerOn}
            onClick={() => void handleToggleLiveCall()}
            aria-pressed={liveCallActive}
            aria-label={liveCallActive ? 'End live voice call' : 'Start live voice call'}
            title={liveCallActive ? 'End live voice call' : 'Continuous live voice call'}
            className={`flex h-10 w-10 items-center justify-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
              liveCallActive
                ? 'cursor-pointer border-cyan-300/80 bg-cyan-400/20 text-cyan-200 shadow-[0_0_18px_rgba(34,211,238,0.35)]'
                : 'cursor-pointer border-white/10 bg-[#0B0F16]/75 text-slate-300 hover:border-cyan-300/40 hover:text-cyan-200'
            }`}
          >
            {liveCallActive ? <PhoneOff className="h-4 w-4" /> : <PhoneCall className="h-4 w-4" />}
          </button>

          <button
            type="button"
            disabled={!masterPowerOn}
            onClick={() => setExpanded((v) => !v)}
            aria-pressed={expanded}
            aria-label={expanded ? 'Hide system telemetry bar' : 'Show system telemetry bar'}
            title={expanded ? 'Hide telemetry bar' : 'System telemetry bar'}
            className={`flex h-10 w-10 items-center justify-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
              expanded
                ? 'cursor-pointer border-cyan-300/60 bg-cyan-400/15 text-cyan-200'
                : 'cursor-pointer border-white/10 bg-[#0B0F16]/75 text-slate-300 hover:border-white/25 hover:text-white'
            }`}
          >
            {expanded ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>

          <button
            type="button"
            disabled={!masterPowerOn}
            onClick={() => setShowSettings(true)}
            aria-label={`Open ${BRANDING.EVO_HOME_TITLE}`}
            className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border border-white/10 bg-[#0B0F16]/75 text-slate-300 transition-colors hover:border-white/25 hover:text-white disabled:cursor-not-allowed disabled:opacity-30"
          >
            <Settings className="h-4 w-4" />
          </button>

          <button
            type="button"
            onClick={handleToggleMasterPower}
            aria-pressed={masterPowerOn}
            aria-label={masterPowerOn ? 'Master Power Off' : 'Master Power On'}
            title={masterPowerOn ? 'Turn off Sachu AI completely' : 'Power On Sachu AI'}
            className={`flex h-10 w-10 cursor-pointer items-center justify-center rounded-full border transition-colors ${
              masterPowerOn
                ? 'border-rose-500/35 bg-[#0B0F16]/75 text-rose-400 hover:border-rose-400/65 hover:bg-rose-500/15 hover:text-rose-300'
                : 'border-emerald-400/70 bg-emerald-500/20 text-emerald-300 shadow-[0_0_18px_rgba(52,211,153,0.4)] hover:bg-emerald-500/30'
            }`}
          >
            <Power className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Expandable System Telemetry Bar (toggled via top-right expand icon) */}
      {expanded && !showSettings && <TelemetryBar />}

      {/* Strict Lock-Screen Security Guard Banner */}
      {deviceLocked && !showSettings && (
        <div
          role="alert"
          className={`fixed left-1/2 z-40 flex max-w-[92vw] -translate-x-1/2 items-center gap-2 rounded-full border border-amber-300/45 bg-[#141009]/95 px-4 py-2 text-[11px] font-medium tracking-[0.12em] text-amber-100 shadow-[0_8px_30px_rgba(0,0,0,0.9)] ${
            expanded ? 'top-48 sm:top-44' : 'top-20'
          }`}
          style={{ fontFamily: "'JetBrains Mono', monospace" }}
        >
          <Lock className="h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          <span className="truncate">DEVICE LOCKED — Unlock your phone to continue</span>
        </div>
      )}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          className={`pointer-events-none fixed left-1/2 z-40 max-w-[90vw] -translate-x-1/2 rounded-full border border-cyan-200/25 bg-[#0C121B]/95 px-4 py-2 text-center text-xs text-cyan-100 shadow-[0_8px_30px_rgba(0,0,0,0.85)] ${
            deviceLocked ? (expanded ? 'top-60 sm:top-56' : 'top-32') : expanded ? 'top-48 sm:top-44' : 'top-20'
          }`}
        >
          {toast}
        </div>
      )}

      {/* Persistent Info Note when Gemini key is saved under AI Studio preview restriction */}
      {previewInfoNote && !showSettings && (
        <div
          role="status"
          className={`fixed left-1/2 z-30 flex w-[min(92vw,34rem)] -translate-x-1/2 items-start justify-between gap-3 rounded-xl border border-amber-300/30 bg-[#14120C]/95 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-amber-100 shadow-[0_10px_30px_rgba(0,0,0,0.85)] ${
            expanded ? 'top-48 sm:top-44' : 'top-20'
          }`}
        >
          <span>{previewInfoNote}</span>
          <button
            type="button"
            onClick={() => setPreviewInfoNote(null)}
            aria-label="Dismiss info note"
            className="mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-amber-200/80 hover:bg-amber-200/15 hover:text-amber-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Transparent Floating Chat Layer (z-10) over full-screen starfield canvas (always visible) */}
      {(
        <>
          <div className="pointer-events-none fixed inset-x-0 top-[34vh] bottom-[108px] z-10 flex flex-col items-center bg-transparent px-4 sm:px-6">
            <div className="flex min-h-0 w-full max-w-2xl flex-1 flex-col gap-3 bg-transparent">
              {/* Scrollable message container with fade mask applied ONLY to this wrapper */}
              <div
                ref={chatScrollRef}
                className="pointer-events-auto flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto bg-transparent pt-6 pb-2 pr-0.5 [mask-image:linear-gradient(to_bottom,transparent_0%,black_18%,black_100%)] [-webkit-mask-image:linear-gradient(to_bottom,transparent_0%,black_18%,black_100%)]"
              >
                {messages.map((msg, msgIdx) => {
                  const isAssistant = msg.role === 'assistant';
                  return (
                    <article
                      key={msg.id}
                      className={`first:mt-auto rounded-2xl border px-4 py-3.5 shadow-[0_10px_32px_rgba(0,0,0,0.65)] ${
                      isAssistant
                        ? 'border-white/10 bg-[#11151C]/90'
                        : 'ml-auto max-w-[88%] border-cyan-300/20 bg-[#111822]/90'
                    }`}
                  >
                    <div className="mb-1.5 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        {isAssistant && <OrbAvatar size={24} offline={!masterPowerOn} />}
                        <span
                          className={`text-[11px] font-semibold tracking-[0.16em] ${
                            isAssistant ? 'text-cyan-100/95' : 'text-slate-300'
                          }`}
                        >
                          {isAssistant ? BRANDING.ASSISTANT_SHORT_NAME : 'YOU'}
                        </span>
                      </div>
                      <span
                        className="text-[10px] text-slate-500 tabular-nums"
                        style={{ fontFamily: "'JetBrains Mono', monospace" }}
                      >
                        {msg.timestamp}
                      </span>
                    </div>

                    {msg.attachment?.kind === 'document' ? (
                      <div className="mb-2 inline-flex max-w-full items-center gap-2 rounded-xl border border-cyan-300/25 bg-black/45 px-3 py-2 text-xs text-cyan-100">
                        <FileText className="h-4 w-4 shrink-0 text-cyan-300" aria-hidden="true" />
                        <span className="truncate font-medium">{msg.attachment.name}</span>
                        {msg.attachment.sizeBytes ? (
                          <span className="shrink-0 text-[10px] text-slate-400">
                            {formatFileSize(msg.attachment.sizeBytes)}
                          </span>
                        ) : null}
                      </div>
                    ) : msg.attachment?.kind === 'video' ? (
                      <div className="relative mb-2 overflow-hidden rounded-xl border border-cyan-300/30 bg-slate-950">
                        <img
                          src={msg.attachment.dataUrl}
                          alt={`Video storyboard: ${msg.attachment.name}`}
                          className="max-h-44 w-full object-contain"
                        />
                        <div className="flex items-center justify-between gap-2 border-t border-white/10 bg-black/75 px-2.5 py-1 text-[10px] text-cyan-200">
                          <span className="inline-flex items-center gap-1 truncate font-medium">
                            <Film className="h-3 w-3 shrink-0" aria-hidden="true" />
                            <span className="truncate">{msg.attachment.name}</span>
                          </span>
                          <span className="shrink-0 font-mono text-[9.5px] text-slate-300">
                            {msg.attachment.frameCount ?? 16}-frame grid
                            {msg.attachment.durationSec
                              ? ` · ${msg.attachment.durationSec.toFixed(1)}s`
                              : ''}
                          </span>
                        </div>
                      </div>
                    ) : (
                      (msg.attachment?.dataUrl || msg.imageDataUrl) && (
                        <img
                          src={msg.attachment?.dataUrl ?? msg.imageDataUrl}
                          alt={msg.attachment?.name || 'Attached query'}
                          className="mb-2 max-h-40 rounded-xl border border-white/10 object-cover"
                        />
                      )
                    )}

                    <RichMessageContent
                      messageId={msg.id}
                      text={msg.text}
                      isAssistant={isAssistant}
                      referenceImages={msg.referenceImages}
                      onZoomImage={(image) =>
                        setZoomPreview({
                          kind: 'image',
                          src: image.fullUrl || image.thumbnailUrl,
                          title: image.title,
                          fullUrl: image.fullUrl,
                        })
                      }
                      onZoomSvg={(svgMarkup, title) =>
                        setZoomPreview({
                          kind: 'svg',
                          src: svgMarkup,
                          title: title || 'Flowchart / Diagram',
                        })
                      }
                    />

                    {isAssistant && msg.quiz && (
                      <QuizCard
                        quizId={msg.id}
                        quiz={msg.quiz}
                        isActive={activeQuizId === msg.id}
                        onSpeak={speakQuizLine}
                        onRegisterHandle={handleQuizRegisterHandle}
                        onComplete={handleQuizComplete}
                        onStop={handleQuizStop}
                      />
                    )}

                    {isAssistant && msg.discovery && (
                      <DiscoveryCards
                        discovery={msg.discovery}
                        onSelectBusMode={(mode, origin, destination) => {
                          pendingBusRouteRef.current = null;
                          void handleBusDiscovery(origin, destination, mode);
                        }}
                      />
                    )}

                    {isAssistant && msg.generatedImage && (
                      <div className="mt-3 overflow-hidden rounded-2xl border border-cyan-300/30 bg-[#060D18]/95 p-2.5 shadow-[0_10px_28px_rgba(0,0,0,0.48)]">
                        <button
                          type="button"
                          onClick={() =>
                            setZoomPreview({
                              kind: 'image',
                              src: msg.generatedImage!.url,
                              title: msg.generatedImage!.prompt,
                              fullUrl: msg.generatedImage!.url,
                            })
                          }
                          className="group block w-full cursor-pointer overflow-hidden rounded-xl bg-black/70"
                        >
                          <img
                            src={msg.generatedImage.url}
                            alt={msg.generatedImage.prompt}
                            className="max-h-80 w-full object-contain transition-transform duration-200 group-hover:scale-[1.02]"
                          />
                        </button>
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 px-1">
                          <span className="min-w-0 truncate text-[10.5px] font-medium text-slate-300">
                            {msg.generatedImage.source === 'pollinations'
                              ? 'Pollinations AI · $0.00'
                              : 'Gemini Image'}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleSaveOrShareImage(msg.generatedImage!)}
                            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-300/40 bg-cyan-400/15 px-3 py-1.5 text-[11px] font-semibold tracking-[0.04em] text-cyan-100 transition-colors hover:border-cyan-300/75 hover:bg-cyan-400/25"
                          >
                            <Download className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                            <span>Save / Share Image</span>
                          </button>
                        </div>
                      </div>
                    )}

                    {isAssistant && msg.briefing && (
                      <BriefingCard
                        briefing={msg.briefing}
                        onRefreshUsage={() => void handleQuickBriefing()}
                      />
                    )}

                    {isAssistant && !msg.quiz && isDetailedAnswer(msg.text, msg.referenceImages) && (
                      <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-white/10 pt-2.5">
                        <button
                          type="button"
                          disabled={quizGenerating || sending}
                          onClick={() => {
                            const prevMsg = msgIdx > 0 ? messages[msgIdx - 1] : undefined;
                            const prevUserPrompt = prevMsg?.role === 'user' ? prevMsg.text : undefined;
                            const topicTitle = extractSubjectTitleFromMessage(
                              msg.text,
                              prevUserPrompt
                            );
                            const cleanedAnswerText = stripExamAndMermaidForQuiz(msg.text);
                            void handleStartQuizFromMessage(topicTitle, cleanedAnswerText);
                          }}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sky-300/35 bg-sky-400/10 px-3 py-1.5 text-[11px] font-semibold tracking-[0.06em] text-sky-100 transition-colors hover:border-sky-300/70 hover:bg-sky-400/20 disabled:cursor-wait disabled:opacity-60"
                        >
                          <Target
                            className={`h-3.5 w-3.5 text-sky-300 ${quizGenerating ? 'animate-spin' : ''}`}
                            aria-hidden="true"
                          />
                          {quizGenerating ? 'Generating 5 questions…' : 'Quiz Me'}
                        </button>
                        <button
                          type="button"
                          disabled={exportingPdfId === msg.id}
                          onClick={async () => {
                            setExportingPdfId(msg.id);
                            const res = await exportMessageToPdf(msg);
                            setExportingPdfId(null);
                            showNotice(res.message);
                          }}
                          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-300/35 bg-cyan-400/10 px-3 py-1.5 text-[11px] font-semibold tracking-[0.06em] text-cyan-100 transition-colors hover:border-cyan-300/70 hover:bg-cyan-400/20 disabled:cursor-wait disabled:opacity-60"
                        >
                          <FileDown className="h-3.5 w-3.5 text-cyan-300" aria-hidden="true" />
                          {exportingPdfId === msg.id ? 'Exporting PDF…' : 'Save / Share PDF'}
                        </button>
                      </div>
                    )}

                    {msg.unreadAppGroups && msg.unreadAppGroups.length > 0 && (
                      <div className="mt-3 space-y-2.5">
                        <div className="flex flex-wrap gap-2">
                          {msg.unreadAppGroups.map((group) => {
                            const isOpen = expandedUnreadApp[msg.id] === group.packageName;
                            return (
                              <button
                                key={group.packageName}
                                type="button"
                                aria-expanded={isOpen}
                                onClick={() =>
                                  setExpandedUnreadApp((prev) => ({
                                    ...prev,
                                    [msg.id]: isOpen ? null : group.packageName,
                                  }))
                                }
                                className={`inline-flex cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 py-2 text-xs font-medium transition-all ${
                                  isOpen
                                    ? 'border-cyan-300/80 bg-cyan-400/20 text-white shadow-[0_0_16px_rgba(34,211,238,0.28)]'
                                    : 'border-white/15 bg-black/45 text-slate-100 hover:border-cyan-300/45 hover:bg-cyan-400/10'
                                }`}
                              >
                                <span className="tracking-[0.04em]">{group.appLabel}</span>
                                <span
                                  className="inline-flex min-w-[1.25rem] items-center justify-center rounded-md bg-cyan-400/20 px-1.5 py-0.5 text-[11px] font-bold text-cyan-200 tabular-nums"
                                  style={{ fontFamily: "'JetBrains Mono', monospace" }}
                                >
                                  {group.unreadCount}
                                </span>
                              </button>
                            );
                          })}
                        </div>

                        {(() => {
                          const activePkg = expandedUnreadApp[msg.id];
                          if (!activePkg) return null;
                          const activeGroup = msg.unreadAppGroups.find(
                            (g) => g.packageName === activePkg
                          );
                          if (!activeGroup) return null;
                          return (
                            <div className="rounded-xl border border-cyan-300/25 bg-black/55 p-3 transition-all">
                              <div className="mb-2 flex items-center justify-between gap-2 border-b border-white/10 pb-1.5">
                                <span className="text-[11px] font-semibold tracking-[0.14em] text-cyan-200 uppercase">
                                  {activeGroup.appLabel} · {activeGroup.unreadCount} Unread
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setExpandedUnreadApp((prev) => ({
                                      ...prev,
                                      [msg.id]: null,
                                    }))
                                  }
                                  className="cursor-pointer text-[10px] tracking-[0.12em] text-slate-400 uppercase hover:text-white"
                                >
                                  Close
                                </button>
                              </div>
                              <ul className="max-h-56 space-y-2 overflow-y-auto pr-1">
                                {activeGroup.messages.map((item) => {
                                  const isSelected = selectedUnreadTarget?.id === item.id;
                                  return (
                                    <li key={item.id}>
                                      <button
                                        type="button"
                                        aria-pressed={isSelected}
                                        onClick={() => {
                                          if (isSelected) {
                                            selectedUnreadTargetRef.current = null;
                                            setSelectedUnreadTarget(null);
                                          } else {
                                            const nextTarget: SelectedUnreadTarget = {
                                              id: item.id,
                                              appLabel: activeGroup.appLabel,
                                              packageName: activeGroup.packageName,
                                              sender: item.sender,
                                              text: item.text,
                                            };
                                            selectedUnreadTargetRef.current = nextTarget;
                                            setSelectedUnreadTarget(nextTarget);
                                          }
                                        }}
                                        className={`w-full cursor-pointer rounded-lg border px-3 py-2 text-left text-xs leading-relaxed transition-all ${
                                          isSelected
                                            ? 'border-cyan-300/85 bg-cyan-400/18 shadow-[0_0_16px_rgba(34,211,238,0.28)]'
                                            : 'border-white/8 bg-[#0D131C]/90 hover:border-cyan-300/45 hover:bg-[#101A28]'
                                        }`}
                                      >
                                        <div className="flex items-baseline justify-between gap-2">
                                          <span className="truncate font-semibold text-cyan-100">
                                            {item.sender}
                                          </span>
                                          {item.time && (
                                            <span
                                              className="shrink-0 text-[10px] text-slate-500 tabular-nums"
                                              style={{ fontFamily: "'JetBrains Mono', monospace" }}
                                            >
                                              {item.time}
                                            </span>
                                          )}
                                        </div>
                                        <p className="mt-0.5 text-slate-200">{item.text}</p>
                                        {isSelected && (
                                          <div className="mt-1.5 inline-flex items-center gap-1.5 rounded-md border border-cyan-300/45 bg-cyan-400/15 px-2 py-0.5 text-[10px] font-semibold tracking-[0.06em] text-cyan-100">
                                            Selected for reply: {item.sender}
                                          </div>
                                        )}
                                      </button>
                                    </li>
                                  );
                                })}
                              </ul>
                            </div>
                          );
                        })()}
                      </div>
                    )}
                  </article>
                );
              })}

              {quizGenerating && (
                <div
                  role="status"
                  aria-live="polite"
                  className="flex items-center gap-2.5 self-start rounded-2xl border border-sky-300/40 bg-[#08131E]/95 px-4 py-2.5 text-xs font-medium text-sky-100 shadow-[0_8px_24px_rgba(0,0,0,0.65)]"
                >
                  <Target className="h-4 w-4 shrink-0 animate-spin text-sky-300" aria-hidden="true" />
                  <span>Generating 5 questions from this answer...</span>
                </div>
              )}

              {interimTranscript && (
                <article className="ml-auto max-w-[88%] rounded-2xl border border-cyan-300/30 bg-[#0E1621]/90 px-4 py-2.5 text-xs italic text-cyan-100/90">
                  {interimTranscript}…
                </article>
              )}
            </div>

            {/* Explicit User Confirmation Card for sensitive/destructive actions */}
            {pendingConfirmation && (
              <div
                role="alertdialog"
                aria-label={pendingConfirmation.title}
                className="pointer-events-auto rounded-2xl border border-amber-300/35 bg-[#12100B]/95 p-4 shadow-[0_12px_36px_rgba(0,0,0,0.85)]"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h3 className="text-xs font-semibold tracking-[0.16em] text-amber-200">
                      {pendingConfirmation.title.toUpperCase()}
                    </h3>
                    <p className="mt-1 text-xs text-slate-200">
                      {pendingConfirmation.description}
                    </p>
                  </div>
                </div>

                {pendingConfirmation.kind === 'delete_files' && pendingConfirmation.files && (
                  <div className="mt-3 max-h-36 space-y-1.5 overflow-y-auto pr-1">
                    {pendingConfirmation.files.map((file) => {
                      const checked = pendingConfirmation.selectedPaths?.includes(file.path) ?? false;
                      const sizeMb = (file.sizeBytes / (1024 * 1024)).toFixed(2);
                      return (
                        <label
                          key={file.path}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/50 px-2.5 py-2 text-[11px]"
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleConfirmedFile(file.path)}
                              className="h-3.5 w-3.5 accent-amber-300"
                            />
                            <span className="truncate text-slate-100">{file.name}</span>
                          </span>
                          <span className="shrink-0 text-[10px] uppercase tracking-[0.1em] text-slate-400">
                            {file.category} · {sizeMb} MB
                          </span>
                        </label>
                      );
                    })}
                  </div>
                )}

                {pendingConfirmation.kind === 'schedule_call' && (
                  <div className="mt-3 space-y-1.5 rounded-xl border border-amber-300/20 bg-black/45 px-3 py-2.5 text-xs">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-200/80">
                        Contact
                      </span>
                      <span className="font-medium text-white">
                        {pendingConfirmation.payload.contactName}{' '}
                        <span className="font-mono text-[11px] text-amber-200/90">
                          ({pendingConfirmation.payload.formattedNumber})
                        </span>
                      </span>
                    </div>
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-[10px] font-semibold uppercase tracking-[0.12em] text-amber-200/80">
                        Scheduled Time
                      </span>
                      <span className="text-slate-100">
                        In {pendingConfirmation.payload.minuteText || `${pendingConfirmation.payload.delayMinutes} minutes`}
                        {pendingConfirmation.payload.scheduledTimeLabel
                          ? ` (at ${pendingConfirmation.payload.scheduledTimeLabel})`
                          : ''}
                      </span>
                    </div>
                  </div>
                )}

                {pendingConfirmation.kind === 'call_disambiguation' &&
                  pendingConfirmation.candidates && (
                    <div className="mt-3 max-h-40 space-y-1.5 overflow-y-auto pr-1">
                      {pendingConfirmation.candidates.map((candidate) => (
                        <button
                          key={`${candidate.name}-${candidate.number}`}
                          type="button"
                          onClick={() => handleSelectCallCandidate(candidate)}
                          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-amber-300/30 bg-black/55 px-3 py-2.5 text-left text-xs transition-colors hover:border-amber-200/70 hover:bg-amber-300/15"
                        >
                          <span className="truncate font-semibold text-white">
                            Call {candidate.name}
                          </span>
                          <span className="shrink-0 font-mono text-[11px] text-amber-200/90">
                            {candidate.formattedNumber}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                <div className="mt-3.5 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (pendingConfirmation.kind === 'delete_pending_file') {
                        pendingVoiceDeleteRef.current = false;
                        window.AndroidBridge?.cancelDeletePendingFile?.();
                      }
                      pendingConfirmationRef.current = null;
                      setPendingConfirmation(null);
                    }}
                    className="h-9 cursor-pointer rounded-xl border border-white/15 bg-black/50 px-3.5 text-[11px] font-medium tracking-[0.12em] text-slate-300 hover:border-white/30 hover:text-white"
                  >
                    CANCEL
                  </button>
                  {pendingConfirmation.kind !== 'call_disambiguation' && (
                    <button
                      type="button"
                      onClick={handleConfirmPending}
                      className="h-9 cursor-pointer rounded-xl bg-amber-300 px-4 text-[11px] font-semibold tracking-[0.12em] text-black hover:bg-amber-200"
                    >
                      {pendingConfirmation.confirmLabel}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Proactive Priority Emergency Alert Card */}
            {urgentAlert && (
              <div
                role="alert"
                aria-label="Priority Emergency Alert"
                className="pointer-events-auto rounded-2xl border-2 border-rose-500/80 bg-gradient-to-br from-[#2a090d]/95 via-[#1c0c08]/95 to-[#120709]/95 p-4 shadow-[0_14px_42px_rgba(0,0,0,0.92),0_0_28px_rgba(244,63,94,0.38)] backdrop-blur-md"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" aria-hidden="true" />
                    <span className="text-[11px] font-bold tracking-[0.2em] text-rose-200 uppercase">
                      PRIORITY EMERGENCY ALERT
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setUrgentAlert(null)}
                    aria-label="Dismiss emergency alert"
                    className="cursor-pointer rounded-md p-0.5 text-rose-200/80 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
                <p className="mt-2 text-xs font-semibold text-amber-200">
                  From: <span className="text-white">{urgentAlert.sender}</span>
                  {urgentAlert.phone ? (
                    <span className="ml-1.5 font-mono text-[11px] text-rose-200/80">
                      ({urgentAlert.phone})
                    </span>
                  ) : null}
                </p>
                <p className="mt-1.5 rounded-xl border border-rose-400/25 bg-black/45 px-3 py-2 text-xs leading-relaxed text-rose-50">
                  {urgentAlert.text}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setUrgentAlert(null)}
                    className="h-9 cursor-pointer rounded-xl border border-white/15 bg-white/5 px-3.5 text-[11px] font-medium text-slate-200 hover:bg-white/10"
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const target = urgentAlert.phone || urgentAlert.sender;
                      try {
                        window.AndroidBridge?.callContact?.(target);
                      } catch {
                        // ignore outside APK
                      }
                      showNotice(`Calling ${urgentAlert.sender}…`);
                      setUrgentAlert(null);
                    }}
                    className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-gradient-to-r from-rose-500 to-amber-500 px-4 text-[11px] font-bold tracking-[0.12em] text-black uppercase shadow-[0_0_18px_rgba(244,63,94,0.4)] hover:brightness-110"
                  >
                    <PhoneCall className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>1-Tap Call Back</span>
                  </button>
                </div>
              </div>
            )}

            {/* Mandatory "Grant & Send" Holographic Approval Card for ALL outgoing messages */}
            {selectedUnreadTarget && !pendingMessageApproval && (
              <div className="pointer-events-auto flex items-center justify-between gap-3 rounded-xl border border-cyan-300/45 bg-[#07131A]/92 px-3.5 py-2 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.65),0_0_16px_rgba(34,211,238,0.16)] backdrop-blur-md">
                <span className="truncate font-medium text-cyan-100">
                  Selected for reply: <strong className="text-white">{selectedUnreadTarget.sender}</strong>{' '}
                  <span className="text-slate-400">({selectedUnreadTarget.appLabel})</span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    selectedUnreadTargetRef.current = null;
                    setSelectedUnreadTarget(null);
                  }}
                  className="shrink-0 cursor-pointer text-[10px] font-semibold tracking-[0.12em] text-slate-400 uppercase hover:text-white"
                >
                  Clear
                </button>
              </div>
            )}

            {pendingMessageApproval && (
              <div
                role="alertdialog"
                aria-label="Message Send Approval"
                className="pointer-events-auto rounded-2xl border border-cyan-300/45 bg-[#07131A]/95 p-4 shadow-[0_12px_40px_rgba(0,0,0,0.9),0_0_24px_rgba(34,211,238,0.18)] backdrop-blur-md"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold tracking-[0.2em] text-cyan-200 uppercase">
                    PERMISSION APPROVAL
                  </span>
                  <span className="rounded-md border border-cyan-300/35 bg-cyan-400/15 px-2 py-0.5 text-[10px] font-semibold tracking-[0.14em] text-cyan-100 uppercase">
                    {pendingMessageApproval.app} ·{' '}
                    {pendingMessageApproval.type === 'voice_note'
                      ? 'VOICE NOTE'
                      : pendingMessageApproval.type.toUpperCase()}
                  </span>
                </div>

                <div className="mt-3 space-y-2 text-xs">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="shrink-0 text-[10px] font-semibold tracking-[0.16em] text-slate-400 uppercase">
                      App
                    </span>
                    <span className="truncate font-medium text-white">
                      {pendingMessageApproval.app}
                    </span>
                  </div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="shrink-0 text-[10px] font-semibold tracking-[0.16em] text-slate-400 uppercase">
                      To:
                    </span>
                    <span className="truncate font-semibold text-cyan-100">
                      {pendingMessageApproval.recipient}
                    </span>
                  </div>
                  {pendingMessageApproval.subject && (
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="shrink-0 text-[10px] font-semibold tracking-[0.16em] text-slate-400 uppercase">
                        Subject
                      </span>
                      <span className="truncate font-medium text-slate-200">
                        {pendingMessageApproval.subject}
                      </span>
                    </div>
                  )}
                  {pendingMessageApproval.attachmentLabel && (
                    <div>
                      <span className="block text-[10px] font-semibold tracking-[0.16em] text-slate-400 uppercase">
                        Attachment
                      </span>
                      <p className="mt-1 rounded-xl border border-cyan-300/25 bg-cyan-950/35 px-3 py-2 text-xs font-medium text-cyan-100">
                        {pendingMessageApproval.attachmentLabel}
                      </p>
                    </div>
                  )}
                  {pendingMessageApproval.message &&
                    pendingMessageApproval.message !==
                      `[${pendingMessageApproval.attachmentLabel ?? ''}]` && (
                      <div>
                        <span className="block text-[10px] font-semibold tracking-[0.16em] text-slate-400 uppercase">
                          {pendingMessageApproval.type === 'email'
                            ? 'Email Body'
                            : 'Exact Message'}
                        </span>
                        <p className="mt-1 rounded-xl border border-white/15 bg-black/55 px-3 py-2 text-xs leading-relaxed text-white">
                          {pendingMessageApproval.message}
                        </p>
                      </div>
                    )}
                </div>

                <div className="mt-3.5 flex items-center justify-end gap-2.5">
                  <button
                    type="button"
                    onClick={handleCancelMessageApproval}
                    className="h-9 cursor-pointer rounded-xl border border-rose-400/35 bg-rose-500/15 px-4 text-[11px] font-semibold tracking-[0.12em] text-rose-200 transition-colors hover:border-rose-300/60 hover:bg-rose-500/25"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleGrantMessageApproval}
                    className="h-9 cursor-pointer rounded-xl bg-gradient-to-r from-cyan-400 to-emerald-400 px-4 text-[11px] font-bold tracking-[0.12em] text-[#041214] shadow-[0_0_18px_rgba(34,211,238,0.35)] transition-opacity hover:opacity-95"
                  >
                    Grant &amp; Send
                  </button>
                </div>
              </div>
            )}

            {/* Compact removable attachment preview chip (image thumbnail or PDF/doc chip) */}
            {attachedFile && (
              <div className="pointer-events-auto flex max-w-full items-center gap-2.5 self-start rounded-xl border border-cyan-200/25 bg-[#101620]/95 p-2 pr-2.5 shadow-[0_10px_28px_rgba(0,0,0,0.75)]">
                {attachedFile.kind === 'image' || attachedFile.kind === 'video' ? (
                  <div className="relative h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-black">
                    <img
                      src={attachedFile.dataUrl}
                      alt={attachedFile.name}
                      className="h-full w-full object-cover"
                    />
                    {attachedFile.kind === 'video' && (
                      <span className="absolute right-0.5 bottom-0.5 flex h-4 w-4 items-center justify-center rounded bg-black/80 text-cyan-300">
                        <Film className="h-2.5 w-2.5" aria-hidden="true" />
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-cyan-300/30 bg-cyan-500/15 text-cyan-200">
                    <FileText className="h-5 w-5" aria-hidden="true" />
                  </div>
                )}
                <div className="min-w-0 max-w-[14rem]">
                  <div className="truncate text-xs font-medium text-white">
                    {attachedFile.name}
                  </div>
                  <div className="mt-0.5 text-[10px] tracking-[0.06em] text-slate-400">
                    {attachedFile.kind === 'document'
                      ? `${attachedFile.name.toLowerCase().endsWith('.pdf') ? 'PDF' : 'DOC'}${attachedFile.sizeBytes ? ` · ${formatFileSize(attachedFile.sizeBytes)}` : ''}`
                      : attachedFile.kind === 'video'
                        ? `Video · ${attachedFile.frameCount ?? 16}-frame grid${attachedFile.durationSec ? ` (${attachedFile.durationSec.toFixed(1)}s)` : ''}`
                        : `Image ready${attachedFile.sizeBytes ? ` · ${formatFileSize(attachedFile.sizeBytes)}` : ''}`}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAttachedFile(null)}
                  aria-label="Remove attached file"
                  className="ml-0.5 flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/10 text-slate-300 transition-colors hover:bg-white/20 hover:text-white"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
            </div>
          </div>

          {/* Bottom Routine & Briefing Quick-Chips + Input Pill */}
          <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex flex-col items-center gap-2 bg-transparent px-4 pb-3 sm:px-6">
            {masterPowerOn && (
              <div className="pointer-events-auto flex w-full max-w-2xl items-center justify-center gap-1.5 overflow-x-auto pb-0.5">
                <button
                  type="button"
                  onClick={() => handleQuickRoutine('gaming')}
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-[10.5px] font-medium tracking-[0.1em] uppercase transition-colors ${
                    routineMode === 'gaming'
                      ? 'border-amber-400/75 bg-rose-500/25 text-amber-200 shadow-[0_0_16px_rgba(244,63,94,0.35)]'
                      : 'border-white/12 bg-[#0B0F16]/80 text-slate-300 hover:border-rose-400/45 hover:text-amber-100'
                  }`}
                >
                  <Gamepad2 className="h-3 w-3" aria-hidden="true" />
                  <span>Gaming</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickRoutine('focus')}
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-[10.5px] font-medium tracking-[0.1em] uppercase transition-colors ${
                    routineMode === 'focus'
                      ? 'border-cyan-300/60 bg-slate-600/35 text-cyan-100 shadow-[0_0_12px_rgba(34,211,238,0.2)]'
                      : 'border-white/12 bg-[#0B0F16]/80 text-slate-300 hover:border-cyan-300/40 hover:text-cyan-100'
                  }`}
                >
                  <Sparkles className="h-3 w-3" aria-hidden="true" />
                  <span>Focus</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleQuickRoutine('sleep')}
                  className={`flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-[10.5px] font-medium tracking-[0.1em] uppercase transition-colors ${
                    routineMode === 'sleep'
                      ? 'border-indigo-300/60 bg-indigo-500/25 text-indigo-100'
                      : 'border-white/12 bg-[#0B0F16]/80 text-slate-300 hover:border-indigo-300/40 hover:text-indigo-100'
                  }`}
                >
                  <Moon className="h-3 w-3" aria-hidden="true" />
                  <span>Sleep</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleQuickBriefing()}
                  className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-cyan-300/25 bg-[#0B0F16]/80 px-3 py-1 text-[10.5px] font-medium tracking-[0.1em] uppercase text-cyan-100 transition-colors hover:border-cyan-300/60 hover:bg-cyan-500/15"
                >
                  <Radio className="h-3 w-3" aria-hidden="true" />
                  <span>Briefing</span>
                </button>
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void handleSend();
              }}
              className="pointer-events-auto relative flex w-full max-w-2xl items-center gap-2 rounded-full border border-white/15 bg-[#0E1218]/94 px-2.5 py-2 shadow-[0_12px_40px_rgba(0,0,0,0.85)]"
            >
              {/* Hidden file pickers for Camera, Gallery Image/Video, and PDF / Text Documents */}
              <input
                ref={cameraInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => void handleFilePick(e, 'image')}
                className="hidden"
              />
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/*,video/*"
                onChange={(e) => void handleFilePick(e, 'image')}
                className="hidden"
              />
              <input
                ref={docInputRef}
                type="file"
                accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                onChange={(e) => void handleFilePick(e, 'document')}
                className="hidden"
              />

              {/* Circular + Attachment Menu Button & Dark Glassmorphic Popup */}
              <div ref={attachMenuRef} className="relative shrink-0">
                {attachMenuOpen && (
                  <div
                    role="menu"
                    aria-label="Attachment options"
                    className="absolute bottom-[calc(100%+12px)] left-0 z-30 w-56 overflow-hidden rounded-2xl border border-cyan-200/20 bg-[#0B0F17]/95 p-1.5 shadow-[0_16px_44px_rgba(0,0,0,0.9)]"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        cameraInputRef.current?.click();
                      }}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-medium text-slate-100 transition-colors hover:bg-white/10 hover:text-cyan-100"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-cyan-300/25 bg-cyan-500/12 text-cyan-200">
                        <Camera className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span>
                        <span className="block">Take Photo</span>
                        <span className="block text-[10px] font-normal text-slate-400">
                          Snap notes or textbook
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        galleryInputRef.current?.click();
                      }}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-medium text-slate-100 transition-colors hover:bg-white/10 hover:text-cyan-100"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-slate-200">
                        <ImageIcon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span>
                        <span className="block">Upload Image / Video</span>
                        <span className="block text-[10px] font-normal text-slate-400">
                          Photos, clips &amp; diagrams
                        </span>
                      </span>
                    </button>

                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setAttachMenuOpen(false);
                        docInputRef.current?.click();
                      }}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left text-xs font-medium text-slate-100 transition-colors hover:bg-white/10 hover:text-cyan-100"
                    >
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-amber-300/25 bg-amber-500/12 text-amber-200">
                        <FileText className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span>
                        <span className="block">Upload PDF / Document</span>
                        <span className="block text-[10px] font-normal text-slate-400">
                          .pdf, .txt, .md notes
                        </span>
                      </span>
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  disabled={!masterPowerOn}
                  onClick={() => setAttachMenuOpen((v) => !v)}
                  aria-haspopup="menu"
                  aria-expanded={attachMenuOpen}
                  aria-label="Open attachment menu"
                  title="Attach photo, image, or PDF document"
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full border transition-all disabled:cursor-not-allowed disabled:opacity-30 ${
                    attachMenuOpen
                      ? 'cursor-pointer rotate-45 border-cyan-300/60 bg-cyan-400/20 text-cyan-100'
                      : 'cursor-pointer border-white/15 bg-white/[0.06] text-slate-200 hover:border-cyan-300/40 hover:bg-white/12 hover:text-white'
                  }`}
                >
                  <Plus className="h-4.5 w-4.5" />
                </button>
              </div>

              <input
                type="text"
                value={inputText}
                onChange={(e) => setInputText(e.target.value)}
                placeholder={
                  masterPowerOn
                    ? BRANDING.INPUT_PLACEHOLDER
                    : 'SYSTEM OFFLINE — Tap Power On to resume'
                }
                disabled={!masterPowerOn || sending}
                className="h-10 min-w-0 flex-1 bg-transparent px-1 text-sm text-white placeholder:text-slate-500 focus:outline-none disabled:cursor-not-allowed disabled:opacity-45"
              />

              <button
                type="button"
                disabled={!masterPowerOn}
                onClick={() => {
                  const nextLang: VoiceLanguage = settings.voiceLanguage === 'ta' ? 'en' : 'ta';
                  handleUpdateSettings({ voiceLanguage: nextLang });
                  showNotice(
                    nextLang === 'ta'
                      ? 'Tanglish (Rajan) voice active.'
                      : 'English (Villain) voice active.'
                  );
                }}
                aria-label={
                  settings.voiceLanguage === 'ta'
                    ? 'Switch voice to English (Villain)'
                    : 'Switch voice to Tanglish (Rajan)'
                }
                title={
                  settings.voiceLanguage === 'ta'
                    ? 'Voice: Tanglish (Rajan) — tap to switch to English (Villain)'
                    : 'Voice: English (Villain) — tap to switch to Tanglish (Rajan)'
                }
                className={`flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-full border text-[10px] font-bold tracking-[0.04em] transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
                  settings.voiceLanguage === 'ta'
                    ? 'border-cyan-300/70 bg-cyan-400/20 text-cyan-200 shadow-[0_0_10px_rgba(34,211,238,0.3)]'
                    : 'border-white/12 bg-white/[0.06] text-slate-300 hover:border-white/25 hover:text-white'
                }`}
              >
                {settings.voiceLanguage === 'ta' ? 'TA' : 'EN'}
              </button>

              <button
                type="button"
                disabled={!masterPowerOn}
                onClick={() => {
                  setVisionScannerMode('explain');
                  setVisionScannerOpen(true);
                }}
                aria-label="Open Vision Scan camera"
                title="Vision Scan — Identify or scan notes"
                className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-cyan-200 transition-colors hover:bg-cyan-400/15 hover:text-cyan-100 disabled:cursor-not-allowed disabled:opacity-30"
              >
                <ScanEye className="h-4.5 w-4.5" />
              </button>

              <button
                type="button"
                disabled={!masterPowerOn}
                onClick={() => void handleToggleMic()}
                aria-pressed={status === 'LISTENING'}
                aria-label={status === 'LISTENING' ? 'Stop listening' : 'Start voice input'}
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-30 ${
                  status === 'LISTENING'
                    ? 'cursor-pointer bg-cyan-400/25 text-cyan-200 ring-1 ring-cyan-300/60'
                    : 'cursor-pointer text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                {status === 'LISTENING' ? (
                  <MicOff className="h-4.5 w-4.5" />
                ) : (
                  <Mic className="h-4.5 w-4.5" />
                )}
              </button>

              <button
                type="submit"
                disabled={!masterPowerOn || sending || processingMedia || (!inputText.trim() && !attachedFile)}
                aria-label="Send message"
                className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-black transition-colors hover:bg-cyan-100 disabled:cursor-not-allowed disabled:bg-white/15 disabled:text-slate-500"
              >
                <ArrowUp className="h-4.5 w-4.5" />
              </button>
            </form>
          </div>
        </>
      )}
        </>
      )}

      {/* Full-screen SACHU EVO HOME Settings Screen */}
      {!isWallpaperMode && masterPowerOn && showSettings && (
        <EvoHomeSettings
          settings={settings}
          onUpdateSettings={handleUpdateSettings}
          onClearKeys={handleClearKeys}
          onBack={() => setShowSettings(false)}
          onNotice={showNotice}
          onRunDailyBriefing={() => void handleRunDailyBriefing()}
        />
      )}

      {/* Secret "77777" Private Earpiece Voice-Call Overlay */}
      {!isWallpaperMode && earpieceCallActive && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Sachu AI Secure Voice Link"
          className="fixed inset-0 z-50 flex flex-col items-center justify-between bg-gradient-to-b from-[#050508]/85 via-transparent to-[#050508]/90 px-6 py-14"
        >
          <div className="flex flex-col items-center text-center">
            <span className="h-2.5 w-2.5 rounded-full bg-cyan-300 shadow-[0_0_16px_rgba(103,232,249,0.95)]" />
            <h2 className="mt-4 text-sm font-semibold tracking-[0.26em] text-cyan-200">
              SACHU AI — SECURE VOICE LINK
            </h2>
            <p className="mt-2 font-mono text-2xl font-light tracking-[0.18em] text-white">
              {String(Math.floor(earpieceCallSeconds / 60)).padStart(2, '0')}:
              {String(earpieceCallSeconds % 60).padStart(2, '0')}
            </p>
            <p className="mt-2 text-xs tracking-[0.22em] text-slate-300 uppercase">
              {earpieceSpeakerOn ? 'SPEAKERPHONE' : 'EARPIECE PRIVATE'} · {status}
            </p>
          </div>

          <div className="flex max-w-sm flex-col items-center text-center">
            {interimTranscript ? (
              <p className="rounded-2xl border border-cyan-300/25 bg-black/50 px-5 py-3 text-sm text-cyan-100">
                {interimTranscript}
              </p>
            ) : (
              <p className="text-xs tracking-[0.14em] text-slate-400">
                Say &ldquo;End call&rdquo; or &ldquo;Goodbye&rdquo; to disconnect
              </p>
            )}
          </div>

          <div className="flex items-center gap-8">
            <button
              type="button"
              onClick={toggleEarpieceSpeaker}
              aria-pressed={earpieceSpeakerOn}
              aria-label={earpieceSpeakerOn ? 'Switch to earpiece' : 'Switch to speakerphone'}
              className={`flex h-16 w-16 cursor-pointer flex-col items-center justify-center rounded-full border transition-colors ${
                earpieceSpeakerOn
                  ? 'border-cyan-300 bg-cyan-400/25 text-cyan-100'
                  : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
              }`}
            >
              {earpieceSpeakerOn ? (
                <Volume2 className="h-6 w-6" />
              ) : (
                <VolumeX className="h-6 w-6" />
              )}
              <span className="mt-1 text-[9px] font-semibold tracking-[0.14em]">
                {earpieceSpeakerOn ? 'SPEAKER' : 'EAR'}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void endEarpieceCall()}
              aria-label="End call"
              className="flex h-18 w-18 cursor-pointer flex-col items-center justify-center rounded-full bg-rose-600 text-white shadow-[0_0_28px_rgba(225,29,72,0.65)] transition-colors hover:bg-rose-500"
            >
              <PhoneOff className="h-7 w-7" />
              <span className="mt-1 text-[9px] font-semibold tracking-[0.14em]">END</span>
            </button>
          </div>
        </div>
      )}

      {zoomPreview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={zoomPreview.title}
          onClick={() => setZoomPreview(null)}
          className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/92 p-4 backdrop-blur-md"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-cyan-300/35 bg-[#071019] shadow-[0_0_48px_rgba(34,211,238,0.18)]"
          >
            <div className="flex items-center justify-between gap-3 border-b border-white/10 px-4 py-3">
              <p className="truncate text-xs font-semibold tracking-[0.08em] text-cyan-100">
                {zoomPreview.title}
              </p>
              <div className="flex items-center gap-2">
                {zoomPreview.kind === 'image' && zoomPreview.fullUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      const url = zoomPreview.fullUrl!;
                      if (window.AndroidBridge?.openExternalUrl) {
                        window.AndroidBridge.openExternalUrl(url);
                      } else {
                        window.open(url, '_blank', 'noopener,noreferrer');
                      }
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-cyan-300/30 bg-cyan-400/10 px-2.5 py-1 text-[11px] font-medium text-cyan-100 transition-colors hover:bg-cyan-400/20"
                  >
                    <ExternalLink className="h-3 w-3" aria-hidden="true" />
                    Open Full
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setZoomPreview(null)}
                  aria-label="Close preview"
                  className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-white/15 bg-white/5 text-slate-200 transition-colors hover:bg-white/15"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex flex-1 items-center justify-center overflow-auto bg-[#050B12] p-4">
              {zoomPreview.kind === 'image' ? (
                <img
                  src={zoomPreview.src}
                  alt={zoomPreview.title}
                  className="max-h-[76vh] w-auto rounded-xl bg-white p-2 object-contain"
                />
              ) : (
                <div
                  className="w-full overflow-auto [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:min-w-[320px] [&_svg]:max-w-full"
                  dangerouslySetInnerHTML={{ __html: zoomPreview.src }}
                />
              )}
            </div>
          </div>
        </div>
      )}

      <VisionScannerModal
        open={visionScannerOpen}
        initialMode={visionScannerMode}
        onClose={() => setVisionScannerOpen(false)}
        onCapture={(dataUrl, mode) => void handleVisionCaptured(dataUrl, mode)}
      />
    </div>
  );
}
