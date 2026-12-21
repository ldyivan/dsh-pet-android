package com.dsh.pet

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.projection.MediaProjectionManager
import android.os.Bundle

/** 透明中转：申请屏幕录制/截屏权限并把结果交给 PetService。 */
class ScreenCaptureActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return
        val reqId = intent.getStringExtra(EXTRA_REQ_ID) ?: ""
        if (reqId.isEmpty()) { finish(); return }
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as? MediaProjectionManager
        if (mgr == null) {
            PetServiceRef.instance?.handleScreenCaptureResult(reqId, RESULT_CANCELED, null)
            finish()
            return
        }
        @Suppress("DEPRECATION")
        startActivityForResult(mgr.createScreenCaptureIntent(), 6011)
    }

    @Deprecated("Activity result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        val reqId = intent.getStringExtra(EXTRA_REQ_ID) ?: ""
        android.util.Log.i("dsh-pet", "ScreenCaptureActivity result req=$reqId code=$resultCode hasData=${data != null}")
        if (requestCode == 6011 && reqId.isNotEmpty()) {
            val svc = PetServiceRef.instance
            if (svc != null) {
                svc.handleScreenCaptureResult(reqId, resultCode, data)
            } else {
                android.util.Log.w("dsh-pet", "ScreenCaptureActivity: PetServiceRef.instance 为 null，无法回传截图结果")
            }
        }
        finish()
    }

    companion object {
        const val EXTRA_REQ_ID = "req_id"
    }
}
