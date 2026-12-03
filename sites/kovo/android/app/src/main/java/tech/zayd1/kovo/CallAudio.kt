package tech.zayd1.kovo

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build

/** Call sound: phone-call mode (the phone's own echo cancelling), earpiece or loudspeaker. */
object CallAudio {
    private fun am(ctx: Context) = ctx.getSystemService(AudioManager::class.java)

    fun start(ctx: Context) {
        am(ctx).mode = AudioManager.MODE_IN_COMMUNICATION
    }

    fun speaker(ctx: Context, on: Boolean) {
        val am = am(ctx)
        am.mode = AudioManager.MODE_IN_COMMUNICATION
        if (Build.VERSION.SDK_INT >= 31) {
            if (on) am.availableCommunicationDevices.firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
                ?.let { am.setCommunicationDevice(it) }
            else am.clearCommunicationDevice()
        } else {
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = on
        }
    }

    fun stop(ctx: Context) {
        val am = am(ctx)
        if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice()
        else {
            @Suppress("DEPRECATION")
            am.isSpeakerphoneOn = false
        }
        am.mode = AudioManager.MODE_NORMAL
    }
}
