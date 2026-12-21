package com.dsh.pet

import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity

/**
 * 笔记独立编辑页（从桌面小组件进入）。
 *
 * 为什么单开一个 Activity：小组件里的 RemoteViews 做不了文本输入（只能跳页）；
 * 而设置页是三个 tab 的大页面，从桌面点「编辑」直接拉起它再切 tab 反而绕。
 * 这里只做一件事：读 [NoteStore] 的一条（或新建），保存后回写并刷新小组件。
 */
class NoteEditActivity : AppCompatActivity() {

    private val dp = { v: Int -> (v * resources.displayMetrics.density).toInt() }
    private fun colorRes(id: Int): Int = androidx.core.content.ContextCompat.getColor(this, id)

    private fun roundRect(fill: Int, radiusDp: Int, stroke: Int): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(fill)
            if (stroke != 0) setStroke(dp(1), stroke)
        }

    private fun pill(text: String, primary: Boolean, onClick: () -> Unit) = Button(this).apply {
        this.text = text
        textSize = 14f
        isAllCaps = false
        gravity = Gravity.CENTER
        includeFontPadding = false
        stateListAnimator = null
        minHeight = 0
        minimumHeight = 0
        minWidth = 0
        minimumWidth = 0
        setPadding(dp(14), 0, dp(14), 0)
        setTextColor(if (primary) Color.WHITE else colorRes(R.color.dsh_text_secondary))
        background = roundRect(
            if (primary) colorRes(R.color.dsh_accent) else colorRes(R.color.dsh_accent_soft),
            14, if (primary) 0 else colorRes(R.color.dsh_accent_stroke),
        )
        setOnClickListener { onClick() }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val noteId = intent.getStringExtra(EXTRA_NOTE_ID).orEmpty()
        val existing = NoteStore.find(this, noteId)

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(colorRes(R.color.dsh_bg))
            setPadding(dp(16), dp(18), dp(16), dp(16))
        }
        val header = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        header.addView(TextView(this).apply {
            text = if (existing == null) "新建笔记" else "编辑笔记"
            textSize = 20f
            includeFontPadding = false
            setTypeface(typeface, Typeface.BOLD)
            setTextColor(colorRes(R.color.dsh_text_primary))
        }, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        root.addView(header)
        root.addView(TextView(this).apply {
            text = "与桌宠气泡笔记同源（同一份 notes.json）。"
            textSize = 12f
            setTextColor(colorRes(R.color.dsh_text_hint))
            setPadding(0, dp(6), 0, 0)
        })

        fun label(t: String) = TextView(this).apply {
            text = t
            textSize = 12.5f
            setTextColor(colorRes(R.color.dsh_text_hint))
            setPadding(0, dp(14), 0, dp(6))
        }
        fun field(hint: String, value: String, singleLine: Boolean, lines: Int = 1) =
            EditText(this).apply {
                this.hint = hint
                textSize = 14f
                setText(value)
                setTextColor(colorRes(R.color.dsh_text_input))
                setHintTextColor(colorRes(R.color.dsh_text_input_hint))
                background = roundRect(colorRes(R.color.dsh_input_bg), 12, colorRes(R.color.dsh_accent_stroke))
                setPadding(dp(12), dp(10), dp(12), dp(10))
                if (singleLine) setSingleLine(true) else { minLines = lines; gravity = Gravity.TOP }
            }

        val titleEt = field("标题", existing?.optString("title", "") ?: "", true)
        root.addView(label("标题"))
        root.addView(titleEt, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val catEt = field("分类（可选）", existing?.optString("category", "") ?: "", true)
        root.addView(label("分类"))
        root.addView(catEt, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))

        val bodyEt = field("正文", existing?.optString("body", "") ?: "", false, 5)
        root.addView(label("正文"))
        root.addView(bodyEt, LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        val pinSw = Switch(this).apply {
            text = "置顶"
            textSize = 13.5f
            setTextColor(colorRes(R.color.dsh_text_primary))
            isChecked = existing?.optBoolean("isPinned", false) ?: false
            setPadding(0, dp(10), 0, 0)
        }
        root.addView(pinSw)

        val btnRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(12), 0, 0)
        }
        btnRow.addView(pill("取消", false) { finish() },
            LinearLayout.LayoutParams(0, dp(46), 1f))
        val saveBtn = pill("保存", true) {
            val id = NoteStore.upsert(
                this, existing?.optString("id", ""),
                titleEt.text.toString(), bodyEt.text.toString(),
                catEt.text.toString(), pinSw.isChecked,
            )
            if (id == null) {
                Toast.makeText(this, "保存失败", Toast.LENGTH_SHORT).show()
            } else {
                Toast.makeText(this, "已保存", Toast.LENGTH_SHORT).show()
                finish()
            }
        }
        btnRow.addView(saveBtn,
            LinearLayout.LayoutParams(0, dp(46), 1f).apply { leftMargin = dp(10) })
        root.addView(btnRow)

        setContentView(root)
    }

    companion object {
        const val EXTRA_NOTE_ID = "com.dsh.pet.extra.NOTE_ID"
    }
}
