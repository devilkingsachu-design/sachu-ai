package com.sachu.assistant

import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.Manifest
import android.provider.CallLog
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Universal Notification Listener for ALL communication, social, and email apps
 * (WhatsApp, Instagram, Gmail, Snapchat, Telegram, Messages/SMS, etc.):
 * - Caches any RemoteInput reply action keyed by "${appLabel.lowercase()}:${senderName.lowercase()}"
 *   plus a rolling `lastIncomingNotification` pointer.
 * - Falls back to opening the notification's `contentIntent` and invoking SachuAccessibilityService
 *   to paste & send when a notification lacks RemoteInput.
 * - Whispers incoming messages when wired/Bluetooth earphones are connected and automatically
 *   triggers `startVoiceListening()` in UtteranceProgressListener.onDone.
 */
class SachuNotificationListenerService : NotificationListenerService(), TextToSpeech.OnInitListener {

    data class CapturedNotification(
        val key: String,
        val packageName: String,
        val appLabel: String,
        val title: String,
        val text: String,
        val timestamp: Long,
        val category: String,
        val canReply: Boolean,
        val hasRemoteInput: Boolean
    )

    data class CachedReplyEntry(
        val key: String,
        val senderName: String,
        val appLabel: String,
        val packageName: String,
        val messageText: String,
        val category: String,
        val timestamp: Long,
        val replyAction: Notification.Action?,
        val remoteInput: RemoteInput?,
        val contentIntent: PendingIntent?
    )

    data class ReplyDispatchResult(
        val ok: Boolean,
        val senderName: String,
        val appLabel: String,
        val messageText: String,
        val mode: String,
        val detail: String
    )

