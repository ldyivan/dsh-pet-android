package com.dsh.pet

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.RemoteViews
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 桌面小组件：笔记。
 *
 * 结构与提醒组件同构（同圆角卡片、同标题栏/分隔线/空态/底部入口的视觉），
 * 额外支持增删改查：
 *  · 每条笔记右侧「编辑」「删除」小按钮；
 *  · 底部「＋ 新建笔记」；
 *  · 点标题区域 → 打开独立编辑页。
 *
 * 所有写操作走 [NoteStore]（与设置页「笔记」tab / 气泡 /notes 同一份 notes.json），
 * 写完立刻 [refresh] 重画本组件；设置页回到前台时也会自行刷新。
 */
class NoteWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        val views = buildViews(context)
        for (id in appWidgetIds) appWidgetManager.updateAppWidget(id, views)
    }

    /** 点击行/按钮的广播：编辑、删除、新建。 */
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_DELETE -> {
                val id = intent.getStringExtra(EXTRA_ID).orEmpty()
                if (id.isNotEmpty()) NoteStore.delete(context, id)
                refresh(context)
            }
            ACTION_EDIT, ACTION_NEW -> {
                val id = intent.getStringExtra(EXTRA_ID).orEmpty()
                val open = Intent(context, NoteEditActivity::class.java).apply {
                    putExtra(NoteEditActivity.EXTRA_NOTE_ID, id)
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
                try { context.startActivity(open) } catch (e: Exception) {
                    android.util.Log.w("dsh-pet", "打开笔记编辑页失败: ${e.message}")
                }
            }
        }
        super.onReceive(context, intent)
    }

    companion object {
        private const val ACTION_EDIT = "com.dsh.pet.action.NOTE_WIDGET_EDIT"
        private const val ACTION_DELETE = "com.dsh.pet.action.NOTE_WIDGET_DELETE"
        private const val ACTION_NEW = "com.dsh.pet.action.NOTE_WIDGET_NEW"
        private const val EXTRA_ID = "com.dsh.pet.extra.NOTE_ID"

        private val META_FMT = SimpleDateFormat("MM-dd HH:mm", Locale.getDefault())

        /** 数据变化后调用：刷新所有已放置的笔记小组件。 */
        fun refresh(context: Context) {
            val mgr = AppWidgetManager.getInstance(context) ?: return
            val ids = mgr.getAppWidgetIds(ComponentName(context, NoteWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val views = buildViews(context)
            for (id in ids) mgr.updateAppWidget(id, views)
        }

        private fun pending(context: Context, action: String, id: String, reqCode: Int): PendingIntent {
            val i = Intent(context, NoteWidgetProvider::class.java).apply {
                this.action = action
                putExtra(EXTRA_ID, id)
                // data 唯一：同 action 不同笔记不会复用同一个 PendingIntent（否则 id 会串）
                data = Uri.parse("dshpet://note/$action/${Uri.encode(id)}")
            }
            return PendingIntent.getBroadcast(
                context, reqCode, i,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        private fun buildViews(context: Context): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.widget_notes)
            rv.removeAllViews(R.id.note_widget_rows)
            val list = try { NoteStore.read(context) } catch (e: Exception) { emptyList() }
            // 与设置页笔记 tab 同一排序：置顶优先，其次按更新时间倒序
            val sorted = list.sortedWith(
                compareByDescending<JSONObject> { it.optBoolean("isPinned", false) }
                    .thenByDescending { it.optLong("updatedAt", it.optLong("createdAt", 0L)) },
            )
            val items = sorted.take(4)
            rv.setTextViewText(
                R.id.note_widget_count,
                if (sorted.isEmpty()) "已清空" else "${sorted.size} 条",
            )
            if (items.isEmpty()) {
                rv.setViewVisibility(R.id.note_widget_empty, View.VISIBLE)
            } else {
                rv.setViewVisibility(R.id.note_widget_empty, View.GONE)
                items.forEachIndexed { index, note ->
                    val id = note.optString("id", "")
                    val title = note.optString("title", "").ifBlank { "未命名笔记" }
                    val cat = note.optString("category", "").trim()
                    val pinned = note.optBoolean("isPinned", false)
                    val updated = note.optLong("updatedAt", note.optLong("createdAt", 0L))
                    val metaParts = ArrayList<String>()
                    if (pinned) metaParts.add("置顶")
                    if (cat.isNotEmpty()) metaParts.add(cat)
                    if (updated > 0L) metaParts.add(META_FMT.format(Date(updated)))

                    val row = RemoteViews(context.packageName, R.layout.widget_note_row)
                    row.setTextViewText(R.id.note_row_title, title)
                    row.setTextViewText(R.id.note_row_meta, metaParts.joinToString(" · "))
                    row.setTextColor(
                        R.id.note_row_dot,
                        context.getColor(if (pinned) R.color.dsh_warning else R.color.dsh_accent),
                    )
                    // 行点击 → 编辑该条
                    row.setOnClickPendingIntent(
                        R.id.note_row_title,
                        pending(context, ACTION_EDIT, id, 1000 + index),
                    )
                    row.setOnClickPendingIntent(
                        R.id.note_row_meta,
                        pending(context, ACTION_EDIT, id, 2000 + index),
                    )
                    row.setOnClickPendingIntent(
                        R.id.note_row_edit,
                        pending(context, ACTION_EDIT, id, 3000 + index),
                    )
                    row.setOnClickPendingIntent(
                        R.id.note_row_del,
                        pending(context, ACTION_DELETE, id, 4000 + index),
                    )
                    rv.addView(R.id.note_widget_rows, row)
                }
            }
            // 底部「＋ 新建笔记」→ 新建
            rv.setOnClickPendingIntent(
                R.id.note_widget_footer,
                pending(context, ACTION_NEW, "", 9000),
            )
            // 标题区点击 → 打开设置页笔记 tab
            val open = Intent(context, SettingsActivity::class.java).apply {
                putExtra(SettingsActivity.EXTRA_NOTES_TAB, true)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val pi = PendingIntent.getActivity(
                context, 9001, open,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            rv.setOnClickPendingIntent(R.id.note_widget_title, pi)
            rv.setOnClickPendingIntent(R.id.note_widget_count, pi)
            rv.setOnClickPendingIntent(R.id.note_widget_root, pi)
            return rv
        }
    }
}
