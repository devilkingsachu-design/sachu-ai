package com.sachu.assistant

import android.Manifest
import android.app.AlarmManager
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioManager
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import android.util.Log
import androidx.core.content.ContextCompat
import java.util.Locale

/**
 * Persistent foreground wake-word & polite battery alert service.
 * - Listens passively for "Hey Sachu" (or "Sachu") and ignores all other speech.
 * - Speaks polite low-battery (<=20%, once per discharge cycle, reset >25%) and charger-connected alerts
 *   via native TextToSpeech while respecting Ringer Mode / Do Not Disturb.
 * - Respects Master Power kill-switch (`master_power_on` in SharedPreferences "sachu_prefs"):
 *   when OFF, immediately cancels AlarmManager restarts, destroys SpeechRecognizer & TTS,
 *   unregisters battery receivers, removes the foreground notification, and stops itself.
 */
class WakeWordService : Service(), TextToSpeech.OnInitListener {

    companion object {
        private const val TAG = "SachuWakeWord"
        private const val CHANNEL_ID = "sachu_wake_channel"
        private const val NOTIFICATION_ID = 4042
        private const val RESTART_REQUEST_CODE = 4043
        private const val PREFS_NAME = "sachu_prefs"
        const val KEY_MASTER_POWER_ON = "master_power_on"
        private const val KEY_WAKE_WORD_ENABLED = "wake_word_enabled"
        private const val KEY_LOW_BATTERY_ALERTED = "low_battery_alerted"

        const val ACTION_STOP = "com.sachu.assistant.action.STOP_WAKE_WORD"
        const val ACTION_PAUSE = "com.sachu.assistant.action.PAUSE_WAKE_WORD"
        const val ACTION_RESUME = "com.sachu.assistant.action.RESUME_WAKE_WORD"
        const val ACTION_PAUSE_CALL = "com.sachu.assistant.action.PAUSE_WAKE_WORD_CALL"
        const val ACTION_RESUME_CALL = "com.sachu.assistant.action.RESUME_WAKE_WORD_CALL"

        const val EXTRA_WAKE_TRIGGERED = "EXTRA_WAKE_TRIGGERED"
        const val EXTRA_IS_LOCKED = "EXTRA_IS_LOCKED"

        const val LOW_BATTERY_MESSAGE = "Battery is low at 20 percent, sir. We need to charge our phone."
        const val CHARGING_CONNECTED_MESSAGE = "Hmm, phone is charging."

        private val WAKE_REGEX = Regex("\\b(hey\\s+|hi\\s+|ok\\s+)?sachu\\b", RegexOption.IGNORE_CASE)

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var isPausedForActiveMic: Boolean = false

        fun isMasterPowerOn(context: Context): Boolean {
            return context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getBoolean(KEY_MASTER_POWER_ON, true)
        }

        fun startService(context: Context) {
            if (!isMasterPowerOn(context)) {
                Log.i(TAG, "Master Power is OFF — refusing to start WakeWordService.")
                cancelScheduledRestart(context)
                return
            }
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED
            ) {
                Log.w(TAG, "Cannot start WakeWordService: RECORD_AUDIO not granted.")
                return
            }
            val intent = Intent(context, WakeWordService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to start WakeWordService: ${e.message}")
            }
        }

        fun stopService(context: Context) {
            cancelScheduledRestart(context)
            val intent = Intent(context, WakeWordService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
                try {
                    context.stopService(Intent(context, WakeWordService::class.java))
                } catch (_: Exception) {
                    // ignore
                }
            }
        }

        fun pauseForActiveMic(context: Context) {
            isPausedForActiveMic = true
            if (isRunning) {
                try {
                    context.startService(
                        Intent(context, WakeWordService::class.java).apply {
                            action = ACTION_PAUSE
                        }
                    )
                } catch (_: Exception) {
                    // ignore
                }
            }
        }

