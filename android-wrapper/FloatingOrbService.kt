package com.sachu.assistant

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.os.Build
import android.os.IBinder
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import kotlin.math.abs
import kotlin.math.sin

/**
 * Foreground service drawing a draggable, pulsing cyan/magenta holographic orb
 * over all apps using WindowManager (TYPE_APPLICATION_OVERLAY).
 */
class FloatingOrbService : Service() {

    private lateinit var windowManager: WindowManager
    private var orbView: HolographicOrbView? = null

    companion object {
        private const val CHANNEL_ID = "sachu_orb_channel"
        private const val NOTIFICATION_ID = 4041
    }

    override fun onCreate() {
        super.onCreate()
        startForeground(NOTIFICATION_ID, buildNotification())
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager

        val sizePx = (68 * resources.displayMetrics.density).toInt()
        val overlayType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            sizePx,
            sizePx,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = resources.displayMetrics.widthPixels - sizePx - 36
            y = (resources.displayMetrics.heightPixels * 0.42f).toInt()
        }

        val view = HolographicOrbView(this)
        orbView = view

        var initX = 0
        var initY = 0
        var touchX = 0f
        var touchY = 0f
        var isClick = false

        view.setOnTouchListener { _, event ->
            when (event.action) {
                MotionEvent.ACTION_DOWN -> {
                    initX = params.x
                    initY = params.y
                    touchX = event.rawX
                    touchY = event.rawY
                    isClick = true
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.rawX - touchX
                    val dy = event.rawY - touchY
                    if (abs(dx) > 10 || abs(dy) > 10) isClick = false
                    params.x = initX + dx.toInt()
                    params.y = initY + dy.toInt()
                    windowManager.updateViewLayout(view, params)
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (isClick) {
                        val launchIntent = Intent(this, MainActivity::class.java).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        }
                        startActivity(launchIntent)
                    }
                    true
                }
                else -> false
            }
        }

        windowManager.addView(view, params)
    }

    private fun buildNotification(): Notification {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Sachu AI Floating Orb",
                NotificationManager.IMPORTANCE_LOW
            )
            val manager = getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(channel)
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
            .setContentText("Floating holographic orb active")
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentIntent(openIntent)
            .setOngoing(true)
            .build()
    }

    override fun onDestroy() {
        orbView?.let {
            windowManager.removeView(it)
            orbView = null
        }
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private class HolographicOrbView(context: Context) : View(context) {
        private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2.5f
        }
        private var startTime = System.currentTimeMillis()

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val t = (System.currentTimeMillis() - startTime) * 0.0032
            val pulse = 0.88f + 0.12f * sin(t).toFloat()
            val cx = width / 2f
            val cy = height / 2f
            val maxR = (minOf(width, height) / 2f) * pulse

            // Cyan + magenta volumetric glow
            paint.shader = RadialGradient(
                cx, cy, maxR,
                intArrayOf(
                    Color.argb(245, 255, 255, 255),
                    Color.argb(210, 34, 211, 238),
                    Color.argb(120, 217, 70, 239),
                    Color.TRANSPARENT
                ),
                floatArrayOf(0f, 0.34f, 0.68f, 1f),
                Shader.TileMode.CLAMP
            )
            canvas.drawCircle(cx, cy, maxR, paint)

            // Subtle orbiting ring accent
            ringPaint.color = Color.argb(180, 165, 243, 252)
            canvas.save()
            canvas.rotate((t * 32f).toFloat(), cx, cy)
            canvas.drawOval(cx - maxR * 0.78f, cy - maxR * 0.34f, cx + maxR * 0.78f, cy + maxR * 0.34f, ringPaint)
            canvas.restore()

            postInvalidateOnAnimation()
        }
    }
}
