import com.dsh.pet.BackupArchive
import com.dsh.pet.NewYearPolicy
import java.io.File
import java.time.LocalDate
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

fun main() {
    val dir = java.nio.file.Files.createTempDirectory("dsh-check").toFile()
    try {
        val records = BackupArchive.names.associateWith { ("私密记录:" + it).toByteArray() as ByteArray? }.toMutableMap()
        records["main-config.jsonc"] = null
        val archive = File(dir, "roundtrip.zip")
        archive.outputStream().use { BackupArchive.write(records, it, "2.0.3-re") }
        val restored = BackupArchive.read(archive)
        check(records.keys == restored.keys)
        records.forEach { (name, bytes) -> check(bytes.contentEquals(restored[name])) { name } }
        println("PASS full backup: all data files, preferences, UTF-8 and absent files round-trip")
        val tampered = File(dir, "tampered.zip")
        java.util.zip.ZipFile(archive).use { zip ->
            ZipOutputStream(tampered.outputStream()).use { out ->
                zip.entries().asSequence().forEach { entry ->
                    out.putNextEntry(ZipEntry(entry.name))
                    out.write(if (entry.name == "notes.json") "changed".toByteArray() else zip.getInputStream(entry).readBytes())
                    out.closeEntry()
                }
            }
        }
        check(runCatching { BackupArchive.read(tampered) }.isFailure)
        val truncated = File(dir, "truncated.zip").apply { writeBytes(archive.readBytes().dropLast(30).toByteArray()) }
        check(runCatching { BackupArchive.read(truncated) }.isFailure)
        val unsafe = File(dir, "unsafe.zip")
        ZipOutputStream(unsafe.outputStream()).use { out -> out.putNextEntry(ZipEntry("../outside")); out.write(1); out.closeEntry() }
        check(runCatching { BackupArchive.read(unsafe) }.isFailure)
        check(!File(dir.parentFile, "outside").exists())
        println("PASS import validation: modified, truncated and unsafe archives rejected before any extraction")
        for ((date, expected) in listOf("2026-12-31" to false, "2027-01-01" to true,
            "2027-02-20" to true, "2027-02-21" to false, "2028-01-01" to false)) {
            check(NewYearPolicy.shouldShow(LocalDate.parse(date), false) == expected) { date }
            check(!NewYearPolicy.shouldShow(LocalDate.parse(date), true))
        }
        println("PASS greeting gate: first enable only, device date, inclusive Lantern Festival, no annual repeat")
    } finally { dir.deleteRecursively() }
}
