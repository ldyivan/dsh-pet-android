package com.dsh.pet

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

/**
 * 笔记读写（与桌宠气泡 /notes 同源：filesDir/notes.json）。
 *
 * 设置页「笔记」tab、桌面小组件、独立编辑页三处都走这里，避免各自解析出不同口径。
 * 文件形态：`{version:1, notes:[{id,title,body,category,isPinned,isArchived,todoId,createdAt,updatedAt}]}`；
 * 兼容旧版纯数组形态。
 */
object NoteStore {

    fun read(ctx: Context): MutableList<JSONObject> {
        val raw = Store.readNotes(ctx)
        if (raw.isBlank()) return mutableListOf()
        val out = mutableListOf<JSONObject>()
        try {
            val arr = JSONObject(raw).optJSONArray("notes") ?: JSONArray()
            for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { out.add(it) }
            return out
        } catch (_: Exception) { }
        try {
            val arr = JSONArray(raw)
            for (i in 0 until arr.length()) arr.optJSONObject(i)?.let { out.add(it) }
        } catch (_: Exception) { }
        return out
    }

    fun write(ctx: Context, list: List<JSONObject>): Boolean {
        val arr = JSONArray()
        for (o in list) arr.put(o)
        val json = JSONObject().put("version", 1).put("notes", arr).toString()
        val ok = Store.writeNotes(ctx, json)
        if (ok) {
            // 同源：WebView 侧下次读取能感知；桌面组件同步刷新
            try { PetService.instance?.reloadConfig() } catch (_: Exception) { }
            try { NoteWidgetProvider.refresh(ctx) } catch (_: Exception) { }
        }
        return ok
    }

    /** 按 id 删除；同时解绑关联待办（与气泡侧语义一致：待办保留）。 */
    fun delete(ctx: Context, id: String): Boolean {
        if (id.isBlank()) return false
        val list = read(ctx).filter { it.optString("id") != id }
        return write(ctx, list)
    }

    fun find(ctx: Context, id: String): JSONObject? =
        if (id.isBlank()) null else read(ctx).find { it.optString("id") == id }

    /** 新建/更新一条笔记。id 为空 = 新建；返回写入后的 id。 */
    fun upsert(ctx: Context, id: String?, title: String, body: String, category: String, pinned: Boolean): String? {
        val list = read(ctx)
        val now = System.currentTimeMillis()
        val cleanTitle = title.trim().ifEmpty { "未命名笔记" }
        val cleanCat = category.trim()
        if (id.isNullOrBlank()) {
            val newId = "note-${now.toString(36)}-${(Math.random() * 100000).toInt().toString(36)}"
            list.add(
                JSONObject()
                    .put("id", newId)
                    .put("title", cleanTitle)
                    .put("body", body)
                    .put("category", if (cleanCat.isEmpty()) JSONObject.NULL else cleanCat)
                    .put("isPinned", pinned)
                    .put("isArchived", false)
                    .put("todoId", JSONObject.NULL)
                    .put("createdAt", now)
                    .put("updatedAt", now),
            )
            return if (write(ctx, list)) newId else null
        }
        val idx = list.indexOfFirst { it.optString("id") == id }
        if (idx < 0) return null
        val o = list[idx]
        o.put("title", cleanTitle)
        o.put("body", body)
        o.put("category", if (cleanCat.isEmpty()) JSONObject.NULL else cleanCat)
        o.put("isPinned", pinned)
        o.put("updatedAt", now)
        list[idx] = o
        return if (write(ctx, list)) id else null
    }
}
