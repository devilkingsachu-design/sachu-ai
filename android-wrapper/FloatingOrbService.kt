package com.sachu.assistant

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import kotlin.math.abs
import kotlin.math.hypot

/**
 * Foreground service displaying the exact Sachu AI launcher logo (glowing white sphere + brushed-silver ring)
 * inside a crisp 56dp circular overlay.
 * - Drag to reposition smoothly over any app.
 * - Short tap opens Sachu AI.
 * - 500ms long-press triggers haptic feedback, hides the logo momentarily, and captures the screen
 *   via SachuAccessibilityService.captureScreenForScan() to launch the AI Screen Scanner.
 * - Strictly respects the `master_power_on` kill-switch.
 */
class FloatingOrbService : Service() {

    private var windowManager: WindowManager? = null
    private var orbContainer: View? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var longPressRunnable: Runnable? = null
    private var longPressTriggered = false
    private var scanInFlight = false

    companion object {
        private const val TAG = "SachuFloatingOrb"
        private const val CHANNEL_ID = "sachu_orb_channel"
        private const val NOTIFICATION_ID = 4041
        private const val LONG_PRESS_DELAY_MS = 500L
        private const val DRAG_CANCEL_THRESHOLD_DP = 12f
        private const val ORB_SIZE_DP = 56f
        private const val ORB_SHADOW_PAD_DP = 4f
    }

    override fun onCreate() {
        super.onCreate()
        if (!AndroidBridge.isMasterPowerOn(this)) {
            Log.i(TAG, "Master Power is OFF — stopping FloatingOrbService immediately.")
            stopSelfCleanly()
            return
        }

        startForeground(NOTIFICATION_ID, buildNotification())
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        windowManager = wm

        val density = resources.displayMetrics.density
        val orbSizePx = (ORB_SIZE_DP * density).toInt()
        val padPx = (ORB_SHADOW_PAD_DP * density).toInt()
        val containerSizePx = orbSizePx + padPx * 2
        val dragCancelPx = DRAG_CANCEL_THRESHOLD_DP * density

        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            containerSizePx,
            containerSizePx,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = resources.displayMetrics.widthPixels - containerSizePx - (12 * density).toInt()
            y = (resources.displayMetrics.heightPixels * 0.42f).toInt()
        }

        // Outer subtle dark rim & elevation wrapper so the glowing white sphere stands out over any app
        val container = FrameLayout(this).apply {
            setPadding(padPx, padPx, padPx, padPx)
            clipChildren = false
            clipToPadding = false
        }

