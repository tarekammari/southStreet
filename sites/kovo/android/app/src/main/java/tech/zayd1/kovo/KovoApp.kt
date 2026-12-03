package tech.zayd1.kovo

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.net.Uri
import android.util.Log
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging

// KOVO for Android: the KOVO web app inside a WebView, plus what a web page cannot do on its own:
// ring with a full-screen call screen and show message alerts while KOVO is closed and the screen is off
// (Firebase push, which carries no message text), and keep a call going with the screen off.
class KovoApp : Application() {
    override fun onCreate() {
        super.onCreate()
        channels(this)
        startPush(this)
    }

    companion object {
        const val CH_CALLS = "kovo_calls_v1"
        const val CH_MSGS = "kovo_messages_v1"
        const val CH_ACTIVE = "kovo_active_call_v1"
        const val PREFS = "kovo"

        fun ringtone(ctx: Context): Uri = Uri.parse("android.resource://${ctx.packageName}/${R.raw.kovo_ring}")

        fun channels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            val calls = NotificationChannel(CH_CALLS, ctx.getString(R.string.ch_calls), NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(ringtone(ctx), AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 700, 500, 700, 500, 700)
                lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
            }
            val msgs = NotificationChannel(CH_MSGS, ctx.getString(R.string.ch_messages), NotificationManager.IMPORTANCE_HIGH).apply {
                enableVibration(true)
            }
            val active = NotificationChannel(CH_ACTIVE, ctx.getString(R.string.ch_active), NotificationManager.IMPORTANCE_LOW).apply {
                setSound(null, null)
            }
            nm.createNotificationChannels(listOf(calls, msgs, active))
        }

        fun pushConfigured() = BuildConfig.FB_APP_ID.isNotBlank() && BuildConfig.FB_API_KEY.isNotBlank()

        fun startPush(ctx: Context) {
            if (!pushConfigured()) return
            try {
                if (FirebaseApp.getApps(ctx).isEmpty()) {
                    FirebaseApp.initializeApp(ctx, FirebaseOptions.Builder()
                        .setApplicationId(BuildConfig.FB_APP_ID)
                        .setApiKey(BuildConfig.FB_API_KEY)
                        .setProjectId(BuildConfig.FB_PROJECT_ID)
                        .setGcmSenderId(BuildConfig.FB_SENDER_ID)
                        .build())
                }
                val fm = FirebaseMessaging.getInstance()
                fm.isAutoInitEnabled = true
                fm.token.addOnSuccessListener { saveToken(ctx, it) }
            } catch (e: Exception) {
                Log.w("KOVO", "push off: ${e.message}")
            }
        }

        fun saveToken(ctx: Context, token: String) {
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("push_token", token).apply()
            MainActivity.current?.sendTokenToPage(token)
        }

        fun token(ctx: Context): String = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("push_token", "") ?: ""
    }
}
