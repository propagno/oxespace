package com.oxespace.mobile.protocol.cache

import com.oxespace.mobile.protocol.live.ThreadTimeline
import java.io.File
import java.nio.file.Files
import java.security.SecureRandom
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Front D4: the offline cache of conversations, encrypted at rest and wiped on unpairing. */
class OfflineCacheTest {
    /** AES-GCM like the phone's Keystore cipher, with a key in memory. */
    private class MemoryCipher : CacheCipher {
        var key: SecretKey? = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        override fun seal(plain: ByteArray, aad: ByteArray): ByteArray {
            val iv = ByteArray(12).also { SecureRandom().nextBytes(it) }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key!!, GCMParameterSpec(128, iv)); updateAAD(aad) }
            return iv + cipher.doFinal(plain)
        }
        override fun open(sealed: ByteArray, aad: ByteArray): ByteArray? {
            val current = key ?: return null
            if (sealed.size < 13) return null
            return try {
                Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, current, GCMParameterSpec(128, sealed.copyOfRange(0, 12))); updateAAD(aad) }
                    .doFinal(sealed.copyOfRange(12, sealed.size))
            } catch (_: AEADBadTagException) {
                null
            }
        }
        override fun destroy() { key = null }
    }

    private val dir: File = Files.createTempDirectory("offline-cache").toFile()

    private fun message(seq: Int, text: String) = buildJsonObject {
        put("seq", seq)
        put("item", buildJsonObject { put("type", "message"); put("id", "m$seq"); put("role", "assistant"); put("text", text) })
    }

    private fun snapshot(count: Int, text: (Int) -> String = { "Message $it" }) = buildJsonObject {
        put("items", buildJsonArray { for (seq in 1..count) add(message(seq, text(seq))) })
        put("hasMore", false)
    }

    private fun timeline(count: Int): ThreadTimeline = ThreadTimeline().apply { onSnapshot(listOf(snapshot(count))) }

    @Test
    fun keepsTheNewestFiftyAndRestoresThemAsASnapshot() {
        val cache = OfflineCache(dir, MemoryCipher())
        cache.save("thread-1", timeline(80).page())
        val restored = ThreadTimeline().apply { onSnapshot(listOf(cache.load("thread-1")!!)) }
        assertEquals(50, restored.items.size)
        assertEquals(31L, restored.items.first().seq)
        assertTrue(restored.hasMore)
    }

    @Test
    fun isEncryptedAndNamedByAHashNotTheId() {
        val cache = OfflineCache(dir, MemoryCipher())
        cache.save("thread-secret-id", timeline(3).page())
        val file = dir.listFiles()!!.single()
        assertFalse(file.name.contains("thread-secret-id"))
        val bytes = file.readBytes().toString(Charsets.ISO_8859_1)
        assertFalse(bytes.contains("Message 1"))
    }

    @Test
    fun aFileMovedToAnotherConversationOrChangedDoesNotOpen() {
        val cache = OfflineCache(dir, MemoryCipher())
        cache.save("a", timeline(2).page())
        cache.save("b", timeline(2).page())
        val files = dir.listFiles()!!.sortedBy { it.name }
        val first = files[0].readBytes()
        files[1].writeBytes(first)
        val loaded = listOf(cache.load("a"), cache.load("b"))
        assertEquals(1, loaded.count { it == null })
        val survivor = dir.listFiles()!!.single()
        survivor.writeBytes(survivor.readBytes().also { it[it.size - 1] = (it[it.size - 1] + 1).toByte() })
        assertNull(cache.load("a"))
        assertNull(cache.load("b"))
        assertTrue(dir.listFiles()!!.isEmpty())
    }

    @Test
    fun wipeRemovesEverythingAndTheKey() {
        val cipher = MemoryCipher()
        val cache = OfflineCache(dir, cipher)
        cache.save("a", timeline(2).page())
        cache.wipe()
        assertTrue(dir.listFiles()!!.isEmpty())
        assertNull(cipher.key)
    }

    @Test
    fun boundsTheNumberOfConversationsAndTheirSize() {
        val cache = OfflineCache(dir, MemoryCipher(), maxThreads = 3, maxBytes = 4_000)
        for (index in 1..5) {
            cache.save("t$index", timeline(2).page())
        }
        assertTrue(dir.listFiles()!!.size <= 3)
        val big = ThreadTimeline().apply { onSnapshot(listOf(snapshot(40) { "x".repeat(300) })) }
        cache.save("big", big.page())
        val page = cache.load("big")!!
        val items = page["items"] as JsonArray
        assertTrue(items.size in 1 until 40)
        assertEquals(JsonPrimitive(true), page["hasMore"])
        assertNotNull(items.last())
    }

    @Test
    fun anEmptyCacheLoadsNothing() {
        assertNull(OfflineCache(dir, MemoryCipher()).load("nothing"))
        assertTrue(JsonObject(emptyMap()).isEmpty())
    }
}
