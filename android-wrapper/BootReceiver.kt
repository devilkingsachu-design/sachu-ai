package com.sachu.assistant

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import android.provider.Settings

/**
 * Restores Sachu AI's Floating Holographic Orb / background service after device reboot
 * when the user has previously enabled it in Settings.
 */
class BootReceiver : BroadcastReceiver() {

    override fun onReceive(context: Context, intent: Intent?) {
        if (intent?.action != Intent.ACTION_BOOT_COMPLETED) return

        val prefs = context.getSharedPreferences("sachu_prefs", Context.MODE_PRIVATE)
        if (!prefs.getBoolean("master_power_on", true)) {
            WakeWordService.cancelScheduledRestart(context)
            return
        }
        val orbEnabled = prefs.getBoolean("floating_orb_enabled", false)
        val canDraw = Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

        if (orbEnabled && canDraw) {
            val serviceIntent = Intent(context, FloatingOrbService::class.java)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                context.startForegroundService(serviceIntent)
            } else {
                context.startService(serviceIntent)
            }
        }

        val wakeEnabled = prefs.getBoolean("wake_word_enabled", false)
        if (wakeEnabled) {
            WakeWordService.startService(context)
        }
    }
}
