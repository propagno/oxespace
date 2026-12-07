package com.oxespace.mobile.protocol.cache

import com.oxespace.mobile.protocol.RemoteFrames
import java.io.File
import java.security.MessageDigest
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** Seals and opens bytes; on the phone an AES-GCM key that never leaves the Android Keystore. */
interface CacheCipher {
    /** Encrypts [plain], bound to [aad] (authenticated, not stored). */
    fun seal(plain: ByteArray, aad: ByteArray): ByteArray

    /** The plain bytes, or null when [sealed] was changed, belongs to other [aad], or the key is gone. */
    fun open(sealed: ByteArray, aad: ByteArray): ByteArray?

    /** Forgets the key: nothing sealed before can be opened again. */
    fun destroy()
}

/**
 * Front D4: the last page of each conversation the person opened, so a phone away from the desktop (no VPN, desktop
 * asleep) still shows what was said. Encrypted at rest with [cipher]; a file is named by a hash of the conversation,
 * never its id, and bound to that id, so a file moved to another name does not open. At most [maxThreads] files (the
 * least recently saved go first) and [maxBytes] each. [wipe] on unpairing or revocation removes the files and the key.
 */
class OfflineCache(
    private val dir: File,
    private val cipher: CacheCipher,
    private val maxThreads: Int = 20,
    private val maxBytes: Int = 512 * 1024,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val lock = Any()

    /** Saves a snapshot page (see ThreadTimeline.page); a page over [maxBytes] keeps only its newest items that fit. */
    fun save(threadId: String, page: JsonObject) = synchronized(lock) {
        val plain = fit(JsonObject(page + (SAVED_AT to kotlinx.serialization.json.JsonPrimitive(now())))) ?: return@synchronized
        dir.mkdirs()
        val target = fileOf(threadId)
        val temp = File(dir, "${target.name}.tmp")
        temp.writeBytes(cipher.seal(plain, threadId.toByteArray(Charsets.UTF_8)))
        if (!temp.renameTo(target)) {
            target.delete()
            temp.renameTo(target)
        }
        trim()
    }

    /** The saved page, or null; a file that does not open is deleted. */
    fun load(threadId: String): JsonObject? = synchronized(lock) {
        val file = fileOf(threadId)
        if (!file.isFile) return@synchronized null
        val plain = cipher.open(file.readBytes(), threadId.toByteArray(Charsets.UTF_8))
        val page = plain?.let {
            try { RemoteFrames.json.parseToJsonElement(it.toString(Charsets.UTF_8)) as? JsonObject } catch (_: IllegalArgumentException) { null }
        }
        if (page == null) file.delete()
        page
    }

    /** Removes every saved conversation and forgets the key. */
    fun wipe() = synchronized(lock) {
        dir.listFiles()?.forEach { it.delete() }
        cipher.destroy()
    }

    private fun fit(page: JsonObject): ByteArray? {
        val all = (page["items"] as? kotlinx.serialization.json.JsonArray)?.toList() ?: emptyList<JsonElement>()
        var items = all
        while (true) {
            // Items left out are older ones the desktop still has: the restored page says so.
            val trimmed = if (items.size < all.size) mapOf("hasMore" to kotlinx.serialization.json.JsonPrimitive(true)) else emptyMap()
            val bytes = JsonObject(page + ("items" to kotlinx.serialization.json.JsonArray(items)) + trimmed).toString().toByteArray(Charsets.UTF_8)
            if (bytes.size <= maxBytes) return bytes
            if (items.isEmpty()) return null
            items = items.drop(maxOf(1, items.size / 4))
        }
    }

    private fun trim() {
        val files = dir.listFiles { file -> file.name.endsWith(SUFFIX) }?.sortedByDescending { it.lastModified() } ?: return
        files.drop(maxThreads).forEach { it.delete() }
    }

    private fun fileOf(threadId: String): File {
        val digest = MessageDigest.getInstance("SHA-256").digest(threadId.toByteArray(Charsets.UTF_8))
        return File(dir, digest.joinToString("") { "%02x".format(it) } + SUFFIX)
    }

    companion object {
        /** When the page was saved (epoch ms), so the screen can say how old the copy is. */
        const val SAVED_AT = "savedAt"
        private const val SUFFIX = ".thread"
    }
}
