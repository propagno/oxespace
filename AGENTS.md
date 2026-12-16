# OXESpace contribution contract

Read [CONTRIBUTING](CONTRIBUTING.md), [architecture](docs/ARCHITECTURE.md), [design](DESIGN.md) and [ownership](docs/GOVERNANCE.md) before changing code. Follow [private reporting](SECURITY.md) for sensitive findings. Git and a public PR suffice. OxeBuild is optional.

- State the acceptance criteria and scope. Search for existing components, IPC contracts, schemas and fixtures before adding another. Keep unrelated changes out of the patch. Preserve work in progress.
- Validate IPC at the main boundary. New MCP capabilities need explicit scope, denial, output budget and compatibility tests. For provider changes exercise ordered replay, duplicate events, cancellation and failure.
- Reuse design primitives and tokens. Check keyboard access, responsive layouts, both themes, English and Brazilian Portuguese. Include before/after evidence. Preserve OXESpace's Northeastern Brazilian identity.
- Keep long-running checks visible in Background activity. Prefer a managed background job or a provider task with logs and cancellation. Otherwise keep the command attached and report progress. Avoid detached shell launches. Verify the final test result before reporting success.
- Run the checks in CONTRIBUTING and the area regression. State what actually ran, skipped checks and limitations. Never weaken a gate or update a baseline merely to turn the run green.
- The human submitting a change owns its origin, rights and behavior. Never disclose credentials or private transcripts. Only @propagno can authorize integration, promotion, credentials and exceptions. Never release from a contribution workflow.
