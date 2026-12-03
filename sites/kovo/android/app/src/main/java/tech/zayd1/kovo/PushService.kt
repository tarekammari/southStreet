package tech.zayd1.kovo

import android.app.Notification
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage

// What the KOVO server sends (data only, never message text):
//   type=call      from, name, call (id), video (0/1)  → ring: full-screen call screen + KOVO ringtone
//   type=call_end  call                               → stop ringing
//   type=msg       from, name                         → "New message" alert
class PushService : FirebaseMessagingService() {

    override fun onNewToken(token: String) = KovoApp.saveToken(this, token)

    override fun onMessageReceived(m: RemoteMessage) {
        val d = m.data
        val name = d["name"].orEmpty().ifBlank { getString(R.string.app_name) }
        when (d["type"]) {
            "call" -> {
                // KOVO is open on the screen: the page rings by itself.
                if (MainActivity.visible) return
                // Old pushes (the phone was offline) must not ring.
                val ts = d["ts"]?.toLongOrNull() ?: 0L
                // (A little slack: the phone's clock may be off by a bit.)
                if (ts > 0 && System.currentTimeMillis() - ts > 90_000) return
                Calls.ring(this, name, (d["peer"] ?: d["from"]).orEmpty(), d["call"].orEmpty(), d["video"] == "1")
            }
            "call_end" -> Calls.stop(this, d["call"].orEmpty(), missedFrom = name)
            "msg" -> if (!MainActivity.visible) message(this, name, (d["peer"] ?: d["from"]).orEmpty())
        }
    }

    private fun message(ctx: Context, name: String, from: String) {
        val open = PendingIntent.getActivity(ctx, from.hashCode(),
            Intent(ctx, MainActivity::class.java).putExtra("chat", from).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(ctx, KovoApp.CH_MSGS)
            .setSmallIcon(R.drawable.ic_stat_kovo)
            .setColor(0xFFD70015.toInt())
            .setContentTitle(name)
            .setContentText(ctx.getString(R.string.new_message))
            .setCategory(Notification.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setContentIntent(open)
            .setGroup("kovo_msgs")
            .build()
        try { NotificationManagerCompat.from(ctx).notify("msg:$from", 1, n) } catch (_: SecurityException) { }
    }
}

object Calls {
    const val NOTIF_ID = 7001
    private var ringingCall = ""

    fun ring(ctx: Context, name: String, from: String, callId: String, video: Boolean) {
        ringingCall = callId
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val screen = Intent(ctx, CallActivity::class.java)
            .putExtra("name", name).putExtra("from", from).putExtra("call", callId).putExtra("video", video)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_USER_ACTION)
        val full = PendingIntent.getActivity(ctx, 1, screen, flags)
        val answer = PendingIntent.getActivity(ctx, 2, answerIntent(ctx, callId), flags)
        val decline = PendingIntent.getBroadcast(ctx, 3, Intent(ctx, DeclineReceiver::class.java).putExtra("call", callId), flags)
        val caller = Person.Builder().setName(name).setImportant(true).build()
        val n = NotificationCompat.Builder(ctx, KovoApp.callChannel(ctx))
            .setSmallIcon(R.drawable.ic_stat_kovo)
            .setColor(0xFF16A34A.toInt())
            .setContentTitle(name)
            .setContentText(ctx.getString(if (video) R.string.incoming_video else R.string.incoming_voice))
            .setCategory(Notification.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setTimeoutAfter(45_000)
            .setFullScreenIntent(full, true)
            .setContentIntent(full)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer).setIsVideo(video))
            .build()
        n.flags = n.flags or Notification.FLAG_INSISTENT        // the ringtone repeats until answered
        try { NotificationManagerCompat.from(ctx).notify(NOTIF_ID, n) } catch (_: SecurityException) { }
    }

    fun answerIntent(ctx: Context, callId: String): Intent =
        Intent(ctx, MainActivity::class.java).putExtra("answer", callId)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)

    /** Stop ringing (answered, declined, or the caller hung up). */
    fun stop(ctx: Context, callId: String, missedFrom: String? = null) {
        if (callId.isNotEmpty() && ringingCall.isNotEmpty() && callId != ringingCall) return
        NotificationManagerCompat.from(ctx).cancel(NOTIF_ID)
        CallActivity.current?.finish()
        if (missedFrom != null && ringingCall.isNotEmpty()) missed(ctx, missedFrom)
        ringingCall = ""
    }

    fun clear() { ringingCall = "" }

    private fun missed(ctx: Context, name: String) {
        val open = PendingIntent.getActivity(ctx, 4, Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        val n = NotificationCompat.Builder(ctx, KovoApp.CH_MSGS)
            .setSmallIcon(R.drawable.ic_stat_kovo).setColor(0xFFD70015.toInt())
            .setContentTitle(name).setContentText(ctx.getString(R.string.missed_call))
            .setCategory(Notification.CATEGORY_MISSED_CALL).setAutoCancel(true).setContentIntent(open).build()
        try { NotificationManagerCompat.from(ctx).notify("missed", 2, n) } catch (_: SecurityException) { }
    }
}