        val rimBackground = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.parseColor("#0B0D12"))
            setStroke((1.5f * density).toInt().coerceAtLeast(1), Color.argb(140, 210, 220, 232))
        }

        val logoView = ImageView(this).apply {
            layoutParams = FrameLayout.LayoutParams(orbSizePx, orbSizePx, Gravity.CENTER)
            scaleType = ImageView.ScaleType.CENTER_CROP
            background = rimBackground
            elevation = 8f * density
            isClickable = true
            isFocusable = false
            contentDescription = "Sachu AI Floating Logo"

            val bitmap = try {
                BitmapFactory.decodeResource(resources, R.mipmap.ic_launcher)
            } catch (_: Exception) {
                null
            }
            if (bitmap != null) {
                setImageBitmap(bitmap)
            } else {
                try {
                    setImageDrawable(packageManager.getApplicationIcon(packageName))
                } catch (_: Exception) {
                    setImageResource(android.R.drawable.sym_def_app_icon)
                }
            }

            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outline.setOval(0, 0, view.width, view.height)
                }
            }
            clipToOutline = true
        }

        container.addView(logoView)
        orbContainer = container

        var initX = 0
        var initY = 0
        var touchX = 0f
        var touchY = 0f
        var isClick = false

        val triggerLongPressScan = {
            if (!scanInFlight && AndroidBridge.isMasterPowerOn(this)) {
                longPressTriggered = true
                isClick = false
                scanInFlight = true
                logoView.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)

                // Hide logo momentarily so it never blocks the captured screenshot
                container.visibility = View.INVISIBLE
                mainHandler.postDelayed({
                    SachuAccessibilityService.captureScreenForScan(this) {
                        mainHandler.post {
                            if (orbContainer === container && AndroidBridge.isMasterPowerOn(this)) {
                                container.visibility = View.VISIBLE
                            }
                            scanInFlight = false
                        }
                    }
                }, 90L)
            } else if (!AndroidBridge.isMasterPowerOn(this)) {
                stopSelfCleanly()
            }
        }

        val cancelPendingLongPress = {
            longPressRunnable?.let { mainHandler.removeCallbacks(it) }
            longPressRunnable = null
        }

        container.setOnTouchListener { _, event ->
            if (!AndroidBridge.isMasterPowerOn(this)) {
                cancelPendingLongPress()
                stopSelfCleanly()
                return@setOnTouchListener false
            }

            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    initX = params.x
                    initY = params.y
                    touchX = event.rawX
                    touchY = event.rawY
                    isClick = true
                    longPressTriggered = false
                    cancelPendingLongPress()
                    val runnable = Runnable { triggerLongPressScan() }
                    longPressRunnable = runnable
                    mainHandler.postDelayed(runnable, LONG_PRESS_DELAY_MS)
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - touchX
                    val dy = event.rawY - touchY
                    val distance = hypot(dx.toDouble(), dy.toDouble()).toFloat()
                    if (distance > dragCancelPx || abs(dx) > dragCancelPx || abs(dy) > dragCancelPx) {
                        isClick = false
                        cancelPendingLongPress()
                    }
                    if (!longPressTriggered) {
                        params.x = initX + dx.toInt()
                        params.y = initY + dy.toInt()
                        try {
                            windowManager?.updateViewLayout(container, params)
                        } catch (_: Exception) {
                            // ignore detached race
                        }
                    }
                    true
                }
                MotionEvent.ACTION_UP -> {
                    cancelPendingLongPress()
                    if (isClick && !longPressTriggered) {
                        val launchIntent = Intent(this, MainActivity::class.java).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        }
                        try {
                            startActivity(launchIntent)
                        } catch (e: Exception) {
                            Log.e(TAG, "Failed to open MainActivity: ${e.message}")
                        }
                    }
                    true
                }
                MotionEvent.ACTION_CANCEL -> {
                    cancelPendingLongPress()
                    isClick = false
                    longPressTriggered = false
                    true
                }
                else -> false
            }
        }

        try {
            wm.addView(container, params)
        } catch (e: Exception) {
            Log.e(TAG, "Failed to add FloatingOrb view: ${e.message}")
            stopSelfCleanly()
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!AndroidBridge.isMasterPowerOn(this)) {
            stopSelfCleanly()
            return START_NOT_STICKY
        }
        return START_STICKY
    }

    private fun stopSelfCleanly() {
        longPressRunnable?.let { mainHandler.removeCallbacks(it) }
        longPressRunnable = null
        removeOrbView()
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
        stopSelf()
    }

    private fun removeOrbView() {
        orbContainer?.let { view ->
            try {
                windowManager?.removeView(view)
            } catch (_: Exception) {
                // ignore
            }
        }
        orbContainer = null
    }

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Sachu AI Floating Logo",
                NotificationManager.IMPORTANCE_LOW
            )
            val manager = getSystemService(NotificationManager::class.java)
            manager?.createNotificationChannel(channel)
        }

        val openIntent = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java),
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
            .setContentText("Tap to open · Hold to scan screen")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        longPressRunnable?.let { mainHandler.removeCallbacks(it) }
        longPressRunnable = null
        mainHandler.removeCallbacksAndMessages(null)
        removeOrbView()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
