# Android reader viewport

On API 36 with 3,000 synthetic messages, the last text began at y=499 below the reading viewport ending at y=482 (run 52449987600). The viewport can shrink after the initial layout. Keep the prior follow intent until scrolling ends. Revisit the tail on changes to the available height or row count and when the stream replaces the latest row. Skip active scrolling and leave readers of older content in place. Keep the existing explicit Latest action. No protocol, storage or visual style changes.

Exercise initial position, history reading, streaming updates to the same ID, loss of connectivity, activity stop/resume, and return to latest on the emulator. Discard the isolated fix if any navigation or rendering regression appears.

Run 52451835306 showed nine differences during execution. A progress footer displaced the visible tool, approval or prompt when the editor settled. Restrict the additional resize handling to a trailing prompt, prose or answer. Continue following row updates for all types while pinned. Preserve the original reference images and the unchanged instrumented test.
