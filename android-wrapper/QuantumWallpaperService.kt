package com.sachu.assistant

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.service.wallpaper.WallpaperService
import android.view.MotionEvent
import android.view.SurfaceHolder
import androidx.core.content.ContextCompat
import java.text.NumberFormat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.sin

/**
 * Interactive Quantum Core Live Wallpaper for BOTH Home Screen and Lock Screen.
 * Renders a crisp pinpoint nucleus inside a full 360-degree continuously rotating
 * 3D harmonic particle sphere and 3 counter-rotating tilted orbital rings on pure OLED black,
 * with a live hardware Step Counter & Calories Burned HUD pill below the hologram.
 * Swiping spins the hologram 360 degrees with smooth inertia; a single tap launches Sachu AI.
 */
class QuantumWallpaperService : WallpaperService() {

    override fun onCreateEngine(): Engine = QuantumCoreEngine()

    private inner class QuantumCoreEngine : Engine(), SensorEventListener {
        private val handler = Handler(Looper.getMainLooper())
        private val fitnessPrefs by lazy {
            getSharedPreferences("sachu_fitness_prefs", Context.MODE_PRIVATE)
        }
        private val sensorManager by lazy {
            getSystemService(Context.SENSOR_SERVICE) as? SensorManager
        }
        private val stepSensor by lazy {
            sensorManager?.getDefaultSensor(Sensor.TYPE_STEP_COUNTER)
        }
        private val dateFormatter = SimpleDateFormat("yyyy-MM-dd", Locale.US)
        private val numberFormatter = NumberFormat.getIntegerInstance(Locale.US)

        private var visible = false
        private var sensorRegistered = false
        private var todaySteps = 0L
        private var activeKcal = 0
        private var showFitnessHud = true

        // Unrestricted 360-degree unit quaternion orientation (zero gimbal lock, zero angle clamps)
        private var qw = 1f
        private var qx = 0f
        private var qy = 0f
        private var qz = 0f
        private var ringSpin = 0f
        private var wavePhase = 0f

        // Smooth touch-drag momentum inertia state (angular velocity in screen space)
        private var velAngleX = 0f
        private var velAngleY = 0f
        private var downX = 0f
        private var downY = 0f
        private var lastX = 0f
        private var lastY = 0f
        private var isDragging = false

        init {
            // Subtle initial tilt for sculptural 3D depth on launch
            applyWorldRotation(0.22f, -0.10f)
        }

        private val dotPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val haloPaint = Paint(Paint.ANTI_ALIAS_FLAG)
        private val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 1.8f
        }
        private val hudRect = RectF()
        private val hudBgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.argb(200, 10, 16, 24)
        }
        private val hudBorderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 2f
            color = Color.argb(85, 165, 243, 252)
        }
        private val hudTextPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            typeface = Typeface.MONOSPACE
            textAlign = Paint.Align.CENTER
            color = Color.argb(245, 224, 247, 255)
            letterSpacing = 0.08f
            setShadowLayer(12f, 0f, 0f, Color.argb(145, 56, 210, 255))
        }

        private val drawRunner = object : Runnable {
            override fun run() {
                if (visible) {
                    stepSimulation()
                    drawFrame()
                    handler.postDelayed(this, 16L) // ~60 FPS
                }
            }
        }

        override fun onVisibilityChanged(visible: Boolean) {
            this.visible = visible
            handler.removeCallbacks(drawRunner)
            if (visible) {
                refreshFitnessFromPrefs()
                registerStepSensor()
                handler.post(drawRunner)
            } else {
                unregisterStepSensor()
            }
        }

        override fun onSurfaceDestroyed(holder: SurfaceHolder) {
            super.onSurfaceDestroyed(holder)
            visible = false
            handler.removeCallbacks(drawRunner)
            unregisterStepSensor()
        }

        private fun hasActivityRecognitionPermission(): Boolean {
            return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ContextCompat.checkSelfPermission(
                    this@QuantumWallpaperService,
                    Manifest.permission.ACTIVITY_RECOGNITION
                ) == PackageManager.PERMISSION_GRANTED
            } else {
                true
            }
        }

        private fun registerStepSensor() {
            if (sensorRegistered) return
            val sensor = stepSensor ?: return
            if (!hasActivityRecognitionPermission()) return
            try {
                sensorRegistered = sensorManager?.registerListener(
                    this,
                    sensor,
                    SensorManager.SENSOR_DELAY_UI
                ) == true
            } catch (_: Exception) {
                sensorRegistered = false
            }
        }

        private fun unregisterStepSensor() {
            if (!sensorRegistered) return
            try {
                sensorManager?.unregisterListener(this)
            } catch (_: Exception) {
                // Ignore
            }
            sensorRegistered = false
        }

        private fun refreshFitnessFromPrefs() {
            showFitnessHud = fitnessPrefs.getBoolean("show_fitness_hud", true)
            val todayKey = dateFormatter.format(Date())
            val savedDate = fitnessPrefs.getString("last_date", "").orEmpty()
            todaySteps = if (savedDate == todayKey) {
                fitnessPrefs.getLong("today_steps", 0L).coerceAtLeast(0L)
            } else {
                0L
            }
            activeKcal = Math.round(todaySteps * 0.04).toInt()
        }

        override fun onSensorChanged(event: SensorEvent?) {
            if (event?.sensor?.type != Sensor.TYPE_STEP_COUNTER) return
            val totalSinceBoot = event.values.firstOrNull()?.toLong() ?: return
            val todayKey = dateFormatter.format(Date())
            val savedDate = fitnessPrefs.getString("last_date", "").orEmpty()
            var baseline = fitnessPrefs.getLong("baseline_steps", -1L)
            val priorTodaySteps = if (savedDate == todayKey) {
                fitnessPrefs.getLong("today_steps", 0L).coerceAtLeast(0L)
            } else {
                0L
            }

            if (savedDate != todayKey || baseline < 0L) {
                // New day rollover at midnight (or first sensor sample ever)
                baseline = totalSinceBoot
                todaySteps = 0L
            } else if (totalSinceBoot < baseline) {
                // Device rebooted mid-day; preserve steps recorded earlier today
                baseline = totalSinceBoot - priorTodaySteps
                todaySteps = priorTodaySteps
            } else {
                todaySteps = (totalSinceBoot - baseline).coerceAtLeast(0L)
            }

            activeKcal = Math.round(todaySteps * 0.04).toInt()
            fitnessPrefs.edit()
                .putString("last_date", todayKey)
                .putLong("baseline_steps", baseline)
                .putLong("today_steps", todaySteps)
                .apply()
        }

        override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
            // No-op
        }

        override fun onTouchEvent(event: MotionEvent) {
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    downX = event.x
                    downY = event.y
                    lastX = event.x
                    lastY = event.y
                    isDragging = false
                    velAngleX = 0f
                    velAngleY = 0f
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = event.x - lastX
                    val dy = event.y - lastY
                    val totalDist = hypot(event.x - downX, event.y - downY)
                    if (totalDist > 12f) {
                        isDragging = true
                    }
                    if (isDragging) {
                        val sens = 0.0085f
                        val ax = dy * sens
                        val ay = -dx * sens
                        applyWorldRotation(ax, ay)
                        velAngleX = ax
                        velAngleY = ay
                    }
                    lastX = event.x
                    lastY = event.y
                }
                MotionEvent.ACTION_UP -> {
                    if (!isDragging && abs(event.x - downX) <= 16f && abs(event.y - downY) <= 16f) {
                        // Single tap launches Sachu AI
                        val launch = Intent(this@QuantumWallpaperService, MainActivity::class.java).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                        }
                        startActivity(launch)
                    }
                    isDragging = false
                }
                MotionEvent.ACTION_CANCEL -> {
                    isDragging = false
                }
            }
            super.onTouchEvent(event)
        }

        private fun applyWorldRotation(angleX: Float, angleY: Float) {
            val mag = hypot(angleX, angleY)
            if (mag < 1e-6f) return
            val half = mag * 0.5f
            val s = sin(half) / mag
            val dw = cos(half)
            val dx = angleX * s
            val dy = angleY * s

            // Pre-multiply delta * current so drags always follow finger direction even when upside down
            val nw = dw * qw - dx * qx - dy * qy
            val nx = dw * qx + dx * qw + dy * qz
            val ny = dw * qy - dx * qz + dy * qw
            val nz = dw * qz + dx * qy - dy * qx

            val norm = kotlin.math.sqrt(nw * nw + nx * nx + ny * ny + nz * nz)
            if (norm > 1e-6f) {
                val inv = 1f / norm
                qw = nw * inv
                qx = nx * inv
                qy = ny * inv
                qz = nz * inv
            }
        }

        private fun stepSimulation() {
            // Continuous unrestricted 360-degree rotation + smooth momentum inertia
            if (!isDragging) {
                applyWorldRotation(velAngleX, velAngleY - 0.011f)
                velAngleX *= 0.94f
                velAngleY *= 0.94f
                if (abs(velAngleX) < 0.0001f) velAngleX = 0f
                if (abs(velAngleY) < 0.0001f) velAngleY = 0f
            }
            ringSpin += 0.016f
            wavePhase += 0.025f
        }

        private fun project3D(
            x: Float,
            y: Float,
            z: Float,
            cx: Float,
            cy: Float,
            fov: Float
        ): Triple<Float, Float, Float> {
            // Rotate vector (x, y, z) by unit quaternion (qw, qx, qy, qz)
            val tx = 2f * (qy * z - qz * y)
            val ty = 2f * (qz * x - qx * z)
            val tz = 2f * (qx * y - qy * x)

            val rx = x + qw * tx + (qy * tz - qz * ty)
            val ry = y + qw * ty + (qz * tx - qx * tz)
            val rz = z + qw * tz + (qx * ty - qy * tx)

            val perspective = fov / (fov + rz + 520f)
            return Triple(cx + rx * perspective, cy + ry * perspective, rz)
        }

        private fun drawOrbitRing(
            canvas: Canvas,
            cx: Float,
            cy: Float,
            radius: Float,
            tiltX: Float,
            tiltZ: Float,
            spinDir: Float,
            alpha: Int,
            colorRgb: Triple<Int, Int, Int>
        ) {
            ringPaint.color = Color.argb(alpha, colorRgb.first, colorRgb.second, colorRgb.third)
            val segs = 96
            val cosTX = cos(tiltX)
            val sinTX = sin(tiltX)
            val cosTZ = cos(tiltZ)
            val sinTZ = sin(tiltZ)
            val localSpin = ringSpin * spinDir

            var prevX = 0f
            var prevY = 0f
            for (i in 0..segs) {
                val a = (i.toFloat() / segs) * (Math.PI.toFloat() * 2f) + localSpin
                val lx = cos(a) * radius
                val lz = sin(a) * radius

                // Tilt X
                val y1 = -lz * sinTX
                val z1 = lz * cosTX
                // Tilt Z
                val x2 = lx * cosTZ - y1 * sinTZ
                val y2 = lx * sinTZ + y1 * cosTZ

                val (px, py, _) = project3D(x2, y2, z1, cx, cy, 560f)
                if (i > 0) {
                    canvas.drawLine(prevX, prevY, px, py, ringPaint)
                }
                prevX = px
                prevY = py
            }
        }

        private fun drawFrame() {
            var canvas: Canvas? = null
            try {
                canvas = surfaceHolder.lockCanvas()
                if (canvas == null) return

                val w = canvas.width.toFloat()
                val h = canvas.height.toFloat()
                val cx = w / 2f
                val cy = h * 0.50f
                val baseR = minOf(w, h) * 0.26f

                canvas.drawColor(Color.BLACK)

                // Crisp pinpoint nucleus (70% smaller radius & gentler glow)
                val breath = 1f + 0.045f * sin(wavePhase * 2f)
                val glowR = baseR * 0.36f * breath
                haloPaint.shader = RadialGradient(
                    cx, cy, glowR,
                    intArrayOf(
                        Color.argb(230, 255, 255, 255),
                        Color.argb(115, 165, 238, 255),
                        Color.argb(28, 34, 150, 210),
                        Color.TRANSPARENT
                    ),
                    floatArrayOf(0f, 0.24f, 0.6f, 1f),
                    Shader.TileMode.CLAMP
                )
                canvas.drawCircle(cx, cy, glowR, haloPaint)

                // 3 counter-rotating tilted 3D orbital rings
                drawOrbitRing(canvas, cx, cy, baseR * 1.18f, 0.55f, -0.32f, 1.0f, 115, Triple(205, 235, 250))
                drawOrbitRing(canvas, cx, cy, baseR * 1.34f, -0.78f, 0.44f, -0.82f, 88, Triple(135, 224, 255))
                drawOrbitRing(canvas, cx, cy, baseR * 1.50f, 1.08f, -0.58f, 0.64f, 64, Triple(220, 245, 255))

                // Full 360-degree rotating 3D harmonic dotted contour sphere
                val latBands = 18
                for (b in 1 until latBands) {
                    val lat = ((b.toFloat() / latBands) - 0.5f) * Math.PI.toFloat()
                    val cosLat = cos(lat)
                    val sinLat = sin(lat)
                    val dots = (cosLat * 34f).toInt().coerceAtLeast(8)
                    for (j in 0 until dots) {
                        val lon = (j.toFloat() / dots) * (Math.PI.toFloat() * 2f)
                        val wave = 1f + 0.12f * sin(lat * 4f - wavePhase * 2f) * cos(lon * 3f + wavePhase)
                        val x3 = cosLat * cos(lon) * baseR * wave
                        val y3 = sinLat * baseR * wave
                        val z3 = cosLat * sin(lon) * baseR * wave

                        val (px, py, pz) = project3D(x3, y3, z3, cx, cy, 560f)
                        val depth = ((-pz / baseR) + 1f) * 0.5f
                        val clamped = depth.coerceIn(0f, 1f)
                        val alpha = (42 + clamped * 205).toInt().coerceIn(0, 255)
                        val dotSize = 1.4f + clamped * 2.5f

                        dotPaint.color = if (clamped > 0.65f) {
                            Color.argb(alpha, 242, 251, 255)
                        } else {
                            Color.argb(alpha, 125, 224, 255)
                        }
                        canvas.drawCircle(px, py, dotSize, dotPaint)
                    }
                }

                // Minimalist futuristic Steps & Calories HUD pill below the hologram
                if (showFitnessHud) {
                    drawFitnessHud(canvas, w, h, cx, cy, baseR)
                }
            } finally {
                if (canvas != null) {
                    surfaceHolder.unlockCanvasAndPost(canvas)
                }
            }
        }

        private fun drawFitnessHud(
            canvas: Canvas,
            w: Float,
            h: Float,
            cx: Float,
            cy: Float,
            baseR: Float
        ) {
            val density = resources.displayMetrics.density
            val formattedSteps = numberFormatter.format(todaySteps)
            val label = "STEPS  $formattedSteps   |   BURNED  $activeKcal KCAL"

            val maxPillWidth = w * 0.88f
            var textSize = (11.5f * density).coerceIn(22f, 40f)
            hudTextPaint.textSize = textSize
            var measuredWidth = hudTextPaint.measureText(label)
            val padX = (18f * density).coerceIn(28f, 56f)
            if (measuredWidth + padX * 2f > maxPillWidth && measuredWidth > 0f) {
                val scale = (maxPillWidth - padX * 2f) / measuredWidth
                textSize *= scale
                hudTextPaint.textSize = textSize
                measuredWidth = hudTextPaint.measureText(label)
            }

            val pillW = measuredWidth + padX * 2f
            val pillH = textSize * 2.55f
            // Position cleanly below the outer orbital hologram radius at centerY + orbRadius + 80f
            val orbRadius = baseR * 1.50f
            val hudCenterY = (cy + orbRadius + 80f).coerceAtMost(h * 0.84f)

            hudRect.set(
                cx - pillW * 0.5f,
                hudCenterY - pillH * 0.5f,
                cx + pillW * 0.5f,
                hudCenterY + pillH * 0.5f
            )
            val radius = pillH * 0.5f
            canvas.drawRoundRect(hudRect, radius, radius, hudBgPaint)
            hudBorderPaint.strokeWidth = (1f * density).coerceIn(1.2f, 3f)
            canvas.drawRoundRect(hudRect, radius, radius, hudBorderPaint)

            val fm = hudTextPaint.fontMetrics
            val textBaseline = hudCenterY - (fm.ascent + fm.descent) * 0.5f
            canvas.drawText(label, cx, textBaseline, hudTextPaint)
        }
    }
}
