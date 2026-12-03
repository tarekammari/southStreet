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
        // Android fixes a channel's sound when it is made, so each ringtone has its own call channel.
        val RINGS = listOf("kovo", "zorna", "majd")
        private const val OLD_CALLS = "kovo_calls_v1"
        const val CH_MSGS = "kovo_messages_v1"
        const val CH_ACTIVE = "kovo_active_call_v1"
        const val PREFS = "kovo"

        private fun rawOf(id: String) = when (id) {
            "zorna" -> R.raw.ring_zorna
            "majd" -> R.raw.ring_majd
            else -> R.raw.ring_kovo
        }
        private fun labelOf(id: String) = when (id) {
            "zorna" -> R.string.ring_zorna
            "majd" -> R.string.ring_majd
            else -> R.string.ring_kovo
        }

        fun ringId(ctx: Context): String =
            ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString("ring", "kovo").takeIf { it in RINGS } ?: "kovo"

        fun setRing(ctx: Context, id: String) {
            if (id in RINGS) ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString("ring", id).apply()
        }

        /** The call channel for the chosen ringtone. */
        fun callChannel(ctx: Context) = "kovo_calls_${ringId(ctx)}_v2"

        fun channels(ctx: Context) {
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.deleteNotificationChannel(OLD_CALLS)
            val calls = RINGS.map { id ->
                NotificationChannel("kovo_calls_${id}_v2", ctx.getString(R.string.ch_calls) + " · " + ctx.getString(labelOf(id)),
                    NotificationManager.IMPORTANCE_HIGH).apply {
                    setSound(Uri.parse("android.resource://${ctx.packageName}/${rawOf(id)}"), AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 700, 500, 700, 500, 700)
                    lockscreenVisibility = android.app.Notification.VISIBILITY_PUBLIC
                }
            }
            val msgs = NotificationChannel(CH_MSGS, ctx.getString(R.string.ch_messages), NotificationManager.IMPORTANCE_HIGH).apply {
                enableVibration(true)
            }
            val active = NotificationChannel(CH_ACTIVE, ctx.getString(R.string.ch_active), NotificationManager.IMPORTANCE_LOW).apply {
                setSound(null, null)
            }
            nm.createNotificationChannels(calls + listOf(msgs, active))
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
