package com.sachu.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/**
 * Lightweight foreground service monitoring active location-based reminders
 * every 60 seconds using LocationManager.
 *
 * Triggers when the device enters (<= 250m) or leaves (> 250m) a saved geofence,
 * then stops itself automatically once no location reminders remain.
 */
class LocationReminderService : Service() {

    private val handler = Handler(Looper.getMainLooper())
    private var locationManager: LocationManager? = null
    private var running = false

    private val checkRunnable = object : Runnable {
        override fun run() {
            if (!running) return
            val reminders = loadGeofenceReminders(this@LocationReminderService)
            if (reminders.length() == 0) {
                stopSelf()
                return
            }
            pollLocationAndEvaluate()
            handler.postDelayed(this, CHECK_INTERVAL_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        locationManager = getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val active = loadGeofenceReminders(this)
        if (active.length() == 0) {
            stopSelf()
            return START_NOT_STICKY
        }

        val notif = buildForegroundNotification(active.length())
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(
                    NOTIFICATION_ID,
                    notif,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
                )
            } else {
                startForeground(NOTIFICATION_ID, notif)
            }
        } catch (_: Exception) {
            // Gracefully stop if Android blocks location foreground start without permission
            stopSelf()
            return START_NOT_STICKY
        }

        if (!running) {
            running = true
            handler.post(checkRunnable)
        }
        return START_STICKY
    }

