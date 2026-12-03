package tech.zayd1.kovo

import android.app.KeyguardManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity

// The full-screen ringing screen (also over the lock screen). The ringtone itself is the call
// notification's sound, repeated until Answer / Decline or until the caller hangs up.
class CallActivity : ComponentActivity() {
    companion object { var current: CallActivity? = null }
    private val timeout = Handler(Looper.getMainLooper())

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        current = this
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        val name = intent.getStringExtra("name").orEmpty()
        val callId = intent.getStringExtra("call").orEmpty()
        val video = intent.getBooleanExtra("video", false)
        val dp = resources.displayMetrics.density

        fun round(color: Int, label: String, onClick: () -> Unit) = Button(this).apply {
            text = label
            setTextColor(Color.WHITE)
            textSize = 16f
            isAllCaps = false
            background = GradientDrawable().apply { shape = GradientDrawable.RECTANGLE; cornerRadius = 40 * dp; setColor(color) }
            setPadding((28 * dp).toInt(), 0, (28 * dp).toInt(), 0)
            minHeight = (64 * dp).toInt()
            setOnClickListener { onClick() }
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(Color.parseColor("#0d1014"))
            setPadding((24 * dp).toInt(), (96 * dp).toInt(), (24 * dp).toInt(), (64 * dp).toInt())
        }
        root.addView(TextView(this).apply {
            text = getString(R.string.app_name) + " · " + getString(R.string.e2e)
            setTextColor(Color.parseColor("#9aa3ad")); textSize = 13f; gravity = Gravity.CENTER
        })
        root.addView(TextView(this).apply {
            text = name.take(1).uppercase()
            setTextColor(Color.WHITE); textSize = 44f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            background = GradientDrawable().apply { shape = GradientDrawable.OVAL; setColor(Color.parseColor("#d70015")) }
            layoutParams = LinearLayout.LayoutParams((120 * dp).toInt(), (120 * dp).toInt()).apply { topMargin = (40 * dp).toInt() }
        })
        root.addView(TextView(this).apply {
            text = name; setTextColor(Color.WHITE); textSize = 28f; typeface = Typeface.DEFAULT_BOLD; gravity = Gravity.CENTER
            layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT).apply { topMargin = (20 * dp).toInt() }
        })
        root.addView(TextView(this).apply {
            text = getString(if (video) R.string.incoming_video else R.string.incoming_voice)
            setTextColor(Color.parseColor("#c9d1d9")); textSize = 16f; gravity = Gravity.CENTER
        })
        root.addView(LinearLayout(this).apply { layoutParams = LinearLayout.LayoutParams(MATCH_PARENT, 0, 1f) })
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER }
        row.addView(round(Color.parseColor("#e5484d"), getString(R.string.decline)) {
            Calls.stop(this, callId); finish()
        })
        row.addView(LinearLayout(this).apply { layoutParams = LinearLayout.LayoutParams((56 * dp).toInt(), 1) })
        row.addView(round(Color.parseColor("#16a34a"), getString(R.string.answer)) {
            Calls.stop(this, callId)
            Calls.clear()
            // Unlock (asks for the PIN if there is one) and open KOVO, which picks up the call.
            getSystemService(KeyguardManager::class.java)?.requestDismissKeyguard(this, null)
            startActivity(Calls.answerIntent(this, callId))
            finish()
        })
        root.addView(row)
        setContentView(root)
        timeout.postDelayed({ finish() }, 45_000)
    }

    override fun onDestroy() {
        timeout.removeCallbacksAndMessages(null)
        if (current === this) current = null
        super.onDestroy()
    }
}

class DeclineReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) = Calls.stop(ctx, intent.getStringExtra("call").orEmpty())
}
