package com.sachu.assistant

import android.animation.ValueAnimator
import android.app.Service
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import android.widget.LinearLayout
import android.widget.TextView
import kotlin.math.cos
import kotlin.math.sin

/**
 * Translucent, touch-passthrough screen-blended mini holographic core overlay.
 * Uses TYPE_APPLICATION_OVERLAY with FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCHABLE | FLAG_LAYOUT_IN_SCREEN
 * so touches always pass directly through to the underlying app (Swiggy, Zomato, Amazon, Flipkart).
 */
class FloatingHologramService : Service() {

    companion object {
        const val ACTION_SHOW = "com.sachu.assistant.action.SHOW_HOLOGRAM"
        const val ACTION_UPDATE_CAPTION = "com.sachu.assistant.action.UPDATE_HOLOGRAM_CAPTION"
        const val ACTION_HIDE = "com.sachu.assistant.action.HIDE_HOLOGRAM"
        const val EXTRA_CAPTION = "extra_caption"
        const val EXTRA_ANALYZE_SCREEN = "EXTRA_ANALYZE_SCREEN"

        const val CAPTION_SCANNING = "SACHU SCANNING"
        const val CAPTION_AWAITING_CONFIRM = "AWAITING CONFIRM"

        @Volatile
        var isShowing: Boolean = false
            private set

        fun canDrawOverlays(context: Context): Boolean {
            return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)
        }

        fun show(context: Context, caption: String = CAPTION_SCANNING) {
            if (!canDrawOverlays(context)) return
            try {
                val intent = Intent(context, FloatingHologramService::class.java).apply {
                    action = ACTION_SHOW
                    putExtra(EXTRA_CAPTION, caption)
                }
                context.startService(intent)
            } catch (_: Exception) {
                // Ignore if background service launch is restricted
            }
        }

        fun updateCaption(context: Context, caption: String) {
            if (!isShowing) return
            try {
                val intent = Intent(context, FloatingHologramService::class.java).apply {
                    action = ACTION_UPDATE_CAPTION
                    putExtra(EXTRA_CAPTION, caption)
                }
                context.startService(intent)
            } catch (_: Exception) {
                // Ignore service dispatch races
            }
        }