    override fun onDestroy() {
        running = false
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    @SuppressLint("MissingPermission")
    private fun pollLocationAndEvaluate() {
        if (!hasLocationPermission(this)) return
        val lm = locationManager ?: return

        val lastKnown = getBestLastKnownLocation(lm)
        if (lastKnown != null) {
            evaluateGeofences(lastKnown)
        }

        // Request one fresh fix on API 30+ (or single update below) without keeping GPS continuously hot
        val provider = when {
            lm.isProviderEnabled(LocationManager.FUSED_PROVIDER) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ->
                LocationManager.FUSED_PROVIDER
            lm.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
            lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
            else -> return
        }

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                lm.getCurrentLocation(provider, null, mainExecutor) { loc ->
                    if (loc != null) evaluateGeofences(loc)
                }
            } else {
                @Suppress("DEPRECATION")
                lm.requestSingleUpdate(
                    provider,
                    object : LocationListener {
                        override fun onLocationChanged(location: Location) {
                            evaluateGeofences(location)
                        }
                        @Deprecated("Deprecated in Java")
                        override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
                        override fun onProviderEnabled(provider: String) {}
                        override fun onProviderDisabled(provider: String) {}
                    },
                    Looper.getMainLooper()
                )
            }
        } catch (_: Exception) {
            // Best-effort single location poll
        }
    }

    private fun evaluateGeofences(current: Location) {
        val currentList = loadGeofenceReminders(this)
        if (currentList.length() == 0) {
            stopSelf()
            return
        }

        val remaining = JSONArray()
        val triggered = mutableListOf<Pair<String, String>>()
        val results = FloatArray(1)

        for (i in 0 until currentList.length()) {
            val obj = currentList.optJSONObject(i) ?: continue
            val id = obj.optString("id")
            val task = obj.optString("task")
            val targetLat = obj.optDouble("lat", Double.NaN)
            val targetLng = obj.optDouble("lng", Double.NaN)
            val radius = obj.optDouble("radiusMeters", DEFAULT_RADIUS_METERS.toDouble()).toFloat()
            val mode = obj.optString("locationMode", "arrive").lowercase(Locale.ROOT)

            if (targetLat.isNaN() || targetLng.isNaN()) continue

            Location.distanceBetween(
                current.latitude,
                current.longitude,
                targetLat,
                targetLng,
                results
            )
            val distance = results[0]
            val shouldFire = if (mode == "leave") distance > radius else distance <= radius

            if (shouldFire) {
                triggered.add(id to task)
            } else {
                remaining.put(obj)
            }
        }

        if (triggered.isNotEmpty()) {
            saveGeofenceReminders(this, remaining)
            for ((id, task) in triggered) {
                ReminderReceiver.fireReminderAlert(this, id, task)
            }
        }

        if (remaining.length() == 0) {
            stopSelf()
        } else {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.notify(NOTIFICATION_ID, buildForegroundNotification(remaining.length()))
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Location Reminder Monitor",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Checks saved location reminders every 60 seconds."
                setShowBadge(false)
            }
            manager.createNotificationChannel(channel)
        }
    }

    private fun buildForegroundNotification(count: Int): Notification {
        val plural = if (count == 1) "reminder" else "reminders"
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setContentTitle("Sachu Location Guard")
            .setContentText("Monitoring $count location $plural (250m radius).")
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setOngoing(true)
            .build()
    }

    companion object {
        const val KEY_GEOFENCE_REMINDERS = "geofence_reminders_json"
        const val DEFAULT_RADIUS_METERS = 250f
        private const val CHECK_INTERVAL_MS = 60_000L
        private const val CHANNEL_ID = "sachu_location_monitor"
        private const val NOTIFICATION_ID = 4402

        fun hasLocationPermission(context: Context): Boolean {
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.ACCESS_FINE_LOCATION
            ) == PackageManager.PERMISSION_GRANTED ||
                ContextCompat.checkSelfPermission(
                    context,
                    Manifest.permission.ACCESS_COARSE_LOCATION
                ) == PackageManager.PERMISSION_GRANTED
        }

        @SuppressLint("MissingPermission")
        fun getBestLastKnownLocation(lm: LocationManager?): Location? {
            if (lm == null) return null
            val providers = listOfNotNull(
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) LocationManager.FUSED_PROVIDER else null,
                LocationManager.GPS_PROVIDER,
                LocationManager.NETWORK_PROVIDER,
                LocationManager.PASSIVE_PROVIDER
            )
            var best: Location? = null
            for (provider in providers) {
                try {
                    val loc = lm.getLastKnownLocation(provider) ?: continue
                    if (best == null || loc.time > best.time) {
                        best = loc
                    }
                } catch (_: Exception) {
                    // ignore disabled/unavailable provider
                }
            }
            return best
        }

        fun loadGeofenceReminders(context: Context): JSONArray {
            val raw = context.getSharedPreferences(ReminderReceiver.PREFS_NAME, Context.MODE_PRIVATE)
                .getString(KEY_GEOFENCE_REMINDERS, "[]")
                .orEmpty()
            return try {
                JSONArray(raw)
            } catch (_: Exception) {
                JSONArray()
            }
        }

        private fun saveGeofenceReminders(context: Context, list: JSONArray) {
            context.getSharedPreferences(ReminderReceiver.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_GEOFENCE_REMINDERS, list.toString())
                .apply()
        }

        fun addGeofenceReminder(
            context: Context,
            id: String,
            task: String,
            placeName: String,
            lat: Double,
            lng: Double,
            mode: String,
            radiusMeters: Float = DEFAULT_RADIUS_METERS
        ) {
            val list = loadGeofenceReminders(context)
            val updated = JSONArray()
            for (i in 0 until list.length()) {
                val obj = list.optJSONObject(i) ?: continue
                if (obj.optString("id") != id) updated.put(obj)
            }
            updated.put(
                JSONObject().apply {
                    put("id", id)
                    put("kind", "location")
                    put("task", task)
                    put("placeQuery", placeName)
                    put("lat", lat)
                    put("lng", lng)
                    put("locationMode", mode)
                    put("radiusMeters", radiusMeters.toDouble())
                }
            )
            saveGeofenceReminders(context, updated)
            startIfNeeded(context)
        }

        fun removeGeofenceReminder(context: Context, id: String): Boolean {
            val list = loadGeofenceReminders(context)
            val updated = JSONArray()
            var removed = false
            for (i in 0 until list.length()) {
                val obj = list.optJSONObject(i) ?: continue
                if (obj.optString("id") == id) {
                    removed = true
                } else {
                    updated.put(obj)
                }
            }
            if (removed) {
                saveGeofenceReminders(context, updated)
                if (updated.length() == 0) stopService(context)
            }
            return removed
        }

        fun startIfNeeded(context: Context) {
            if (loadGeofenceReminders(context).length() == 0) return
            if (!hasLocationPermission(context)) return
            val intent = Intent(context, LocationReminderService::class.java)
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (_: Exception) {
                // ignore background launch restriction
            }
        }

        fun stopService(context: Context) {
            try {
                context.stopService(Intent(context, LocationReminderService::class.java))
            } catch (_: Exception) {
                // ignore
            }
        }
    }
}
