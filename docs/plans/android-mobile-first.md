# Android mobile-first review

Scope is the paired and unpaired Android experience at a40bc0c91. Use native Compose with live domain objects and retain C5, desktop authority and secure surfaces. Keep this candidate separate from the release until visual review. Do not merge the recording branch.

## Decisions

1. Use the existing theme generator, Inter and Mono scales. Centralize list gutters, reading width, composer shape and touch dimensions. Preserve palette preferences and the reduced-motion route.
2. Reuse the live drawer, navigation state and requests count. Keep the queue entry and measured navigation available while the alternative conversation entry awaits a product decision. System back dismisses nested surfaces before leaving the conversation.
3. Preserve the request generation, biometric gate, critical hold and truncation policy. Display only the redacted patch supplied by a tool. A full-screen reader must inherit secure-window protection and show partial-data warnings. No filesystem or Git commands.
4. Keep terminal size ownership, key handling and presence with the current session. Navigation, presentation and input layout must not grant write permission.
5. Present pairing and settings as sequential steps and labelled groups. Keep consent, revocation, permissions, VPN defaults and error recovery intact.

## Decision 6 — Chat delivery

Start a temporary preview only inside the presence gate. Separate transport acknowledgement from actual agent output. Prefer the authoritative timeline as soon as it advances. Discard local previews on disconnect or departure. After 12 seconds without progress, replace the animation with a static receipt until the desktop updates the timeline. Never retry on this timer. Do not infer a successful turn from the timer. Keep queue and steer semantics separate. A draft revision prevents a late result from clearing or retrying new input. Use the original command ID for unchanged retries. Keep activity updates in the draw phase and provide a static reduced-motion fallback.

## Decision 7 — Final phone polish

Inset the filled composer actions to 40 dp within unchanged 48 dp targets. Shorten queue hints while retaining timing. Activity dots move in the draw phase with a static fallback. Keep the acknowledgement visible to TalkBack while waiting for the first desktop event. Check the slow path with a controlled Compose clock and both acknowledgement orders on API 36 and 37.

## Acceptance

Compare both themes and languages, narrow screens, enlarged fonts, the keyboard and landscape using synthetic data only. Verify snapshots, unit tests, device tests, navigation, connection changes, accessibility and the long-reader regression before promotion. Do not claim physical-device performance or remote connectivity from synthetic tests. Keep external sharing and provider writes outside this change until privacy and protocol decisions are made.
