# Android conversation design review

Status: proposal against 1.6.30. No approval to ship. Keep the review workflow and fixtures outside release branches.

## Decision

Review native Compose instead of a web replica. Render synthetic titles, messages and inert actions in androidTest only. Keep the shipping activity, authentication, C5, production theme defaults and goldens unchanged. Use the existing OXE typography, palette, motion, Markdown, action rows and icon buttons. Include time as metadata to free title width. Compare a conversation-first drawer with the five-tab baseline. Make requests reachable from the list and the drawer. Keep one activity row and expand the shortcuts sheet before scrolling.

## Acceptance and risks

Check both back actions, sheet insertion, drawer, narrow and wide layouts, enlarged fonts, portrait and landscape editing. Independently exercise the real reader with 3,000 synthetic messages, replacement events and lifecycle changes. A test passing does not prove visual quality or frame time. Review image evidence before implementation. A default destination change needs product approval. The fixture has no send or stop authority. A future implementation must preserve all queue, steer, stop, presence and truncation rules. Full repository Git reads, write operations for model selection and external sharing require separate decisions. Roll back by discarding this review branch.

## Integrated validation

Exercise the reader fix from fix/android-reading-anchor-1630 alongside this review to keep the same 3,000-message regression test on both branches. The independent reader branch contains no prototype, screenshot export or review workflow. The combined branch also checks contrast for the prompt, metadata, disclosure, draft and action icons across all palettes and both themes.
