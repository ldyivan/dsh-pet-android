package com.dsh.pet

import java.io.File
import java.io.OutputStream
import java.security.MessageDigest
import java.util.Properties
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipOutputStream

/** App-owned durable data only: no APK downloads, caches, diagnostics or OS permissions. */
object BackupArchive {
    val files = listOf("ui-settings.json", "ai-settings.json", "main-config.jsonc",
        "memory.json", "reminders.json", "notes.json", "todos.json")
    val names = files + "keep-alive.json"
    const val MAX_BYTES = 64L * 1024 * 1024
    private const val MANIFEST = "backup.properties"
    private fun hash(bytes: ByteArray) = MessageDigest.getInstance("SHA-256")
        .digest(bytes).joinToString("") { "%02x".format(it) }

    fun write(records: Map<String, ByteArray?>, out: OutputStream, version: String) {
        require(records.keys == names.toSet()) { "备份内容不完整" }
        require(records.values.sumOf { it?.size?.toLong() ?: 0L } <= MAX_BYTES) { "数据超过 64 MB" }
        val meta = Properties().apply {
            setProperty("format", "dsh-pet-full-backup")
            setProperty("schema", "1")
            setProperty("app", "com.dsh.pet")
            setProperty("version", version)
            setProperty("createdAt", System.currentTimeMillis().toString())
            for ((name, bytes) in records) setProperty(name, bytes?.let { hash(it) } ?: "absent")
        }
        ZipOutputStream(out).use { zip ->
            zip.putNextEntry(ZipEntry(MANIFEST))
            meta.store(zip, "DshPet full data backup; contains private data and API keys")
            zip.closeEntry()
            for ((name, bytes) in records) if (bytes != null) {
                zip.putNextEntry(ZipEntry(name)); zip.write(bytes); zip.closeEntry()
            }
        }
    }

    /** Validate the entire archive before returning any data. Never extract arbitrary paths. */
    fun read(file: File): Map<String, ByteArray?> {
        require(file.length() in 1..MAX_BYTES) { "备份为空或超过 64 MB" }
        val entries = linkedMapOf<String, ByteArray>()
        var total = 0L
        ZipFile(file).use { zip ->
            val all = zip.entries()
            while (all.hasMoreElements()) {
                val e = all.nextElement()
                require(e.name == MANIFEST || e.name in names) { "备份包含未知文件" }
                require(!e.isDirectory && !entries.containsKey(e.name)) { "备份包含重复条目" }
                val bytes = java.io.ByteArrayOutputStream()
                zip.getInputStream(e).use { input ->
                    val buffer = ByteArray(8192)
                    while (true) {
                        val n = input.read(buffer); if (n < 0) break
                        total += n
                        require(total <= MAX_BYTES) { "解压后数据超过 64 MB" }
                        bytes.write(buffer, 0, n)
                    }
                }
                entries[e.name] = bytes.toByteArray()
            }
        }
        val manifest = requireNotNull(entries.remove(MANIFEST)) { "不是完整备份文件" }
        val meta = Properties().apply { manifest.inputStream().use { load(it) } }
        require(meta.getProperty("format") == "dsh-pet-full-backup" &&
            meta.getProperty("app") == "com.dsh.pet" && meta.getProperty("schema") == "1") {
            "备份格式或版本不支持"
        }
        val result = linkedMapOf<String, ByteArray?>()
        for (name in names) {
            val expected = requireNotNull(meta.getProperty(name)) { "备份内容不完整" }
            val bytes = entries.remove(name)
            require(if (expected == "absent") bytes == null else bytes != null && hash(bytes) == expected) {
                "备份损坏：$name 校验失败"
            }
            result[name] = bytes
        }
        require(entries.isEmpty() && result["keep-alive.json"] != null) { "备份内容不完整" }
        return result
    }
}
