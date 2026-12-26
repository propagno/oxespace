# ADR — Test the existing Android WebSocket client on a preconnected stream

Use a JVM test SocketFactory that can supply a single loopback stream to the stock pinned client. Keep the protocol, the TLS trust manager, WebSocket framing and the test gateway unchanged. A synthetic destination uses a different port from the test server. Fragment inbound reads and bound the samples to 32 KiB per direction.

Require successful device-key authentication, revocation and token disposal. A wrong certificate must prevent the application exchange. Absence of a few synthetic markers in captured bytes is a regression check only.

The fixture is confined to the protocol test source set. The JVM results cannot establish Android TLS provider compatibility or real network performance.
