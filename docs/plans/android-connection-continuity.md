# ADR — Preserve the live Android destination on retry

When retrying a lost connection, Connecting replaces the live subtree and discards navigation. Remember whether this running session reached Connected. Keep its destination while reconnecting and clear continuity on stop, rejection, incompatible versions and unpair. Never restore an old connection marker after process death.

Keep the real disconnected state immediate. The queue remains offline, the status dot warns and Settings shows the actual status. Delay only the retry banner for 1.2 seconds across repeated attempts. A missing route is reported immediately. There is no change to transport, permissions, authentication or replay.

Verify with DesktopSessionControllerTest, device navigation tests and the unchanged screenshot suite.
