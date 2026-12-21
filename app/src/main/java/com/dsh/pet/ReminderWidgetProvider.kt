package com.dsh.pet

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.view.View
import android.widget.RemoteViews
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * 桌面小组件：备忘录。
 *
 * 结构：标题栏（「备忘录」+ 待办条数）/ 分隔线 / 最多 4 条待办 / 底部分隔线 +「＋ 新建提醒」。
 * 每条为「圆点 + 标题 + 相对时间（今天 / 明天 / 已逾期）」的备忘录式两行布局；
 * 配色全部引用主题色资源，暗色模式自动跟随。不做秒级刷新，避免频繁跨进程更新。
 */
class ReminderWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray,
    ) {
        val views = buildViews(context)
        for (id in appWidgetIds) appWidgetManager.updateAppWidget(id, views)
    }

    companion object {
        /** 数据变化后调用：刷新所有已放置的小组件。 */
        fun refresh(context: Context) {
            val mgr = AppWidgetManager.getInstance(context) ?: return
            val ids = mgr.getAppWidgetIds(ComponentName(context, ReminderWidgetProvider::class.java))
            if (ids.isEmpty()) return
            val views = buildViews(context)
            for (id in ids) mgr.updateAppWidget(id, views)
        }

        private val TIME_FMT = DateTimeFormatter.ofPattern("HH:mm", Locale.getDefault())
        private val DATE_FMT = DateTimeFormatter.ofPattern("M月d日 HH:mm", Locale.getDefault())

        /** 相对时间文案 + 是否已逾期。备忘录风格：今天 / 明天 / 已逾期 / 具体日期。 */
        private fun relativeTime(timeMs: Long, now: Long): Pair<String, Boolean> {
            val zone = ZoneId.systemDefault()
            val overdue = timeMs <= now
            val target = Instant.ofEpochMilli(timeMs).atZone(zone).toLocalDateTime()
            val today: LocalDate = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
            val day = target.toLocalDate()
            val text = when {
                overdue -> "已逾期"
                day == today -> "今天 " + target.format(TIME_FMT)
                day == today.plusDays(1) -> "明天 " + target.format(TIME_FMT)
                else -> target.format(DATE_FMT)
            }
            return text to overdue
        }

        /** 小组件条目：提醒与气泡待办同属「到点提醒」一类，统一成一种行模型。 */
        private data class WidgetItem(val title: String, val timeMs: Long)

        /** 气泡待办（todos.json）：与提醒 tab 同一份数据，未完成且有到期时间的才算。 */
        private fun loadTodoItems(context: Context): List<WidgetItem> {
            val raw = try { Store.readTodos(context) } catch (e: Exception) { "" }
            if (raw.isBlank()) return emptyList()
            val out = ArrayList<WidgetItem>()
            try {
                val obj = JSONObject(raw)
                val arr = obj.optJSONArray("todos") ?: JSONArray()
                for (i in 0 until arr.length()) {
                    val t = arr.optJSONObject(i) ?: continue
                    if (t.optBoolean("done", false)) continue
                    val due = t.optLong("dueAt", 0L)
                    if (due <= 0L) continue
                    val text = t.optString("text", "").trim()
                    if (text.isEmpty()) continue
                    out.add(WidgetItem(text, due))
                }
            } catch (e: Exception) {
                // 兼容旧格式：直接是数组
                try {
                    val arr = JSONArray(raw)
                    for (i in 0 until arr.length()) {
                        val t = arr.optJSONObject(i) ?: continue
                        if (t.optBoolean("done", false)) continue
                        val due = t.optLong("dueAt", 0L)
                        if (due <= 0L) continue
                        val text = t.optString("text", "").trim()
                        if (text.isEmpty()) continue
                        out.add(WidgetItem(text, due))
                    }
                } catch (_: Exception) { }
            }
            return out
        }

        private fun buildViews(context: Context): RemoteViews {
            val rv = RemoteViews(context.packageName, R.layout.widget_reminders)
            rv.removeAllViews(R.id.widget_rows)
            val now = System.currentTimeMillis()
            val reminders = try {
                Reminder.load(Store.readReminders(context))
            } catch (e: Exception) {
                emptyList()
            }
            // 提醒与气泡待办合并成同一份列表（与设置页「提醒」tab 的融合口径一致）：
            // 只取未完成且有时间的，按时间升序，最多 4 条。
            val pending: List<WidgetItem> =
                reminders.filter { it.status != Reminder.STATUS_DONE && it.timeMs > 0 }
                    .map { WidgetItem(it.title, it.timeMs) } +
                    loadTodoItems(context)
            val items = pending.sortedBy { it.timeMs }.take(4)

            rv.setTextViewText(
                R.id.widget_count,
                if (pending.isEmpty()) "已清空" else "${pending.size} 条",
            )
            if (items.isEmpty()) {
                rv.setViewVisibility(R.id.widget_empty, View.VISIBLE)
            } else {
                rv.setViewVisibility(R.id.widget_empty, View.GONE)
                for (r in items) {
                    val (timeText, overdue) = relativeTime(r.timeMs, now)
                    val row = RemoteViews(context.packageName, R.layout.widget_row)
                    row.setTextViewText(R.id.row_title, r.title)
                    row.setTextViewText(R.id.row_time, timeText)
                    // 逾期：圆点与时间文字变红，一眼能挑出来
                    row.setTextColor(
                        R.id.row_dot,
                        context.getColor(if (overdue) R.color.dsh_danger else R.color.dsh_accent),
                    )
                    row.setTextColor(
                        R.id.row_time,
                        context.getColor(if (overdue) R.color.dsh_danger else R.color.dsh_text_hint),
                    )
                    rv.addView(R.id.widget_rows, row)
                }
            }

            val open = Intent(context, SettingsActivity::class.java).apply {
                putExtra(SettingsActivity.EXTRA_REMINDER_TAB, true)
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
            }
            val pi = PendingIntent.getActivity(
                context, 0, open,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            rv.setOnClickPendingIntent(R.id.widget_root, pi)
            rv.setOnClickPendingIntent(R.id.widget_footer, pi)
            return rv
        }
    }
}