    companion object {
        @Volatile
        var instance: SachuNotificationListenerService? = null
            private set

        @Volatile
        var lastIncomingNotification: CachedReplyEntry? = null
            private set

        private const val MAX_ITEMS = 60
        private const val PREFS_NAME = "sachu_prefs"
        const val KEY_WHISPER_NOTIFICATIONS = "whisper_notifications_enabled"
        private const val UTTERANCE_WHISPER_REPLY_PREFIX = "sachu_whisper_reply_"
        private const val UTTERANCE_WHISPER_ALERT_PREFIX = "sachu_whisper_alert_"

        private val recentItems = CopyOnWriteArrayList<CapturedNotification>()
        private val replyEntriesByKey = ConcurrentHashMap<String, CachedReplyEntry>()
        private val replyEntriesByAppSender = ConcurrentHashMap<String, CachedReplyEntry>()
        private val whisperCooldowns = ConcurrentHashMap<String, Long>()

        private val IGNORED_PACKAGES = setOf(
            "android",
            "com.android.systemui",
            "com.google.android.gms",
            "com.google.android.gsf",
            "com.android.vending",
            "com.android.providers.downloads"
        )

        private val IGNORED_CATEGORIES = setOf(
            Notification.CATEGORY_TRANSPORT,
            Notification.CATEGORY_SERVICE,
            Notification.CATEGORY_PROGRESS,
            Notification.CATEGORY_SYSTEM,
            Notification.CATEGORY_RECOMMENDATION,
            Notification.CATEGORY_STATUS,
            Notification.CATEGORY_ALARM,
            Notification.CATEGORY_STOPWATCH
        )

        private val NOISE_TEXT_REGEX = Regex(
            "\\b(sending file|sending message|uploading|downloading|syncing|backing up|checking for new messages|waiting for network|preparing|extracting|copying)\\b",
            RegexOption.IGNORE_CASE
        )

        private val PROMO_SPAM_REGEX = Regex(
            "\\b(unsubscribe|%\\s*off|flat\\s*\\d+%|cashback|promo\\s*code|coupon|limited\\s*time\\s*offer|flash\\s*sale|shop\\s*now|buy\\s*now|win\\s*a\\s*prize|claim\\s*your|special\\s*offer|deal\\s*of\\s*the\\s*day)\\b",
            RegexOption.IGNORE_CASE
        )

        private val MISSED_CALL_REGEX = Regex(
            "\\b(missed\\s+(?:voice\\s+|video\\s+|audio\\s+)?call|missed\\s+call\\s+from|you\\s+missed\\s+a\\s+call)\\b",
            RegexOption.IGNORE_CASE
        )

        private val MALE_VOICE_HINTS = listOf(
            "en-in-x-end", "en-in-x-ene", "en-gb-x-gbb", "en-gb-x-gbd",
            "en-us-x-iom", "en-us-x-iol", "male", "man"
        )
        private val FEMALE_VOICE_HINTS = listOf(
            "en-in-x-ena", "en-in-x-enc", "en-gb-x-gba", "en-gb-x-gbc",
            "en-us-x-iog", "en-us-x-sfg", "female", "woman"
        )

        private val GENERIC_TARGET_TOKENS = setOf(
            "", "him", "her", "them", "last", "latest", "recent", "reply", "it", "this", "message", "sender"
        )

        private val TRAILING_COUNT_REGEX = Regex(
            "\\s*\\(\\d+\\s+(?:new\\s+)?messages?\\)$",
            RegexOption.IGNORE_CASE
        )

        fun cleanSenderTitle(raw: String): String {
            var cleaned = raw.trim()
            cleaned = cleaned.replace(Regex("\\s*:\\s*$"), "").trim()
            cleaned = cleaned.replace(TRAILING_COUNT_REGEX, "").trim()
            cleaned = cleaned.replace(Regex("\\s*:\\s*$"), "").trim()
            return cleaned
        }

        fun getUnreadPriorityCount(): Int {
            return recentItems.count { item ->
                item.hasRemoteInput ||
                    item.category == Notification.CATEGORY_MESSAGE ||
                    item.category == Notification.CATEGORY_EMAIL ||
                    item.category == Notification.CATEGORY_CALL ||
                    item.category == Notification.CATEGORY_SOCIAL ||
                    item.category == "msg" ||
                    item.category == "email" ||
                    item.category == "call"
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var whisperTts: TextToSpeech? = null
    private var whisperTtsReady = false
    private var cachedMaleVoice: Voice? = null
    private var cachedFemaleVoice: Voice? = null
    private var pendingWhisperText: String? = null
    private var pendingWhisperTriggersMic = false

    private fun isMasterPowerOn(): Boolean {
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getBoolean("master_power_on", true)
    }

    private fun isWhisperEnabled(): Boolean {
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getBoolean(KEY_WHISPER_NOTIFICATIONS, false)
    }

    private fun getHonorificLabel(): String {
        val raw = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getString(AndroidBridge.KEY_USER_HONORIFIC, "Sir").orEmpty()
        return if (raw.equals("Ma'am", true) || raw.equals("maam", true)) "Ma'am" else "Sir"
    }

    private fun areEarphonesConnected(): Boolean {
        return try {
            val am = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return false
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                val outputs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
                outputs.any { device ->
                    when (device.type) {
                        AudioDeviceInfo.TYPE_WIRED_HEADSET,
                        AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
                        AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
                        AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
                        AudioDeviceInfo.TYPE_USB_HEADSET,
                        AudioDeviceInfo.TYPE_BLE_HEADSET -> true
                        else -> false
                    }
                }
            } else {
                @Suppress("DEPRECATION")
                am.isWiredHeadsetOn || am.isBluetoothA2dpOn || am.isBluetoothScoOn
            }
        } catch (_: Exception) {
            false
        }
    }

    private fun initWhisperTtsIfNeeded() {
        if (whisperTts != null) return
        try {
            whisperTts = TextToSpeech(applicationContext, this)
        } catch (_: Exception) {
            // ignore TTS init error
        }
    }

    override fun onInit(status: Int) {
        if (status == TextToSpeech.SUCCESS) {
            whisperTtsReady = true
            whisperTts?.let { engine ->
                val targetLocale =
                    if (engine.isLanguageAvailable(Locale.UK) >= TextToSpeech.LANG_AVAILABLE) Locale.UK else Locale.US
                engine.setLanguage(targetLocale)
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                engine.setAudioAttributes(attrs)
                engine.setSpeechRate(0.96f)

                try {
                    val engVoices = engine.voices?.filter {
                        it.locale.language == "en" && !it.isNetworkConnectionRequired
                    }.orEmpty()
                    cachedMaleVoice = engVoices.firstOrNull { v ->
                        val name = v.name.lowercase(Locale.ROOT)
                        MALE_VOICE_HINTS.any { hint -> name.contains(hint) }
                    }
                    cachedFemaleVoice = engVoices.firstOrNull { v ->
                        val name = v.name.lowercase(Locale.ROOT)
                        FEMALE_VOICE_HINTS.any { hint -> name.contains(hint) }
                    }
                } catch (_: Exception) {
                    // ignore voice enumeration errors
                }

                engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                    override fun onStart(utteranceId: String?) {}
                    override fun onDone(utteranceId: String?) {
                        if (utteranceId != null && utteranceId.startsWith(UTTERANCE_WHISPER_REPLY_PREFIX)) {
                            mainHandler.post {
                                startVoiceListening()
                            }
                        }
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {}
                })
            }

            val queued = pendingWhisperText
            val shouldMic = pendingWhisperTriggersMic
            pendingWhisperText = null
            pendingWhisperTriggersMic = false
            if (!queued.isNullOrBlank()) {
                speakWhisperInternal(queued, shouldMic)
            }
        } else {
            whisperTtsReady = false
        }
    }

    private fun startVoiceListening() {
        if (!isMasterPowerOn()) return
        AndroidBridge.startVoiceListeningFromService(this)
    }

    private fun maybeWhisperNotification(entry: CachedReplyEntry) {
        if (!isMasterPowerOn() || !isWhisperEnabled()) return
        if (!areEarphonesConnected()) return

        val dedupKey = "${entry.packageName}:${entry.senderName}:${entry.messageText.take(40)}"
        val now = System.currentTimeMillis()
        val last = whisperCooldowns[dedupKey] ?: 0L
        if (now - last < 5000L) return
        whisperCooldowns[dedupKey] = now

        val honorific = getHonorificLabel()
        val isCall = entry.category == Notification.CATEGORY_CALL || entry.category == "call"
        val snippet = entry.messageText.take(140)
        val spoken = if (isCall) {
            "$honorific, incoming call from ${entry.senderName}."
        } else {
            "$honorific, new ${entry.appLabel} message from ${entry.senderName}: $snippet. What should I reply?"
        }

        mainHandler.post {
            if (!isWhisperEnabled() || !areEarphonesConnected()) return@post
            if (!whisperTtsReady || whisperTts == null) {
                pendingWhisperText = spoken
                pendingWhisperTriggersMic = !isCall
                initWhisperTtsIfNeeded()
                return@post
            }
            speakWhisperInternal(spoken, triggerMicAfter = !isCall)
        }
    }

    private fun speakWhisperInternal(text: String, triggerMicAfter: Boolean) {
        val engine = whisperTts ?: return
        try {
            val isFemale = getHonorificLabel() == "Ma'am"
            val chosen = if (isFemale) cachedFemaleVoice else cachedMaleVoice
            if (chosen != null) {
                engine.voice = chosen
                engine.setPitch(if (isFemale) 1.08f else 0.72f)
            } else {
                engine.setPitch(if (isFemale) 1.08f else 0.72f)
            }

            val prefix = if (triggerMicAfter) UTTERANCE_WHISPER_REPLY_PREFIX else UTTERANCE_WHISPER_ALERT_PREFIX
            val params = Bundle().apply {
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 0.72f)
            }
            engine.speak(text, TextToSpeech.QUEUE_ADD, params, "$prefix${System.currentTimeMillis()}")
        } catch (_: Exception) {
            // ignore speak error
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        pendingWhisperText = null
        pendingWhisperTriggersMic = false
        whisperTtsReady = false
        try {
            whisperTts?.stop()
            whisperTts?.shutdown()
        } catch (_: Exception) {
            // ignore
        }
        whisperTts = null
        super.onDestroy()
    }

    override fun onListenerConnected() {
        super.onListenerConnected()
        instance = this
        if (!isMasterPowerOn()) return
        try {
            activeNotifications?.forEach { captureNotification(it, seedOnly = true) }
        } catch (_: Exception) {
            // Ignore transient binder errors
        }
    }

    override fun onListenerDisconnected() {
        if (instance === this) {
            instance = null
        }
        super.onListenerDisconnected()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification?) {
        if (!isMasterPowerOn()) return
        sbn ?: return
        val notif = sbn.notification ?: return
        if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
        val entry = captureNotification(sbn, seedOnly = false)
        if (entry != null) {
            maybeWhisperNotification(entry)
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        sbn ?: return
        replyEntriesByKey.remove(sbn.key)
    }

    private fun isCommunicationOrSocialApp(pkg: String, hasRemoteInput: Boolean, category: String): Boolean {
        if (hasRemoteInput) return true
        if (category == Notification.CATEGORY_MESSAGE ||
            category == Notification.CATEGORY_EMAIL ||
            category == Notification.CATEGORY_SOCIAL ||
            category == Notification.CATEGORY_CALL
        ) {
            return true
        }
        // Check well-known package hints or non-system user apps
        val lp = pkg.lowercase(Locale.ROOT)
        if (lp.contains("whatsapp") || lp.contains("instagram") || lp.contains("snapchat") ||
            lp.contains("telegram") || lp.contains("messenger") || lp.contains("discord") ||
            lp.contains("slack") || lp.contains("teams") || lp.contains("signal") ||
            lp.contains("mail") || lp.contains("gm") || lp.contains("outlook") ||
            lp.contains("mms") || lp.contains("sms") || lp.contains("messaging") ||
            lp.contains("twitter") || lp.contains("linkedin") || lp.contains("reddit")
        ) {
            return true
        }
        return try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            (info.flags and ApplicationInfo.FLAG_SYSTEM) == 0
        } catch (_: Exception) {
            false
        }
    }

    private fun captureNotification(sbn: StatusBarNotification, seedOnly: Boolean): CachedReplyEntry? {
        val pkg = sbn.packageName ?: return null
        if (pkg == packageName || IGNORED_PACKAGES.contains(pkg)) return null

        val notification = sbn.notification ?: return null

        // Skip group summary/container, ongoing, foreground service, and progress notifications
        if ((notification.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return null
        if (sbn.isOngoing) return null
        if ((notification.flags and Notification.FLAG_ONGOING_EVENT) != 0) return null
        if ((notification.flags and Notification.FLAG_FOREGROUND_SERVICE) != 0) return null

        val category = notification.category.orEmpty()
        if (IGNORED_CATEGORIES.contains(category)) return null

        val extras = notification.extras ?: return null
        if (extras.getInt(Notification.EXTRA_PROGRESS_MAX, 0) > 0) return null

        val rawConvTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim().orEmpty()
        val rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val senderName = cleanSenderTitle(rawTitle.ifBlank { rawConvTitle })
            .ifBlank { cleanSenderTitle(rawConvTitle) }
        val messageText = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
            ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()

        if (senderName.isEmpty() && messageText.isEmpty()) return null
        if (NOISE_TEXT_REGEX.containsMatchIn(messageText)) return null

        val extracted = extractReplyAction(notification)
        val hasRemoteInput = extracted != null

        if (!isCommunicationOrSocialApp(pkg, hasRemoteInput, category)) return null

        val appLabel = try {
            val info = packageManager.getApplicationInfo(pkg, 0)
            packageManager.getApplicationLabel(info).toString().trim().ifBlank { pkg }
        } catch (_: PackageManager.NameNotFoundException) {
            pkg
        }

        val resolvedSender = senderName.ifBlank { appLabel }
        val entry = CachedReplyEntry(
            key = sbn.key,
            senderName = resolvedSender,
            appLabel = appLabel,
            packageName = pkg,
            messageText = messageText,
            category = category.ifBlank { if (hasRemoteInput) "msg" else "other" },
            timestamp = sbn.postTime,
            replyAction = extracted?.first,
            remoteInput = extracted?.second,
            contentIntent = notification.contentIntent
        )

        val mapKey = "${appLabel.lowercase(Locale.ROOT)}:${resolvedSender.lowercase(Locale.ROOT)}"
        replyEntriesByKey[sbn.key] = entry
        replyEntriesByAppSender[mapKey] = entry

        if (!seedOnly || lastIncomingNotification == null) {
            lastIncomingNotification = entry
        }

        val item = CapturedNotification(
            key = sbn.key,
            packageName = pkg,
            appLabel = appLabel,
            title = resolvedSender,
            text = messageText,
            timestamp = sbn.postTime,
            category = entry.category,
            canReply = hasRemoteInput || entry.contentIntent != null,
            hasRemoteInput = hasRemoteInput
        )

        recentItems.removeAll { it.key == sbn.key }
        recentItems.add(0, item)
        while (recentItems.size > MAX_ITEMS) {
            val removed = recentItems.removeAt(recentItems.lastIndex)
            replyEntriesByKey.remove(removed.key)
        }
        return entry
    }

    private fun extractReplyAction(notification: Notification): Pair<Notification.Action, RemoteInput>? {
        val actions = notification.actions ?: return null
        for (action in actions) {
            val inputs = action.remoteInputs
            if (inputs != null && inputs.isNotEmpty() && action.actionIntent != null) {
                val input = inputs.firstOrNull { it.allowFreeFormInput } ?: inputs[0]
                return action to input
            }
        }
        return null
    }

    private fun resolveTargetEntry(targetSenderOrApp: String?): CachedReplyEntry? {
        val cleaned = targetSenderOrApp?.trim()?.lowercase(Locale.ROOT).orEmpty()
        if (GENERIC_TARGET_TOKENS.contains(cleaned)) {
            return lastIncomingNotification
        }

        // 1. Exact composite match ("app:sender")
        replyEntriesByAppSender[cleaned]?.let { return it }

        // 2. Match newest entry by sender name or app label
        val candidates = (replyEntriesByKey.values + replyEntriesByAppSender.values)
            .distinctBy { it.key }
            .sortedByDescending { it.timestamp }

        candidates.firstOrNull {
            it.senderName.equals(cleaned, ignoreCase = true) ||
                it.appLabel.equals(cleaned, ignoreCase = true)
        }?.let { return it }

        candidates.firstOrNull {
            it.senderName.lowercase(Locale.ROOT).contains(cleaned) ||
                it.appLabel.lowercase(Locale.ROOT).contains(cleaned) ||
                cleaned.contains(it.appLabel.lowercase(Locale.ROOT)) ||
                cleaned.contains(it.senderName.lowercase(Locale.ROOT))
        }?.let { return it }

        return lastIncomingNotification
    }

    fun getLastIncomingNotificationJson(): String {
        val entry = lastIncomingNotification ?: return "{}"
        return JSONObject().apply {
            put("key", entry.key)
            put("senderName", entry.senderName)
            put("appLabel", entry.appLabel)
            put("packageName", entry.packageName)
            put("messageText", entry.messageText)
            put("category", entry.category)
            put("timestamp", entry.timestamp)
            put("hasRemoteInput", entry.remoteInput != null)
            put("canReply", entry.remoteInput != null || entry.contentIntent != null)
        }.toString()
    }

    fun replyToUniversalNotification(targetSenderOrApp: String?, replyText: String): ReplyDispatchResult {
        if (!isMasterPowerOn()) {
            return ReplyDispatchResult(false, "", "", "", "none", AndroidBridge.POWER_OFF_ERROR_MESSAGE)
        }
        val cleanReply = replyText.trim()
        if (cleanReply.isEmpty()) {
            return ReplyDispatchResult(false, "", "", "", "none", "Reply text is empty.")
        }
        val entry = resolveTargetEntry(targetSenderOrApp)
            ?: return ReplyDispatchResult(false, "", "", "", "none", "No incoming notification cached to reply to.")

        // Step A (Inline RemoteInput): ONLY succeed if replyAction != null, remoteInput != null, and send() does not throw
        val action = entry.replyAction
        val input = entry.remoteInput
        var remoteFailureReason = "RemoteInput reply action is unavailable."
        if (action != null && action.actionIntent != null && input != null) {
            val remoteResult = try {
                val fillInIntent = Intent()
                val bundle = Bundle()
                bundle.putCharSequence(input.resultKey, cleanReply)
                RemoteInput.addResultsToIntent(arrayOf(input), fillInIntent, bundle)
                action.actionIntent.send(this, 0, fillInIntent)
                ReplyDispatchResult(
                    ok = true,
                    senderName = entry.senderName,
                    appLabel = entry.appLabel,
                    messageText = entry.messageText,
                    mode = "remote_input",
                    detail = "Sent direct reply to ${entry.senderName} on ${entry.appLabel}."
                )
            } catch (e: PendingIntent.CanceledException) {
                remoteFailureReason = "RemoteInput PendingIntent was cancelled: ${e.message ?: "expired"}"
                null
            } catch (e: Exception) {
                remoteFailureReason = "RemoteInput dispatch failed: ${e.message ?: "unknown error"}"
                null
            }
            if (remoteResult != null) {
                return remoteResult
            }
        }

        // For WhatsApp / WhatsApp Business, hand off cleanly to AndroidBridge Step B (ContactsContract + wa.me / Search+Send)
        val isWhatsApp = entry.packageName == "com.whatsapp" ||
            entry.packageName == "com.whatsapp.w4b" ||
            entry.appLabel.contains("whatsapp", ignoreCase = true)
        if (isWhatsApp) {
            return ReplyDispatchResult(
                ok = false,
                senderName = entry.senderName,
                appLabel = entry.appLabel,
                messageText = entry.messageText,
                mode = "remote_input_unavailable",
                detail = remoteFailureReason
            )
        }

        // Non-WhatsApp fallback: open the exact thread via contentIntent and paste+send via SachuAccessibilityService
        val contentIntent = entry.contentIntent
        val accessibility = SachuAccessibilityService.instance
        if (contentIntent != null && accessibility != null) {
            return try {
                contentIntent.send()
                accessibility.pasteAndSendReplyInCurrentThreadAsync(cleanReply, entry.appLabel)
                ReplyDispatchResult(
                    ok = true,
                    senderName = entry.senderName,
                    appLabel = entry.appLabel,
                    messageText = entry.messageText,
                    mode = "accessibility_fallback",
                    detail = "Opened ${entry.appLabel} thread for ${entry.senderName} and dispatched reply."
                )
            } catch (e: Exception) {
                ReplyDispatchResult(
                    ok = false,
                    senderName = entry.senderName,
                    appLabel = entry.appLabel,
                    messageText = entry.messageText,
                    mode = "accessibility_fallback",
                    detail = e.message ?: "Fallback thread reply failed."
                )
            }
        }

        return ReplyDispatchResult(
            ok = false,
            senderName = entry.senderName,
            appLabel = entry.appLabel,
            messageText = entry.messageText,
            mode = "none",
            detail = "No reply action available for ${entry.senderName} on ${entry.appLabel}. $remoteFailureReason"
        )
    }

    fun getNotificationsJson(filterApp: String? = null): String {
        if (!isMasterPowerOn()) return "[]"
        val array = JSONArray()
        val normalized = filterApp?.trim()?.lowercase(Locale.ROOT).orEmpty()
        for (item in recentItems) {
            if (normalized.isNotEmpty() &&
                !item.appLabel.lowercase(Locale.ROOT).contains(normalized) &&
                !item.packageName.lowercase(Locale.ROOT).contains(normalized)
            ) {
                continue
            }
            array.put(
                JSONObject().apply {
                    put("key", item.key)
                    put("packageName", item.packageName)
                    put("app", item.appLabel)
                    put("title", item.title)
                    put("text", item.text)
                    put("timestamp", item.timestamp)
                    put("category", item.category)
                    put("canReply", item.canReply)
                    put("hasRemoteInput", item.hasRemoteInput)
                }
            )
        }
        return array.toString()
    }

    fun getLatestMessagesJson(limit: Int = 6): String {
        if (!isMasterPowerOn()) return "[]"
        val prioritized = recentItems.filter {
            it.hasRemoteInput ||
                it.category == Notification.CATEGORY_MESSAGE ||
                it.category == Notification.CATEGORY_EMAIL ||
                it.category == Notification.CATEGORY_SOCIAL ||
                it.category == "msg" ||
                it.category == "email"
        }
        val sourceList = if (prioritized.isNotEmpty()) prioritized else recentItems
        val array = JSONArray()
        for (item in sourceList.take(limit.coerceIn(1, 20))) {
            array.put(
                JSONObject().apply {
                    put("source", "notification")
                    put("app", item.appLabel)
                    put("sender", item.title.ifBlank { item.appLabel })
                    put("text", item.text)
                    put("timestamp", item.timestamp)
                    put("canReply", item.canReply)
                    put("key", item.key)
                }
            )
        }
        return array.toString()
    }

    fun replyToNotification(key: String, replyText: String): Boolean {
        if (!isMasterPowerOn()) return false
        val entry = replyEntriesByKey[key] ?: return false
        val action = entry.replyAction ?: return false
        val input = entry.remoteInput ?: return false
        val trimmed = replyText.trim()
        if (trimmed.isEmpty()) return false
        return try {
            val fillInIntent = Intent()
            val bundle = Bundle()
            bundle.putCharSequence(input.resultKey, trimmed)
            RemoteInput.addResultsToIntent(arrayOf(input), fillInIntent, bundle)
            action.actionIntent.send(this, 0, fillInIntent)
            true
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Collects missed calls (Android CallLog MISSED_TYPE + missed-call notifications from WhatsApp/dialers)
     * and unread messages grouped by sender & app with message counts, filtering out promotional spam.
     */
    fun getCatchUpSummaryJson(context: Context): String {
        if (!isMasterPowerOn()) {
            return JSONObject().apply {
                put("ok", false)
                put("missedCallCount", 0)
                put("unreadMessageCount", 0)
                put("missedCalls", JSONArray())
                put("groupedMessages", JSONArray())
            }.toString()
        }

        val now = System.currentTimeMillis()
        val lookbackCutoff = now - 24L * 60L * 60L * 1000L

        data class MissedCallAgg(
            val caller: String,
            val app: String,
            var count: Int,
            var latestTimestamp: Long
        )

        data class MessageGroupAgg(
            val sender: String,
            val app: String,
            val packageName: String,
            val category: String,
            var count: Int,
            var latestText: String,
            var latestTimestamp: Long,
            var canReply: Boolean
        )

        val missedCallsMap = LinkedHashMap<String, MissedCallAgg>()
        val groupedMsgsMap = LinkedHashMap<String, MessageGroupAgg>()

        // 1. Read cellular missed calls from Android CallLog (past 24 hours)
        if (ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.READ_CALL_LOG
            ) == PackageManager.PERMISSION_GRANTED
        ) {
            try {
                val cursor = context.contentResolver.query(
                    CallLog.Calls.CONTENT_URI,
                    arrayOf(
                        CallLog.Calls.CACHED_NAME,
                        CallLog.Calls.NUMBER,
                        CallLog.Calls.DATE,
                        CallLog.Calls.TYPE,
                        CallLog.Calls.IS_READ
                    ),
                    "${CallLog.Calls.TYPE} = ? AND ${CallLog.Calls.DATE} >= ?",
                    arrayOf(CallLog.Calls.MISSED_TYPE.toString(), lookbackCutoff.toString()),
                    "${CallLog.Calls.DATE} DESC"
                )
                cursor?.use {
                    var seen = 0
                    while (it.moveToNext() && seen < 20) {
                        seen++
                        val isRead = it.getInt(4)
                        val cachedName = it.getString(0)?.trim().orEmpty()
                        val number = it.getString(1)?.trim().orEmpty()
                        val ts = it.getLong(2)
                        val caller = cachedName.ifBlank { number.ifBlank { "Unknown caller" } }
                        // Prefer unread missed calls, or missed calls from the last 12 hours
                        if (isRead == 0 || (now - ts) <= 12L * 60L * 60L * 1000L) {
                            val key = "phone:${caller.lowercase(Locale.ROOT)}"
                            val existing = missedCallsMap[key]
                            if (existing == null) {
                                missedCallsMap[key] = MissedCallAgg(caller, "Phone", 1, ts)
                            } else {
                                existing.count += 1
                                if (ts > existing.latestTimestamp) existing.latestTimestamp = ts
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // Ignore CallLog access issues
            }
        }

        // 2. Inspect captured notifications: separate missed calls (WhatsApp/Instagram/Dialer) from unread messages
        val snapshot = recentItems.toList()
        for (item in snapshot) {
            val title = item.title.trim()
            val text = item.text.trim()
            val app = item.appLabel.trim().ifBlank { item.packageName }
            val combined = "$title $text"

            val isMissedCallNotif = item.category == Notification.CATEGORY_CALL ||
                item.category == "call" ||
                MISSED_CALL_REGEX.containsMatchIn(combined)

            if (isMissedCallNotif && MISSED_CALL_REGEX.containsMatchIn(combined)) {
                val caller = title.ifBlank { app }
                val key = "${app.lowercase(Locale.ROOT)}:${caller.lowercase(Locale.ROOT)}"
                val existing = missedCallsMap[key]
                if (existing == null) {
                    missedCallsMap[key] = MissedCallAgg(caller, app, 1, item.timestamp)
                } else {
                    existing.count += 1
                    if (item.timestamp > existing.latestTimestamp) existing.latestTimestamp = item.timestamp
                }
                continue
            }

            // Skip obvious promotional/spam alerts unless it has a direct chat RemoteInput
            if (!item.hasRemoteInput &&
                (item.category == Notification.CATEGORY_PROMO || PROMO_SPAM_REGEX.containsMatchIn(combined))
            ) {
                continue
            }

            val isMessageLike = item.hasRemoteInput ||
                item.category == Notification.CATEGORY_MESSAGE ||
                item.category == Notification.CATEGORY_EMAIL ||
                item.category == Notification.CATEGORY_SOCIAL ||
                item.category == "msg" ||
                item.category == "email"
            if (!isMessageLike) continue

            val sender = title.ifBlank { app }
            val groupKey = "${app.lowercase(Locale.ROOT)}:${sender.lowercase(Locale.ROOT)}"
            val existing = groupedMsgsMap[groupKey]
            if (existing == null) {
                groupedMsgsMap[groupKey] = MessageGroupAgg(
                    sender = sender,
                    app = app,
                    packageName = item.packageName,
                    category = item.category,
                    count = 1,
                    latestText = text.take(140),
                    latestTimestamp = item.timestamp,
                    canReply = item.canReply
                )
            } else {
                existing.count += 1
                if (item.timestamp > existing.latestTimestamp) {
                    existing.latestTimestamp = item.timestamp
                    if (text.isNotEmpty()) existing.latestText = text.take(140)
                }
                existing.canReply = existing.canReply || item.canReply
            }
        }

        val missedArray = JSONArray()
        var totalMissedCalls = 0
        missedCallsMap.values
            .sortedByDescending { it.latestTimestamp }
            .take(10)
            .forEach { call ->
                totalMissedCalls += call.count
                missedArray.put(
                    JSONObject().apply {
                        put("caller", call.caller)
                        put("app", call.app)
                        put("count", call.count)
                        put("timestamp", call.latestTimestamp)
                    }
                )
            }

        val groupedArray = JSONArray()
        var totalUnreadMsgs = 0
        groupedMsgsMap.values
            .sortedByDescending { it.latestTimestamp }
            .take(15)
            .forEach { grp ->
                totalUnreadMsgs += grp.count
                groupedArray.put(
                    JSONObject().apply {
                        put("sender", grp.sender)
                        put("app", grp.app)
                        put("packageName", grp.packageName)
                        put("category", grp.category)
                        put("count", grp.count)
                        put("latestText", grp.latestText)
                        put("timestamp", grp.latestTimestamp)
                        put("canReply", grp.canReply)
                    }
                )
            }

        return JSONObject().apply {
            put("ok", true)
            put("missedCallCount", totalMissedCalls)
            put("unreadMessageCount", totalUnreadMsgs)
            put("missedCalls", missedArray)
            put("groupedMessages", groupedArray)
        }.toString()
    }
}
