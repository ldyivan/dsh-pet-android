package com.dsh.pet

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.PixelFormat
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.webkit.WebViewAssetLoader
import org.json.JSONObject

/** A bounded, transparent system overlay. No Activity, full-screen page or modal scrim. */
class NewYearOverlayService : Service() {
    companion object {
        const val REPLAY = "replay"
        private const val CHANNEL = "dsh-pet-greeting"
        private const val NOTIFICATION_ID = 7343
    }

    private val main = Handler(Looper.getMainLooper())
    private val wm get() = getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var web: WebView? = null
    private var replay = false
    private var closing = false
    private var finished = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val manager = getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "新年祝福", NotificationManager.IMPORTANCE_LOW))
        val openSettings = PendingIntent.getActivity(this, NOTIFICATION_ID,
            Intent(this, SettingsActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
        startForeground(NOTIFICATION_ID, Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.star_on)
            .setContentTitle("新年祝福")
            .setContentText("新年闪卡正在悬浮展示")
            .setContentIntent(openSettings).setOngoing(true).setShowWhen(false).build())
        if (web != null) return START_NOT_STICKY
        replay = intent?.getBooleanExtra(REPLAY, false) ?: false
        val today = java.time.LocalDate.now()
        if (replay && !Store.prefBool(this, NewYearPolicy.COLLECTED, false)) {
            finishOverlay(false)
            return START_NOT_STICKY
        }
        if (!replay && (today.isBefore(NewYearPolicy.firstDay) || today.isAfter(NewYearPolicy.lastDay))) {
            finishOverlay(true)
            return START_NOT_STICKY
        }
        try {
            check(Settings.canDrawOverlays(this)) { "请先授予悬浮窗权限" }
            showOverlay()
        } catch (e: Exception) {
            Toast.makeText(this, "闪卡未能显示：${e.message}", Toast.LENGTH_LONG).show()
            finishOverlay(!replay)
        }
        return START_NOT_STICKY
    }

    private fun windowParams(): WindowManager.LayoutParams {
        val metrics = resources.displayMetrics
        val density = metrics.density
        val width = minOf((340 * density).toInt(), (metrics.widthPixels - 32 * density).toInt()).coerceAtLeast(1)
        val height = minOf((530 * density).toInt(), (metrics.heightPixels - 64 * density).toInt()).coerceAtLeast(1)
        return WindowManager.LayoutParams(width, height,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT).apply { gravity = Gravity.CENTER }
    }

    private fun showOverlay() {
        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this)).build()
        val view = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            isVerticalScrollBarEnabled = false
            isHorizontalScrollBarEnabled = false
            overScrollMode = View.OVER_SCROLL_NEVER
            settings.javaScriptEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.domStorageEnabled = false
            addJavascriptInterface(CardBridge(), "GreetingNative")
            webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(view: WebView?, request: WebResourceRequest): WebResourceResponse? =
                    loader.shouldInterceptRequest(request.url) ?: WebResourceResponse("text/plain", "UTF-8", 403,
                        "Forbidden", emptyMap(), java.io.ByteArrayInputStream(ByteArray(0)))
                override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest): Boolean = true
                override fun onPageFinished(view: WebView?, url: String?) {
                    evaluateJavascript("window.greeting && window.greeting.configure($replay)", null)
                }
            }
        }
        web = view
        wm.addView(view, windowParams())
        view.loadUrl("https://appassets.androidplatform.net/assets/newyear/index.html")
    }

    private inner class CardBridge {
        @JavascriptInterface fun collect() { main.post {
            if (closing || finished) return@post
            if (!replay) {
                val saved = synchronized(Store.dataLock) {
                    val ui = try { JSONObject(Store.readUiSettings(this@NewYearOverlayService)) } catch (_: Exception) { JSONObject() }
                    val flags = ui.optJSONObject("flags") ?: JSONObject()
                    ui.put("flags", flags.put(NewYearPolicy.COLLECTED, true))
                    Store.writeUiSettings(this@NewYearOverlayService, ui.toString())
                }
                if (!saved) {
                    web?.evaluateJavascript("window.greeting.failed()", null)
                    Toast.makeText(this@NewYearOverlayService, "祝福未能保存，请检查存储空间后重试", Toast.LENGTH_LONG).show()
                    return@post
                }
            }
            closing = true
            web?.evaluateJavascript("window.greeting.collected()", null)
            // Do not leave an invisible window behind if Chromium drops the animation callback.
            main.postDelayed({ finishOverlay(!replay) }, 1300)
        } }
        @JavascriptInterface fun animationFinished() { main.post { if (closing) finishOverlay(!replay) } }
    }

    private fun removeOverlay() {
        web?.let { view ->
            if (view.isAttachedToWindow) wm.removeViewImmediate(view)
            view.removeJavascriptInterface("GreetingNative")
            view.stopLoading()
            view.destroy()
        }
        web = null
    }

    private fun finishOverlay(startPet: Boolean) {
        if (finished) return
        finished = true
        main.removeCallbacksAndMessages(null)
        removeOverlay()
        if (startPet) {
            KeepAlive.setWanted(this, true)
            KeepAlive.scheduleWatchdog(this)
            KeepAlive.startPet(this, "greeting-collected")
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        web?.takeIf { it.isAttachedToWindow }?.let { wm.updateViewLayout(it, windowParams()) }
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        removeOverlay()
        super.onDestroy()
    }
}
