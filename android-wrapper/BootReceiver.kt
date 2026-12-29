package com.sachu.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Restores Sachu AI's background wake-word service after device reboot
 * when Master Power is ON and the user has enabled it in Settings.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return

        val prefs = context.getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
        if (!prefs.getBoolean("master_power_on", true)) {
            WakeWordService.cancelScheduledRestart(context)
            return
        }

        val wakeEnabled = prefs.getBoolean("wake_word_enabled", false)
        if (wakeEnabled) {
            WakeWordService.startService(context)
        }

        ReminderReceiver.rescheduleAllFromPrefs(context)
        LocationReminderService.startIfNeeded(context)
    }
}
