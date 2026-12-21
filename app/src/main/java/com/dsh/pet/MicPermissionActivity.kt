package com.dsh.pet

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

/** 透明权限中转：申请麦克风权限后回调 PetService 继续语音识别。 */
class MicPermissionActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return
        val reqId = intent.getStringExtra(EXTRA_REQ_ID) ?: ""
        if (reqId.isEmpty()) { finish(); return }
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) {
            PetServiceRef.instance?.startSpeechRecognizer(reqId)
            finish()
            return
        }
        ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), 5011)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        val reqId = intent.getStringExtra(EXTRA_REQ_ID) ?: ""
        val granted = grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED
        if (granted) {
            PetServiceRef.instance?.startSpeechRecognizer(reqId)
        } else {
            // 结果回调给 JS
            val svc = PetServiceRef.instance
            if (svc != null && reqId.isNotEmpty()) {
                svc.deliverSpeechPermissionDenied(reqId)
            }
        }
        finish()
    }

    companion object {
        const val EXTRA_REQ_ID = "req_id"
    }
}
