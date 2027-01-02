package com.sachu.assistant

import android.app.ActivityOptions
import android.app.Notification
import android.app.PendingIntent
import android.app.RemoteInput
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.media.AudioAttributes
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.Manifest
import android.provider.CallLog
import android.provider.ContactsContract
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.Base64
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.os.BundleCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL
import java.text.SimpleDateFormat
import java.util.ArrayDeque
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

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

    data class PendingReply(
        val senderName: String,
        val appLabel: String,
        val packageName: String,
        val draftedReply: String,
        val createdAt: Long = System.currentTimeMillis()
    )

    enum class VoiceReplyState {
        IDLE,
        AWAITING_REPLY_COMMAND,
        AWAITING_VOICE_GRANT
    }

    companion object {
        @Volatile
        var instance: SachuNotificationListenerService? = null
            private set

        @Volatile
        var lastIncomingNotification: CachedReplyEntry? = null
            private set

        @Volatile
        var pendingVoiceApproval: PendingReply? = null

        @Volatile
        var voiceReplyState: VoiceReplyState = VoiceReplyState.IDLE

        private const val MAX_ITEMS = 60
        private const val PREFS_NAME = "sachu_prefs"
        const val KEY_WHISPER_NOTIFICATIONS = "whisper_notifications_enabled"
        const val KEY_GEMINI_API_KEY = "gemini_api_key"
        private const val UTTERANCE_WHISPER_REPLY_PREFIX = "sachu_whisper_reply_"
        private const val UTTERANCE_WHISPER_ALERT_PREFIX = "sachu_whisper_alert_"
        private const val UTTERANCE_VOICE_APPROVAL_PREFIX = "sachu_voice_approval_"
        private const val UTTERANCE_VOICE_CONFIRM_PREFIX = "sachu_voice_confirm_"
        private const val REPLY_COMMAND_TIMEOUT_MS = 7000L
        private const val VOICE_GRANT_TIMEOUT_MS = 6000L
        private const val GEMINI_TIMEOUT_MS = 2000L
        private const val GEMINI_FAST_MODEL = "gemini-3.5-flash-lite"

        private val REPLY_YOURSELF_REGEX = Regex(
            "\\b(reply\\s+yourself|you\\s+reply|auto[\\s-]*reply|handle\\s+it|reply\\s+for\\s+me|respond\\s+yourself|answer\\s+yourself)\\b",
            RegexOption.IGNORE_CASE
        )

        private val VOICE_GRANT_REGEX = Regex(
            "\\b(granted|grant|yes\\s+grant|confirm|confirmed|send\\s+it|send)\\b",
            RegexOption.IGNORE_CASE
        )

        private val VOICE_CANCEL_REGEX = Regex(
            "\\b(cancel|cancelled|canceled|no|nope|stop|discard|don't|do\\s+not|abort|never\\s+mind)\\b",
            RegexOption.IGNORE_CASE
        )

        private val recentItems = CopyOnWriteArrayList<CapturedNotification>()
        private val activeReplyActions = ConcurrentHashMap<String, CachedReplyEntry>()
        private val replyEntriesByKey = ConcurrentHashMap<String, CachedReplyEntry>()
        private val replyEntriesByAppSender = ConcurrentHashMap<String, CachedReplyEntry>()
        private val whisperCooldowns = ConcurrentHashMap<String, Long>()
        private val whatsAppAutoReplyCooldowns = ConcurrentHashMap<String, Long>()
        private val lastSentReply = ConcurrentHashMap<String, String>()
        private val lastMessageTimestamp = ConcurrentHashMap<String, Long>()
        private val conversationHistory = ConcurrentHashMap<String, ArrayDeque<String>>()
        private val autoReplyExecutor = Executors.newSingleThreadExecutor()
        private val fallbackVariantCounter = java.util.concurrent.atomic.AtomicInteger(0)

        private const val WHATSAPP_AUTO_REPLY_COOLDOWN_MS = 15_000L
        private const val FRESH_CHAT_WINDOW_MS = 30 * 60 * 1000L
        private const val MAX_CONVERSATION_HISTORY = 6
        private val FRESH_GREETING_REGEX = Regex("^(de+i+|mach+a+n?|bro+|hi+|hello+)[!.?\\s]*$", RegexOption.IGNORE_CASE)
        private const val OPENROUTER_AUTO_REPLY_URL = "https://openrouter.ai/api/v1/chat/completions"
        private val OPENROUTER_AUTO_REPLY_MODELS = listOf(
            "openai/gpt-oss-120b:free",
            "meta-llama/llama-3.3-70b-instruct:free",
            "amazon/ergo-1.0"
        )
        private val GEMINI_AUTO_REPLY_MODELS = listOf(
            "gemini-3.5-flash-lite"
        )
        private val OPENROUTER_VISION_MODELS = listOf(
            "openai/gpt-6.3-astra",
            "openai/gpt-4o",
            "google/gemini-2.5-flash",
            "google/gemma-3-27b-it:free"
        )
        private val GEMINI_VISION_MODELS = listOf(
            "gemini-3.5-flash-lite",
            "gemini-2.5-flash"
        )
        private val urgentAlertCooldowns = ConcurrentHashMap<String, Long>()
        private val lastReceivedPhotoBySender = ConcurrentHashMap<String, Pair<Long, String>>()
        private const val URGENT_ALERT_COOLDOWN_MS = 30_000L
        private const val PHOTO_CACHE_TTL_MS = 3 * 60 * 1000L
        private val URGENT_KEYWORDS_REGEX = Regex(
            "\\b(urgent|emergency|code blue|vfib|cardiac arrest|call asap|call immediately|hospital|accident|viva)\\b",
            RegexOption.IGNORE_CASE
        )
        private val PHOTO_FOLLOWUP_REGEX = Regex(
            "(answer|solve|scan|explain|what is this|check|\\?)",
            RegexOption.IGNORE_CASE
        )
        private val IMAGE_QUERY_TAG_REGEX = Regex("\\[IMAGE_QUERY:\\s*([^\\]]+)\\]", RegexOption.IGNORE_CASE)
        private val MODE_TAG_REGEX = Regex("\\[MODE:\\s*(STUDY|CHAT)\\]", RegexOption.IGNORE_CASE)
        private val DDG_VQD_REGEX = Regex("vqd=['\"]?([0-9-]+)['\"]?")
        private const val DESKTOP_CHROME_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
        private const val AUTO_REPLY_CONNECT_TIMEOUT_MS = 5000
        private const val AUTO_REPLY_READ_TIMEOUT_MS = 10000
        private const val VISION_READ_TIMEOUT_MS = 18000

        fun pauseForPhoneCall() {
            val svc = instance ?: return
            svc.mainHandler.post {
                svc.stopHeadphoneRecognizerInternal(resumeWakeWord = false)
                svc.activeListenMode = VoiceReplyState.IDLE
                voiceReplyState = VoiceReplyState.IDLE
                try {
                    svc.whisperTts?.stop()
                } catch (_: Exception) {
                    // ignore
                }
            }
        }

        private fun normalizeLast10Digits(raw: String): String {
            val digits = raw.replace(Regex("[^0-9]"), "")
            return when {
                digits.length >= 10 -> digits.takeLast(10)
                digits.length >= 7 -> digits
                else -> ""
            }
        }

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

        fun generateLocalSmartReply(messageText: String, appLabel: String = ""): String {
            val msg = messageText.trim().lowercase(Locale.ROOT)
            val app = appLabel.trim().lowercase(Locale.ROOT)
            return when {
                Regex("\\b(how\\s+are\\s+you|how\\s+r\\s+u|hru|how'?s\\s+it\\s+going|what'?s\\s+up|wassup)\\b").containsMatchIn(msg) ->
                    "I'm doing great! How about you?"
                Regex("\\b(where\\s+are\\s+you|where\\s+r\\s+u|location|reach|coming|on\\s+your\\s+way)\\b").containsMatchIn(msg) ->
                    "On my way, will reach shortly!"
                Regex("\\b(photo|photos|image|images|pic|pics|picture|pictures|selfie|video|videos|reel|clip|sticker|gif)\\b").containsMatchIn(msg) ->
                    "Looks great, thanks for sharing!"
                Regex("\\b(dinner|lunch|breakfast|food|eat|eating|hungry|biryani|coffee|tea)\\b").containsMatchIn(msg) ->
                    "I'll let you know shortly!"
                Regex("^(hi+|hello+|hey+|hlo+|yo+|sup+|good\\s*(morning|afternoon|evening)|gm)\\b[!.?]*$").containsMatchIn(msg) ->
                    "Hey! What's up?"
                Regex("\\b(call|free|talk|available|busy)\\b").containsMatchIn(msg) ->
                    "Hey, I'm a bit tied up right now. I'll call you back soon."
                Regex("\\b(thanks|thank\\s*you|thx|ty)\\b").containsMatchIn(msg) ->
                    "You're welcome!"
                app.contains("gmail") || app.contains("mail") || app.contains("outlook") ->
                    "Thank you for your email. I have received it and will respond shortly."
                else ->
                    "Got your message! I'll get back to you shortly."
            }
        }

        fun getPendingVoiceApprovalJson(): String {
            val pending = pendingVoiceApproval ?: return "{}"
            return JSONObject().apply {
                put("senderName", pending.senderName)
                put("appLabel", pending.appLabel)
                put("packageName", pending.packageName)
                put("draftedReply", pending.draftedReply)
                put("createdAt", pending.createdAt)
                put("state", voiceReplyState.name)
            }.toString()
        }

        private const val KEY_TODAY_LOG_DATE = "today_log_date"
        private const val KEY_TODAY_ALL_MESSAGES = "today_all_messages_list"
        private const val KEY_TODAY_EMAILS = "today_emails_list"
        private const val MAX_TODAY_MESSAGES = 250
        private const val MAX_TODAY_EMAILS = 120
        private val dailyLogLock = Any()

        private val EMAIL_PACKAGES = setOf(
            "com.google.android.gm",
            "com.microsoft.office.outlook",
            "com.yahoo.mobile.client.android.mail"
        )

        private val CHAT_PACKAGES = setOf(
            "com.whatsapp",
            "com.whatsapp.w4b",
            "com.discord",
            "com.instagram.android",
            "org.telegram.messenger",
            "org.telegram.plus",
            "com.snapchat.android",
            "com.google.android.apps.messaging",
            "com.facebook.orca",
            "com.viber.voip",
            "org.thoughtcrime.securesms",
            "com.slack",
            "com.microsoft.teams",
            "com.android.mms"
        )

        private val STATUS_LINE_NOISE_REGEX = Regex(
            "(?:^\\d+\\s+(?:new\\s+)?messages?(?:\\s+from\\s+\\d+\\s+chats?)?$|messages\\s+from\\s+\\d+\\s+chats?|checking\\s+for\\s+new\\s+messages?|backup\\s+in\\s+progress|backing\\s+up|restoring\\s+media|whatsapp\\s+web\\s+is\\s+currently\\s+active)",
            RegexOption.IGNORE_CASE
        )

        private fun getTodayDateKey(): String {
            return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
        }

        private fun getTodayMidnightMs(): Long {
            val cal = Calendar.getInstance()
            cal.set(Calendar.HOUR_OF_DAY, 0)
            cal.set(Calendar.MINUTE, 0)
            cal.set(Calendar.SECOND, 0)
            cal.set(Calendar.MILLISECOND, 0)
            return cal.timeInMillis
        }

        private fun isEmailPackage(pkg: String, category: String): Boolean {
            val lp = pkg.lowercase(Locale.ROOT)
            return EMAIL_PACKAGES.contains(lp) ||
                category == Notification.CATEGORY_EMAIL ||
                lp.contains("gmail") ||
                lp.contains("outlook") ||
                lp.endsWith(".mail") ||
                lp.contains("email")
        }

        private fun isChatPackage(pkg: String, category: String, hasRemoteInput: Boolean): Boolean {
            if (isEmailPackage(pkg, category)) return false
            val lp = pkg.lowercase(Locale.ROOT)
            if (CHAT_PACKAGES.contains(lp)) return true
            if (category == Notification.CATEGORY_MESSAGE || category == Notification.CATEGORY_SOCIAL) return true
            return hasRemoteInput
        }

        private fun ensureTodayPrefsFresh(context: Context): android.content.SharedPreferences {
            val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            val todayKey = getTodayDateKey()
            val savedKey = prefs.getString(KEY_TODAY_LOG_DATE, "")
            if (savedKey != todayKey) {
                prefs.edit()
                    .putString(KEY_TODAY_LOG_DATE, todayKey)
                    .putString(KEY_TODAY_ALL_MESSAGES, "[]")
                    .putString(KEY_TODAY_EMAILS, "[]")
                    .apply()
            }
            return prefs
        }

        fun recordTodayNotification(
            context: Context,
            pkg: String,
            appLabel: String,
            senderName: String,
            messageText: String,
            subjectText: String,
            postTime: Long,
            category: String,
            hasRemoteInput: Boolean
        ) {
            val midnightMs = getTodayMidnightMs()
            if (postTime < midnightMs) return

            val cleanSender = senderName.trim()
            val cleanText = messageText.trim()
            val cleanSubject = subjectText.trim().ifBlank { cleanText.lineSequence().firstOrNull().orEmpty() }
            if (cleanSender.isEmpty() && cleanText.isEmpty()) return
            if (NOISE_TEXT_REGEX.containsMatchIn(cleanText) || STATUS_LINE_NOISE_REGEX.containsMatchIn(cleanText)) {
                return
            }

            val timeStr = try {
                SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date(postTime))
            } catch (_: Exception) {
                ""
            }

            synchronized(dailyLogLock) {
                val prefs = ensureTodayPrefsFresh(context)
                if (isEmailPackage(pkg, category)) {
                    val existingArr = try {
                        JSONArray(prefs.getString(KEY_TODAY_EMAILS, "[]") ?: "[]")
                    } catch (_: Exception) {
                        JSONArray()
                    }
                    val dedupKey = "${cleanSender.lowercase(Locale.ROOT)}|${cleanSubject.lowercase(Locale.ROOT)}"
                    val nextArr = JSONArray()
                    var duplicate = false
                    for (i in 0 until existingArr.length()) {
                        val obj = existingArr.optJSONObject(i) ?: continue
                        val objTs = obj.optLong("timestamp", 0L)
                        if (objTs < midnightMs) continue
                        val existingKey =
                            "${obj.optString("sender").trim().lowercase(Locale.ROOT)}|${obj.optString("subject").trim().lowercase(Locale.ROOT)}"
                        if (existingKey == dedupKey) {
                            duplicate = true
                        }
                        nextArr.put(obj)
                    }
                    if (!duplicate) {
                        val entryObj = JSONObject().apply {
                            put("appLabel", appLabel.ifBlank { "Email" })
                            put("packageName", pkg)
                            put("sender", cleanSender.ifBlank { appLabel })
                            put("subject", cleanSubject.take(160))
                            put("snippet", cleanText.take(240))
                            put("time", timeStr)
                            put("timestamp", postTime)
                        }
                        val merged = JSONArray()
                        merged.put(entryObj)
                        for (i in 0 until minOf(nextArr.length(), MAX_TODAY_EMAILS - 1)) {
                            merged.put(nextArr.getJSONObject(i))
                        }
                        prefs.edit().putString(KEY_TODAY_EMAILS, merged.toString()).apply()
                    }
                } else if (isChatPackage(pkg, category, hasRemoteInput)) {
                    val existingArr = try {
                        JSONArray(prefs.getString(KEY_TODAY_ALL_MESSAGES, "[]") ?: "[]")
                    } catch (_: Exception) {
                        JSONArray()
                    }
                    val dedupKey =
                        "${pkg.lowercase(Locale.ROOT)}|${cleanSender.lowercase(Locale.ROOT)}|${cleanText.lowercase(Locale.ROOT)}"
                    val nextArr = JSONArray()
                    var duplicate = false
                    for (i in 0 until existingArr.length()) {
                        val obj = existingArr.optJSONObject(i) ?: continue
                        val objTs = obj.optLong("timestamp", 0L)
                        if (objTs < midnightMs) continue
                        val existingKey =
                            "${obj.optString("packageName").lowercase(Locale.ROOT)}|${obj.optString("sender").trim().lowercase(Locale.ROOT)}|${obj.optString("text").trim().lowercase(Locale.ROOT)}"
                        if (existingKey == dedupKey) {
                            duplicate = true
                        }
                        nextArr.put(obj)
                    }
                    if (!duplicate) {
                        val entryObj = JSONObject().apply {
                            put("packageName", pkg)
                            put("appLabel", appLabel.ifBlank { pkg })
                            put("sender", cleanSender.ifBlank { appLabel })
                            put("text", cleanText.take(240))
                            put("time", timeStr)
                            put("timestamp", postTime)
                        }
                        val merged = JSONArray()
                        merged.put(entryObj)
                        for (i in 0 until minOf(nextArr.length(), MAX_TODAY_MESSAGES - 1)) {
                            merged.put(nextArr.getJSONObject(i))
                        }
                        prefs.edit().putString(KEY_TODAY_ALL_MESSAGES, merged.toString()).apply()
                    }
                }
            }
        }

        fun getTodayAllMessagesJson(context: Context): String {
            // Also refresh from activeNotifications if listener is connected
            try {
                instance?.activeNotifications?.forEach { instance?.captureNotification(it, seedOnly = true) }
            } catch (_: Exception) {
                // ignore
            }

            val midnightMs = getTodayMidnightMs()
            val unreadNowCount = try {
                val active = instance?.activeNotifications ?: emptyArray()
                active.count { sbn ->
                    val notif = sbn.notification ?: return@count false
                    if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return@count false
                    if (sbn.isOngoing || (notif.flags and Notification.FLAG_ONGOING_EVENT) != 0) return@count false
                    val pkg = sbn.packageName ?: return@count false
                    if (pkg == context.packageName || IGNORED_PACKAGES.contains(pkg)) return@count false
                    val cat = notif.category.orEmpty()
                    val hasRemote = notif.actions?.any { it.remoteInputs?.isNotEmpty() == true } == true
                    isChatPackage(pkg, cat, hasRemote)
                }
            } catch (_: Exception) {
                0
            }

            synchronized(dailyLogLock) {
                val prefs = ensureTodayPrefsFresh(context)
                val rawArr = try {
                    JSONArray(prefs.getString(KEY_TODAY_ALL_MESSAGES, "[]") ?: "[]")
                } catch (_: Exception) {
                    JSONArray()
                }

                val appGroups = LinkedHashMap<String, MutableList<JSONObject>>()
                val appLabels = HashMap<String, String>()
                var totalReceivedToday = 0

                for (i in 0 until rawArr.length()) {
                    val obj = rawArr.optJSONObject(i) ?: continue
                    if (obj.optLong("timestamp", 0L) < midnightMs) continue
                    val pkg = obj.optString("packageName")
                    val appLabel = obj.optString("appLabel", pkg)
                    totalReceivedToday++
                    appLabels[pkg] = appLabel
                    val list = appGroups.getOrPut(pkg) { mutableListOf() }
                    list.add(
                        JSONObject().apply {
                            put("sender", obj.optString("sender"))
                            put("text", obj.optString("text"))
                            put("time", obj.optString("time"))
                            put("timestamp", obj.optLong("timestamp"))
                        }
                    )
                }

                val byAppArr = JSONArray()
                appGroups.entries
                    .sortedByDescending { it.value.size }
                    .forEach { (pkg, list) ->
                        val sortedMsgs = list.sortedByDescending { it.optLong("timestamp", 0L) }
                        val msgsArr = JSONArray()
                        sortedMsgs.forEach { msgsArr.put(it) }
                        byAppArr.put(
                            JSONObject().apply {
                                put("appLabel", appLabels[pkg] ?: pkg)
                                put("packageName", pkg)
                                put("totalToday", sortedMsgs.size)
                                put("messages", msgsArr)
                            }
                        )
                    }

                return JSONObject().apply {
                    put("totalReceivedToday", totalReceivedToday)
                    put("unreadNow", unreadNowCount)
                    put("byApp", byAppArr)
                }.toString()
            }
        }

        fun getTodayEmailsSummaryJson(context: Context): String {
            try {
                instance?.activeNotifications?.forEach { instance?.captureNotification(it, seedOnly = true) }
            } catch (_: Exception) {
                // ignore
            }

            val midnightMs = getTodayMidnightMs()
            synchronized(dailyLogLock) {
                val prefs = ensureTodayPrefsFresh(context)
                val rawArr = try {
                    JSONArray(prefs.getString(KEY_TODAY_EMAILS, "[]") ?: "[]")
                } catch (_: Exception) {
                    JSONArray()
                }
                val validList = mutableListOf<JSONObject>()
                for (i in 0 until rawArr.length()) {
                    val obj = rawArr.optJSONObject(i) ?: continue
                    if (obj.optLong("timestamp", 0L) < midnightMs) continue
                    validList.add(obj)
                }
                val outArr = JSONArray()
                validList.sortedByDescending { it.optLong("timestamp", 0L) }.forEach { outArr.put(it) }
                return JSONObject().apply {
                    put("totalToday", outArr.length())
                    put("emails", outArr)
                }.toString()
            }
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var whisperTts: TextToSpeech? = null
    private var whisperTtsReady = false
    private var cachedMaleVoice: Voice? = null
    private var cachedFemaleVoice: Voice? = null
    private var pendingWhisperText: String? = null
    private var pendingWhisperUtterancePrefix: String = UTTERANCE_WHISPER_ALERT_PREFIX
    private var pendingWhisperFlush: Boolean = false

    // Dedicated async TTS queue for Priority Emergency Alerts
    private var tts: TextToSpeech? = null
    private var isTtsReady = false
    private var pendingSpeech: String? = null
    private var urgentAudioFocusRequest: AudioFocusRequest? = null

    override fun onCreate() {
        super.onCreate()
        initUrgentTts()
    }

    private fun initUrgentTts() {
        if (tts != null) return
        try {
            tts = TextToSpeech(applicationContext) { status ->
                if (status == TextToSpeech.SUCCESS) {
                    try {
                        val langResult = tts?.setLanguage(Locale.US)
                        if (langResult == TextToSpeech.LANG_MISSING_DATA ||
                            langResult == TextToSpeech.LANG_NOT_SUPPORTED
                        ) {
                            tts?.setLanguage(Locale.getDefault())
                        }
                        tts?.setSpeechRate(0.98f)
                        tts?.setPitch(1.0f)
                        tts?.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {}
                            override fun onDone(utteranceId: String?) {
                                abandonUrgentAudioFocus()
                            }
                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                abandonUrgentAudioFocus()
                            }
                        })
                    } catch (_: Exception) {
                        // ignore voice config error
                    }
                    isTtsReady = true
                    val queued = pendingSpeech
                    pendingSpeech = null
                    if (!queued.isNullOrBlank()) {
                        speakUrgentText(queued)
                    }
                }
            }
        } catch (_: Exception) {
            isTtsReady = false
        }
    }

    private fun requestUrgentAudioFocus() {
        try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setAcceptsDelayedFocusGain(false)
                    .setOnAudioFocusChangeListener { }
                    .build()
                urgentAudioFocusRequest = req
                audioManager.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                audioManager.requestAudioFocus(
                    null,
                    AudioManager.STREAM_MUSIC,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
                )
            }
        } catch (_: Exception) {
            // ignore audio focus failure
        }
    }

    private fun abandonUrgentAudioFocus() {
        try {
            val audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                urgentAudioFocusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
                urgentAudioFocusRequest = null
            } else {
                @Suppress("DEPRECATION")
                audioManager.abandonAudioFocus(null)
            }
        } catch (_: Exception) {
            // ignore
        }
    }

    private fun speakUrgentText(msg: String) {
        if (msg.isBlank()) return
        if (!isTtsReady || tts == null) {
            pendingSpeech = msg
            if (tts == null) initUrgentTts()
            return
        }
        try {
            requestUrgentAudioFocus()
            tts?.speak(msg, TextToSpeech.QUEUE_FLUSH, null, "urgent_${System.currentTimeMillis()}")
        } catch (_: Exception) {
            abandonUrgentAudioFocus()
        }
    }

    private var headphoneRecognizer: SpeechRecognizer? = null
    private var headphoneRecognizerActive = false
    private var activeListenMode: VoiceReplyState = VoiceReplyState.IDLE
    private var listenDeadlineMs: Long = 0L
    private var listenTimeoutRunnable: Runnable? = null
    private var wasWakeWordPausedForHeadphone = false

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
                        if (utteranceId == null) return
                        mainHandler.post {
                            when {
                                utteranceId.startsWith(UTTERANCE_WHISPER_REPLY_PREFIX) -> {
                                    voiceReplyState = VoiceReplyState.AWAITING_REPLY_COMMAND
                                    startVoiceListening(
                                        mode = VoiceReplyState.AWAITING_REPLY_COMMAND,
                                        timeoutMs = REPLY_COMMAND_TIMEOUT_MS
                                    )
                                }
                                utteranceId.startsWith(UTTERANCE_VOICE_APPROVAL_PREFIX) -> {
                                    if (pendingVoiceApproval != null) {
                                        voiceReplyState = VoiceReplyState.AWAITING_VOICE_GRANT
                                        startVoiceListening(
                                            mode = VoiceReplyState.AWAITING_VOICE_GRANT,
                                            timeoutMs = VOICE_GRANT_TIMEOUT_MS
                                        )
                                    } else {
                                        voiceReplyState = VoiceReplyState.IDLE
                                        resumeWakeWordIfPaused()
                                    }
                                }
                                utteranceId.startsWith(UTTERANCE_VOICE_CONFIRM_PREFIX) -> {
                                    if (pendingVoiceApproval == null) {
                                        voiceReplyState = VoiceReplyState.IDLE
                                        resumeWakeWordIfPaused()
                                    }
                                }
                            }
                        }
                    }

                    @Deprecated("Deprecated in Java")
                    override fun onError(utteranceId: String?) {
                        if (utteranceId == null) return
                        mainHandler.post {
                            if (utteranceId.startsWith(UTTERANCE_VOICE_APPROVAL_PREFIX) && pendingVoiceApproval != null) {
                                voiceReplyState = VoiceReplyState.AWAITING_VOICE_GRANT
                                startVoiceListening(
                                    mode = VoiceReplyState.AWAITING_VOICE_GRANT,
                                    timeoutMs = VOICE_GRANT_TIMEOUT_MS
                                )
                            } else if (utteranceId.startsWith(UTTERANCE_VOICE_CONFIRM_PREFIX)) {
                                voiceReplyState = VoiceReplyState.IDLE
                                resumeWakeWordIfPaused()
                            }
                        }
                    }
                })
            }

            val queued = pendingWhisperText
            val queuedPrefix = pendingWhisperUtterancePrefix
            val queuedFlush = pendingWhisperFlush
            pendingWhisperText = null
            pendingWhisperUtterancePrefix = UTTERANCE_WHISPER_ALERT_PREFIX
            pendingWhisperFlush = false
            if (!queued.isNullOrBlank()) {
                speakWhisperInternal(queued, queuedPrefix, flush = queuedFlush)
            }
        } else {
            whisperTtsReady = false
        }
    }

    private fun pauseWakeWordForHeadphoneMic() {
        if (wasWakeWordPausedForHeadphone) return
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (prefs.getBoolean("wake_word_enabled", false)) {
            wasWakeWordPausedForHeadphone = true
            WakeWordService.pauseForActiveMic(this)
        }
    }

    private fun resumeWakeWordIfPaused() {
        if (!wasWakeWordPausedForHeadphone) return
        wasWakeWordPausedForHeadphone = false
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        if (isMasterPowerOn() && prefs.getBoolean("wake_word_enabled", false)) {
            WakeWordService.resumeAfterActiveMic(this)
        }
    }

    private fun stopHeadphoneRecognizerInternal(resumeWakeWord: Boolean = false) {
        listenTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        listenTimeoutRunnable = null
        headphoneRecognizerActive = false
        try {
            headphoneRecognizer?.cancel()
            headphoneRecognizer?.destroy()
        } catch (_: Exception) {
            // ignore destroy race
        }
        headphoneRecognizer = null
        if (resumeWakeWord) {
            resumeWakeWordIfPaused()
        }
    }

    private fun startVoiceListening(
        mode: VoiceReplyState = VoiceReplyState.AWAITING_REPLY_COMMAND,
        timeoutMs: Long = REPLY_COMMAND_TIMEOUT_MS
    ) {
        if (!isMasterPowerOn() || AndroidBridge.isTelephonyOrAudioCallActive(this)) return
        if (ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.RECORD_AUDIO
            ) != PackageManager.PERMISSION_GRANTED
        ) {
            AndroidBridge.startVoiceListeningFromService(this)
            return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(this)) {
            AndroidBridge.startVoiceListeningFromService(this)
            return
        }

        mainHandler.post {
            activeListenMode = mode
            voiceReplyState = mode
            listenDeadlineMs = System.currentTimeMillis() + timeoutMs
            pauseWakeWordForHeadphoneMic()
            launchHeadphoneRecognizerAttempt(mode)
            scheduleHeadphoneListenTimeout(mode, timeoutMs)
        }
    }

    private fun scheduleHeadphoneListenTimeout(mode: VoiceReplyState, timeoutMs: Long) {
        listenTimeoutRunnable?.let { mainHandler.removeCallbacks(it) }
        val r = Runnable {
            if (activeListenMode != mode) return@Runnable
            stopHeadphoneRecognizerInternal(resumeWakeWord = false)
            if (mode == VoiceReplyState.AWAITING_VOICE_GRANT && pendingVoiceApproval != null) {
                pendingVoiceApproval = null
                voiceReplyState = VoiceReplyState.IDLE
                activeListenMode = VoiceReplyState.IDLE
                val honorific = getHonorificLabel()
                queueHeadphoneSpeak("Reply canceled, $honorific.", UTTERANCE_VOICE_CONFIRM_PREFIX, flush = true)
            } else {
                voiceReplyState = VoiceReplyState.IDLE
                activeListenMode = VoiceReplyState.IDLE
                resumeWakeWordIfPaused()
            }
        }
        listenTimeoutRunnable = r
        mainHandler.postDelayed(r, timeoutMs)
    }

    private fun launchHeadphoneRecognizerAttempt(mode: VoiceReplyState) {
        if (AndroidBridge.isTelephonyOrAudioCallActive(this)) return
        try {
            try {
                headphoneRecognizer?.cancel()
                headphoneRecognizer?.destroy()
            } catch (_: Exception) {}
            headphoneRecognizer = null

            val recognizer = SpeechRecognizer.createSpeechRecognizer(this)
            headphoneRecognizer = recognizer
            headphoneRecognizerActive = true

            recognizer.setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {}
                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                override fun onEndOfSpeech() {}
                override fun onEvent(eventType: Int, params: Bundle?) {}
                override fun onPartialResults(partialResults: Bundle?) {}

                override fun onResults(results: Bundle?) {
                    headphoneRecognizerActive = false
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION).orEmpty()
                    if (matches.isNotEmpty()) {
                        val handled = processHeadphoneSpeechResults(matches, fromNativeListener = true)
                        if (handled) return
                    }
                    // If nothing matched and time remains in current window, keep listening
                    val remaining = listenDeadlineMs - System.currentTimeMillis()
                    if (activeListenMode == mode && remaining > 1000L && voiceReplyState == mode) {
                        mainHandler.postDelayed({
                            if (activeListenMode == mode && voiceReplyState == mode && System.currentTimeMillis() < listenDeadlineMs) {
                                launchHeadphoneRecognizerAttempt(mode)
                            }
                        }, 250L)
                    } else if (activeListenMode == mode) {
                        listenTimeoutRunnable?.run()
                    }
                }

                override fun onError(error: Int) {
                    headphoneRecognizerActive = false
                    val remaining = listenDeadlineMs - System.currentTimeMillis()
                    val isRetryable = error == SpeechRecognizer.ERROR_NO_MATCH ||
                        error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT ||
                        error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY
                    if (isRetryable && activeListenMode == mode && remaining > 1200L && voiceReplyState == mode) {
                        val retryDelay = if (error == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) 500L else 250L
                        mainHandler.postDelayed({
                            if (activeListenMode == mode && voiceReplyState == mode && System.currentTimeMillis() < listenDeadlineMs) {
                                launchHeadphoneRecognizerAttempt(mode)
                            }
                        }, retryDelay)
                    } else if (activeListenMode == mode && remaining <= 1200L) {
                        listenTimeoutRunnable?.run()
                    }
                }
            })

            val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                putExtra(
                    RecognizerIntent.EXTRA_LANGUAGE,
                    if (AndroidBridge.isTamilTanglishMode(this@SachuNotificationListenerService)) "ta-IN" else "en-IN"
                )
                putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 5)
                putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
                putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1200L)
            }
            recognizer.startListening(intent)
        } catch (_: Exception) {
            headphoneRecognizerActive = false
        }
    }

    /**
     * Handles voice utterances directly inside SachuNotificationListenerService
     * (works even when screen is off or MainActivity is in the background).
     * Returns true if the utterance was consumed by the headphone reply state machine.
     */
    fun handleExternalVoiceCommand(candidates: List<String>): Boolean {
        return processHeadphoneSpeechResults(candidates, fromNativeListener = false)
    }

    private fun processHeadphoneSpeechResults(
        candidates: List<String>,
        fromNativeListener: Boolean
    ): Boolean {
        if (!isMasterPowerOn() || candidates.isEmpty()) return false
        val combined = candidates.joinToString(" ")
            .lowercase(Locale.ROOT)
            .replace(Regex("[.,!?'\"]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
        if (combined.isEmpty()) return false

        val honorific = getHonorificLabel()

        // 1. AWAITING_VOICE_GRANT state: execute or discard pendingVoiceApproval
        val pending = pendingVoiceApproval
        if (voiceReplyState == VoiceReplyState.AWAITING_VOICE_GRANT && pending != null) {
            if (VOICE_CANCEL_REGEX.containsMatchIn(combined)) {
                stopHeadphoneRecognizerInternal(resumeWakeWord = false)
                pendingVoiceApproval = null
                voiceReplyState = VoiceReplyState.IDLE
                activeListenMode = VoiceReplyState.IDLE
                queueHeadphoneSpeak("Reply canceled, $honorific.", UTTERANCE_VOICE_CONFIRM_PREFIX, flush = true)
                return true
            }
            if (VOICE_GRANT_REGEX.containsMatchIn(combined)) {
                stopHeadphoneRecognizerInternal(resumeWakeWord = false)
                pendingVoiceApproval = null
                voiceReplyState = VoiceReplyState.IDLE
                activeListenMode = VoiceReplyState.IDLE
                Thread {
                    val sentOk = AndroidBridge.dispatchUniversalReplyFromService(
                        applicationContext,
                        pending.senderName,
                        pending.draftedReply
                    )
                    mainHandler.post {
                        val confirmMsg = if (sentOk) {
                            "Granted. Reply sent to ${pending.senderName}, $honorific."
                        } else {
                            "Granted, but I could not send the reply to ${pending.senderName}, $honorific."
                        }
                        queueHeadphoneSpeak(confirmMsg, UTTERANCE_VOICE_CONFIRM_PREFIX, flush = true)
                    }
                }.start()
                return true
            }
            return fromNativeListener
        }

        // 2. "reply yourself" / "you reply" / "auto reply" / "handle it"
        if (REPLY_YOURSELF_REGEX.containsMatchIn(combined)) {
            val targetEntry = lastIncomingNotification ?: return false
            stopHeadphoneRecognizerInternal(resumeWakeWord = false)
            activeListenMode = VoiceReplyState.IDLE
            triggerSmartReplyDraftAndPrompt(targetEntry)
            return true
        }

        // 3. Explicit cancel during AWAITING_REPLY_COMMAND
        if (fromNativeListener && activeListenMode == VoiceReplyState.AWAITING_REPLY_COMMAND) {
            if (VOICE_CANCEL_REGEX.containsMatchIn(combined)) {
                stopHeadphoneRecognizerInternal(resumeWakeWord = false)
                voiceReplyState = VoiceReplyState.IDLE
                activeListenMode = VoiceReplyState.IDLE
                queueHeadphoneSpeak("Okay, $honorific.", UTTERANCE_VOICE_CONFIRM_PREFIX, flush = true)
                return true
            }
        }

        return false
    }

    fun resolvePendingVoiceApprovalFromBridge(granted: Boolean): Pair<Boolean, String> {
        val pending = pendingVoiceApproval
            ?: return false to "No pending headphone reply to resolve."
        val honorific = getHonorificLabel()
        stopHeadphoneRecognizerInternal(resumeWakeWord = false)
        pendingVoiceApproval = null
        voiceReplyState = VoiceReplyState.IDLE
        activeListenMode = VoiceReplyState.IDLE
        return if (granted) {
            val sentOk = AndroidBridge.dispatchUniversalReplyFromService(
                applicationContext,
                pending.senderName,
                pending.draftedReply
            )
            val msg = if (sentOk) {
                "Granted. Reply sent to ${pending.senderName}, $honorific."
            } else {
                "Could not send reply to ${pending.senderName}, $honorific."
            }
            resumeWakeWordIfPaused()
            sentOk to msg
        } else {
            resumeWakeWordIfPaused()
            true to "Reply canceled, $honorific."
        }
    }

    private fun triggerSmartReplyDraftAndPrompt(entry: CachedReplyEntry) {
        val honorific = getHonorificLabel()
        draftSmartReplyWithGeminiFallback(entry) { draftedReply ->
            mainHandler.post {
                if (!isMasterPowerOn()) return@post
                pendingVoiceApproval = PendingReply(
                    senderName = entry.senderName,
                    appLabel = entry.appLabel,
                    packageName = entry.packageName,
                    draftedReply = draftedReply
                )
                voiceReplyState = VoiceReplyState.AWAITING_VOICE_GRANT
                val prompt = "$honorific, I prepared a reply to ${entry.senderName} on ${entry.appLabel}: '$draftedReply'. Say granted to send, or cancel to discard."
                queueHeadphoneSpeak(prompt, UTTERANCE_VOICE_APPROVAL_PREFIX, flush = true)
            }
        }
    }

    private fun draftSmartReplyWithGeminiFallback(
        entry: CachedReplyEntry,
        onDraftReady: (String) -> Unit
    ) {
        val localFallback = generateLocalSmartReply(entry.messageText, entry.appLabel)
        val apiKey = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getString(KEY_GEMINI_API_KEY, "")
            .orEmpty()
            .trim()
        val msg = entry.messageText.trim()
        val isSimpleRule = msg.isEmpty() ||
            Regex("\\b(how\\s+are\\s+you|how\\s+r\\s+u|hru|where\\s+are\\s+you|where\\s+r\\s+u)\\b", RegexOption.IGNORE_CASE)
                .containsMatchIn(msg)

        if (apiKey.isEmpty() || isSimpleRule || !AndroidBridge.checkNetworkAvailable(applicationContext)) {
            onDraftReady(localFallback)
            return
        }

        val delivered = AtomicBoolean(false)
        val timeoutRunnable = Runnable {
            if (delivered.compareAndSet(false, true)) {
                onDraftReady(localFallback)
            }
        }
        mainHandler.postDelayed(timeoutRunnable, GEMINI_TIMEOUT_MS)

        Thread {
            val draft = try {
                val url = URL("https://generativelanguage.googleapis.com/v1beta/models/$GEMINI_FAST_MODEL:generateContent?key=$apiKey")
                val conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    connectTimeout = 1500
                    readTimeout = 1900
                    doOutput = true
                    setRequestProperty("Content-Type", "application/json")
                }
                val promptText = buildString {
                    append("Draft ONLY a natural, concise 1-sentence first-person reply to send on ")
                    append(entry.appLabel)
                    append(" to ")
                    append(entry.senderName)
                    append(". Incoming message: \"")
                    append(msg.take(220))
                    append("\". No quotes, no labels, no extra commentary.")
                }
                val body = JSONObject().apply {
                    put("contents", JSONArray().apply {
                        put(JSONObject().apply {
                            put("parts", JSONArray().apply {
                                put(JSONObject().apply { put("text", promptText) })
                            })
                        })
                    })
                    put("generationConfig", JSONObject().apply {
                        put("maxOutputTokens", 48)
                        put("temperature", 0.5)
                    })
                }
                conn.outputStream.use { os ->
                    os.write(body.toString().toByteArray(Charsets.UTF_8))
                }
                val code = conn.responseCode
                if (code in 200..299) {
                    val raw = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                    conn.disconnect()
                    val json = JSONObject(raw)
                    val text = json.optJSONArray("candidates")
                        ?.optJSONObject(0)
                        ?.optJSONObject("content")
                        ?.optJSONArray("parts")
                        ?.optJSONObject(0)
                        ?.optString("text")
                        .orEmpty()
                        .trim()
                        .replace(Regex("^[\"'“”]+|[\"'“”]+$"), "")
                        .replace(Regex("^(?:reply|message)\\s*:\\s*", RegexOption.IGNORE_CASE), "")
                        .trim()
                    if (text.isNotEmpty()) text else localFallback
                } else {
                    conn.disconnect()
                    localFallback
                }
            } catch (_: Exception) {
                localFallback
            }

            if (delivered.compareAndSet(false, true)) {
                mainHandler.removeCallbacks(timeoutRunnable)
                onDraftReady(draft)
            }
        }.start()
    }

    private fun handlePostWhisperUtterance(utterancePrefix: String) {
        when (utterancePrefix) {
            UTTERANCE_WHISPER_REPLY_PREFIX -> {
                voiceReplyState = VoiceReplyState.AWAITING_REPLY_COMMAND
                startVoiceListening(
                    mode = VoiceReplyState.AWAITING_REPLY_COMMAND,
                    timeoutMs = REPLY_COMMAND_TIMEOUT_MS
                )
            }
            UTTERANCE_VOICE_APPROVAL_PREFIX -> {
                if (pendingVoiceApproval != null) {
                    voiceReplyState = VoiceReplyState.AWAITING_VOICE_GRANT
                    startVoiceListening(
                        mode = VoiceReplyState.AWAITING_VOICE_GRANT,
                        timeoutMs = VOICE_GRANT_TIMEOUT_MS
                    )
                } else {
                    voiceReplyState = VoiceReplyState.IDLE
                }
            }
            else -> {
                voiceReplyState = VoiceReplyState.IDLE
            }
        }
    }

    private fun queueHeadphoneSpeak(text: String, utterancePrefix: String, flush: Boolean = false) {
        if (AndroidBridge.isTelephonyOrAudioCallActive(this)) return
        val prefs = getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
        val elevenKey = prefs.getString(AndroidBridge.KEY_ELEVENLABS_API_KEY, "").orEmpty().trim()
        if (elevenKey.isNotEmpty() && AndroidBridge.checkNetworkAvailable(this)) {
            if (!isMasterPowerOn() || AndroidBridge.isTelephonyOrAudioCallActive(this)) return
            AndroidBridge.speakOrSynthesizeWithSachuVoice(
                context = this,
                text = text,
                isCallRejection = false,
                audioUsage = AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY
            ) {
                mainHandler.post {
                    handlePostWhisperUtterance(utterancePrefix)
                }
            }
            return
        }

        mainHandler.post {
            if (!isMasterPowerOn() || AndroidBridge.isTelephonyOrAudioCallActive(this)) return@post
            if (!whisperTtsReady || whisperTts == null) {
                pendingWhisperText = text
                pendingWhisperUtterancePrefix = utterancePrefix
                pendingWhisperFlush = flush
                initWhisperTtsIfNeeded()
                return@post
            }
            speakWhisperInternal(text, utterancePrefix, flush)
        }
    }

    private fun maybeWhisperNotification(entry: CachedReplyEntry) {
        if (!isMasterPowerOn() || !isWhisperEnabled() || AndroidBridge.isTelephonyOrAudioCallActive(this)) return
        if (!areEarphonesConnected()) return

        val dedupKey = "${entry.packageName}:${entry.senderName}:${entry.messageText.take(40)}"
        val now = System.currentTimeMillis()
        val last = whisperCooldowns[dedupKey] ?: 0L
        if (now - last < 5000L) return
        whisperCooldowns[dedupKey] = now

        val honorific = getHonorificLabel()
        val isCall = entry.category == Notification.CATEGORY_CALL || entry.category == "call"
        val isTanglish = AndroidBridge.isTamilTanglishMode(this)
        val snippet = entry.messageText.take(140)
        val spoken = if (isTanglish) {
            if (isCall) {
                "$honorific, ${entry.senderName} கிட்ட இருந்து call வருது."
            } else {
                "$honorific, ${entry.appLabel}-ல ${entry.senderName} ஒரு message அனுப்பிருக்காங்க: $snippet"
            }
        } else {
            if (isCall) {
                "$honorific, incoming call from ${entry.senderName}."
            } else {
                "$honorific, new ${entry.appLabel} message from ${entry.senderName}: $snippet. What should I reply?"
            }
        }

        mainHandler.post {
            if (!isWhisperEnabled() || !areEarphonesConnected()) return@post
            val prefix = if (isCall) UTTERANCE_WHISPER_ALERT_PREFIX else UTTERANCE_WHISPER_REPLY_PREFIX
            queueHeadphoneSpeak(spoken, prefix, flush = false)
        }
    }

    private fun speakWhisperInternal(
        text: String,
        utterancePrefix: String,
        flush: Boolean = false
    ) {
        val engine = whisperTts ?: return
        try {
            val isTamil = AndroidBridge.isTamilTanglishMode(this) ||
                Regex("[\\u0B80-\\u0BFF]").containsMatchIn(text)
            if (isTamil) {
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
            } else {
                val isFemale = getHonorificLabel() == "Ma'am"
                val chosen = if (isFemale) cachedFemaleVoice else cachedMaleVoice
                if (chosen != null) {
                    engine.voice = chosen
                }
                engine.setPitch(if (isFemale) 1.08f else 0.72f)
                engine.setSpeechRate(if (isFemale) 1.00f else 0.92f)
            }

            val params = Bundle().apply {
                putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 0.85f)
            }
            val queueMode = if (flush) TextToSpeech.QUEUE_FLUSH else TextToSpeech.QUEUE_ADD
            engine.speak(text, queueMode, params, "$utterancePrefix${System.currentTimeMillis()}")
        } catch (_: Exception) {
            // ignore speak error
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacksAndMessages(null)
        stopHeadphoneRecognizerInternal(resumeWakeWord = true)
        pendingVoiceApproval = null
        voiceReplyState = VoiceReplyState.IDLE
        activeListenMode = VoiceReplyState.IDLE
        pendingWhisperText = null
        pendingWhisperUtterancePrefix = UTTERANCE_WHISPER_ALERT_PREFIX
        pendingWhisperFlush = false
        whisperTtsReady = false
        try {
            whisperTts?.stop()
            whisperTts?.shutdown()
        } catch (_: Exception) {
            // ignore
        }
        whisperTts = null
        pendingSpeech = null
        isTtsReady = false
        abandonUrgentAudioFocus()
        try {
            tts?.stop()
            tts?.shutdown()
        } catch (_: Exception) {
            // ignore
        }
        tts = null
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
        if (!getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE).getBoolean("master_power_on", true)) return
        sbn ?: return
        val notif = sbn.notification ?: return
        if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
        val entry = captureNotification(sbn, seedOnly = false)
        if (entry != null) {
            maybeWhisperNotification(entry)
        }
        // Proactive Priority Emergency Alerting runs BEFORE whitelist auto-reply check
        maybeHandleUrgentAlert(sbn)
        maybeAutoReplyWhatsAppPersonal(sbn)
    }

    private fun resolveSenderPhoneNumber(
        rawTitle: String,
        cleanedSender: String,
        messagingStyle: NotificationCompat.MessagingStyle?
    ): String {
        val candidates = LinkedHashSet<String>()
        candidates.add(rawTitle)
        candidates.add(cleanedSender)
        messagingStyle?.messages?.lastOrNull()?.person?.let { person ->
            person.name?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { candidates.add(it) }
            val uriStr = person.uri.orEmpty()
            if (uriStr.startsWith("tel:", ignoreCase = true)) {
                candidates.add(uriStr.removePrefix("tel:"))
            }
        }
        for (candidate in candidates) {
            val digits = candidate.replace(Regex("[^0-9+]"), "")
            val onlyDigits = digits.replace(Regex("[^0-9]"), "")
            if (onlyDigits.length >= 10) {
                return digits
            }
        }
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            return ""
        }
        val namesToLookup = candidates
            .map { it.trim() }
            .filter { it.isNotEmpty() && it.any { ch -> ch.isLetter() } }
            .distinct()
        for (displayName in namesToLookup) {
            try {
                contentResolver.query(
                    ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER),
                    "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} = ? COLLATE NOCASE",
                    arrayOf(displayName),
                    null
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val number = cursor.getString(0).orEmpty().trim()
                        if (number.isNotEmpty()) return number
                    }
                }
            } catch (_: Exception) {
                // ignore contact lookup failure
            }
        }
        return ""
    }

    private fun maybeHandleUrgentAlert(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        if (pkg == applicationContext.packageName || pkg in IGNORED_PACKAGES) return
        val notif = sbn.notification ?: return
        if (sbn.isOngoing) return
        if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
        if ((notif.flags and Notification.FLAG_ONGOING_EVENT) != 0) return
        if ((notif.flags and Notification.FLAG_FOREGROUND_SERVICE) != 0) return
        val category = notif.category.orEmpty()
        if (category in IGNORED_CATEGORIES && category != Notification.CATEGORY_CALL) return

        val extras = notif.extras ?: return
        val rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val rawConvTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim().orEmpty()
        val plainText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
        val messageText = (if (bigText.isNotEmpty()) bigText else plainText)
        if (messageText.isEmpty() ||
            NOISE_TEXT_REGEX.containsMatchIn(messageText) ||
            STATUS_LINE_NOISE_REGEX.containsMatchIn(messageText)
        ) {
            return
        }

        if (!URGENT_KEYWORDS_REGEX.containsMatchIn(messageText)) return

        val cleanedSender = cleanSenderTitle(rawTitle.ifBlank { rawConvTitle }).ifBlank { "Unknown" }
        val senderKey = "${pkg.lowercase(Locale.ROOT)}:${cleanedSender.lowercase(Locale.ROOT)}"
        val now = System.currentTimeMillis()
        val lastAlertAt = urgentAlertCooldowns[senderKey] ?: 0L
        if (now - lastAlertAt < URGENT_ALERT_COOLDOWN_MS) return
        urgentAlertCooldowns[senderKey] = now

        val messagingStyle = try {
            NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notif)
        } catch (_: Exception) {
            null
        }
        val phone = resolveSenderPhoneNumber(rawTitle, cleanedSender, messagingStyle)
        val snippet = messageText.replace(Regex("\\s+"), " ").trim().take(120)
        val spokenText = "Alert! Urgent message from $cleanedSender: $snippet"

        mainHandler.post {
            speakUrgentText(spokenText)
        }

        val payloadJson = JSONObject().apply {
            put("sender", cleanedSender)
            put("phone", phone)
            put("text", messageText.take(400))
            put("timestamp", now)
        }.toString()

        try {
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(AndroidBridge.KEY_LATEST_URGENT_ALERT_JSON, payloadJson)
                .commit()
        } catch (_: Exception) {
            // ignore prefs write error
        }

        try {
            val alertIntent = Intent(MainActivity.ACTION_URGENT_ALERT)
                .setPackage(packageName)
                .putExtra("alert_json", payloadJson)
            sendBroadcast(alertIntent)
        } catch (_: Exception) {
            // ignore broadcast error
        }
    }

    private fun loadMemoryVaultContext(): String {
        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val raw = prefs.getString(AndroidBridge.KEY_MEMORY_VAULT_JSON, "[]").orEmpty().trim()
        if (raw.isEmpty() || raw == "[]") return ""
        return try {
            val arr = JSONArray(raw)
            val lines = ArrayList<String>()
            for (i in 0 until minOf(arr.length(), 40)) {
                val obj = arr.optJSONObject(i) ?: continue
                val text = obj.optString("text").ifBlank { obj.optString("fact") }.trim()
                val category = obj.optString("category").trim()
                if (text.isNotEmpty()) {
                    if (category.isNotEmpty()) {
                        lines.add("- [$category] $text")
                    } else {
                        lines.add("- $text")
                    }
                }
            }
            if (lines.isEmpty()) "" else "SAVED LONG-TERM MEMORY VAULT (always recall when relevant):\n" + lines.joinToString("\n")
        } catch (_: Exception) {
            ""
        }
    }

    private fun loadWhatsAppWhitelistSet(): HashSet<String> {
        val result = HashSet<String>()
        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        val rawJson = prefs.getString(AndroidBridge.KEY_WHATSAPP_AUTO_REPLY_WHITELIST_JSON, "[]") ?: "[]"
        try {
            val arr = JSONArray(rawJson)
            for (i in 0 until arr.length()) {
                val item = arr.opt(i)
                val rawNumber = when (item) {
                    is JSONObject -> item.optString("number").ifBlank { item.optString("phone") }
                    is String -> item
                    else -> item?.toString().orEmpty()
                }
                val norm = normalizeLast10Digits(rawNumber)
                if (norm.isNotEmpty()) {
                    result.add(norm)
                }
            }
        } catch (_: Exception) {
            // ignore malformed JSON
        }
        return result
    }

    private fun findMatchedWhitelistNumberForSender(
        rawTitle: String,
        cleanedSender: String,
        messagingStyle: NotificationCompat.MessagingStyle?,
        whitelistSet: HashSet<String>
    ): String? {
        // 1. Direct phone number check on title / cleaned sender
        val directCandidates = LinkedHashSet<String>()
        directCandidates.add(rawTitle)
        directCandidates.add(cleanedSender)

        messagingStyle?.messages?.lastOrNull()?.person?.let { person ->
            person.name?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let { directCandidates.add(it) }
            val uriStr = person.uri.orEmpty()
            if (uriStr.startsWith("tel:", ignoreCase = true)) {
                directCandidates.add(uriStr.removePrefix("tel:"))
            }
        }

        for (candidate in directCandidates) {
            val norm = normalizeLast10Digits(candidate)
            if (norm.isNotEmpty() && whitelistSet.contains(norm)) {
                return norm
            }
        }

        // 2. Android ContactsContract display-name lookup (READ_CONTACTS)
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.READ_CONTACTS) != PackageManager.PERMISSION_GRANTED) {
            return null
        }
        val namesToLookup = directCandidates
            .map { it.trim() }
            .filter { it.isNotEmpty() && it.any { ch -> ch.isLetter() } }
            .distinct()

        for (displayName in namesToLookup) {
            try {
                contentResolver.query(
                    ContactsContract.CommonDataKinds.Phone.CONTENT_URI,
                    arrayOf(ContactsContract.CommonDataKinds.Phone.NUMBER),
                    "${ContactsContract.CommonDataKinds.Phone.DISPLAY_NAME} = ? COLLATE NOCASE",
                    arrayOf(displayName),
                    null
                )?.use { cursor ->
                    while (cursor.moveToNext()) {
                        val number = cursor.getString(0).orEmpty()
                        val norm = normalizeLast10Digits(number)
                        if (norm.isNotEmpty() && whitelistSet.contains(norm)) {
                            return norm
                        }
                    }
                }
            } catch (_: Exception) {
                // ignore contact lookup failures
            }
        }
        return null
    }

    private fun extractFirstName(senderName: String): String {
        val cleaned = senderName.trim()
        if (cleaned.isEmpty()) return "there"
        val firstToken = cleaned.split(Regex("\\s+")).firstOrNull().orEmpty()
            .replace(Regex("[^\\p{L}\\p{N}'-]"), "")
            .trim()
        return if (firstToken.isNotEmpty() && firstToken.any { it.isLetter() }) firstToken else "there"
    }

    private fun isVoiceNoteNotification(text: String): Boolean {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return false
        return trimmed.contains("🎤") ||
            trimmed.contains("🎙") ||
            Regex("\\b(voice\\s+message|voice\\s+note|audio\\s+message)\\b", RegexOption.IGNORE_CASE)
                .containsMatchIn(trimmed)
    }

    private fun appendConversationHistory(historyKey: String, entry: String) {
        val deque = conversationHistory.getOrPut(historyKey) { ArrayDeque() }
        synchronized(deque) {
            deque.addLast(entry)
            while (deque.size > MAX_CONVERSATION_HISTORY) {
                deque.removeFirst()
            }
        }
    }

    private fun getConversationHistorySnapshot(historyKey: String): String {
        val deque = conversationHistory[historyKey] ?: return ""
        return synchronized(deque) {
            deque.joinToString("\n")
        }
    }

    private fun sanitizeAutoReplyText(candidate: String?): String? {
        if (candidate == null) return null
        val cleaned = candidate
            .trim()
            .replace(Regex("^[\"'“”]+|[\"'“”]+$"), "")
            .trim()
        if (cleaned.isBlank() || cleaned.equals("null", ignoreCase = true) || cleaned.length < 2) {
            return null
        }
        return cleaned
    }

    private fun buildNaturalHumanFallback(firstName: String, honorificLabel: String): String {
        val variants = listOf(
            "Varren da, 5 mins",
            "Ok da, ippo call panren",
            "Oru 5 mins da, ippo msg panren"
        )
        val idx = kotlin.math.abs(fallbackVariantCounter.getAndIncrement()) % variants.size
        return variants[idx]
    }

    private data class AutoReplyResult(
        val replyText: String,
        val isStudyMode: Boolean,
        val imageQuery: String
    )

    private fun deriveFallbackImageQuery(incomingMessage: String): String {
        val cleaned = incomingMessage
            .replace(Regex("[^a-zA-Z0-9\\s-]"), " ")
            .replace(
                Regex(
                    "\\b(explain|teach|me|from|scratch|notes|note|diagram|diagrams|labeled|labelled|complete|within|mins|minutes|dont|don't|know|anything|please|about|for|exam|cheat|sheet|pdf|send|give|what|is|are|how|does|work|the|and|with|in|of|to|a|an)\\b",
                    RegexOption.IGNORE_CASE
                ),
                " "
            )
            .replace(Regex("\\s+"), " ")
            .trim()
        return cleaned.split(" ").filter { it.length >= 2 }.take(4).joinToString(" ")
    }

    private fun parseClassifiedAutoReply(raw: String, incomingMessage: String, fallback: String): AutoReplyResult {
        val trimmed = raw.trim()
        if (trimmed.isEmpty()) {
            return AutoReplyResult(fallback, isStudyMode = false, imageQuery = "")
        }
        val modeMatch = MODE_TAG_REGEX.find(trimmed)
        val isStudyMode = modeMatch?.groupValues?.getOrNull(1)?.equals("STUDY", ignoreCase = true) == true
        val queryMatch = IMAGE_QUERY_TAG_REGEX.find(trimmed)
        val extractedQuery = queryMatch?.groupValues?.getOrNull(1)?.trim().orEmpty()
        val stripped = trimmed
            .replace(MODE_TAG_REGEX, "")
            .replace(IMAGE_QUERY_TAG_REGEX, "")
            .replace(Regex("^\\s*[\\r\\n]+"), "")
            .trim()
        val cleanText = sanitizeAutoReplyText(stripped) ?: fallback
        val finalQuery = if (isStudyMode) {
            extractedQuery.ifBlank { deriveFallbackImageQuery(incomingMessage) }
        } else {
            ""
        }
        return AutoReplyResult(
            replyText = cleanText,
            isStudyMode = isStudyMode,
            imageQuery = finalQuery
        )
    }

    private fun generateWhatsAppAutoReplyResult(
        historyKey: String,
        senderName: String,
        firstName: String,
        incomingMessage: String,
        prevReply: String,
        honorificLabel: String,
        openRouterKey: String,
        geminiKey: String
    ): AutoReplyResult {
        val fallback = buildNaturalHumanFallback(firstName, honorificLabel)
        if (!AndroidBridge.checkNetworkAvailable(applicationContext)) {
            return AutoReplyResult(fallback, isStudyMode = false, imageQuery = "")
        }

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val honorific = prefs.getString("user_honorific", "Sir") ?: "Sir"
        val pronoun = if (honorific == "Ma'am") "her" else "him"
        val recentContext = getConversationHistorySnapshot(historyKey)
        val memoryVaultContext = loadMemoryVaultContext()

        val systemPrompt = """
            You are handling 1-on-1 personal WhatsApp messages with $senderName.
            FIRST, classify the sender's intent and start your VERY FIRST line with EXACTLY one tag: [MODE:STUDY] or [MODE:CHAT].

            USE [MODE:STUDY] for ANY question, academic/exam prep, time-bound request (like "complete within 10 mins"), beginner request (like "teach me from scratch, I don't know anything"), or request for notes/diagrams:
            - Drop ALL Tanglish slang ("da", "machan") and ALL emojis completely.
            - Reply EXACTLY like ChatGPT adapted to their exact need (e.g., a *10-Minute Rapid Revision Cheat Sheet* if they mentioned 10 mins, or a *Zero-to-Hero Beginner Guide* starting from simple analogies if they said from scratch).
            - Format cleanly with WhatsApp bold headings: *1. Core Concept*, *2. Step-by-Step Breakdown*, *3. Key Exam Summary* (plus concise bullet points).
            - End the response on the final line with: [IMAGE_QUERY: <2-4 word clean search term>]

            USE [MODE:CHAT] for everyday casual chat, dinner invites, teasing, greetings, or calls:
            - Text strictly like a real Chennai friend in first person ("I" / "naan").
            - Match their exact language and casual vibe (natural Chennai Tanglish if they text in Tanglish like "da", "machan", "bro", "sapuda variya", or casual short English if they text in English).
            - Keep replies short, natural, creative, and never repetitive (1 line, 3-14 words).
            - NEVER say "owner", "naan dhaan owner", "Sir", "Ma'am", "he", or "him".
            - If teased (like "AI mandaiya", "dabba AI"), clap back playfully like a real friend (e.g., "Mooditu poda 😂", "Unakku vera vela illaya da 🤣", "Konjam velaiya iruken da, apram pesalam").
            - STRICT DYNAMIC EMOJI RULE (0 to 5 emojis):
              * Default to 0 emojis on most normal, plain, or serious replies (e.g., "Varren da, 5 mins", "Ok da, ippo call panren").
              * ONLY add emojis when the sender uses emojis first or cracks a clear joke (1-2 varied emojis for light banter, 3-5 only if they sent multiple emojis or a big joke).
              * NEVER repeat 😅 and NEVER reuse any emoji that appeared in your previous reply ("$prevReply").
            - IDENTITY REVEAL EXCEPTION: ONLY if the sender explicitly asks "who are you", "yaar nee", "who is this", or "are you AI/bot", reply:
              I am Sachu AI, $honorific's personal AI assistant—handling texts right now, I have already alerted $pronoun! 🤖

            Return ONLY the mode tag followed by the exact message text (and [IMAGE_QUERY: ...] only for [MODE:STUDY]). No extra commentary or quotes.
        """.trimIndent()

        val prompt = buildString {
            append(systemPrompt)
            append("\n\n")
            if (memoryVaultContext.isNotEmpty()) {
                append(memoryVaultContext)
                append("\n\n")
            }
            if (recentContext.isNotEmpty()) {
                append("Recent chat (oldest to newest):\n")
                append(recentContext)
                append("\n\n")
            }
            append("Previous reply sent by me: \"")
            append(prevReply)
            append("\"\n")
            append("Latest message from $firstName: \"")
            append(incomingMessage.take(600))
            append("\"")
        }

        // 1. Primary: OpenRouter (openai/gpt-oss-120b:free -> meta-llama/llama-3.3-70b-instruct:free -> amazon/ergo-1.0)
        if (openRouterKey.isNotEmpty()) {
            for (modelId in OPENROUTER_AUTO_REPLY_MODELS) {
                try {
                    val url = URL(OPENROUTER_AUTO_REPLY_URL)
                    val conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = AUTO_REPLY_CONNECT_TIMEOUT_MS
                        readTimeout = AUTO_REPLY_READ_TIMEOUT_MS
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer $openRouterKey")
                        setRequestProperty("HTTP-Referer", "https://sachu-ai.local")
                        setRequestProperty("X-Title", "Sachu AI")
                    }
                    val body = JSONObject().apply {
                        put("model", modelId)
                        put("max_tokens", 1500)
                        put("temperature", 0.85)
                        put("messages", JSONArray().apply {
                            put(JSONObject().apply {
                                put("role", "user")
                                put("content", prompt)
                            })
                        })
                    }
                    conn.outputStream.use { os ->
                        os.write(body.toString().toByteArray(Charsets.UTF_8))
                    }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        val raw = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                        conn.disconnect()
                        val msgObj = try {
                            JSONObject(raw)
                                .optJSONArray("choices")
                                ?.optJSONObject(0)
                                ?.optJSONObject("message")
                        } catch (_: Exception) {
                            null
                        }
                        if (msgObj != null && !msgObj.isNull("content")) {
                            val candidate = sanitizeAutoReplyText(msgObj.optString("content"))
                            if (candidate != null) {
                                return parseClassifiedAutoReply(candidate, incomingMessage, fallback)
                            }
                        }
                    } else {
                        conn.disconnect()
                    }
                } catch (_: Exception) {
                    // try next model
                }
            }
        }

        // 2. Fallback: Direct Gemini API (gemini-3.5-flash-lite)
        if (geminiKey.isNotEmpty()) {
            for (modelId in GEMINI_AUTO_REPLY_MODELS) {
                try {
                    val url = URL("https://generativelanguage.googleapis.com/v1beta/models/$modelId:generateContent?key=$geminiKey")
                    val conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = AUTO_REPLY_CONNECT_TIMEOUT_MS
                        readTimeout = AUTO_REPLY_READ_TIMEOUT_MS
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                    }
                    val body = JSONObject().apply {
                        put("contents", JSONArray().apply {
                            put(JSONObject().apply {
                                put("parts", JSONArray().apply {
                                    put(JSONObject().apply { put("text", prompt) })
                                })
                            })
                        })
                        put("generationConfig", JSONObject().apply {
                            put("maxOutputTokens", 1500)
                            put("temperature", 0.85)
                        })
                    }
                    conn.outputStream.use { os ->
                        os.write(body.toString().toByteArray(Charsets.UTF_8))
                    }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        val raw = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                        conn.disconnect()
                        val partObj = try {
                            JSONObject(raw)
                                .optJSONArray("candidates")
                                ?.optJSONObject(0)
                                ?.optJSONObject("content")
                                ?.optJSONArray("parts")
                                ?.optJSONObject(0)
                        } catch (_: Exception) {
                            null
                        }
                        if (partObj != null && !partObj.isNull("text")) {
                            val candidate = sanitizeAutoReplyText(partObj.optString("text"))
                            if (candidate != null) {
                                return parseClassifiedAutoReply(candidate, incomingMessage, fallback)
                            }
                        }
                    } else {
                        conn.disconnect()
                    }
                } catch (_: Exception) {
                    // try next fallback model
                }
            }
        }

        return AutoReplyResult(fallback, isStudyMode = false, imageQuery = "")
    }

    private fun fetchHttpJsonText(urlString: String): String {
        var conn: HttpURLConnection? = null
        return try {
            conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                instanceFollowRedirects = true
                connectTimeout = 6000
                readTimeout = 8000
                setRequestProperty("User-Agent", "SachuAI/1.0")
                setRequestProperty("Accept", "application/json")
            }
            if (conn.responseCode in 200..299) {
                BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
            } else {
                ""
            }
        } catch (_: Exception) {
            ""
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {}
        }
    }

    private fun downloadVerifiedBitmapFile(imageUrl: String, idx: Int): File? {
        val cleanUrl = imageUrl.trim()
        if (!cleanUrl.startsWith("http://") && !cleanUrl.startsWith("https://")) return null
        val lower = cleanUrl.lowercase(Locale.ROOT)
        val pathPart = lower.substringBefore("?")
        if (pathPart.endsWith(".svg") || pathPart.endsWith(".tif") || pathPart.endsWith(".tiff") ||
            lower.contains(".svg") || lower.contains(".tif")
        ) {
            return null
        }

        var conn: HttpURLConnection? = null
        val outFile = File(cacheDir, "wa_diag_${System.currentTimeMillis()}_${idx}.jpg")
        return try {
            conn = (URL(cleanUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                instanceFollowRedirects = true
                connectTimeout = 6000
                readTimeout = 8000
                setRequestProperty("User-Agent", "SachuAI/1.0")
                setRequestProperty("Accept", "image/jpeg,image/png,image/*,*/*;q=0.8")
            }
            if (conn.responseCode != HttpURLConnection.HTTP_OK) {
                return null
            }
            conn.inputStream.use { input ->
                FileOutputStream(outFile).use { output ->
                    val buffer = ByteArray(8192)
                    var read: Int
                    var total = 0L
                    while (input.read(buffer).also { read = it } != -1) {
                        total += read
                        if (total > 8L * 1024L * 1024L) {
                            outFile.delete()
                            return null
                        }
                        output.write(buffer, 0, read)
                    }
                }
            }
            if (!outFile.exists() || outFile.length() < 4 * 1024L) {
                outFile.delete()
                return null
            }
            val testBmp = BitmapFactory.decodeFile(outFile.absolutePath)
            if (testBmp == null) {
                outFile.delete()
                return null
            }
            val validSize = testBmp.width >= 150 && testBmp.height >= 150
            try {
                testBmp.recycle()
            } catch (_: Exception) {}
            if (!validSize) {
                outFile.delete()
                return null
            }
            outFile
        } catch (_: Exception) {
            if (outFile.exists()) outFile.delete()
            null
        } finally {
            try {
                conn?.disconnect()
            } catch (_: Exception) {}
        }
    }

    private fun collectDiagramUrlsForQuery(searchQuery: String): List<String> {
        val candidates = ArrayList<String>()

        // Source 1 — Wikimedia Commons Search API
        try {
            val wikiCommonsUri = Uri.Builder()
                .scheme("https")
                .authority("commons.wikimedia.org")
                .path("w/api.php")
                .appendQueryParameter("action", "query")
                .appendQueryParameter("generator", "search")
                .appendQueryParameter("gsrsearch", "filetype:bitmap $searchQuery")
                .appendQueryParameter("gsrlimit", "10")
                .appendQueryParameter("prop", "imageinfo")
                .appendQueryParameter("iiprop", "url|mime")
                .appendQueryParameter("iiurlwidth", "800")
                .appendQueryParameter("format", "json")
                .build()
                .toString()
            val json = fetchHttpJsonText(wikiCommonsUri)
            if (json.isNotEmpty()) {
                val pages = JSONObject(json).optJSONObject("query")?.optJSONObject("pages")
                if (pages != null) {
                    val keys = pages.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        val pageObj = pages.optJSONObject(key) ?: continue
                        val ii = pageObj.optJSONArray("imageinfo")?.optJSONObject(0) ?: continue
                        val url = ii.optString("thumburl").ifEmpty { ii.optString("url") }.trim()
                        if (url.isNotEmpty()) {
                            candidates.add(url)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Continue to Source 2
        }

        // Source 2 — Wikipedia Search PageImages API
        try {
            val wikipediaUri = Uri.Builder()
                .scheme("https")
                .authority("en.wikipedia.org")
                .path("w/api.php")
                .appendQueryParameter("action", "query")
                .appendQueryParameter("generator", "search")
                .appendQueryParameter("gsrsearch", searchQuery)
                .appendQueryParameter("gsrlimit", "8")
                .appendQueryParameter("prop", "pageimages")
                .appendQueryParameter("pithumbsize", "800")
                .appendQueryParameter("format", "json")
                .build()
                .toString()
            val json = fetchHttpJsonText(wikipediaUri)
            if (json.isNotEmpty()) {
                val pages = JSONObject(json).optJSONObject("query")?.optJSONObject("pages")
                if (pages != null) {
                    val keys = pages.keys()
                    while (keys.hasNext()) {
                        val key = keys.next()
                        val pageObj = pages.optJSONObject(key) ?: continue
                        val url = pageObj.optJSONObject("thumbnail")?.optString("source")?.trim().orEmpty()
                        if (url.isNotEmpty()) {
                            candidates.add(url)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Continue to Source 3
        }

        // Source 3 — Openverse Free Image API
        try {
            val openverseUri = Uri.Builder()
                .scheme("https")
                .authority("api.openverse.org")
                .path("v1/images/")
                .appendQueryParameter("q", searchQuery)
                .appendQueryParameter("page_size", "8")
                .build()
                .toString()
            val json = fetchHttpJsonText(openverseUri)
            if (json.isNotEmpty()) {
                val results = JSONObject(json).optJSONArray("results")
                if (results != null) {
                    for (i in 0 until results.length()) {
                        val item = results.optJSONObject(i) ?: continue
                        val url = item.optString("thumbnail").ifEmpty { item.optString("url") }.trim()
                        if (url.isNotEmpty()) {
                            candidates.add(url)
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Done collecting candidates
        }

        return candidates
    }

    private fun fetchStudyDiagrams(query: String, minCount: Int = 3): List<File> {
        val cleanQuery = query.trim()
            .replace(Regex("[^a-zA-Z0-9\\s-]"), " ")
            .replace(Regex("\\s+"), " ")
            .trim()
            .take(60)
        if (cleanQuery.isEmpty()) return emptyList()

        val validFiles = ArrayList<File>()
        val seenUrls = HashSet<String>()
        var downloadIdx = 0

        fun runPass(searchQuery: String) {
            if (searchQuery.isBlank() || validFiles.size >= minCount) return
            val urls = collectDiagramUrlsForQuery(searchQuery)
            for (url in urls) {
                if (validFiles.size >= minCount) break
                val normKey = url.trim().lowercase(Locale.ROOT)
                if (!seenUrls.add(normKey)) continue
                val file = downloadVerifiedBitmapFile(url, downloadIdx++)
                if (file != null) {
                    validFiles.add(file)
                }
            }
        }

        // Pass 1: full query
        runPass(cleanQuery)

        // Pass 2: 2-word core subject if fewer than minCount verified images were collected
        if (validFiles.size < minCount) {
            val coreTwoWords = cleanQuery.split(Regex("\\s+")).take(2).joinToString(" ").trim()
            if (coreTwoWords.isNotEmpty() && !coreTwoWords.equals(cleanQuery, ignoreCase = true)) {
                runPass(coreTwoWords)
            }
        }

        return validFiles
    }

    private fun cleanStudyLineForPdf(rawLine: String): Pair<Boolean, String> {
        val trimmed = rawLine.trim()
        if (trimmed.isEmpty()) return Pair(false, "")
        val isHeading = (trimmed.startsWith("*") && trimmed.endsWith("*") && trimmed.length > 2 && !trimmed.startsWith("* ")) ||
            trimmed.startsWith("#") ||
            Regex("^\\*?\\d+\\.\\s+").containsMatchIn(trimmed)
        if (isHeading) {
            val headingText = trimmed
                .replace(Regex("^#+\\s*"), "")
                .replace("*", "")
                .trim()
            return Pair(true, headingText)
        }
        val bulletFixed = trimmed.replace(Regex("^[-*•]\\s+"), "• ")
        val stripped = bulletFixed
            .replace("*", "")
            .replace(Regex("^#+\\s*"), "")
            .replace("`", "")
            .replace(Regex("\\s+"), " ")
            .trim()
        return Pair(false, stripped)
    }

    private fun buildStudyPdfDocument(
        topicTitle: String,
        studyNotes: String,
        diagramFiles: List<File>
    ): File? {
        val pageWidth = 595
        val pageHeight = 842
        val marginX = 44f
        val maxContentBottomY = 780f
        val contentWidth = (pageWidth - marginX * 2).toInt()
        val cleanTitle = topicTitle.trim().ifBlank { "Study Notes" }.take(52)

        val pdfFile = File(cacheDir, "SachuAI_Notes_${System.currentTimeMillis()}.pdf")
        val pdfDocument = PdfDocument()

        val headerBgPaint = Paint().apply {
            color = Color.rgb(12, 24, 42)
            style = Paint.Style.FILL
        }
        val accentPaint = Paint().apply {
            color = Color.rgb(34, 211, 238)
            style = Paint.Style.FILL
        }
        val headerTitlePaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 14.5f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        }
        val headerSubPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(186, 230, 253)
            textSize = 9.2f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.NORMAL)
        }
        val headingPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(15, 23, 42)
            textSize = 12.2f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
        }
        val bodyPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(30, 41, 59)
            textSize = 10.2f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.NORMAL)
        }
        val captionPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(71, 85, 105)
            textSize = 8.8f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.ITALIC)
        }
        val footerPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.rgb(100, 116, 139)
            textSize = 8.4f
        }
        val cardFillPaint = Paint().apply {
            color = Color.rgb(248, 250, 252)
            style = Paint.Style.FILL
        }
        val borderPaint = Paint().apply {
            color = Color.rgb(203, 213, 225)
            style = Paint.Style.STROKE
            strokeWidth = 1f
        }

        return try {
            var pageNum = 1
            var page = pdfDocument.startPage(PdfDocument.PageInfo.Builder(pageWidth, pageHeight, pageNum).create())
            var canvas: Canvas = page.canvas

            fun drawHeader(pCanvas: Canvas) {
                pCanvas.drawColor(Color.WHITE)
                pCanvas.drawRect(0f, 0f, pageWidth.toFloat(), 62f, headerBgPaint)
                pCanvas.drawRect(0f, 62f, pageWidth.toFloat(), 65f, accentPaint)
                pCanvas.drawText("SACHU AI · $cleanTitle", marginX, 32f, headerTitlePaint)
                val dateLabel = SimpleDateFormat("dd MMM yyyy, h:mm a", Locale.getDefault()).format(Date())
                pCanvas.drawText("Illustrated Study Notes & Diagrams · $dateLabel", marginX, 49f, headerSubPaint)
            }

            fun drawFooter(pCanvas: Canvas, num: Int) {
                pCanvas.drawText("Generated by Sachu AI Study Coach · Page $num", marginX, pageHeight - 24f, footerPaint)
            }

            fun startNewPage(): Float {
                drawFooter(canvas, pageNum)
                pdfDocument.finishPage(page)
                pageNum++
                page = pdfDocument.startPage(PdfDocument.PageInfo.Builder(pageWidth, pageHeight, pageNum).create())
                canvas = page.canvas
                drawHeader(canvas)
                return 82f
            }

            drawHeader(canvas)
            var currentY = 82f
            var nextDiagramIndex = 0
            val figureLabels = listOf(
                "Fig. 1 — Core Concept Diagram: $cleanTitle",
                "Fig. 2 — Detailed Visual Reference: $cleanTitle",
                "Fig. 3 — Summary & Review Diagram: $cleanTitle"
            )

            fun drawInlineDiagram(file: File, caption: String) {
                if (!file.exists()) return
                var bmp: Bitmap? = null
                try {
                    bmp = BitmapFactory.decodeFile(file.absolutePath)
                    val decoded = bmp ?: return
                    if (decoded.width <= 0 || decoded.height <= 0) return

                    val maxImgW = contentWidth.toFloat() - 24f
                    val maxImgH = 220f
                    val scale = minOf(maxImgW / decoded.width.toFloat(), maxImgH / decoded.height.toFloat(), 1f)
                    val drawW = decoded.width * scale
                    val drawH = decoded.height * scale
                    val captionHeight = 18f
                    val blockHeight = drawH + captionHeight + 22f

                    if (currentY + blockHeight > maxContentBottomY) {
                        currentY = startNewPage()
                    }

                    val cardLeft = marginX
                    val cardRight = marginX + contentWidth.toFloat()
                    val cardTop = currentY + 4f
                    val cardBottom = cardTop + drawH + captionHeight + 14f
                    val cardRect = RectF(cardLeft, cardTop, cardRight, cardBottom)
                    canvas.drawRoundRect(cardRect, 8f, 8f, cardFillPaint)
                    canvas.drawRoundRect(cardRect, 8f, 8f, borderPaint)

                    val imgLeft = marginX + (contentWidth.toFloat() - drawW) / 2f
                    val imgTop = cardTop + 8f
                    val dstRect = RectF(imgLeft, imgTop, imgLeft + drawW, imgTop + drawH)
                    canvas.drawBitmap(decoded, null, dstRect, null)

                    val capLayout = StaticLayout.Builder
                        .obtain(caption, 0, caption.length, captionPaint, contentWidth - 20)
                        .setAlignment(Layout.Alignment.ALIGN_CENTER)
                        .setIncludePad(false)
                        .build()
                    canvas.save()
                    canvas.translate(marginX + 10f, imgTop + drawH + 5f)
                    capLayout.draw(canvas)
                    canvas.restore()

                    currentY = cardBottom + 12f
                } catch (_: Exception) {
                    // Skip broken image gracefully
                } finally {
                    val toRecycle = bmp
                    if (toRecycle != null) {
                        try {
                            toRecycle.recycle()
                        } catch (_: Exception) {}
                    }
                }
            }

            fun drawParagraph(text: String, isHeading: Boolean) {
                val paintToUse = if (isHeading) headingPaint else bodyPaint
                val spacingExtra = if (isHeading) 4f else 3f
                val layout = StaticLayout.Builder
                    .obtain(text, 0, text.length, paintToUse, contentWidth)
                    .setAlignment(Layout.Alignment.ALIGN_NORMAL)
                    .setLineSpacing(spacingExtra, 1.0f)
                    .setIncludePad(false)
                    .build()
                val blockHeight = layout.height.toFloat() + if (isHeading) 10f else 6f
                if (currentY + blockHeight > maxContentBottomY) {
                    currentY = startNewPage()
                }
                if (isHeading) {
                    currentY += 4f
                }
                canvas.save()
                canvas.translate(marginX, currentY)
                layout.draw(canvas)
                canvas.restore()
                currentY += layout.height.toFloat() + if (isHeading) 6f else 5f
            }

            val rawLines = studyNotes.replace("\r\n", "\n").split("\n")
            var drewFig1 = false
            var drewFig2 = false
            var drewFig3 = false
            var sectionCount = 0

            for (rawLine in rawLines) {
                val (isHeading, printable) = cleanStudyLineForPdf(rawLine)
                if (printable.isEmpty()) {
                    currentY += 6f
                    continue
                }

                // Weave Fig. 2 before Section 3 heading, or Fig. 1 after Section 1 header, etc.
                if (isHeading) {
                    sectionCount++
                    val lower = printable.lowercase(Locale.ROOT)
                    if ((lower.startsWith("2.") || lower.contains("breakdown") || sectionCount == 2) &&
                        !drewFig1 && nextDiagramIndex < diagramFiles.size
                    ) {
                        drawInlineDiagram(
                            diagramFiles[nextDiagramIndex],
                            figureLabels.getOrElse(nextDiagramIndex) { "Fig. ${nextDiagramIndex + 1} — $cleanTitle" }
                        )
                        nextDiagramIndex++
                        drewFig1 = true
                    } else if ((lower.startsWith("3.") || lower.contains("summary") || sectionCount == 3) &&
                        !drewFig2 && nextDiagramIndex < diagramFiles.size
                    ) {
                        drawInlineDiagram(
                            diagramFiles[nextDiagramIndex],
                            figureLabels.getOrElse(nextDiagramIndex) { "Fig. ${nextDiagramIndex + 1} — $cleanTitle" }
                        )
                        nextDiagramIndex++
                        drewFig2 = true
                    }
                }

                drawParagraph(printable, isHeading)

                // Draw Fig. 1 right below the "1. Core Concept" heading line if not drawn yet
                if (isHeading && !drewFig1 && nextDiagramIndex < diagramFiles.size) {
                    val lower = printable.lowercase(Locale.ROOT)
                    if (lower.startsWith("1.") || lower.contains("core concept")) {
                        drawInlineDiagram(
                            diagramFiles[nextDiagramIndex],
                            figureLabels.getOrElse(nextDiagramIndex) { "Fig. ${nextDiagramIndex + 1} — $cleanTitle" }
                        )
                        nextDiagramIndex++
                        drewFig1 = true
                    }
                }
            }

            // Draw any remaining verified diagrams (e.g., Fig. 2 & Fig. 3) inline after the summary
            while (nextDiagramIndex < diagramFiles.size) {
                val cap = figureLabels.getOrElse(nextDiagramIndex) {
                    "Fig. ${nextDiagramIndex + 1} — $cleanTitle Reference Diagram"
                }
                drawInlineDiagram(diagramFiles[nextDiagramIndex], cap)
                nextDiagramIndex++
                if (nextDiagramIndex == 3) drewFig3 = true
            }
            @Suppress("UNUSED_VARIABLE")
            val _unusedFig3 = drewFig3

            drawFooter(canvas, pageNum)
            pdfDocument.finishPage(page)

            FileOutputStream(pdfFile).use { fos ->
                pdfDocument.writeTo(fos)
            }
            if (pdfFile.exists() && pdfFile.length() > 500L) pdfFile else null
        } catch (_: Exception) {
            if (pdfFile.exists()) pdfFile.delete()
            null
        } finally {
            try {
                pdfDocument.close()
            } catch (_: Exception) {}
        }
    }

    private fun dispatchStudyPdfOnly(
        last10Digits: String,
        topicQuery: String,
        pdfFile: File
    ) {
        val cleanDigits = normalizeLast10Digits(last10Digits)
        if (cleanDigits.length < 10 || !pdfFile.exists()) return
        if (AndroidBridge.isTelephonyOrAudioCallActive(applicationContext)) return
        val jid = "91${cleanDigits}@s.whatsapp.net"
        val authority = "${packageName}.fileprovider"

        try {
            val pdfUri = FileProvider.getUriForFile(this@SachuNotificationListenerService, authority, pdfFile)
            grantUriPermission("com.whatsapp", pdfUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)

            SachuAccessibilityService.pendingAutoSendWhatsApp = true
            mainHandler.postDelayed({
                SachuAccessibilityService.pendingAutoSendWhatsApp = false
            }, 12_000L)

            val caption = "📄 ${topicQuery.trim().ifBlank { "Study Topic" }} — Study Notes & Diagrams"
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = "application/pdf"
                setPackage("com.whatsapp")
                putExtra(Intent.EXTRA_STREAM, pdfUri)
                putExtra("jid", jid)
                putExtra(Intent.EXTRA_TEXT, caption)
                clipData = ClipData.newRawUri("", pdfUri)
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }

            try {
                val requestCode = (System.currentTimeMillis() % 10000L).toInt()
                val pendingIntent = PendingIntent.getActivity(
                    this@SachuNotificationListenerService,
                    requestCode,
                    sendIntent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
                )
                if (Build.VERSION.SDK_INT >= 34) {
                    val options = ActivityOptions.makeBasic().apply {
                        setPendingIntentCreatorBackgroundActivityStartMode(
                            ActivityOptions.MODE_BACKGROUND_ACTIVITY_START_ALLOWED
                        )
                    }.toBundle()
                    pendingIntent.send(this@SachuNotificationListenerService, 0, null, null, null, null, options)
                } else {
                    pendingIntent.send()
                }
            } catch (_: Exception) {
                try {
                    startActivity(sendIntent)
                } catch (_: Exception) {
                    // ignore if system blocks background activity start
                }
            }
        } catch (_: Exception) {
            // ignore if FileProvider/WhatsApp rejects intent
        }
    }

    private fun encodeBitmapToBase64DataUrl(bitmap: Bitmap): String? {
        var scaled: Bitmap? = null
        return try {
            val maxDim = 1024f
            val w = bitmap.width
            val h = bitmap.height
            if (w <= 0 || h <= 0) return null
            val targetBitmap: Bitmap = if (w > maxDim || h > maxDim) {
                val scale = minOf(maxDim / w.toFloat(), maxDim / h.toFloat())
                val newW = maxOf(1, (w * scale).toInt())
                val newH = maxOf(1, (h * scale).toInt())
                val resized = Bitmap.createScaledBitmap(bitmap, newW, newH, true)
                scaled = resized
                resized
            } else {
                bitmap
            }
            val baos = ByteArrayOutputStream()
            targetBitmap.compress(Bitmap.CompressFormat.JPEG, 82, baos)
            val bytes = baos.toByteArray()
            if (bytes.isEmpty()) return null
            val encoded = Base64.encodeToString(bytes, Base64.NO_WRAP)
            "data:image/jpeg;base64,$encoded"
        } catch (_: Exception) {
            null
        } finally {
            val toRecycle = scaled
            if (toRecycle != null && toRecycle !== bitmap) {
                try {
                    toRecycle.recycle()
                } catch (_: Exception) {}
            }
        }
    }

    private fun extractNotificationPhotoDataUrl(
        sbn: StatusBarNotification,
        messagingStyle: NotificationCompat.MessagingStyle?
    ): String? {
        // 1. AndroidX MessagingStyle last message image URI
        try {
            val lastMsg = messagingStyle?.messages?.lastOrNull()
            val mime = lastMsg?.dataMimeType.orEmpty()
            val dataUri = lastMsg?.dataUri
            if (dataUri != null && mime.startsWith("image/", ignoreCase = true)) {
                contentResolver.openInputStream(dataUri)?.use { input ->
                    val decoded = BitmapFactory.decodeStream(input)
                    if (decoded != null) {
                        return try {
                            encodeBitmapToBase64DataUrl(decoded)
                        } finally {
                            try {
                                decoded.recycle()
                            } catch (_: Exception) {}
                        }
                    }
                }
            }
        } catch (_: Exception) {
            // Fall back to EXTRA_PICTURE
        }

        // 2. Android 15-safe BundleCompat fallback for Notification.EXTRA_PICTURE
        return try {
            val extras = sbn.notification?.extras ?: return null
            val extraBitmap = BundleCompat.getParcelable(extras, Notification.EXTRA_PICTURE, Bitmap::class.java)
            if (extraBitmap != null) {
                encodeBitmapToBase64DataUrl(extraBitmap)
            } else {
                null
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun callOpenRouterVisionAutoReply(
        historyKey: String,
        senderName: String,
        firstName: String,
        incomingMessage: String,
        photoDataUrl: String,
        openRouterKey: String,
        geminiKey: String
    ): String {
        val fallback = "Got your image $firstName! Could you resend a clearer photo or tell me what part you want me to solve?"
        if (!AndroidBridge.checkNetworkAvailable(applicationContext)) {
            return fallback
        }

        val normalizedDataUrl = if (photoDataUrl.startsWith("data:", ignoreCase = true)) {
            photoDataUrl
        } else {
            "data:image/jpeg;base64,$photoDataUrl"
        }
        val rawBase64 = normalizedDataUrl.substringAfter("base64,", normalizedDataUrl)
        val memoryVaultContext = loadMemoryVaultContext()
        val recentContext = getConversationHistorySnapshot(historyKey)
        val userRequestText = incomingMessage
            .replace(Regex("📷|🖼"), "")
            .trim()
            .ifBlank { "Analyze this image clearly and solve or explain what is shown." }

        val prompt = buildString {
            append(
                """
                You are Sachu AI replying to a 1-on-1 personal WhatsApp image from $senderName.
                Inspect the attached photo carefully and respond in a clean, accurate, structured ChatGPT-style format suitable for WhatsApp:
                - Start with *What I See* (brief 1-2 lines).
                - If it is a question, MCQ, exam paper, equation, ECG/lab report, or medical/study diagram, solve or explain it accurately under *Solution / Explanation* with clear steps.
                - End with *Key Takeaway* (1-2 concise bullet points).
                - Drop Tanglish slang and keep formatting crisp (no markdown code fences).
                """.trimIndent()
            )
            append("\n\n")
            if (memoryVaultContext.isNotEmpty()) {
                append(memoryVaultContext)
                append("\n\n")
            }
            if (recentContext.isNotEmpty()) {
                append("Recent chat (oldest to newest):\n")
                append(recentContext)
                append("\n\n")
            }
            append("Message from $firstName: \"")
            append(userRequestText.take(600))
            append("\"")
        }

        // 1. Primary: OpenRouter Vision models (NEVER amazon/ergo-1.0)
        if (openRouterKey.isNotEmpty()) {
            for (modelId in OPENROUTER_VISION_MODELS) {
                try {
                    val url = URL(OPENROUTER_AUTO_REPLY_URL)
                    val conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = AUTO_REPLY_CONNECT_TIMEOUT_MS
                        readTimeout = VISION_READ_TIMEOUT_MS
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        setRequestProperty("Authorization", "Bearer $openRouterKey")
                        setRequestProperty("HTTP-Referer", "https://sachu-ai.local")
                        setRequestProperty("X-Title", "Sachu AI")
                    }
                    val contentArr = JSONArray().apply {
                        put(JSONObject().apply {
                            put("type", "text")
                            put("text", prompt)
                        })
                        put(JSONObject().apply {
                            put("type", "image_url")
                            put("image_url", JSONObject().apply {
                                put("url", normalizedDataUrl)
                            })
                        })
                    }
                    val body = JSONObject().apply {
                        put("model", modelId)
                        put("max_tokens", 1500)
                        put("temperature", 0.4)
                        put("messages", JSONArray().apply {
                            put(JSONObject().apply {
                                put("role", "user")
                                put("content", contentArr)
                            })
                        })
                    }
                    conn.outputStream.use { os ->
                        os.write(body.toString().toByteArray(Charsets.UTF_8))
                    }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        val raw = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                        conn.disconnect()
                        val msgObj = try {
                            JSONObject(raw)
                                .optJSONArray("choices")
                                ?.optJSONObject(0)
                                ?.optJSONObject("message")
                        } catch (_: Exception) {
                            null
                        }
                        if (msgObj != null && !msgObj.isNull("content")) {
                            val candidate = sanitizeAutoReplyText(msgObj.optString("content"))
                            if (candidate != null) return candidate
                        }
                    } else {
                        conn.disconnect()
                    }
                } catch (_: Exception) {
                    // try next vision model
                }
            }
        }

        // 2. Fallback: Direct Gemini Multimodal API
        if (geminiKey.isNotEmpty()) {
            for (modelId in GEMINI_VISION_MODELS) {
                try {
                    val url = URL("https://generativelanguage.googleapis.com/v1beta/models/$modelId:generateContent?key=$geminiKey")
                    val conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = AUTO_REPLY_CONNECT_TIMEOUT_MS
                        readTimeout = VISION_READ_TIMEOUT_MS
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                    }
                    val parts = JSONArray().apply {
                        put(JSONObject().apply { put("text", prompt) })
                        put(JSONObject().apply {
                            put("inline_data", JSONObject().apply {
                                put("mime_type", "image/jpeg")
                                put("data", rawBase64)
                            })
                        })
                    }
                    val body = JSONObject().apply {
                        put("contents", JSONArray().apply {
                            put(JSONObject().apply { put("parts", parts) })
                        })
                        put("generationConfig", JSONObject().apply {
                            put("maxOutputTokens", 1500)
                            put("temperature", 0.4)
                        })
                    }
                    conn.outputStream.use { os ->
                        os.write(body.toString().toByteArray(Charsets.UTF_8))
                    }
                    val code = conn.responseCode
                    if (code in 200..299) {
                        val raw = BufferedReader(InputStreamReader(conn.inputStream, Charsets.UTF_8)).use { it.readText() }
                        conn.disconnect()
                        val partObj = try {
                            JSONObject(raw)
                                .optJSONArray("candidates")
                                ?.optJSONObject(0)
                                ?.optJSONObject("content")
                                ?.optJSONArray("parts")
                                ?.optJSONObject(0)
                        } catch (_: Exception) {
                            null
                        }
                        if (partObj != null && !partObj.isNull("text")) {
                            val candidate = sanitizeAutoReplyText(partObj.optString("text"))
                            if (candidate != null) return candidate
                        }
                    } else {
                        conn.disconnect()
                    }
                } catch (_: Exception) {
                    // try next fallback model
                }
            }
        }

        return fallback
    }

    private fun maybeAutoReplyWhatsAppPersonal(sbn: StatusBarNotification) {
        val pkg = sbn.packageName ?: return
        if (pkg != "com.whatsapp" && pkg != "com.whatsapp.w4b") return
        if (!isMasterPowerOn()) return

        val prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val enabled = prefs.getBoolean(AndroidBridge.KEY_WHATSAPP_AUTO_REPLY_ENABLED, false)
        if (!enabled) return

        // Always read both API keys fresh inside onNotificationPosted
        val freshOpenRouterKey = prefs.getString(AndroidBridge.KEY_OPENROUTER_API_KEY, "").orEmpty().trim()
        val freshGeminiKey = prefs.getString(KEY_GEMINI_API_KEY, "").orEmpty().trim()

        val whitelistSet = loadWhatsAppWhitelistSet()
        if (whitelistSet.isEmpty()) return

        val notif = sbn.notification ?: return
        if (sbn.isOngoing) return
        if ((notif.flags and Notification.FLAG_ONGOING_EVENT) != 0) return
        if ((notif.flags and Notification.FLAG_FOREGROUND_SERVICE) != 0) return
        if (notif.category == Notification.CATEGORY_CALL) return

        val extras = notif.extras ?: return
        val rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
        val rawConvTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim().orEmpty()

        // STRICT PERSONAL-CHAT-ONLY FILTER — Block ALL group chats (even if sender is whitelisted)
        if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) return
        if (extras.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false)) return
        val messagingStyle = try {
            NotificationCompat.MessagingStyle.extractMessagingStyleFromNotification(notif)
        } catch (_: Exception) {
            null
        }
        if (messagingStyle?.isGroupConversation == true) return
        if ((rawConvTitle.isNotEmpty() && !rawConvTitle.equals(rawTitle, ignoreCase = true)) ||
            rawTitle.contains(": ")
        ) {
            return
        }

        val plainText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
        val rawMessageText = (if (bigText.isNotEmpty()) bigText else plainText)

        val cleanedSender = cleanSenderTitle(rawTitle.ifBlank { rawConvTitle })
        if (cleanedSender.isEmpty()) return

        val matchedNumber = findMatchedWhitelistNumberForSender(
            rawTitle = rawTitle,
            cleanedSender = cleanedSender,
            messagingStyle = messagingStyle,
            whitelistSet = whitelistSet
        ) ?: return

        val historyKey = "$pkg:$matchedNumber"
        val now = System.currentTimeMillis()

        // Android 15-safe photo extraction + 3-minute per-sender cache
        val extractedPhotoDataUrl = extractNotificationPhotoDataUrl(sbn, messagingStyle)
        if (extractedPhotoDataUrl != null) {
            lastReceivedPhotoBySender[historyKey] = Pair(now, extractedPhotoDataUrl)
        }

        val messageText = rawMessageText.ifBlank {
            if (extractedPhotoDataUrl != null) "Photo" else ""
        }
        if (messageText.isEmpty() ||
            NOISE_TEXT_REGEX.containsMatchIn(messageText) ||
            STATUS_LINE_NOISE_REGEX.containsMatchIn(messageText)
        ) {
            return
        }

        val extracted = extractReplyAction(notif) ?: return
        val replyAction = extracted.first
        val remoteInput = extracted.second
        val actionIntent = replyAction.actionIntent ?: return

        val senderLowerKey = cleanedSender.lowercase(Locale.ROOT)

        // Anti-loop check: ignore notifications matching our last sent reply to this sender
        val lastByKey = lastSentReply[historyKey]
        val lastBySender = lastSentReply[senderLowerKey]
        if ((lastByKey != null && messageText.equals(lastByKey, ignoreCase = true)) ||
            (lastBySender != null && messageText.equals(lastBySender, ignoreCase = true))
        ) {
            return
        }

        // Attach photo ONLY if it arrived in this notification OR cached photo (< 3 mins) + follow-up reference
        val cachedPhotoEntry = lastReceivedPhotoBySender[historyKey]
        val isFreshCachedPhoto = cachedPhotoEntry != null && (now - cachedPhotoEntry.first <= PHOTO_CACHE_TTL_MS)
        val attachedPhotoDataUrl = when {
            extractedPhotoDataUrl != null -> extractedPhotoDataUrl
            isFreshCachedPhoto && PHOTO_FOLLOWUP_REGEX.containsMatchIn(messageText) -> cachedPhotoEntry!!.second
            else -> null
        }

        val lastSentAt = whatsAppAutoReplyCooldowns[historyKey] ?: 0L
        if (now - lastSentAt < WHATSAPP_AUTO_REPLY_COOLDOWN_MS) return
        whatsAppAutoReplyCooldowns[historyKey] = now

        val prevTime = lastMessageTimestamp[senderLowerKey]
        val isFreshChat = (prevTime == null) || (now - prevTime > FRESH_CHAT_WINDOW_MS)
        lastMessageTimestamp[senderLowerKey] = now
        val prevReply = lastSentReply[senderLowerKey] ?: lastSentReply[historyKey] ?: ""

        val firstName = extractFirstName(cleanedSender)
        val honorificLabel = getHonorificLabel()

        autoReplyExecutor.execute {
            if (!isMasterPowerOn()) return@execute

            // Exact regex fresh greeting shortcut (e.g., "Deiii" / "Deiiiiii" -> "Sollunga thalaivaaaaa 🔥🙌")
            if (attachedPhotoDataUrl == null && isFreshChat && FRESH_GREETING_REGEX.matches(messageText.trim())) {
                val greetingReply = "Sollunga thalaivaaaaa 🔥🙌"
                appendConversationHistory(historyKey, "$firstName: ${messageText.take(280)}")
                appendConversationHistory(historyKey, "Me: $greetingReply")
                lastSentReply[historyKey] = greetingReply
                lastSentReply[senderLowerKey] = greetingReply
                try {
                    val fillInIntent = Intent()
                    val bundle = Bundle().apply {
                        putCharSequence(remoteInput.resultKey, greetingReply)
                    }
                    RemoteInput.addResultsToIntent(arrayOf(remoteInput), fillInIntent, bundle)
                    actionIntent.send(this@SachuNotificationListenerService, 0, fillInIntent)
                } catch (_: Exception) {
                    // ignore expired/cancelled PendingIntent
                }
                return@execute
            }

            val isVoiceNote = isVoiceNoteNotification(messageText)
            val result = when {
                attachedPhotoDataUrl != null -> {
                    appendConversationHistory(historyKey, "$firstName: [Photo] ${messageText.take(200)}")
                    val visionReply = callOpenRouterVisionAutoReply(
                        historyKey = historyKey,
                        senderName = cleanedSender,
                        firstName = firstName,
                        incomingMessage = messageText,
                        photoDataUrl = attachedPhotoDataUrl,
                        openRouterKey = freshOpenRouterKey,
                        geminiKey = freshGeminiKey
                    )
                    AutoReplyResult(
                        replyText = visionReply,
                        isStudyMode = false,
                        imageQuery = ""
                    )
                }
                isVoiceNote -> {
                    AutoReplyResult(
                        replyText = "Hey $firstName, I'm on text-only reply right now so I couldn't hear the voice note—can you type it out?",
                        isStudyMode = false,
                        imageQuery = ""
                    )
                }
                else -> {
                    appendConversationHistory(historyKey, "$firstName: ${messageText.take(280)}")
                    generateWhatsAppAutoReplyResult(
                        historyKey = historyKey,
                        senderName = cleanedSender,
                        firstName = firstName,
                        incomingMessage = messageText,
                        prevReply = prevReply,
                        honorificLabel = honorificLabel,
                        openRouterKey = freshOpenRouterKey,
                        geminiKey = freshGeminiKey
                    )
                }
            }

            val finalReply = sanitizeAutoReplyText(result.replyText)
                ?: buildNaturalHumanFallback(firstName, honorificLabel)

            if (isVoiceNote && attachedPhotoDataUrl == null) {
                appendConversationHistory(historyKey, "$firstName: [Voice message]")
            }
            val isStudyPdfOnly = result.isStudyMode && !isVoiceNote && attachedPhotoDataUrl == null
            if (isStudyPdfOnly) {
                // [MODE:STUDY]: Send ONLY the 3-diagram illustrated A4 PDF (no text clutter, no loose images)
                val query = result.imageQuery.ifBlank { deriveFallbackImageQuery(messageText) }
                val pdfTopic = query.ifBlank { messageText.take(40) }
                val diagramFiles = if (query.isNotBlank()) fetchStudyDiagrams(query, 3) else emptyList()
                val pdfFile = buildStudyPdfDocument(pdfTopic, finalReply, diagramFiles)
                appendConversationHistory(historyKey, "Me: [Sent illustrated Study PDF: $pdfTopic]")
                lastSentReply[historyKey] = "Sent illustrated Study PDF: $pdfTopic"
                lastSentReply[senderLowerKey] = "Sent illustrated Study PDF: $pdfTopic"
                if (pdfFile != null) {
                    dispatchStudyPdfOnly(matchedNumber, pdfTopic, pdfFile)
                }
            } else {
                appendConversationHistory(historyKey, "Me: $finalReply")
                lastSentReply[historyKey] = finalReply
                lastSentReply[senderLowerKey] = finalReply

                try {
                    val fillInIntent = Intent()
                    val bundle = Bundle().apply {
                        putCharSequence(remoteInput.resultKey, finalReply)
                    }
                    RemoteInput.addResultsToIntent(arrayOf(remoteInput), fillInIntent, bundle)
                    actionIntent.send(this@SachuNotificationListenerService, 0, fillInIntent)
                } catch (_: Exception) {
                    // ignore expired/cancelled PendingIntent
                }
            }
        }
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification?) {
        sbn ?: return
        val removedKey = sbn.key
        val removedEntry = replyEntriesByKey.remove(removedKey)
        if (removedEntry != null) {
            val mapKey = "${removedEntry.appLabel.lowercase(Locale.ROOT)}:${removedEntry.senderName.lowercase(Locale.ROOT)}"
            if (replyEntriesByAppSender[mapKey]?.key == removedKey) {
                replyEntriesByAppSender.remove(mapKey)
            }
        }
        recentItems.removeAll { it.key == removedKey }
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
        val plainText = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()?.trim().orEmpty()
        val bigText = extras.getCharSequence(Notification.EXTRA_BIG_TEXT)?.toString()?.trim().orEmpty()
        val messageText = (if (bigText.isNotEmpty()) bigText else plainText)

        if (senderName.isEmpty() && messageText.isEmpty()) return null
        if (NOISE_TEXT_REGEX.containsMatchIn(messageText) || STATUS_LINE_NOISE_REGEX.containsMatchIn(messageText)) return null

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
        recordTodayNotification(
            context = applicationContext,
            pkg = pkg,
            appLabel = appLabel,
            senderName = resolvedSender,
            messageText = messageText,
            subjectText = plainText,
            postTime = sbn.postTime,
            category = category,
            hasRemoteInput = hasRemoteInput
        )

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
        activeReplyActions[sbn.key] = entry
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

    /**
     * Returns all active unread notifications across messaging, social, and email apps
     * grouped by app (ignoring system/ongoing/progress alerts and group summary wrappers).
     */
    fun getUnreadMessagesByAppJson(): String {
        if (!isMasterPowerOn()) return "[]"

        val collected = LinkedHashMap<String, CapturedNotification>()

        // 1. Prefer live activeNotifications from Android NotificationListenerService
        try {
            val live = activeNotifications ?: emptyArray()
            for (sbn in live) {
                val pkg = sbn.packageName ?: continue
                if (pkg == packageName || IGNORED_PACKAGES.contains(pkg)) continue
                val notif = sbn.notification ?: continue
                if ((notif.flags and Notification.FLAG_GROUP_SUMMARY) != 0) continue
                if (sbn.isOngoing) continue
                if ((notif.flags and Notification.FLAG_ONGOING_EVENT) != 0) continue
                if ((notif.flags and Notification.FLAG_FOREGROUND_SERVICE) != 0) continue

                val category = notif.category.orEmpty()
                if (IGNORED_CATEGORIES.contains(category)) continue
                val extras = notif.extras ?: continue
                if (extras.getInt(Notification.EXTRA_PROGRESS_MAX, 0) > 0) continue

                val extracted = extractReplyAction(notif)
                val hasDirectReply = extracted != null
                if (!isCommunicationOrSocialApp(pkg, hasDirectReply, category)) continue

                val rawConvTitle = extras.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE)?.toString()?.trim().orEmpty()
                val rawTitle = extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim().orEmpty()
                val senderName = cleanSenderTitle(rawTitle.ifBlank { rawConvTitle })
                    .ifBlank { cleanSenderTitle(rawConvTitle) }
                val messageText = (extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
                    ?: extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim().orEmpty()
                if (senderName.isEmpty() && messageText.isEmpty()) continue
                if (NOISE_TEXT_REGEX.containsMatchIn(messageText)) continue

                val appLabel = try {
                    val info = packageManager.getApplicationInfo(pkg, 0)
                    packageManager.getApplicationLabel(info).toString().trim().ifBlank { pkg }
                } catch (_: PackageManager.NameNotFoundException) {
                    pkg
                }
                val resolvedSender = senderName.ifBlank { appLabel }

                // Skip non-replyable promo spam
                if (!hasDirectReply && (category == Notification.CATEGORY_PROMO || PROMO_SPAM_REGEX.containsMatchIn("$resolvedSender $messageText"))) {
                    continue
                }

                // Keep reply cache warm so "reply to X and say Y" works seamlessly
                val entry = CachedReplyEntry(
                    key = sbn.key,
                    senderName = resolvedSender,
                    appLabel = appLabel,
                    packageName = pkg,
                    messageText = messageText,
                    category = category.ifBlank { if (hasDirectReply) "msg" else "other" },
                    timestamp = sbn.postTime,
                    replyAction = extracted?.first,
                    remoteInput = extracted?.second,
                    contentIntent = notif.contentIntent
                )
                activeReplyActions[sbn.key] = entry
                replyEntriesByKey[sbn.key] = entry
                replyEntriesByAppSender["${appLabel.lowercase(Locale.ROOT)}:${resolvedSender.lowercase(Locale.ROOT)}"] = entry

                collected[sbn.key] = CapturedNotification(
                    key = sbn.key,
                    packageName = pkg,
                    appLabel = appLabel,
                    title = resolvedSender,
                    text = messageText,
                    timestamp = sbn.postTime,
                    category = entry.category,
                    canReply = hasDirectReply || notif.contentIntent != null,
                    hasRemoteInput = hasDirectReply
                )
            }
        } catch (_: Exception) {
            // Fall through to cached recentItems
        }

        // 2. Fallback to cached recentItems if activeNotifications returned nothing
        if (collected.isEmpty()) {
            for (item in recentItems) {
                if (item.packageName == packageName || IGNORED_PACKAGES.contains(item.packageName)) continue
                if (IGNORED_CATEGORIES.contains(item.category)) continue
                if (NOISE_TEXT_REGEX.containsMatchIn(item.text)) continue
                if (!item.hasRemoteInput && (item.category == Notification.CATEGORY_PROMO || PROMO_SPAM_REGEX.containsMatchIn("${item.title} ${item.text}"))) {
                    continue
                }
                collected[item.key] = item
            }
        }

        data class AppGroup(
            val appLabel: String,
            val packageName: String,
            var latestTimestamp: Long,
            val messages: MutableList<CapturedNotification>
        )

        val groups = LinkedHashMap<String, AppGroup>()
        for (item in collected.values.sortedByDescending { it.timestamp }) {
            val existing = groups[item.packageName]
            if (existing == null) {
                groups[item.packageName] = AppGroup(
                    appLabel = item.appLabel.ifBlank { item.packageName },
                    packageName = item.packageName,
                    latestTimestamp = item.timestamp,
                    messages = mutableListOf(item)
                )
            } else {
                existing.messages.add(item)
                if (item.timestamp > existing.latestTimestamp) {
                    existing.latestTimestamp = item.timestamp
                }
            }
        }

        val timeFmt = SimpleDateFormat("h:mm a", Locale.getDefault())
        val result = JSONArray()
        groups.values
            .sortedWith(compareByDescending<AppGroup> { it.messages.size }.thenByDescending { it.latestTimestamp })
            .forEach { group ->
                val msgsArray = JSONArray()
                group.messages.sortedByDescending { it.timestamp }.forEach { msg ->
                    val formattedTime = try {
                        timeFmt.format(Date(msg.timestamp))
                    } catch (_: Exception) {
                        ""
                    }
                    msgsArray.put(
                        JSONObject().apply {
                            put("id", msg.key)
                            put("sender", msg.title.ifBlank { group.appLabel })
                            put("text", msg.text)
                            put("time", formattedTime)
                            put("hasDirectReply", msg.hasRemoteInput)
                        }
                    )
                }
                result.put(
                    JSONObject().apply {
                        put("appLabel", group.appLabel)
                        put("packageName", group.packageName)
                        put("unreadCount", group.messages.size)
                        put("messages", msgsArray)
                    }
                )
            }
        return result.toString()
    }

    fun replyToNotification(key: String, replyText: String): Boolean {
        if (!isMasterPowerOn()) return false
        val entry = activeReplyActions[key] ?: replyEntriesByKey[key] ?: return false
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
     * Strictly dispatches a RemoteInput reply to the exact notification thread identified
     * by [notifId] (or matching [senderName] inside [activeReplyActions] only if the key rotated).
     * Never falls back to [lastIncomingNotification].
     */
    fun replyToSpecificNotification(
        notifId: String?,
        senderName: String?,
        replyText: String
    ): ReplyDispatchResult {
        if (!isMasterPowerOn()) {
            return ReplyDispatchResult(false, "", "", "", "none", AndroidBridge.POWER_OFF_ERROR_MESSAGE)
        }
        val cleanReply = replyText.trim()
        if (cleanReply.isEmpty()) {
            return ReplyDispatchResult(false, "", "", "", "none", "Reply text is empty.")
        }
        val cleanId = notifId?.trim().orEmpty()
        val cleanSender = senderName?.trim().orEmpty()
        val entry = (if (cleanId.isNotEmpty()) activeReplyActions[cleanId] ?: replyEntriesByKey[cleanId] else null)
            ?: if (cleanSender.isNotEmpty()) {
                val allEntries = (activeReplyActions.values + replyEntriesByKey.values)
                    .distinctBy { it.key }
                    .sortedByDescending { it.timestamp }
                allEntries.firstOrNull { it.senderName.equals(cleanSender, ignoreCase = true) }
                    ?: allEntries.firstOrNull {
                        it.senderName.contains(cleanSender, ignoreCase = true) ||
                            cleanSender.contains(it.senderName, ignoreCase = true)
                    }
            } else {
                null
            }
            ?: return ReplyDispatchResult(
                ok = false,
                senderName = cleanSender,
                appLabel = "",
                messageText = "",
                mode = "none",
                detail = if (cleanSender.isNotEmpty()) {
                    "No active reply action found for $cleanSender."
                } else {
                    "No active reply action found for that notification."
                }
            )

        val action = entry.replyAction
        val input = entry.remoteInput
        if (action == null || action.actionIntent == null || input == null) {
            return ReplyDispatchResult(
                ok = false,
                senderName = entry.senderName,
                appLabel = entry.appLabel,
                messageText = entry.messageText,
                mode = "none",
                detail = "Direct inline reply is unavailable for ${entry.senderName} on ${entry.appLabel}."
            )
        }

        return try {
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
            ReplyDispatchResult(
                ok = false,
                senderName = entry.senderName,
                appLabel = entry.appLabel,
                messageText = entry.messageText,
                mode = "none",
                detail = "Reply notification for ${entry.senderName} expired: ${e.message ?: "cancelled"}"
            )
        } catch (e: Exception) {
            ReplyDispatchResult(
                ok = false,
                senderName = entry.senderName,
                appLabel = entry.appLabel,
                messageText = entry.messageText,
                mode = "none",
                detail = "Failed to send reply to ${entry.senderName}: ${e.message ?: "unknown error"}"
            )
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
