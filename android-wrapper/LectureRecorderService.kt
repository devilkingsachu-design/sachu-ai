package com.sachu.assistant

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import java.io.File
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Smart Lecture & Viva Audio Recorder Foreground Service.
 * Records clean AAC audio in the background as a foreground service (FOREGROUND_SERVICE_MICROPHONE)
 * with a subtle status notification and automatic file saving.
 */
class LectureRecorderService : Service() {

    companion object {
        private const val TAG = "LectureRecorder"
        private const val CHANNEL_ID = "sachu_lecture_channel"
        private const val NOTIFICATION_ID = 5510

        const val ACTION_START = "com.sachu.assistant.action.START_LECTURE_REC"
        const val ACTION_STOP = "com.sachu.assistant.action.STOP_LECTURE_REC"

        @Volatile
        var isRecording: Boolean = false
            private set

        @Volatile
        var lastRecordingPath: String? = null
            private set

        fun startRecording(context: Context) {
            val intent = Intent(context, LectureRecorderService::class.java).apply {
                action = ACTION_START
            }
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    context.startForegroundService(intent)
                } else {
                    context.startService(intent)
                }
            } catch (e: Exception) {
                Log.e(TAG, "Failed to start LectureRecorderService: ${e.message}")
            }
        }

        fun stopRecording(context: Context) {
            val intent = Intent(context, LectureRecorderService::class.java).apply {
                action = ACTION_STOP
            }
            try {
                context.startService(intent)
            } catch (_: Exception) {
                try {
                    context.stopService(Intent(context, LectureRecorderService::class.java))
                } catch (_: Exception) {
                }
            }
        }
    }

    private var mediaRecorder: MediaRecorder? = null
    private var currentOutputFile: File? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var recordingSeconds = 0
    private val timerHandler = Handler(Looper.getMainLooper())
    private val timerRunnable = object : Runnable {
        override fun run() {
            if (isRecording) {
                recordingSeconds++
                updateNotification("Recording class lecture... (${formatTimer(recordingSeconds)})")
                timerHandler.postDelayed(this, 1000L)
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action
        if (action == ACTION_STOP) {
            stopRecorderAndFinalize()
            stopSelf()
            return START_NOT_STICKY
        }

        if (!isRecording) {
            startRecorder()
        }
        return START_STICKY
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Lecture & Class Recording",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Active foreground recording for class lectures and viva notes."
            }
            val nm = getSystemService(NotificationManager::class.java)
            nm?.createNotificationChannel(channel)
        }
    }

    private fun buildNotification(text: String): Notification {
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle("Sachu Lecture Recorder")
            .setContentText(text)
            .setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .build()
    }

    private fun updateNotification(text: String) {
        try {
            val nm = getSystemService(NotificationManager::class.java)
            nm?.notify(NOTIFICATION_ID, buildNotification(text))
        } catch (_: Exception) {
        }
    }

    private fun startRecorder() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Log.w(TAG, "Cannot record lecture: RECORD_AUDIO not granted.")
            stopSelf()
            return
        }

        try {
            val notification = buildNotification("Initializing class lecture recording...")
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }

            val stamp = SimpleDateFormat("yyyyMMdd_HHmmss", Locale.US).format(Date())
            val dir = File(cacheDir, "sachu_lectures").apply { mkdirs() }
            val file = File(dir, "lecture_$stamp.m4a")
            currentOutputFile = file

            val recorder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                MediaRecorder(this)
            } else {
                @Suppress("DEPRECATION")
                MediaRecorder()
            }.apply {
                setAudioSource(MediaRecorder.AudioSource.MIC)
                setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
                setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
                setAudioEncodingBitRate(128000)
                setAudioSamplingRate(44100)
                setOutputFile(file.absolutePath)
                prepare()
                start()
            }

            mediaRecorder = recorder
            isRecording = true
            recordingSeconds = 0
            timerHandler.postDelayed(timerRunnable, 1000L)
            Log.i(TAG, "Lecture recording started successfully at ${file.absolutePath}")
        } catch (e: Exception) {
            Log.e(TAG, "Failed to start MediaRecorder: ${e.message}")
            isRecording = false
            stopSelf()
        }
    }

    fun stopRecorderAndFinalize(): String? {
        if (!isRecording) return lastRecordingPath
        try {
            timerHandler.removeCallbacks(timerRunnable)
            mediaRecorder?.apply {
                stop()
                release()
            }
        } catch (e: Exception) {
            Log.w(TAG, "MediaRecorder stop error: ${e.message}")
        } finally {
            mediaRecorder = null
            isRecording = false
        }

        val path = currentOutputFile?.absolutePath
        if (path != null && File(path).exists()) {
            lastRecordingPath = path
            Log.i(TAG, "Lecture recording finalized at $path")
            
            // Notify WebView / MainActivity if alive
            try {
                val intent = Intent("com.sachu.assistant.LECTURE_RECORDED").apply {
                    putExtra("EXTRA_FILE_PATH", path)
                }
                sendBroadcast(intent)
            } catch (_: Exception) {
            }
        }
        return path
    }

    override fun onDestroy() {
        stopRecorderAndFinalize()
        super.onDestroy()
    }

    private fun formatTimer(sec: Int): String {
        val m = sec / 60
        val s = sec % 60
        return "%02d:%02d".format(m, s)
    }
}