        fun hide(context: Context) {
            try {
                context.stopService(Intent(context, FloatingHologramService::class.java))
            } catch (_: Exception) {
                // Ignore if already stopped
            }
            isShowing = false
        }
    }

    private var windowManager: WindowManager? = null
    private var overlayRoot: LinearLayout? = null
    private var hologramView: MiniHologramView? = null
    private var captionView: TextView? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var dismissRunnable: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(Context.WINDOW_SERVICE) as? WindowManager
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!AndroidBridge.isMasterPowerOn(this) || !canDrawOverlays(this)) {
            removeOverlayImmediate()
            stopSelf()
            return START_NOT_STICKY
        }

        when (intent?.action) {
            ACTION_HIDE -> {
                fadeOutAndStop()
            }
            ACTION_UPDATE_CAPTION -> {
                val caption = intent.getStringExtra(EXTRA_CAPTION).orEmpty().ifBlank { CAPTION_SCANNING }
                if (overlayRoot == null) {
                    showOverlay(caption)
                } else {
                    mainHandler.post {
                        captionView?.text = caption
                    }
                }
            }
            else -> {
                val caption = intent?.getStringExtra(EXTRA_CAPTION).orEmpty().ifBlank { CAPTION_SCANNING }
                showOverlay(caption)
            }
        }
        return START_NOT_STICKY
    }

    private fun showOverlay(caption: String) {
        mainHandler.post {
            dismissRunnable?.let { mainHandler.removeCallbacks(it) }
            dismissRunnable = null

            val wm = windowManager ?: return@post
            if (overlayRoot != null) {
                captionView?.text = caption
                overlayRoot?.animate()?.cancel()
                overlayRoot?.animate()?.alpha(0.68f)?.setDuration(200L)?.start()
                isShowing = true
                return@post
            }

            val root = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER_HORIZONTAL
                setBackgroundColor(Color.TRANSPARENT)
                alpha = 0f
                isClickable = true
                isFocusable = false
                setOnClickListener {
                    val launchIntent = Intent(this@FloatingHologramService, MainActivity::class.java).apply {
                        addFlags(
                            Intent.FLAG_ACTIVITY_NEW_TASK or
                                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                                Intent.FLAG_ACTIVITY_CLEAR_TOP
                        )
                        putExtra(EXTRA_ANALYZE_SCREEN, true)
                    }
                    try {
                        startActivity(launchIntent)
                    } catch (_: Exception) {
                        // ignore if activity launch is blocked
                    }
                }
            }

            val orbSize = dp(64)
            val orb = MiniHologramView(this).apply {
                layoutParams = LinearLayout.LayoutParams(orbSize, orbSize)
                setBackgroundColor(Color.TRANSPARENT)
                isClickable = false
                isFocusable = false
            }

            val label = TextView(this).apply {
                text = caption
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 7.5f)
                setTextColor(Color.parseColor("#E0F7FF"))
                typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
                letterSpacing = 0.08f
                maxLines = 1
                gravity = Gravity.CENTER
                setBackgroundColor(Color.TRANSPARENT)
                setShadowLayer(5f, 0f, 1.5f, 0xCC000000.toInt())
                layoutParams = LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.WRAP_CONTENT,
                    LinearLayout.LayoutParams.WRAP_CONTENT
                ).apply {
                    topMargin = dp(2)
                }
            }

            root.addView(orb)
            root.addView(label)

            val windowType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
            } else {
                @Suppress("DEPRECATION")
                WindowManager.LayoutParams.TYPE_PHONE
            }

            val params = WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                windowType,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                    WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.END
                x = dp(12)
                y = dp(12)
            }

            try {
                wm.addView(root, params)
                overlayRoot = root
                hologramView = orb
                captionView = label
                isShowing = true
                // Smooth 300ms fade-in blended directly over underlying app pixels
                root.animate().alpha(0.68f).setDuration(300L).start()
            } catch (_: Exception) {
                overlayRoot = null
                hologramView = null
                captionView = null
                isShowing = false
                stopSelf()
            }
        }
    }

    private fun fadeOutAndStop() {
        mainHandler.post {
            val root = overlayRoot
            if (root == null) {
                isShowing = false
                stopSelf()
                return@post
            }
            root.animate().cancel()
            root.animate().alpha(0f).setDuration(180L).start()
            val runnable = Runnable {
                removeOverlayImmediate()
                stopSelf()
            }
            dismissRunnable = runnable
            mainHandler.postDelayed(runnable, 190L)
        }
    }

    private fun removeOverlayImmediate() {
        dismissRunnable?.let { mainHandler.removeCallbacks(it) }
        dismissRunnable = null
        hologramView?.stopAnimation()
        val root = overlayRoot
        overlayRoot = null
        hologramView = null
        captionView = null
        isShowing = false
        if (root != null) {
            try {
                windowManager?.removeView(root)
            } catch (_: Exception) {
                // Ignore if window token was already detached
            }
        }
    }

    override fun onDestroy() {
        removeOverlayImmediate()
        super.onDestroy()
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    /**
     * Pure translucent silver-cyan mini holographic core:
     * zero solid background, zero card border, soft radial glow + concentric dotted rings + pulsing core.
     */
    private class MiniHologramView(context: Context) : View(context) {
        private var phase = 0f
        private var animator: ValueAnimator? = null

        private val glowPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val outerRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#B8E8FF")
            alpha = 185
            strokeCap = Paint.Cap.ROUND
        }
        private val innerRingPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            color = Color.parseColor("#22D3EE")
            alpha = 215
            strokeCap = Paint.Cap.ROUND
        }
        private val corePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#E0F2FE")
            alpha = 230
        }
        private val nodePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.parseColor("#67E8F9")
            alpha = 210
        }

        override fun onAttachedToWindow() {
            super.onAttachedToWindow()
            startAnimation()
        }

        override fun onDetachedFromWindow() {
            stopAnimation()
            super.onDetachedFromWindow()
        }

        private fun startAnimation() {
            if (animator != null) return
            animator = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = 3600L
                repeatCount = ValueAnimator.INFINITE
                interpolator = LinearInterpolator()
                addUpdateListener { anim ->
                    phase = anim.animatedValue as Float
                    invalidate()
                }
                start()
            }
        }

        fun stopAnimation() {
            animator?.cancel()
            animator = null
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val cx = width * 0.5f
            val cy = height * 0.5f
            val maxR = minOf(width, height) * 0.48f
            if (maxR <= 0f) return

            val pulse = 0.90f + 0.10f * sin(phase * Math.PI * 2.0).toFloat()

            // Soft radial glow blended directly over screen pixels
            glowPaint.shader = RadialGradient(
                cx,
                cy,
                maxR * pulse,
                intArrayOf(
                    Color.argb(140, 224, 242, 254),
                    Color.argb(72, 34, 211, 238),
                    Color.argb(18, 148, 163, 184),
                    Color.TRANSPARENT
                ),
                floatArrayOf(0f, 0.34f, 0.68f, 1f),
                Shader.TileMode.CLAMP
            )
            canvas.drawCircle(cx, cy, maxR * pulse, glowPaint)

            // Outer rotating dotted silver-cyan ring
            val outerR = maxR * 0.80f
            outerRingPaint.strokeWidth = maxR * 0.055f
            outerRingPaint.pathEffect = DashPathEffect(floatArrayOf(maxR * 0.10f, maxR * 0.16f), 0f)
            canvas.save()
            canvas.rotate(phase * 360f, cx, cy)
            canvas.drawCircle(cx, cy, outerR, outerRingPaint)
            canvas.restore()

            // Inner counter-rotating dotted cyan ring
            val innerR = maxR * 0.56f * (0.95f + 0.05f * pulse)
            innerRingPaint.strokeWidth = maxR * 0.05f
            innerRingPaint.pathEffect = DashPathEffect(floatArrayOf(maxR * 0.08f, maxR * 0.14f), 0f)
            canvas.save()
            canvas.rotate(-phase * 540f, cx, cy)
            canvas.drawCircle(cx, cy, innerR, innerRingPaint)
            canvas.restore()

            // Three orbital micro-nodes
            val nodeOrbit = maxR * 0.68f
            val nodeR = maxR * 0.06f
            for (i in 0 until 3) {
                val angle = (phase * Math.PI * 2.0) + (i * Math.PI * 2.0 / 3.0)
                val nx = cx + (nodeOrbit * cos(angle)).toFloat()
                val ny = cy + (nodeOrbit * sin(angle)).toFloat()
                canvas.drawCircle(nx, ny, nodeR, nodePaint)
            }

            // Luminous pulsing central core dot
            canvas.drawCircle(cx, cy, maxR * 0.21f * pulse, corePaint)
        }
    }
}
