# ADR — Test the existing Android WebSocket client on a preconnected stream

Use a JVM test SocketFactory that can supply a single loopback stream to the stock pinned client. Keep the protocol, the TLS trust manager, WebSocket framing and the test gateway unchanged. A synthetic destination uses a different port from the test server. Fragment inbound reads and bound the samples to 32 KiB per direction.

Require successful device-key authentication, revocation and token disposal. A wrong certificate must prevent the application exchange. Absence of a few synthetic markers in captured bytes is a regression check only.

The fixture is shared only between JVM tests and Android instrumentation. Run both the direct and borrowed stream cases on Android with a Keystore signature. These loopback tests cannot establish real network performance.
