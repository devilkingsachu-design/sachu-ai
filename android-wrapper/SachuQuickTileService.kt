package com.sachu.assistant

import android.app.PendingIntent
import android.content.Intent
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import android.os.Build
import android.util.Log

/**
 * Nothing OS Quick Settings Tile ("Sachu AI").
 * Compliant with Android 14+ / Android 15 PendingIntent mutability flags
 * to launch Sachu AI into silent Siri-like background listening mode without crashing.
 */
class SachuQuickTileService : TileService() {

    companion object {
        private const val TAG = "SachuQuickTile"
    }

    override fun onStartListening() {
        super.onStartListening()
        val tile = qsTile ?: return
        tile.state = Tile.STATE_ACTIVE
        tile.label = "Sachu AI"
        tile.updateTile()
    }

    override fun onClick() {
        super.onClick()
        try {
            val intent = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                putExtra("EXTRA_SILENT_LISTEN", true)
            }

            val flags = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            } else {
                PendingIntent.FLAG_UPDATE_CURRENT
            }

            val pendingIntent = PendingIntent.getActivity(this, 1001, intent, flags)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                startActivityAndCollapse(pendingIntent)
            } else {
                @Suppress("DEPRECATION")
                startActivityAndCollapse(pendingIntent)
            }
            Log.i(TAG, "Sachu AI Quick Settings tile clicked; launched MainActivity.")
        } catch (e: Exception) {
            Log.e(TAG, "Quick Settings tile click failed: ${e.message}")
        }
    }
}
