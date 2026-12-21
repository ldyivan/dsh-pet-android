package com.dsh.pet

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.util.Log

/**
 * 透明中转 Activity：给悬浮窗 Service 里的 WebView 提供文件选择器。
 *
 * Service 没有 startActivityForResult，WebView 的 <input type=file> 也无法直接在悬浮窗里
 * 弹系统选择器；这里用一个无 UI 的 Activity 拉起 ACTION_OPEN_DOCUMENT，再把结果回传给
 * PetService.pendingFileChooser。
 */
class ChatFilePickActivity : Activity() {

    private var delivered = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) return // 重建时等待系统回调 onActivityResult
        try {
            val accept = intent.getStringArrayExtra(EXTRA_ACCEPT_TYPES) ?: emptyArray()
            val mimes = accept
                .map { it.trim() }
                .filter { it.isNotEmpty() && it != "*/*" }
                .toTypedArray()
            // 用 ACTION_GET_CONTENT：兼容性比 OPEN_DOCUMENT 更好（WebView 文件选择场景常见）。
            val i = Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = when {
                    mimes.isEmpty() -> "image/*"
                    mimes.size == 1 -> mimes[0]
                    else -> if (mimes.any { it.startsWith("image/") }) "image/*" else "*/*"
                }
                if (mimes.size > 1) putExtra(Intent.EXTRA_MIME_TYPES, mimes)
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, intent.getBooleanExtra(EXTRA_ALLOW_MULTIPLE, false))
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            @Suppress("DEPRECATION")
            startActivityForResult(Intent.createChooser(i, "选择图片"), REQ_PICK)
        } catch (e: Exception) {
            Log.w("dsh-pet", "打开文件选择器失败: ${e.message}")
            finishWithResult(null)
        }
    }

    @Deprecated("Activity result")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQ_PICK) return
        val uris = if (resultCode == RESULT_OK) collectUris(data) else null
        Log.i("dsh-pet", "文件选择结果: ok=${resultCode == RESULT_OK} count=${uris?.size ?: 0}")
        finishWithResult(uris)
    }

    override fun onDestroy() {
        // 兜底：异常销毁/finishOnTaskLaunch 等场景下也必须回调 WebView，否则 file chooser 永久卡死。
        if (!delivered) {
            Log.w("dsh-pet", "ChatFilePickActivity 销毁但未回传结果，兜底取消")
            delivered = true
            try {
                PetServiceHolder.take()?.onReceiveValue(null)
            } catch (_: Exception) {
            }
        }
        super.onDestroy()
    }

    private fun collectUris(data: Intent?): Array<Uri>? {
        if (data == null) return null
        val out = ArrayList<Uri>()
        val clip = data.clipData
        if (clip != null && clip.itemCount > 0) {
            for (idx in 0 until clip.itemCount) {
                val u = clip.getItemAt(idx)?.uri ?: continue
                out.add(u)
            }
        }
        if (out.isEmpty()) {
            val one = data.data
            if (one != null) out.add(one)
        }
        if (out.isEmpty()) return null
        // 尽量为返回的 URI 授予可读权限（对 WebView 读取 content:// 有帮助）
        for (u in out) {
            try {
                grantUriPermission(packageName, u, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {
            }
        }
        return out.toTypedArray()
    }

    private fun finishWithResult(uris: Array<Uri>?) {
        if (delivered) return
        delivered = true
        val cb = PetServiceHolder.take()
        try {
            cb?.onReceiveValue(uris)
        } catch (e: Exception) {
            Log.w("dsh-pet", "回传文件选择结果失败: ${e.message}")
        }
        if (!isFinishing) finish()
        @Suppress("DEPRECATION")
        overridePendingTransition(0, 0)
    }

    companion object {
        const val EXTRA_ACCEPT_TYPES = "accept_types"
        const val EXTRA_ALLOW_MULTIPLE = "allow_multiple"
        private const val REQ_PICK = 4101
    }
}

/** 让中转 Activity 取到 Service 里的回调（Service 单实例）。 */
internal object PetServiceHolder {
    fun take(): android.webkit.ValueCallback<Array<Uri>>? {
        val svc = PetServiceRef.instance ?: return null
        val cb = svc.pendingFileChooser
        svc.pendingFileChooser = null
        return cb
    }
}

/** PetService 实例弱引用位：由 PetService 在 onCreate/onDestroy 维护。 */
internal object PetServiceRef {
    @Volatile
    var instance: PetService? = null
}
