package com.sachu.assistant

import android.Manifest
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.Ringtone
import android.media.RingtoneManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Exact AlarmManager BroadcastReceiver and shared alert dispatcher for
 * Sachu AI smart time-based and location-based reminders.
 *
 * When a reminder fires:
 *  1. Posts a high-priority notification on channel `sachu_reminders`.
 *  2. Briefly wakes the translucent hologram overlay (auto-hiding after 8 seconds if newly shown).
 *  3. Speaks out loud using the active Sir/Ma'am voice:
 *     "[Sir/Ma'am], reminder alert: [Task]."
 */
class ReminderReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        val reminderId = intent?.getStringExtra(EXTRA_REMINDER_ID).orEmpty()
        val task = intent?.getStringExtra(EXTRA_TASK).orEmpty().trim()
        val kind = intent?.getStringExtra(EXTRA_KIND) ?: KIND_REMINDER
        val durationSec = intent?.getIntExtra(EXTRA_DURATION_SEC, 0) ?: 0

        if (kind == KIND_COUNTDOWN_ALARM || kind == KIND_CLOCK_ALARM) {
            fireExactAlarmAlert(
                context = context,
                alarmId = reminderId.ifEmpty { "alarm_${System.currentTimeMillis()}" },
                label = task.ifEmpty { "Alarm" },
                isCountdown = kind == KIND_COUNTDOWN_ALARM,
                durationSec = durationSec
            )
            return
        }

        if (task.isEmpty()) return
        removeTimeReminderFromPrefs(context, reminderId)
        fireReminderAlert(context, reminderId.ifEmpty { "rem_${System.currentTimeMillis()}" }, task)
    }

    companion object {
        const val PREFS_NAME = "sachu_reminders_native"
        const val KEY_TIME_REMINDERS = "time_reminders_json"
        const val EXTRA_REMINDER_ID = "extra_reminder_id"
        const val EXTRA_TASK = "extra_reminder_task"
        const val EXTRA_KIND = "extra_alarm_kind"
        const val EXTRA_DURATION_SEC = "extra_duration_sec"
        const val KIND_REMINDER = "reminder"
        const val KIND_COUNTDOWN_ALARM = "countdown_alarm"
        const val KIND_CLOCK_ALARM = "clock_alarm"
        private const val CHANNEL_ID = "sachu_reminders"
        private const val CHANNEL_NAME = "Sachu Smart Reminders"
        private const val ALARM_CHIME_DURATION_MS = 4000L
        private const val OVERLAY_AUTO_HIDE_MS = 8000L

        @Volatile
        private var activeAlarmRingtone: Ringtone? = null

        private val MALE_VOICE_HINTS = listOf(
            "en-in-x-end", "en-in-x-ene", "en-gb-x-gbb", "en-gb-x-gbd",
            "en-us-x-iom", "en-us-x-iol", "male", "man"
        )
        private val FEMALE_VOICE_HINTS = listOf(
            "en-in-x-ena", "en-in-x-enc", "en-gb-x-gba", "en-gb-x-gbc",
            "en-us-x-iog", "en-us-x-sfg", "female", "woman"
        )

        @Volatile
        private var fallbackTts: TextToSpeech? = null

        fun scheduleTimeReminder(
            context: Context,
            id: String,
            task: String,
            triggerAtMs: Long
        ): Pair<Boolean, String> {
            val cleanId = id.ifBlank { "rem_${System.currentTimeMillis()}" }
            val cleanTask = task.trim()
            if (cleanTask.isEmpty()) return false to "Reminder task cannot be empty."
            if (triggerAtMs <= System.currentTimeMillis()) {
                return false to "Reminder time must be in the future."
            }

            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                ?: return false to "AlarmManager service unavailable."

            val pendingIntent = buildPendingIntent(context, cleanId, cleanTask)
            return try {
                val exactAllowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
                    alarmManager.canScheduleExactAlarms()
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    if (exactAllowed) {
                        alarmManager.setExactAndAllowWhileIdle(
                            AlarmManager.RTC_WAKEUP,
                            triggerAtMs,
                            pendingIntent
                        )
                    } else {
                        alarmManager.setAndAllowWhileIdle(
                            AlarmManager.RTC_WAKEUP,
                            triggerAtMs,
                            pendingIntent
                        )
                    }
                } else {
                    alarmManager.setExact(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
                }

                saveTimeReminderToPrefs(context, cleanId, cleanTask, triggerAtMs)
                val note = if (exactAllowed) {
                    "Exact reminder scheduled."
                } else {
                    "Reminder scheduled (grant Exact Alarm permission for minute-perfect timing)."
                }
                true to note
            } catch (e: SecurityException) {
                try {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                        alarmManager.setAndAllowWhileIdle(
                            AlarmManager.RTC_WAKEUP,
                            triggerAtMs,
                            pendingIntent
                        )
                    } else {
                        alarmManager.set(AlarmManager.RTC_WAKEUP, triggerAtMs, pendingIntent)
                    }
                    saveTimeReminderToPrefs(context, cleanId, cleanTask, triggerAtMs)
                    true to "Reminder scheduled with fallback alarm."
                } catch (inner: Exception) {
                    false to (inner.message ?: "Unable to schedule reminder alarm.")
                }
            } catch (e: Exception) {
                false to (e.message ?: "Unable to schedule reminder alarm.")
            }
        }

        fun scheduleCountdownAlarm(
            context: Context,
            id: String,
            secondsFromNow: Int,
            label: String
        ): Pair<Boolean, String> {
            if (secondsFromNow <= 0) {
                return false to "Countdown duration must be greater than zero seconds."
            }
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                ?: return false to "AlarmManager service unavailable."

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
                return false to "Grant Exact Alarm (Alarms & Reminders) permission so Sachu AI can ring at the exact second."
            }

            val cleanId = id.ifBlank { "cnt_${System.currentTimeMillis()}" }
            val cleanLabel = label.trim().ifBlank { "Countdown Alarm" }
            val intent = Intent(context, ReminderReceiver::class.java).apply {
                action = "com.sachu.assistant.action.EXACT_ALARM.$cleanId"
                putExtra(EXTRA_REMINDER_ID, cleanId)
                putExtra(EXTRA_TASK, cleanLabel)
                putExtra(EXTRA_KIND, KIND_COUNTDOWN_ALARM)
                putExtra(EXTRA_DURATION_SEC, secondsFromNow)
            }
            val pendingIntent = PendingIntent.getBroadcast(
                context,
                cleanId.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val triggerElapsed = SystemClock.elapsedRealtime() + secondsFromNow * 1000L
            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    alarmManager.setExactAndAllowWhileIdle(
                        AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        triggerElapsed,
                        pendingIntent
                    )
                } else {
                    alarmManager.setExact(
                        AlarmManager.ELAPSED_REALTIME_WAKEUP,
                        triggerElapsed,
                        pendingIntent
                    )
                }
                true to "Exact countdown alarm armed for $secondsFromNow seconds."
            } catch (_: SecurityException) {
                false to "Exact Alarm permission (SCHEDULE_EXACT_ALARM) denied. Grant Alarms & Reminders access in Settings."
            } catch (e: Exception) {
                false to (e.message ?: "Unable to schedule countdown alarm.")
            }
        }

        fun scheduleClockBackupAlarm(
            context: Context,
            id: String,
            triggerAtMs: Long,
            label: String
        ): Pair<Boolean, String> {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                ?: return false to "AlarmManager service unavailable."

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && !alarmManager.canScheduleExactAlarms()) {
                return false to "Grant Exact Alarm (Alarms & Reminders) permission in Settings."
            }

            val cleanId = id.ifBlank { "clk_${System.currentTimeMillis()}" }
            val cleanLabel = label.trim().ifBlank { "Alarm" }
            val intent = Intent(context, ReminderReceiver::class.java).apply {
                action = "com.sachu.assistant.action.CLOCK_ALARM.$cleanId"
                putExtra(EXTRA_REMINDER_ID, cleanId)
                putExtra(EXTRA_TASK, cleanLabel)
                putExtra(EXTRA_KIND, KIND_CLOCK_ALARM)
            }
            val pendingIntent = PendingIntent.getBroadcast(
                context,
                cleanId.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            return try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    alarmManager.setExactAndAllowWhileIdle(
                        AlarmManager.RTC_WAKEUP,
                        triggerAtMs,
                        pendingIntent
                    )
                } else {
                    alarmManager.setExact(
                        AlarmManager.RTC_WAKEUP,
                        triggerAtMs,
                        pendingIntent
                    )
                }
                true to "Backup exact alarm armed."
            } catch (_: SecurityException) {
                false to "Exact Alarm permission (SCHEDULE_EXACT_ALARM) denied."
            } catch (e: Exception) {
                false to (e.message ?: "Unable to schedule backup exact alarm.")
            }
        }

        fun cancelTimeReminder(context: Context, id: String): Boolean {
            val alarmManager = context.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            val pendingIntent = buildPendingIntent(context, id, "")
            try {
                alarmManager?.cancel(pendingIntent)
                pendingIntent.cancel()
            } catch (_: Exception) {
                // ignore cancellation race
            }
            return removeTimeReminderFromPrefs(context, id)
        }

        fun rescheduleAllFromPrefs(context: Context) {
            val list = loadTimeReminders(context)
            val now = System.currentTimeMillis()
            val keep = JSONArray()
            for (i in 0 until list.length()) {
                val obj = list.optJSONObject(i) ?: continue
                val id = obj.optString("id")
                val task = obj.optString("task")
                val triggerAtMs = obj.optLong("triggerAtMs", 0L)
                if (id.isEmpty() || task.isEmpty() || triggerAtMs <= now) continue
                scheduleTimeReminder(context, id, task, triggerAtMs)
                keep.put(obj)
            }
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_TIME_REMINDERS, keep.toString())
                .apply()
        }

        fun loadTimeReminders(context: Context): JSONArray {
            val raw = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_TIME_REMINDERS, "[]")
                .orEmpty()
            return try {
                JSONArray(raw)
            } catch (_: Exception) {
                JSONArray()
            }
        }

        fun fireReminderAlert(context: Context, reminderId: String, task: String) {
            val appCtx = context.applicationContext
            val honorific = getHonorificLabel(appCtx)
            val spoken = "$honorific, reminder alert: $task."

            // 1. High-priority notification
            postHighPriorityNotification(appCtx, reminderId, honorific, task)

            // 2. Wake floating hologram overlay briefly
            val wasShowing = FloatingHologramService.isShowing
            if (FloatingHologramService.canDrawOverlays(appCtx)) {
                FloatingHologramService.show(appCtx, "REMINDER ALERT")
                if (!wasShowing) {
                    Handler(Looper.getMainLooper()).postDelayed({
                        if (FloatingHologramService.isShowing) {
                            FloatingHologramService.hide(appCtx)
                        }
                    }, OVERLAY_AUTO_HIDE_MS)
                }
            }

            // 3. Speak out loud using active Sir/Ma'am voice (prefer live AndroidBridge/ElevenLabs)
            val spokeViaBridge = AndroidBridge.trySpeakFromService(appCtx, spoken)
            if (!spokeViaBridge) {
                speakWithFallbackTts(appCtx, spoken, isFemale = honorific == "Ma'am")
            }
        }

        fun fireExactAlarmAlert(
            context: Context,
            alarmId: String,
            label: String,
            isCountdown: Boolean,
            durationSec: Int
        ) {
            val appCtx = context.applicationContext
            val honorific = getHonorificLabel(appCtx)
            val cleanLabel = label.trim().ifBlank { "Alarm" }
            val spoken = if (isCountdown && durationSec > 0) {
                "$honorific, your $durationSec-second alarm is up: $cleanLabel."
            } else {
                "$honorific, your alarm is up: $cleanLabel."
            }

            // Hold brief wake lock while waking screen, ringing for 4s, and speaking alert
            try {
                val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
                @Suppress("DEPRECATION")
                val wakeLock = pm?.newWakeLock(
                    PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP,
                    "SachuAI:ExactAlarmWake"
                )
                wakeLock?.acquire(10_000L)
            } catch (_: Exception) {
                try {
                    val pm = appCtx.getSystemService(Context.POWER_SERVICE) as? PowerManager
                    val partial = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SachuAI:ExactAlarmPartial")
                    partial?.acquire(10_000L)
                } catch (_: Exception) {
                }
            }

            // 1. High-priority alarm notification
            postHighPriorityNotification(
                context = appCtx,
                reminderId = alarmId,
                honorific = honorific,
                task = cleanLabel,
                title = if (isCountdown && durationSec > 0) "$durationSec-Second Alarm, $honorific" else "Alarm Alert, $honorific"
            )

            // 2. Wake subtle hologram overlay briefly
            val wasShowing = FloatingHologramService.isShowing
            if (FloatingHologramService.canDrawOverlays(appCtx)) {
                FloatingHologramService.show(appCtx, "ALARM ALERT")
                if (!wasShowing) {
                    Handler(Looper.getMainLooper()).postDelayed({
                        if (FloatingHologramService.isShowing) {
                            FloatingHologramService.hide(appCtx)
                        }
                    }, OVERLAY_AUTO_HIDE_MS)
                }
            }

            // 3. Vibrate device cleanly
            vibrateAlarmPattern(appCtx)

            // 4. Play RingtoneManager.TYPE_ALARM chime for 4 seconds, then speak active Sir/Ma'am voice
            val mainHandler = Handler(Looper.getMainLooper())
            mainHandler.post {
                try {
                    activeAlarmRingtone?.stop()
                } catch (_: Exception) {
                }
                val alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION)
                val ringtone = try {
                    alarmUri?.let { RingtoneManager.getRingtone(appCtx, it) }?.apply {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                            isLooping = false
                        }
                        audioAttributes = AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ALARM)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                            .build()
                        play()
                    }
                } catch (_: Exception) {
                    null
                }
                activeAlarmRingtone = ringtone

                mainHandler.postDelayed({
                    try {
                        ringtone?.stop()
                        if (activeAlarmRingtone === ringtone) {
                            activeAlarmRingtone = null
                        }
                    } catch (_: Exception) {
                    }
                    val spokeViaBridge = AndroidBridge.trySpeakFromService(appCtx, spoken)
                    if (!spokeViaBridge) {
                        speakWithFallbackTts(appCtx, spoken, isFemale = honorific == "Ma'am")
                    }
                }, ALARM_CHIME_DURATION_MS)
            }
        }

        @Suppress("DEPRECATION")
        private fun vibrateAlarmPattern(context: Context) {
            try {
                val pattern = longArrayOf(0L, 450L, 200L, 450L, 200L, 650L)
                val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                    val vm = context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                    vm?.defaultVibrator
                } else {
                    context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
                }
                if (vibrator?.hasVibrator() != true) return
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, -1))
                } else {
                    vibrator.vibrate(pattern, -1)
                }
            } catch (_: Exception) {
                // ignore devices without vibration
            }
        }

        private fun getHonorificLabel(context: Context): String {
            val raw = context.getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
                .getString(AndroidBridge.KEY_USER_HONORIFIC, "sir")
                .orEmpty()
                .trim()
                .lowercase(Locale.ROOT)
            return if (raw.contains("ma'am") || raw.contains("maam") || raw.contains("madam")) {
                "Ma'am"
            } else {
                "Sir"
            }
        }

        private fun postHighPriorityNotification(
            context: Context,
            reminderId: String,
            honorific: String,
            task: String,
            title: String = "Reminder Alert, $honorific"
        ) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.POST_NOTIFICATIONS
                ) != PackageManager.PERMISSION_GRANTED
            ) {
                return
            }

            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val channel = NotificationChannel(
                    CHANNEL_ID,
                    CHANNEL_NAME,
                    NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "High-priority time, countdown alarm, and location alerts from Sachu AI."
                    enableVibration(true)
                }
                manager.createNotificationChannel(channel)
            }

            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val openPending = PendingIntent.getActivity(
                context,
                reminderId.hashCode(),
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )

            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_lock_idle_alarm)
                .setContentTitle(title)
                .setContentText(task)
                .setStyle(NotificationCompat.BigTextStyle().bigText(task))
                .setPriority(NotificationCompat.PRIORITY_HIGH)
                .setCategory(NotificationCompat.CATEGORY_ALARM)
                .setAutoCancel(true)
                .setContentIntent(openPending)
                .build()

            manager.notify(reminderId.hashCode(), notification)
        }

        private fun speakWithFallbackTts(context: Context, text: String, isFemale: Boolean) {
            Handler(Looper.getMainLooper()).post {
                try {
                    fallbackTts?.stop()
                    fallbackTts?.shutdown()
                } catch (_: Exception) {
                    // ignore cleanup race
                }

                var engineRef: TextToSpeech? = null
                engineRef = TextToSpeech(context.applicationContext) { status ->
                    val engine = engineRef ?: return@TextToSpeech
                    if (status != TextToSpeech.SUCCESS) return@TextToSpeech
                    try {
                        engine.setAudioAttributes(
                            AudioAttributes.Builder()
                                .setUsage(AudioAttributes.USAGE_ALARM)
                                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                                .build()
                        )
                        val voices = engine.voices.orEmpty().filter {
                            it.locale?.language.equals("en", ignoreCase = true) &&
                                !it.isNetworkConnectionRequired
                        }
                        val hints = if (isFemale) FEMALE_VOICE_HINTS else MALE_VOICE_HINTS
                        val chosen: Voice? = voices.firstOrNull { v ->
                            val lower = v.name.lowercase(Locale.ROOT)
                            hints.any { h -> lower.contains(h) }
                        }
                        if (chosen != null) {
                            engine.voice = chosen
                        }
                        engine.setPitch(if (isFemale) 1.08f else 0.72f)
                        engine.setSpeechRate(0.95f)
                        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                            override fun onStart(utteranceId: String?) {}
                            override fun onDone(utteranceId: String?) {
                                try {
                                    engine.shutdown()
                                } catch (_: Exception) {
                                }
                                if (fallbackTts === engine) fallbackTts = null
                            }

                            @Deprecated("Deprecated in Java")
                            override fun onError(utteranceId: String?) {
                                try {
                                    engine.shutdown()
                                } catch (_: Exception) {
                                }
                                if (fallbackTts === engine) fallbackTts = null
                            }
                        })
                        val params = Bundle().apply {
                            putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f)
                        }
                        engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "sachu_rem_${System.currentTimeMillis()}")
                    } catch (_: Exception) {
                        // ignore TTS errors
                    }
                }
                fallbackTts = engineRef
            }
        }

        private fun buildPendingIntent(context: Context, id: String, task: String): PendingIntent {
            val intent = Intent(context, ReminderReceiver::class.java).apply {
                action = "com.sachu.assistant.action.REMINDER_ALERT.$id"
                putExtra(EXTRA_REMINDER_ID, id)
                putExtra(EXTRA_TASK, task)
            }
            return PendingIntent.getBroadcast(
                context,
                id.hashCode(),
                intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        private fun saveTimeReminderToPrefs(context: Context, id: String, task: String, triggerAtMs: Long) {
            val current = loadTimeReminders(context)
            val updated = JSONArray()
            for (i in 0 until current.length()) {
                val obj = current.optJSONObject(i) ?: continue
                if (obj.optString("id") != id) updated.put(obj)
            }
            updated.put(
                JSONObject().apply {
                    put("id", id)
                    put("kind", "time")
                    put("task", task)
                    put("triggerAtMs", triggerAtMs)
                }
            )
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_TIME_REMINDERS, updated.toString())
                .apply()
        }

        private fun removeTimeReminderFromPrefs(context: Context, id: String): Boolean {
            if (id.isEmpty()) return false
            val current = loadTimeReminders(context)
            val updated = JSONArray()
            var removed = false
            for (i in 0 until current.length()) {
                val obj = current.optJSONObject(i) ?: continue
                if (obj.optString("id") == id) {
                    removed = true
                } else {
                    updated.put(obj)
                }
            }
            if (removed) {
                context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(KEY_TIME_REMINDERS, updated.toString())
                    .apply()
            }
            return removed
        }
    }
}
