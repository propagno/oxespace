package com.oxespace.mobile.protocol.session

import com.oxespace.mobile.protocol.pairing.PinnedTls
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketAddress
import java.net.SocketException
import java.net.SocketImpl
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.SocketFactory
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient

/**
 * Test only. Stand in for an established relay stream using a loopback fixture.
 * The factory can lend that stream to OkHttp once. No connect overload can dial a destination.
 */
internal class RelaySocketFixture(port: Int) : SocketFactory(), AutoCloseable {
    private val backend = Socket().apply {
        connect(InetSocketAddress(HOST, port), 5_000)
        soTimeout = 5_000
    }
    private val claimed = AtomicBoolean()
    private val upstream = Sample()
    private val downstream = Sample()

    fun client(pin: String): OkHttpClient = PinnedTls.client(pin, 5_000).newBuilder()
        .proxy(Proxy.NO_PROXY)
        .socketFactory(this)
        .connectionPool(ConnectionPool())
        .retryOnConnectionFailure(false)
        .build()

    fun captured() = listOf(upstream.snapshot(), downstream.snapshot())

    override fun createSocket(): Socket {
        if (!claimed.compareAndSet(false, true) || backend.isClosed) throw SocketException("stream unavailable")
        // This stream has no native socket of its own. Creating a spare platform implementation
        // can make older TLS providers select native I/O instead of the supplied streams.
        return object : Socket(null as SocketImpl?) {
            private var attached = false
            private val input = object : InputStream() {
                private val source = backend.getInputStream()
                override fun read(): Int = source.read().also { if (it >= 0) downstream.append(byteArrayOf(it.toByte()), 0, 1) }
                override fun read(bytes: ByteArray, off: Int, len: Int): Int {
                    // Deliberately split TLS records across reads.
                    val count = source.read(bytes, off, minOf(len, 73))
                    if (count > 0) downstream.append(bytes, off, count)
                    return count
                }
                override fun close() = backend.close()
            }
            private val output = object : OutputStream() {
                private val sink = backend.getOutputStream()
                override fun write(b: Int) = write(byteArrayOf(b.toByte()), 0, 1)
                override fun write(bytes: ByteArray, off: Int, len: Int) {
                    upstream.append(bytes, off, len)
                    sink.write(bytes, off, len)
                }
                override fun flush() = sink.flush()
                override fun close() = backend.close()
            }

            override fun connect(endpoint: SocketAddress) = connect(endpoint, 0)
            override fun connect(endpoint: SocketAddress, timeout: Int) {
                if (attached || isClosed || endpoint != destination) throw SocketException("wrong route")
                attached = true
            }

            override fun getInputStream(): InputStream = input
            override fun getOutputStream(): OutputStream = output
            override fun isConnected() = attached && !isClosed
            override fun isClosed() = backend.isClosed
            override fun getInetAddress(): InetAddress = destination.address
            override fun getRemoteSocketAddress(): SocketAddress = destination
            override fun getPort() = destination.port
            override fun setSoTimeout(timeout: Int) { backend.soTimeout = timeout }
            override fun getSoTimeout() = backend.soTimeout
            override fun close() {
                backend.close()
                super.close()
            }
        }
    }

    override fun createSocket(host: String, port: Int): Socket = unavailable()
    override fun createSocket(host: String, port: Int, local: InetAddress, localPort: Int): Socket = unavailable()
    override fun createSocket(host: InetAddress, port: Int): Socket = unavailable()
    override fun createSocket(host: InetAddress, port: Int, local: InetAddress, localPort: Int): Socket = unavailable()
    private fun unavailable(): Nothing = throw SocketException("explicit dial disabled")
    override fun close() = backend.close()

    private class Sample {
        private val data = ByteArrayOutputStream()
        @Synchronized fun append(bytes: ByteArray, offset: Int, count: Int) {
            data.write(bytes, offset, minOf(count, 32_768 - data.size()))
        }
        @Synchronized fun snapshot() = data.toString(Charsets.ISO_8859_1.name())
    }

    companion object {
        const val HOST = "127.0.0.1"
        const val PORT = 443
        private val destination = InetSocketAddress(HOST, PORT)
    }
}
