package com.dsh.pet

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import java.io.File

object DataBackup {
    private fun prefs(ctx: Context) = ctx.getSharedPreferences("keep-alive", Context.MODE_PRIVATE)

    fun snapshot(ctx: Context): Map<String, ByteArray?> = synchronized(Store.dataLock) {
        val result = linkedMapOf<String, ByteArray?>()
        for (name in BackupArchive.files) {
            val f = File(ctx.filesDir, name)
            result[name] = if (f.isFile) f.readBytes() else null
        }
        val json = JSONObject()
        for ((key, value) in prefs(ctx).all) {
            val type = when (value) {
                is Boolean -> "boolean"; is Int -> "int"; is Long -> "long"
                is Float -> "float"; is String -> "string"; is Set<*> -> "set"
                else -> error("不支持的偏好类型")
            }
            json.put(key, JSONObject().put("type", type).put("value",
                if (value is Set<*>) JSONArray(value.toList()) else value))
        }
        result["keep-alive.json"] = json.toString().toByteArray(Charsets.UTF_8)
        result
    }

    fun validate(records: Map<String, ByteArray?>) {
        for ((name, bytes) in records) if (bytes != null && name != "main-config.jsonc") {
            val text = bytes.toString(Charsets.UTF_8)
            val tokener = JSONTokener(text)
            val obj = tokener.nextValue()
            require((obj is JSONObject || obj is JSONArray) && tokener.nextClean() == '\u0000') {
                "数据格式错误：$name"
            }
        }
        val prefs = JSONObject(requireNotNull(records["keep-alive.json"]).toString(Charsets.UTF_8))
        for (key in prefs.keys()) {
            val item = prefs.getJSONObject(key)
            val value = item.get("value")
            require(when (item.getString("type")) {
                "boolean" -> value is Boolean
                "int" -> value is Number && value.toLong() in Int.MIN_VALUE..Int.MAX_VALUE
                "long", "float" -> value is Number
                "string" -> value is String
                "set" -> value is JSONArray && (0 until value.length()).all { value.get(it) is String }
                else -> false
            }) { "偏好数据损坏" }
        }
    }

    private fun writePrefs(ctx: Context, bytes: ByteArray) {
        val data = JSONObject(bytes.toString(Charsets.UTF_8))
        val editor = prefs(ctx).edit().clear()
        for (key in data.keys()) {
            val o = data.getJSONObject(key)
            when (o.getString("type")) {
                "boolean" -> editor.putBoolean(key, o.getBoolean("value"))
                "int" -> editor.putInt(key, o.getInt("value"))
                "long" -> editor.putLong(key, o.getLong("value"))
                "float" -> editor.putFloat(key, o.getDouble("value").toFloat())
                "string" -> editor.putString(key, o.getString("value"))
                "set" -> {
                    val a = o.getJSONArray("value")
                    editor.putStringSet(key, (0 until a.length()).map { a.getString(it) }.toSet())
                }
            }
        }
        // Runtime intent is not a portable setting. Stay stopped after a restore.
        check(editor.putBoolean("pet_wanted", false).commit()) { "无法保存应用偏好" }
    }

    private fun replace(ctx: Context, records: Map<String, ByteArray?>) {
        for (name in BackupArchive.files) {
            val f = File(ctx.filesDir, name)
            // Explicit empty stores prevent the renderer's legacy localStorage fallback from
            // resurrecting this device's old notes/todos when the backup had no such file.
            val bytes = records[name] ?: when (name) {
                "notes.json" -> "{\"version\":1,\"notes\":[]}".toByteArray(Charsets.UTF_8)
                "todos.json" -> "{\"version\":1,\"todos\":[]}".toByteArray(Charsets.UTF_8)
                else -> null
            }
            if (bytes == null) check(!f.exists() || f.delete()) { "无法移除旧数据：$name" }
            else {
                val temp = File(ctx.filesDir, "$name.restore")
                try {
                    temp.outputStream().use { it.write(bytes); it.fd.sync() }
                    check(temp.renameTo(f)) { "无法替换数据：$name" }
                } finally { temp.delete() }
            }
        }
        writePrefs(ctx, requireNotNull(records["keep-alive.json"]))
    }

    /** Caller must stop the pet and cancel old alarms first. Roll back I/O failures. */
    fun restore(ctx: Context, records: Map<String, ByteArray?>) = synchronized(Store.dataLock) {
        validate(records)
        val before = snapshot(ctx)
        try { replace(ctx, records) }
        catch (e: Exception) {
            try { replace(ctx, before) }
            catch (rollback: Exception) { e.addSuppressed(rollback); error("恢复失败，回滚未完成，请保留备份：${e.message}") }
            throw e
        }
    }
}