        fun resumeAfterActiveMic(context: Context) {
            isPausedForActiveMic = false
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            if (isMasterPowerOn(context) &&
                prefs.getBoolean(KEY_WAKE_WORD_ENABLED, false) &&
                ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED
            ) {
                if (isRunning) {
                    try {
                        context.startService(
                            Intent(context, WakeWordService::class.java).apply {
                                action = ACTION_RESUME
                            }
                        )
                    } catch (_: Exception) {
                        startService(context)
                    }
                } else {
                    startService(context)
                }
            }
        }

        fun pauseForPhoneCall(context: Context) {
            if (!isRunning) return
            try {
                context.startService(
                    Intent(context, WakeWordService::class.java).apply {
                        action = ACTION_PAUSE_CALL
                    }
                )
            } catch (_: Exception) {
                // ignore
            }
        }

        fun resumeAfterPhoneCall(context: Context) {
            if (!isRunning) return
            val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            if (isMasterPowerOn(context) && prefs.getBoolean(KEY_WAKE_WORD_ENABLED, false)) {
                try {
                    context.startService(
                        Intent(context, WakeWordService::class.java).apply {
                            action = ACTION_RESUME_CALL
                        }
                    )
                } catch (_: Exception) {
                    // ignore
                }
            }
        }

        /**
         * Complete hardware & alarm kill-switch invoked when Master Power is turned OFF.
         */
        fun hardShutdown(context: Context) {
            isPausedForActiveMic = false
            cancelScheduledRestart(context)
            stopService(context)
            try {
                context.stopService(Intent(context, WakeWordService::class.java))
            } catch (_: Exception) {
                // ignore
            }
        }

