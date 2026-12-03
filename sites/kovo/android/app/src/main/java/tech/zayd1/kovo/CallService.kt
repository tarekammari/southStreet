package tech.zayd1.kovo

import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

// While a call is going on, this keeps KOVO running (microphone, and camera for video) when the
// screen turns off or another app is opened, with the usual "call in progress" notification.
class CallService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val video = intent?.getBooleanExtra("video", false) == true
        val open = PendingIntent.getActivity(this, 5, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(this, KovoApp.CH_ACTIVE)
            .setSmallIcon(R.drawable.ic_stat_kovo)
            .setColor(0xFF16A34A.toInt())
            .setContentTitle(getString(R.string.call_in_progress))
            .setContentText(getString(R.string.tap_to_return))
            .setOngoing(true)
            .setContentIntent(open)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .build()
        val type = if (Build.VERSION.SDK_INT >= 30) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE or (if (video) ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA else 0)
        } else 0
        try { ServiceCompat.startForeground(this, 7002, n, type) } catch (_: Exception) { stopSelf() }
        return START_NOT_STICKY
    }
}
