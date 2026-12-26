# ADR — Test the existing Android WebSocket client on a preconnected stream

Use a JVM test SocketFactory that can supply a single loopback stream to the stock pinned client. Keep the protocol, the TLS trust manager, WebSocket framing and the test gateway unchanged. A synthetic destination uses a different port from the test server. Fragment inbound reads and bound the samples to 32 KiB per direction.

Require successful device-key authentication, revocation and token disposal. A wrong certificate must prevent the application exchange. Absence of a few synthetic markers in captured bytes is a regression check only.

The fixture is shared only between JVM tests and Android instrumentation. Run both the direct and borrowed stream cases on Android with a Keystore signature. These loopback tests cannot establish real network performance.

Android test matrix. Pin the instrumented test dependency to stable Espresso 3.7.0 to avoid an obsolete input API. On API 28 only, the test client supplies a synthetic SNI name with a fixed in-memory loopback resolver because the platform returns null for an absent name and the test server expects a list. Keep certificate pinning, the wrong-certificate assertion and the ordinary client on other APIs. The API 28 test exercises this named test peer only.

## Emulator readiness

An API 37 emulator reported boot completion while its active user was still in Direct Boot. The package manager could not resolve ordinary activities. For API 37 and newer, wait for three successive unlocked user and package service samples on one system server before Gradle starts. Fail on timeout. Keep every test, the XML result check and the existing failure policy.

The emulator action prepends cmdline-tools/latest to PATH. Use the SDK tools selected by the repository setup step on Android 17 runners so that avdmanager understands minor SDK versions. Log the tools revision and virtual device target, and reject an invalid android-0 target before boot.