        fun cancelScheduledRestart(context: Context) {
            try {
                val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
                val restartIntent = Intent(context.applicationContext, WakeWordService::class.java).apply {
                    setPackage(context.packageName)
                }
                val pi = PendingIntent.getService(
                    context.applicationContext,
                    RESTART_REQUEST_CODE,
                    restartIntent,
                    PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
                )
                alarmManager.cancel(pi)
                pi.cancel()
            } catch (_: Exception) {
                // ignore
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var speechRecognizer: SpeechRecognizer? = null
    private var cpuWakeLock: PowerManager.WakeLock? = null
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private var pendingAlertSpeech: String? = null
    private var batteryReceiverRegistered = false
    private var telephonyCallbackRef: Any? = null
    @Suppress("DEPRECATION")
    private var legacyCallListener: PhoneStateListener? = null

    @Volatile
    private var isPausedForPhoneCall = false

    @Volatile
    private var stopRequested = false

    @Volatile
    private var wakeCooldownUntilMs = 0L

    @Volatile
    private var chargerAlertCooldownUntilMs = 0L

    @Volatile
    private var triedOnlineFallback = false

    private val batteryStatusReceiver = BatteryStatusReceiver()
    private var batteryStatusReceiverRegistered = false

    private val batteryReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (stopRequested || !isMasterPowerOn(this@WakeWordService)) return
            when (intent?.action) {
                Intent.ACTION_BATTERY_CHANGED -> {
                    val level = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
                    val scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100)
                    if (level < 0 || scale <= 0) return
                    val pct = (level * 100) / scale
                    val status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
                    val isCharging = status == BatteryManager.BATTERY_STATUS_CHARGING ||
                        status == BatteryManager.BATTERY_STATUS_FULL

                    val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    val alreadyAlerted = prefs.getBoolean(KEY_LOW_BATTERY_ALERTED, false)

                    if (pct > 25 && alreadyAlerted) {
                        prefs.edit().putBoolean(KEY_LOW_BATTERY_ALERTED, false).apply()
                    } else if (pct <= 20 && !isCharging && !alreadyAlerted) {
                        prefs.edit().putBoolean(KEY_LOW_BATTERY_ALERTED, true).apply()
                        Log.i(TAG, "Battery low ($pct%) — triggering polite voice alert once per cycle.")
                        val honorific = AndroidBridge.getActiveHonorificLabel(this@WakeWordService)
                        val alertMsg = if (AndroidBridge.isTamilTanglishMode(this@WakeWordService)) {
                            "$honorific, உங்க mobile battery $pct percent-ஆ கம்மியா இருக்கு. Please charger plug பண்ணுங்க $honorific."
                        } else {
                            LOW_BATTERY_MESSAGE
                        }
                        speakPoliteAlert(alertMsg)
                    }
                }
            }
        }
    }

    private val restartRunnable = Runnable {
        if (!stopRequested &&
            !isPausedForActiveMic &&
            !isPhoneCallActive() &&
            isMasterPowerOn(this) &&
            isWakeWordEnabledInPrefs()
        ) {
            startListeningCycle(preferOffline = !triedOnlineFallback)
        }
    }

    override fun onCreate() {
        super.onCreate()
        if (!isMasterPowerOn(this)) {
            Log.i(TAG, "WakeWordService.onCreate aborted — Master Power is OFF.")
            performHardShutdown()
            return
        }
        isRunning = true
        stopRequested = false
        startAsForeground()
        acquireCpuWakeLock()
        initTtsIfNeeded()
        BatteryStatusReceiver.warmUpTts(this)
        registerBatteryReceiver()
        registerCallStateListener()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE).getBoolean("master_power_on", true)) {
            performHardShutdown()
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_STOP) {
            performHardShutdown()
            return START_NOT_STICKY
        }

        when (intent?.action) {
            ACTION_PAUSE -> {
                isPausedForActiveMic = true
                mainHandler.removeCallbacks(restartRunnable)
                destroyRecognizer()
                return START_STICKY
            }
            ACTION_RESUME -> {
                isPausedForActiveMic = false
                if (!isPhoneCallActive()) {
                    scheduleNextCycle(600L)
                }
                return START_STICKY
            }
            ACTION_PAUSE_CALL -> {
                handleCallStateChange(TelephonyManager.CALL_STATE_OFFHOOK)
                return START_STICKY
            }
            ACTION_RESUME_CALL -> {
                handleCallStateChange(TelephonyManager.CALL_STATE_IDLE)
                return START_STICKY
            }
        }

        if (!isWakeWordEnabledInPrefs()) {
            performHardShutdown()
            return START_NOT_STICKY
        }

        startAsForeground()
        initTtsIfNeeded()
        registerBatteryReceiver()
        isPausedForActiveMic = false
        scheduleNextCycle(300L)
        return START_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        super.onTaskRemoved(rootIntent)
        if (!isMasterPowerOn(this)) {
            cancelScheduledRestart(this)
            return
        }
        if (!stopRequested && isWakeWordEnabledInPrefs()) {
            scheduleAlarmRestart(1000L)
        }
    }

    override fun onDestroy() {
        isRunning = false
        mainHandler.removeCallbacksAndMessages(null)
        destroyRecognizer()
        unregisterBatteryReceiver()
        unregisterCallStateListener()
        shutdownTts()
        releaseCpuWakeLock()
        if (!stopRequested && isMasterPowerOn(this) && isWakeWordEnabledInPrefs()) {
            scheduleAlarmRestart(1000L)
        } else {
            cancelScheduledRestart(this)
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onInit(status: Int) {
        if (stopRequested || !isMasterPowerOn(this)) {
            shutdownTts()
            return
        }
        if (status == TextToSpeech.SUCCESS) {
            ttsReady = true
            tts?.let { engine ->
                val ukResult = engine.isLanguageAvailable(Locale.UK)
                val targetLocale = if (ukResult >= TextToSpeech.LANG_AVAILABLE) Locale.UK else Locale.US
                val langResult = engine.setLanguage(targetLocale)
                if (langResult == TextToSpeech.LANG_MISSING_DATA || langResult == TextToSpeech.LANG_NOT_SUPPORTED) {
                    engine.setLanguage(Locale.getDefault())
                }
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_SONIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                engine.setAudioAttributes(attrs)
                engine.setPitch(0.88f)
                engine.setSpeechRate(0.95f)
            }
            val queued = pendingAlertSpeech
            pendingAlertSpeech = null
            if (!queued.isNullOrBlank()) {
                speakPoliteAlertInternal(queued)
            }
        } else {
            ttsReady = false
            Log.e(TAG, "Background TTS init failed: status=$status")
        }
    }

    private fun performHardShutdown() {
        stopRequested = true
        isRunning = false
        isPausedForActiveMic = false
        cancelScheduledRestart(this)
        mainHandler.removeCallbacksAndMessages(null)
        destroyRecognizer()
        unregisterBatteryReceiver()
        unregisterCallStateListener()
        shutdownTts()
        releaseCpuWakeLock()
        stopForegroundCompat()
        stopSelf()
    }

    private fun isWakeWordEnabledInPrefs(): Boolean {
        return getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .getBoolean(KEY_WAKE_WORD_ENABLED, false)
    }

    private fun registerBatteryReceiver() {
        if (stopRequested || !isMasterPowerOn(this)) return
        if (!batteryReceiverRegistered) {
            val filter = IntentFilter(Intent.ACTION_BATTERY_CHANGED)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    registerReceiver(batteryReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
                } else {
                    registerReceiver(batteryReceiver, filter)
                }
                batteryReceiverRegistered = true
            } catch (e: Exception) {
                Log.w(TAG, "Failed to register low-battery receiver: ${e.message}")
            }
        }
        if (!batteryStatusReceiverRegistered) {
            try {
                val statusFilter = BatteryStatusReceiver.buildIntentFilter()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    registerReceiver(batteryStatusReceiver, statusFilter, Context.RECEIVER_NOT_EXPORTED)
                } else {
                    registerReceiver(batteryStatusReceiver, statusFilter)
                }
                batteryStatusReceiverRegistered = true
                Log.i(TAG, "Registered BatteryStatusReceiver for charger & full battery voice alerts.")
            } catch (e: Exception) {
                Log.w(TAG, "Failed to register BatteryStatusReceiver: ${e.message}")
            }
        }
    }

    private fun unregisterBatteryReceiver() {
        if (batteryReceiverRegistered) {
            try {
                unregisterReceiver(batteryReceiver)
            } catch (_: Exception) {
                // ignore
            }
            batteryReceiverRegistered = false
        }
        if (batteryStatusReceiverRegistered) {
            try {
                unregisterReceiver(batteryStatusReceiver)
            } catch (_: Exception) {
                // ignore
            }
            batteryStatusReceiverRegistered = false
        }
    }

    private fun isPhoneCallActive(): Boolean {
        if (isPausedForPhoneCall || AndroidBridge.isPhoneCallActive) return true
        return AndroidBridge.isTelephonyOrAudioCallActive(this)
    }

    private fun abandonWakeAudioFocus() {
        try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            @Suppress("DEPRECATION")
            am.abandonAudioFocus(null)
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun handleCallStateChange(state: Int) {
        when (state) {
            TelephonyManager.CALL_STATE_RINGING,
            TelephonyManager.CALL_STATE_OFFHOOK -> {
                AndroidBridge.isPhoneCallActive = true
                if (!isPausedForPhoneCall) {
                    isPausedForPhoneCall = true
                    mainHandler.removeCallbacks(restartRunnable)
                    destroyRecognizer()
                    try {
                        tts?.stop()
                    } catch (_: Exception) {
                        // ignore
                    }
                    abandonWakeAudioFocus()
                    Log.i(TAG, "Phone call active (state=$state) — pausing WakeWordService mic loop and abandoning audio focus.")
                }
            }
            TelephonyManager.CALL_STATE_IDLE -> {
                AndroidBridge.isPhoneCallActive = false
                if (isPausedForPhoneCall) {
                    isPausedForPhoneCall = false
                    abandonWakeAudioFocus()
                    Log.i(TAG, "Phone call ended — audio focus cleared, resuming WakeWordService mic loop.")
                    if (!stopRequested && !isPausedForActiveMic && isMasterPowerOn(this) && isWakeWordEnabledInPrefs()) {
                        scheduleNextCycle(1200L)
                    }
                }
            }
        }
    }

    private fun registerCallStateListener() {
        if (telephonyCallbackRef != null || legacyCallListener != null) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_PHONE_STATE)
            != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val tm = getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
                    override fun onCallStateChanged(state: Int) {
                        handleCallStateChange(state)
                    }
                }
                tm.registerTelephonyCallback(mainExecutor, cb)
                telephonyCallbackRef = cb
            } else {
                @Suppress("DEPRECATION")
                val listener = object : PhoneStateListener() {
                    @Deprecated("Deprecated in Java")
                    override fun onCallStateChanged(state: Int, phoneNumber: String?) {
                        handleCallStateChange(state)
                    }
                }
                @Suppress("DEPRECATION")
                tm.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
                legacyCallListener = listener
            }
        } catch (e: Exception) {
            Log.w(TAG, "Call state listener registration failed: ${e.message}")
        }
    }

    private fun unregisterCallStateListener() {
        val tm = getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && telephonyCallbackRef is TelephonyCallback) {
                tm.unregisterTelephonyCallback(telephonyCallbackRef as TelephonyCallback)
            } else if (legacyCallListener != null) {
                @Suppress("DEPRECATION")
                tm.listen(legacyCallListener, PhoneStateListener.LISTEN_NONE)
            }
        } catch (_: Exception) {
            // ignore cleanup race
        }
        telephonyCallbackRef = null
        legacyCallListener = null
    }

    private fun initTtsIfNeeded() {
        if (tts != null || stopRequested || !isMasterPowerOn(this)) return
        try {
            tts = TextToSpeech(applicationContext, this)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to initialize background TTS: ${e.message}")
        }
    }

    private fun shutdownTts() {
        pendingAlertSpeech = null
        ttsReady = false
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
            // ignore
        }
        tts = null
    }

    private fun canSpeakPoliteAlert(): Boolean {
        if (stopRequested || !isMasterPowerOn(this) || isPhoneCallActive()) return false
        try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (audioManager != null && audioManager.ringerMode != AudioManager.RINGER_MODE_NORMAL) {
                Log.d(TAG, "Skipping voice alert — ringerMode=${audioManager.ringerMode}")
                return false
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                val filter = nm?.currentInterruptionFilter ?: NotificationManager.INTERRUPTION_FILTER_ALL
                if (filter != NotificationManager.INTERRUPTION_FILTER_ALL) {
                    Log.d(TAG, "Skipping voice alert — Do Not Disturb active (filter=$filter)")
                    return false
                }
            }
        } catch (_: Exception) {
            // Allow speaking if system query fails unexpectedly
        }
        return true
    }

    private fun speakPoliteAlert(text: String) {
        if (!canSpeakPoliteAlert()) return
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val elevenKey = prefs.getString(AndroidBridge.KEY_ELEVENLABS_API_KEY, "").orEmpty().trim()
        if (elevenKey.isNotEmpty() && AndroidBridge.checkNetworkAvailable(this)) {
            AndroidBridge.speakOrSynthesizeWithSachuVoice(
                context = this,
                text = text,
                isCallRejection = false,
                audioUsage = AudioAttributes.USAGE_ASSISTANCE_SONIFICATION
            )
            return
        }
        mainHandler.post {
            if (!canSpeakPoliteAlert()) return@post
            if (!ttsReady || tts == null) {
                pendingAlertSpeech = text
                initTtsIfNeeded()
                return@post
            }
            speakPoliteAlertInternal(text)
        }
    }

    private fun speakPoliteAlertInternal(text: String) {
        val engine = tts ?: return
        if (!canSpeakPoliteAlert()) return
        try {
            if (AndroidBridge.isTamilTanglishMode(this)) {
                val tamilVoice = engine.voices.orEmpty().firstOrNull {
                    it.locale?.language.equals("ta", ignoreCase = true) && !it.isNetworkConnectionRequired
                }
                if (tamilVoice != null) {
                    engine.voice = tamilVoice
                } else {
                    engine.language = Locale("ta", "IN")
                }
                engine.setPitch(0.85f)
                engine.setSpeechRate(0.95f)
            }
            val id = "sachu_alert_${System.currentTimeMillis()}"
            engine.speak(text, TextToSpeech.QUEUE_ADD, null, id)
        } catch (e: Exception) {
            Log.e(TAG, "Background alert TTS failed: ${e.message}")
        }
    }

    private fun startAsForeground() {
        val notification = buildNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (e: Exception) {
            Log.e(TAG, "Typed startForeground failed, falling back: ${e.message}")
            try {
                startForeground(NOTIFICATION_ID, notification)
            } catch (fe: Exception) {
                Log.e(TAG, "Fallback startForeground failed: ${fe.message}")
            }
        }
    }

    private fun stopForegroundCompat() {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Sachu AI Wake Word",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Listens passively for Hey Sachu and monitors battery alerts"
                setShowBadge(false)
            }
            val manager = getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }

        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            },
            PendingIntent.FLAG_IMMUTABLE
        )

        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        return builder
            .setContentTitle("Sachu AI")
            .setContentText("Listening passively for \"Hey Sachu\"")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    private fun acquireCpuWakeLock() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            if (cpuWakeLock == null) {
                cpuWakeLock = pm.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "SachuAI::WakeWordCpuLock"
                ).apply {
                    setReferenceCounted(false)
                }
            }
            if (cpuWakeLock?.isHeld != true) {
                cpuWakeLock?.acquire(10 * 60 * 1000L)
            }
        } catch (e: Exception) {
            Log.w(TAG, "CPU WakeLock failed: ${e.message}")
        }
    }

    private fun releaseCpuWakeLock() {
        try {
            if (cpuWakeLock?.isHeld == true) {
                cpuWakeLock?.release()
            }
        } catch (_: Exception) {
            // ignore
        }
        cpuWakeLock = null
    }

    private fun wakeScreenBriefly() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager ?: return
            @Suppress("DEPRECATION")
            val flags = PowerManager.SCREEN_BRIGHT_WAKE_LOCK or
                PowerManager.ACQUIRE_CAUSES_WAKEUP or
                PowerManager.ON_AFTER_RELEASE
            val screenLock = pm.newWakeLock(flags, "SachuAI::WakeScreenLock")
            screenLock.acquire(4000L)
        } catch (e: Exception) {
            Log.w(TAG, "Screen WakeLock failed: ${e.message}")
        }
    }

    private fun scheduleAlarmRestart(delayMs: Long) {
        if (!isMasterPowerOn(this)) return
        try {
            val alarmManager = getSystemService(Context.ALARM_SERVICE) as? AlarmManager ?: return
            val restartIntent = Intent(applicationContext, WakeWordService::class.java).apply {
                setPackage(packageName)
            }
            val pi = PendingIntent.getService(
                applicationContext,
                RESTART_REQUEST_CODE,
                restartIntent,
                PendingIntent.FLAG_ONE_SHOT or PendingIntent.FLAG_IMMUTABLE
            )
            val triggerAt = SystemClock.elapsedRealtime() + delayMs
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                try {
                    alarmManager.setExactAndAllowWhileIdle(
                        AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        triggerAt,
                        pi
                    )
                } catch (_: SecurityException) {
                    alarmManager.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
                }
            } else {
                alarmManager.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pi)
            }
            Log.d(TAG, "Scheduled WakeWordService restart in ${delayMs}ms")
        } catch (e: Exception) {
            Log.e(TAG, "scheduleAlarmRestart failed: ${e.message}")
        }
    }

    private fun scheduleNextCycle(delayMs: Long) {
        mainHandler.removeCallbacks(restartRunnable)
        if (!stopRequested &&
            !isPausedForActiveMic &&
            isMasterPowerOn(this) &&
            isWakeWordEnabledInPrefs()
        ) {
            mainHandler.postDelayed(restartRunnable, delayMs)
        }
    }

    private fun destroyRecognizer() {
        try {
            speechRecognizer?.cancel()
            speechRecognizer?.destroy()
        } catch (_: Exception) {
            // ignore
        }
        speechRecognizer = null
    }

    private fun startListeningCycle(preferOffline: Boolean) {
        if (stopRequested || isPausedForActiveMic || isPhoneCallActive() || !isMasterPowerOn(this)) return
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            scheduleNextCycle(5000L)
            return
        }

        acquireCpuWakeLock()
        destroyRecognizer()

        try {
            val recognizer = SpeechRecognizer.createSpeechRecognizer(this)
            speechRecognizer = recognizer

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}

                override fun onPartialResults(partialResults: Bundle?) {
                    handleTranscriptBundle(partialResults)
                }

                override fun onResults(results: Bundle?) {
                    val triggered = handleTranscriptBundle(results)
                    destroyRecognizer()
                    if (!triggered) {
                        scheduleNextCycle(350L)
                    }
                }

                override fun onError(error: Int) {
                    destroyRecognizer()
                    if (stopRequested || !isMasterPowerOn(this@WakeWordService)) return
                    if (error == SpeechRecognizer.ERROR_NO_MATCH ||
                        error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT
                    ) {
                        scheduleNextCycle(450L)
                        return
                    }
                    if (preferOffline &&
                        !triedOnlineFallback &&
                        AndroidBridge.checkNetworkAvailable(this@WakeWordService) &&
                        (error == SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE ||
                            error == SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED ||
                            error == SpeechRecognizer.ERROR_NETWORK ||
                            error == SpeechRecognizer.ERROR_CLIENT)
                    ) {
                        triedOnlineFallback = true
                        scheduleNextCycle(400L)
                        return
                    }
                    scheduleNextCycle(1600L)
                }
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3)
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE,
                    if (AndroidBridge.isTamilTanglishMode(this@WakeWordService)) "ta-IN" else "en-IN"
                )
                putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, packageName)
                if (preferOffline) {
                    putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                }
            }
            recognizer.startListening(intent)
        } catch (e: Exception) {
            Log.e(TAG, "WakeWord listen cycle error: ${e.message}")
            destroyRecognizer()
            scheduleNextCycle(2000L)
        }
    }

    private fun handleTranscriptBundle(bundle: Bundle?): Boolean {
        if (stopRequested || !isMasterPowerOn(this)) return false
        if (System.currentTimeMillis() < wakeCooldownUntilMs) return false
        val matches = bundle?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION) ?: return false
        for (phrase in matches) {
            if (WAKE_REGEX.containsMatchIn(phrase)) {
                onWakeWordDetected()
                return true
            }
        }
        return false
    }

    private fun onWakeWordDetected() {
        if (stopRequested || !isMasterPowerOn(this)) return
        wakeCooldownUntilMs = System.currentTimeMillis() + 3500L
        destroyRecognizer()

        val keyguard = getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        val isLocked = keyguard?.isKeyguardLocked == true
        Log.i(TAG, "Wake word detected! isLocked=$isLocked")

        // Always wake the screen via WakeLock and bring Sachu AI to the foreground
        wakeScreenBriefly()
        if (!isLocked) {
            isPausedForActiveMic = true
        }

        val launchIntent = Intent(this, MainActivity::class.java).apply {
            addFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP
            )
            putExtra(EXTRA_WAKE_TRIGGERED, true)
            putExtra(EXTRA_IS_LOCKED, isLocked)
        }
        try {
            startActivity(launchIntent)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to launch MainActivity from wake word: ${e.message}")
        }

        if (isLocked) {
            scheduleNextCycle(4500L)
        }
    }
}
