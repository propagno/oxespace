# Inventário do GitHub Actions

Oito arquivos definem 51 jobs, incluindo dois chamadores locais de CI. Cinco workflows estavam ativos e três desativados manualmente na consulta. A lista de steps indica a ordem declarada, sujeita às condições de execução. O retry explícito de pull das imagens dos bancos chega a quatro tentativas com esperas de 15, 30 e 45 segundos (ci.yml L964,1021). O Android espera até três minutos pela publicação e orienta novo dispatch android-only em caso de timeout (release.yml L613). Evitar reexecução cega de publicadores.

Base estática [585f88d](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows). Os links de cada job levam às condições e aos comandos integrais. As matrizes são declarações antes da expansão. Um job que chama CI conta uma vez no chamador. A expansão aparece nas medições de execução.

Em 12/12/2026, [GET actions/workflows](https://api.github.com/repos/propagno/oxespace/actions/workflows) listou também remote-verify.yml desativado manualmente, sem YAML neste commit, e dynamic/dependabot/dependabot-updates ativo, administrado pelo GitHub conforme [.github/dependabot.yml](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/dependabot.yml). Não somar os dois aos arquivos da árvore.

A coluna de permissões mostra a declaração do job ou a herdada, sujeita às restrições do evento. O token automático pode existir mesmo sem menção a secrets. Valores de credenciais não foram consultados. Ausência de ambiente indica falta de environment explícito no job. Todos os tempos limite são em minutos. Para chamadas locais valem os runners e limites do chamado. Consulte [histórico, custo e falhas](CI_PERFORMANCE_AND_COST_ANALYSIS.md) e [fronteiras de confiança](GITHUB_ACTIONS_SECURITY_AUDIT.md).

## [Android L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/android.yml#L1) · ativo · 3 jobs

Verificação de mobile em PR/push e instrumentação agendada ou sob demanda. A sincronização da issue é independente do build de PR. O APK de distribuição passa por Release.

- Eventos e filtros <code>{"schedule":[{"cron":"30 6 * * *"}],"push":{"branches":["main"],"paths":["mobile/android/**","shared/remote/**","shared/locales/*/mobile.json","src/design/tokens/**","src/design/targets/brd-07.json","scripts/android/**","shared/approval-rules.ts","shared/reserved-names.ts",".github/workflows/android.yml"]},"pull_request":{"branches":["main"],"paths":["mobile/android/**","shared/remote/**","shared/locales/*/mobile.json","src/design/tokens/**","src/design/targets/brd-07.json","scripts/android/**","shared/approval-rules.ts","shared/reserved-names.ts",".github/workflows/android.yml"]},"workflow_dispatch":{}}</code>
- Concorrência <code>{"group":"${{ github.workflow }}-${{ (inputs.run_emulator &#124;&#124; github.event_name == 'schedule') &amp;&amp; format('emulator-{0}', inputs.api_level &#124;&#124; '36') &#124;&#124; 'build' }}-${{ github.ref }}","cancel-in-progress":"${{ github.event_name == 'pull_request' &#124;&#124; inputs.run_emulator == true }}"}</code>
- Permissões globais <code>{"contents":"read"}</code>
- Referências a secrets <code>[]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [build L57](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/android.yml#L57) | <code>ubuntu-24.04</code> 30 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [instrumented L106](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/android.yml#L106) | <code>ubuntu-24.04</code> 45 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [instrumented-notify L212](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/android.yml#L212) | <code>ubuntu-24.04</code> 5 | <code>["instrumented"]</code> | <code>{"issues":"write"}</code> <code>—</code> | <code>—</code> |

- **build** <code>actions/checkout</code> → <code>Setup Android toolchain → setup-android</code> → <code>Lint, unit tests, screenshots and debug build</code> → <code>Keep reports (actions/upload-artifact, android-reports, 14 d)</code> → <code>Screens that changed</code>
- **instrumented** <code>actions/checkout</code> → <code>Setup JDK and Android SDK → setup-android</code> → <code>Resolve the API level's SDK names</code> → <code>gradle/actions/setup-gradle</code> → <code>Enable KVM</code> → <code>Build the app and its tests</code> → <code>Run instrumented tests</code> → <code>Require instrumented test results</code> → <code>Keep reports (actions/upload-artifact, android-instrumented-reports, 14 d)</code>
- **instrumented-notify** <code>Sync the nightly instrumented issue</code>

## [CI L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L1) · ativo · 18 jobs

Validação seletiva de PR, integrada e reutilizável. ci-result falha por erro, cancelamento ou ausência de obrigatório (1150–1188). O recheck de performance usa outro runner e admite exceções conhecidas fora do modo estrito. Relatórios e status secundários podem falhar sem reprovar a decisão.

- Eventos e filtros <code>{"push":{"branches":["main"]},"pull_request":{"branches":["main"],"types":["opened","synchronize","reopened","ready_for_review"]},"workflow_dispatch":{},"workflow_call":{"outputs":{"sha":{"description":"Verified commit SHA","value":"${{ jobs.changes.outputs.sha }}"},"version":{"description":"package.json version on the verified commit","value":"${{ jobs.quick.outputs.version }}"}}}}</code>
- Concorrência <code>{"group":"${{ github.workflow }}-${{ (github.event_name == 'workflow_dispatch' &#124;&#124; github.event_name == 'workflow_call') &amp;&amp; format('dispatch-{0}', inputs.branch &#124;&#124; github.ref_name) &#124;&#124; github.ref }}${{ github.event.pull_request.draft &amp;&amp; '-draft' &#124;&#124; '' }}","cancel-in-progress":"${{ github.event_name == 'pull_request' }}"}</code>
- Permissões globais <code>{"contents":"read"}</code>
- Referências a secrets <code>[]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [changes L77](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L77) | <code>ubuntu-24.04</code> 5 | <code>—</code> | <code>{"contents":"read","pull-requests":"read"}</code> <code>—</code> | <code>—</code> |
| [dependency-review L157](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L157) | <code>ubuntu-24.04</code> 10 | <code>changes</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [check-origin L172](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L172) | <code>ubuntu-24.04</code> 5 | <code>changes</code> | <code>{"contents":"read","pull-requests":"read"}</code> <code>—</code> | <code>—</code> |
| [quick L239](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L239) | <code>ubuntu-24.04</code> 20 | <code>["changes"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [build L340](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L340) | <code>${{ matrix.os }}</code> 25 | <code>["changes"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"label":"linux-x64","os":"ubuntu-22.04"},{"label":"windows-x64","os":"windows-2022"}]}}</code> |
| [unit-shard L373](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L373) | <code>${{ matrix.os }}</code> 35 | <code>["changes"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"label":"windows-x64","os":"windows-2022","shard":"1","total":"8"},{"label":"windows-x64","os":"windows-2022","shard":"2","total":"8"},{"label":"windows-x64","os":"windows-2022","shard":"3","total":"8"},{"label":"windows-x64","os":"windows-2022","shard":"4","total":"8"},{"label":"windows-x64","os":"windows-2022","shard":"5","total":"8"},{"label":"windows-x64","os":"windows-2022","shard":"6","total":"8"},{"label":"windows-x64","os":"windows-2022","shard":"7","total":"8"},{"label":"windows-x64","os":"windows-2022","shard":"8","total":"8"},{"label":"linux-x64","os":"ubuntu-22.04","shard":"1","total":"4"},{"label":"linux-x64","os":"ubuntu-22.04","shard":"2","total":"4"},{"label":"linux-x64","os":"ubuntu-22.04","shard":"3","total":"4"},{"label":"linux-x64","os":"ubuntu-22.04","shard":"4","total":"4"}]}}</code> |
| [unit L430](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L430) | <code>${{ matrix.os }}</code> 15 | <code>["changes","quick","unit-shard"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"os":"windows-2022","label":"windows-x64"},{"os":"ubuntu-22.04","label":"linux-x64"}]}}</code> |
| [brand-conformance L484](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L484) | <code>${{ matrix.os }}</code> 20 | <code>["changes","quick","build"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"label":"linux-x64","os":"ubuntu-22.04"},{"label":"windows-x64","os":"windows-2022"}]}}</code> |
| [e2e-impacted L539](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L539) | <code>ubuntu-22.04</code> 30 | <code>["changes","quick","build"]</code> | <code>{"contents":"read","pull-requests":"read"}</code> <code>—</code> | <code>—</code> |
| [e2e L624](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L624) | <code>${{ matrix.os }}</code> 45 | <code>["changes","quick","build"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"label":["windows-x64","linux-x64"],"shard":["1","2","3","4"],"include":[{"label":"windows-x64","os":"windows-2022","os_name":"windows"},{"label":"linux-x64","os":"ubuntu-22.04","os_name":"linux"}]}}</code> |
| [perf-plan L770](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L770) | <code>ubuntu-24.04</code> 5 | <code>["quick","e2e"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [perf-recheck L808](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L808) | <code>${{ matrix.os }}</code> 30 | <code>["changes","quick","build","perf-plan"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":"${{ fromJSON(needs.perf-plan.outputs.recheck) }}"}}</code> |
| [a11y L871](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L871) | <code>${{ matrix.os }}</code> 30 | <code>["changes","quick","build"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"os":"ubuntu-22.04","label":"ubuntu","platform_label":"linux-x64"},{"os":"windows-2022","label":"windows","platform_label":"windows-x64"}]}}</code> |
| [oxequery-live L932](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L932) | <code>ubuntu-24.04</code> 40 | <code>["changes","quick","build"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"engine":["docker","podman"]}}</code> |
| [oxequery-live-versions L976](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L976) | <code>ubuntu-24.04</code> 40 | <code>["changes","quick","build"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"pg":"12-alpine","mongo":"5.0"},{"pg":"14-alpine","mongo":"6.0"},{"pg":"17-alpine","mongo":"8.0"}]}}</code> |
| [package L1036](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L1036) | <code>${{ matrix.os }}</code> 45 | <code>["changes","quick","build","unit","brand-conformance","e2e"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"os":"windows-2022","label":"windows-x64","builder_flag":"--win"},{"os":"ubuntu-22.04","label":"linux-x64","builder_flag":"--linux"}]}}</code> |
| [ci-result L1099](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L1099) | <code>ubuntu-24.04</code> 10 | <code>["changes","dependency-review","check-origin","quick","build","unit","brand-conformance","e2e-impacted","e2e","a11y","perf-plan","perf-recheck","package","oxequery-live","oxequery-live-versions"]</code> | <code>{"contents":"read","statuses":"write"}</code> <code>—</code> | <code>—</code> |
| [wake-merge-train L1249](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/ci.yml#L1249) | <code>ubuntu-24.04</code> 5 | <code>["ci-result"]</code> | <code>{"actions":"write"}</code> <code>—</code> | <code>—</code> |

- **changes** <code>Resolve the commit every job checks out</code> → <code>Classify the changed files</code>
- **dependency-review** <code>actions/dependency-review-action</code>
- **check-origin** <code>Checkout repository</code> → <code>Checkout oxe-cc (1.22.0)</code> → <code>Node.js 22</code> → <code>Check commit origin trailers</code>
- **quick** <code>actions/checkout</code> → <code>Plan CI run</code> → <code>Setup OXESpace → setup-oxespace</code> → <code>Parallel quick checks (typecheck, lint, guardrails, notices &amp; audits)</code>
- **build** <code>actions/checkout</code> → <code>Setup OXESpace → setup-oxespace</code> → <code>Build and upload same-OS bundle → build-oxespace</code>
- **unit-shard** <code>actions/checkout</code> → <code>Fetch previous stable tag for upgrade rehearsal (v1.3.3)</code> → <code>Setup OXESpace (Node native only) → setup-oxespace</code> → <code>Unit and integration tests (shard ${{ matrix.shard }}/${{ matrix.total }})</code> → <code>Upload the shard's blob report (actions/upload-artifact, vitest-blob-${{ matrix.label }}-${{ matrix.shard }}, 7 d)</code>
- **unit** <code>Every shard passed</code> → <code>actions/checkout</code> → <code>Setup OXESpace → setup-oxespace</code> → <code>Download the shards' blob reports (actions/download-artifact, vitest-blob-${{ matrix.label }}-*)</code> → <code>Merge the shards and apply the coverage floor</code> → <code>Upload coverage summary (actions/upload-artifact, coverage-summary-${{ matrix.label }}, 30 d)</code>
- **brand-conformance** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Restore same-OS build → build-oxespace</code> → <code>Brand conformance (OXE-149)</code> → <code>Upload brand conformance (actions/upload-artifact, brand-conformance-${{ matrix.label }}, 7 d)</code>
- **e2e-impacted** <code>actions/checkout</code> → <code>Select impacted E2E specs</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Restore Linux build → build-oxespace</code> → <code>Run impacted smoke specs (Linux)</code> → <code>Run impacted acceptance specs (Linux)</code> → <code>Upload impacted E2E traces (failures) (actions/upload-artifact, e2e-impacted-traces-linux, 7 d)</code>
- **e2e** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Restore same-OS build → build-oxespace</code> → <code>Upgrade rehearsal (previous stable database, forward and back)</code> → <code>Process tree cleanup (native)</code> → <code>OxeQuery coverage gate</code> → <code>E2E smoke (Windows)</code> → <code>E2E smoke (Linux)</code> → <code>Upload E2E traces (failures) (actions/upload-artifact, e2e-traces-${{ matrix.os_name }}-${{ matrix.shard }}, 7 d)</code> → <code>Upload E2E blob report (actions/upload-artifact, e2e-blob-${{ matrix.label }}-${{ matrix.shard }}, 7 d)</code> → <code>E2E performance gate (Linux) [tolera ${{ !inputs.strict_perf_gate }}]</code> → <code>E2E performance gate (Windows) [tolera ${{ !inputs.strict_perf_gate }}]</code> → <code>Record the performance gate</code> → <code>Upload the performance gate record (actions/upload-artifact, perf-gate-${{ matrix.label }}, 7 d)</code> → <code>Performance benchmark (informational) [tolera true]</code>
- **perf-plan** <code>actions/download-artifact (actions/download-artifact, perf-gate-*)</code> → <code>Plan</code>
- **perf-recheck** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Restore same-OS build → build-oxespace</code> → <code>actions/download-artifact (actions/download-artifact, perf-gate-${{ matrix.label }})</code> → <code>The first run's numbers</code> → <code>Performance gate, second run (fresh runner)</code>
- **a11y** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Restore same-OS build → build-oxespace</code> → <code>Scan</code> → <code>Critical and serious findings</code> → <code>Upload the report (actions/upload-artifact, a11y-report-${{ matrix.label }}, 14 d)</code>
- **oxequery-live** <code>actions/checkout</code> → <code>Setup OXESpace (Node native + Electron cache) → setup-oxespace</code> → <code>Restore Linux build → build-oxespace</code> → <code>Pull the images the tests use</code> → <code>Live tests</code>
- **oxequery-live-versions** <code>actions/checkout</code> → <code>Setup OXESpace (Node native + Electron cache) → setup-oxespace</code> → <code>Restore Linux build → build-oxespace</code> → <code>Choose the MongoDB image for this runner's kernel</code> → <code>Pull the images the tests use</code> → <code>Live tests</code>
- **package** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Restore same-OS build → build-oxespace</code> → <code>Package installer and verify fuses (${{ matrix.label }}) → package-electron</code> → <code>E2E packaged Linux build</code> → <code>E2E packaged Windows build</code>
- **ci-result** <code>actions/checkout [tolera true]</code> → <code>Download the E2E blob reports (actions/download-artifact, e2e-blob-*) [tolera true]</code> → <code>Merge the E2E reports per platform [tolera true]</code> → <code>Upload the merged E2E report (actions/upload-artifact, e2e-report, 7 d) [tolera true]</code> → <code>Decide the run's result</code> → <code>Post the result as a commit status for the tested commit</code> → <code>Download the brand conformance results (actions/download-artifact, brand-conformance-*) [tolera true]</code> → <code>Post the brand conformance status (OXE-149) [tolera true]</code>
- **wake-merge-train** <code>Dispatch the merge train</code>

## [Jira sync L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/jira-sync.yml#L1) · desativado manualmente · 1 jobs

Reconcilia estados do Jira. O contrato de aviso por falha do serviço está no cabeçalho (3–8). O agendamento nominal não funciona enquanto desativado.

- Eventos e filtros <code>{"pull_request_target":{"types":["opened","reopened","edited","labeled","unlabeled","closed"]},"release":{"types":["published"]},"workflow_run":{"workflows":["Merge train"],"types":["completed"]},"schedule":[{"cron":"7,22,37,52 * * * *"}],"workflow_dispatch":""}</code>
- Concorrência <code>{"group":"jira-sync","cancel-in-progress":"false"}</code>
- Permissões globais <code>{}</code>
- Referências a secrets <code>["GITHUB_TOKEN","JIRA_API_TOKEN","JIRA_EMAIL"]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [sync L31](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/jira-sync.yml#L31) | <code>ubuntu-24.04</code> 5 | <code>—</code> | <code>{"contents":"read","pull-requests":"read"}</code> <code>—</code> | <code>—</code> |

- **sync** <code>actions/checkout</code> → <code>actions/setup-node</code> → <code>Reconcile Jira with pull requests and releases</code>

## [Manual ops L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L1) · ativo · 9 jobs

Aceite, homologação, instalação sobre versão anterior e comparação de performance. Conferir as condições de cada operação. As referências de testes e produto podem divergir. Rodadas de medição não equivalem a retry.

- Eventos e filtros <code>{"workflow_dispatch":{},"pull_request":{"branches":["main"],"paths":["e2e/release/**"]}}</code>
- Concorrência <code>{"group":"manual-ops-${{ github.event_name == 'pull_request' &amp;&amp; format('pr-{0}', github.event.pull_request.number) &#124;&#124; format('{0}-{1}', inputs.operation &#124;&#124; 'ops', github.run_id) }}","cancel-in-progress":"${{ github.event_name == 'pull_request' }}"}</code>
- Permissões globais <code>{"contents":"read"}</code>
- Referências a secrets <code>[]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [acceptance L87](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L87) | <code>${{ inputs.os == 'ubuntu-24.04' &amp;&amp; 'ubuntu-24.04' &#124;&#124; inputs.os == 'ubuntu-22.04' &amp;&amp; 'ubuntu-22.04' &#124;&#124; 'windows-2022' }}</code> 45 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [hml-plan L218](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L218) | <code>ubuntu-24.04</code> 5 | <code>—</code> | <code>{"contents":"read","pull-requests":"read"}</code> <code>—</code> | <code>—</code> |
| [hml-packaged-pass L267](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L267) | <code>${{ matrix.os }}</code> 90 | <code>["hml-plan"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":"${{ fromJson(needs.hml-plan.outputs.matrix) }}"}</code> |
| [install-over-plan L353](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L353) | <code>ubuntu-24.04</code> 5 | <code>—</code> | <code>{"contents":"read","pull-requests":"read"}</code> <code>—</code> | <code>—</code> |
| [install-over-win L405](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L405) | <code>windows-2022</code> 60 | <code>["install-over-plan"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [install-over-linux L499](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L499) | <code>ubuntu-22.04</code> 60 | <code>["install-over-plan"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"kind":["deb","appimage"]}}</code> |
| [perf-gate-plan L602](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L602) | <code>ubuntu-24.04</code> 5 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [perf-gate L629](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L629) | <code>${{ matrix.os }}</code> 330 | <code>["perf-gate-plan"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"label":"windows-x64","os":"windows-2022","flag":"--win"},{"label":"linux-x64","os":"ubuntu-22.04","flag":"--linux"}]}}</code> |
| [perf-gate-table L798](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/manual-ops.yml#L798) | <code>ubuntu-24.04</code> 10 | <code>["perf-gate-plan","perf-gate"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |

- **acceptance** <code>Check inputs</code> → <code>Resolve both refs to pinned commits in this repository</code> → <code>Check out the app under test</code> → <code>Check out the spec (only copied, never installed)</code> → <code>Overlay ONLY e2e/acceptance/** and playwright.acceptance.config.ts</code> → <code>Setup OXESpace (no npm cache) → setup-oxespace</code> → <code>Build app → build-oxespace</code> → <code>Run acceptance spec</code> → <code>Upload test results (actions/upload-artifact, acceptance-${{ github.run_id }}-${{ runner.os }}, 7 d)</code>
- **hml-plan** <code>set -euo pipefail</code>
- **hml-packaged-pass** <code>actions/checkout</code> → <code>Check out HML spec from spec_ref</code> → <code>Overlay the spec</code> → <code>Setup OXESpace (no npm cache) → setup-oxespace</code> → <code>Build app → build-oxespace</code> → <code>Package unpacked and prepare inspect copy → package-electron</code> → <code>Run the HML pass</code> → <code>Upload the pass (actions/upload-artifact, hml-pass-${{ matrix.label }}-${{ github.run_id }}, 14 d)</code>
- **install-over-plan** <code>set -euo pipefail</code>
- **install-over-win** <code>actions/checkout</code> → <code>Setup OXESpace (Electron) → setup-oxespace</code> → <code>Install ${{ env.FROM_TAG }} silently</code> → <code>Seed: the old release creates a workspace</code> → <code>Build candidate installer (${{ env.CANDIDATE_VERSION }})</code> → <code>Install candidate over ${{ env.FROM_TAG }} silently</code> → <code>B13: enable inspect fuse on installed candidate</code> → <code>Verify the upgrade</code> → <code>Verify shipped exe runs without Playwright</code> → <code>Rollback: reinstall ${{ env.FROM_TAG }}</code> → <code>Rollback: previous release refuses upgraded database</code> → <code>Rollback: restore pre-upgrade backup</code> → <code>Rollback: previous release opens restored data</code> → <code>Uninstall silently</code> → <code>Verify the uninstall</code> → <code>Keep state and reports (actions/upload-artifact, install-over-windows-x64, 30 d)</code>
- **install-over-linux** <code>actions/checkout</code> → <code>Setup OXESpace (Linux deps + x11-utils + Electron) → setup-oxespace</code> → <code>Download ${{ env.FROM_TAG }} (${{ matrix.kind }})</code> → <code>Install ${{ env.FROM_TAG }}</code> → <code>Seed: the old release creates a workspace</code> → <code>Build candidate packages (${{ env.CANDIDATE_VERSION }})</code> → <code>Install candidate over ${{ env.FROM_TAG }}</code> → <code>B13: enable inspect fuse on installed candidate</code> → <code>Verify the upgrade</code> → <code>Verify shipped binary runs without Playwright</code> → <code>Rollback: back to ${{ env.FROM_TAG }}</code> → <code>Rollback: previous release refuses upgraded database</code> → <code>Rollback: restore pre-upgrade backup</code> → <code>Rollback: previous release opens restored data</code> → <code>Uninstall (deb)</code> → <code>Verify the uninstall (deb)</code> → <code>Keep state and reports (actions/upload-artifact, install-over-linux-x64-${{ matrix.kind }}, 30 d)</code>
- **perf-gate-plan** <code>Resolve baseline tags A and B</code>
- **perf-gate** <code>Inputs</code> → <code>Harness (this commit)</code> → <code>A = ${{ env.REF_A }}</code> → <code>B = ${{ env.REF_B }}</code> → <code>C = candidate</code> → <code>Node.js 22</code> → <code>Cache the Electron download</code> → <code>Linux system dependencies</code> → <code>No live OXESpace env reaches the run</code> → <code>Build, package and overlay the harness on each ref</code> → <code>Sample alternating (C B A / B C A), ${{ env.BOOT_ROUNDS }} boot rounds and ${{ env.ROUNDS }} suite rounds per ref</code> → <code>Table</code> → <code>actions/upload-artifact (actions/upload-artifact, perf-gate-${{ matrix.label }}, 90 d)</code>
- **perf-gate-table** <code>actions/download-artifact (actions/download-artifact, perf-gate-*-x64)</code> → <code>One table for both OS</code> → <code>actions/upload-artifact (actions/upload-artifact, perf-gate-table, 90 d)</code>

## [Merge train L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/merge-train.yml#L1) · desativado manualmente · 1 jobs

Avança a fila na-fila. Espera até cinco minutos pelo run e continua com aviso (72–86). O cron de dez minutos seria a rede de recuperação. Não contar com a fila desativada para garantir merge.

- Eventos e filtros <code>{"pull_request_target":{"types":["labeled"]},"workflow_run":{"workflows":["CI"],"types":["completed"]},"schedule":[{"cron":"*/10 * * * *"}],"workflow_dispatch":{}}</code>
- Concorrência <code>{"group":"merge-train","cancel-in-progress":"false"}</code>
- Permissões globais <code>{}</code>
- Referências a secrets <code>["GITHUB_TOKEN"]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [train L46](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/merge-train.yml#L46) | <code>ubuntu-24.04</code> 10 | <code>—</code> | <code>{"contents":"write","pull-requests":"write","checks":"read","actions":"write","statuses":"write"}</code> <code>—</code> | <code>—</code> |

- **train** <code>actions/checkout</code> → <code>actions/setup-node</code> → <code>Wait for the run that woke the train</code> → <code>Drive the queue one step</code>

## [Nightly L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L1) · desativado manualmente · 8 jobs

Probes de providers toleram erro antes da consolidação. CI reutilizada para smoke empacotado, aceitação e carga em trilhas distintas. Não distribui canal nightly. Agendamentos desativados.

- Eventos e filtros <code>{"schedule":[{"cron":"0 5 * * *"}],"pull_request":{"branches":["main"],"paths":["scripts/probe-providers.cjs","scripts/probe-claude-protocol.cjs","scripts/provider-contract-report.mjs",".github/workflows/nightly.yml"]},"workflow_dispatch":{}}</code>
- Concorrência <code>{"group":"nightly-${{ github.event_name == 'pull_request' &amp;&amp; format('pr-{0}', github.event.pull_request.number) &#124;&#124; inputs.suite &#124;&#124; 'all' }}","cancel-in-progress":"${{ github.event_name == 'pull_request' }}"}</code>
- Permissões globais <code>{"contents":"read"}</code>
- Referências a secrets <code>[]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [provider-probe L57](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L57) | <code>${{ matrix.os }}</code> 15 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"os":["ubuntu-latest","windows-latest"]}}</code> |
| [provider-report L99](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L99) | <code>ubuntu-24.04</code> 10 | <code>["provider-probe"]</code> | <code>{"contents":"write","issues":"write"}</code> <code>—</code> | <code>—</code> |
| [resolve-head L169](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L169) | <code>ubuntu-24.04</code> 5 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [packaged-smoke L190](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L190) | <code>./.github/workflows/ci.yml</code>  | <code>["resolve-head"]</code> | <code>{"contents":"read","pull-requests":"read","statuses":"write","actions":"write"}</code> <code>—</code> | <code>—</code> |
| [packaged-smoke-notify L204](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L204) | <code>ubuntu-24.04</code> 5 | <code>["resolve-head","packaged-smoke"]</code> | <code>{"issues":"write"}</code> <code>—</code> | <code>—</code> |
| [acceptance L234](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L234) | <code>${{ inputs.os &#124;&#124; 'ubuntu-24.04' }}</code> 120 | <code>["provider-report"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [acceptance-notify L283](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L283) | <code>ubuntu-24.04</code> 5 | <code>["acceptance"]</code> | <code>{"issues":"write"}</code> <code>—</code> | <code>—</code> |
| [perf-load L312](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/nightly.yml#L312) | <code>${{ matrix.os }}</code> 45 | <code>["provider-report"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"label":"windows-x64","os":"windows-2022"},{"label":"linux-x64","os":"ubuntu-22.04"}]}}</code> |

- **provider-probe** <code>actions/checkout</code> → <code>actions/setup-node</code> → <code>Install the provider CLIs</code> → <code>Probe the providers [tolera true]</code> → <code>Probe the Claude control protocol [tolera true]</code> → <code>actions/upload-artifact (actions/upload-artifact, provider-report-${{ matrix.os }}, padrão d)</code>
- **provider-report** <code>actions/checkout</code> → <code>actions/setup-node</code> → <code>actions/download-artifact (actions/download-artifact, provider-report-*)</code> → <code>Summarize</code> → <code>actions/upload-artifact (actions/upload-artifact, compatibility, padrão d)</code> → <code>Publish compatibility.json</code> → <code>Fail the pull request check</code> → <code>Open or update the issue</code> → <code>Close the issue when the contract holds again</code>
- **resolve-head** <code>Resolve main commit SHA</code>
- **packaged-smoke** <code>{"branch":"${{ needs.resolve-head.outputs.sha }}","packaged_smoke_only":"true"}</code>
- **packaged-smoke-notify** <code>Sync packaged-smoke issue</code>
- **acceptance** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Build app → build-oxespace</code> → <code>Run acceptance suite (Windows)</code> → <code>Run acceptance suite (Linux)</code> → <code>Upload test results (actions/upload-artifact, acceptance-nightly-${{ github.run_id }}-${{ inputs.os &#124;&#124; 'ubuntu-24.04' }}, 7 d)</code>
- **acceptance-notify** <code>Sync acceptance issue</code>
- **perf-load** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Build app → build-oxespace</code> → <code>Load test</code> → <code>Summary</code> → <code>Upload the results (actions/upload-artifact, perf-load-${{ matrix.label }}, 30 d)</code>

## [Release L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L1) · ativo · 7 jobs

Planeja pelo ref, exige CI estrita e aceitação para empacotar desktop. A publicação desktop considera o build Android quando aplicável, sem esperar a assinatura. Os dois publicadores podem ter resultados diferentes.

- Eventos e filtros <code>{"push":{"tags":["v*.*.*"]},"workflow_dispatch":{}}</code>
- Concorrência <code>{"group":"release-${{ github.ref_name }}","cancel-in-progress":"false"}</code>
- Permissões globais <code>{"contents":"read"}</code>
- Referências a secrets <code>["ANDROID_KEYSTORE_BASE64","ANDROID_KEYSTORE_PASSWORD","ANDROID_KEY_ALIAS","ANDROID_KEY_PASSWORD"]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [plan L38](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L38) | <code>ubuntu-24.04</code> 5 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [verify L131](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L131) | <code>./.github/workflows/ci.yml</code>  | <code>["plan"]</code> | <code>{"contents":"read","pull-requests":"read","statuses":"write","actions":"write"}</code> <code>—</code> | <code>—</code> |
| [acceptance-release L146](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L146) | <code>ubuntu-24.04</code> 45 | <code>["plan"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"shard":["1","2","3","4"]}}</code> |
| [android-build L198](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L198) | <code>ubuntu-24.04</code> 35 | <code>["plan"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [package-desktop L254](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L254) | <code>${{ matrix.os }}</code> 45 | <code>["plan","verify","acceptance-release"]</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"os":"windows-2022","label":"windows-x64","builder_flag":"--win","platform_arg":"win"},{"os":"ubuntu-22.04","label":"linux-x64","builder_flag":"--linux","platform_arg":"linux"}]}}</code> |
| [publish-desktop L357](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L357) | <code>ubuntu-24.04</code> 20 | <code>["plan","package-desktop","android-build"]</code> | <code>{"contents":"write","id-token":"write","attestations":"write"}</code> <code>{"name":"release","url":"${{ format('{0}/{1}/releases/tag/{2}', github.server_url, github.repository, needs.plan.outputs.tag) }}"}</code> | <code>—</code> |
| [sign-android L507](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/release.yml#L507) | <code>ubuntu-24.04</code> 15 | <code>["plan","package-desktop","android-build"]</code> | <code>{"contents":"write","id-token":"write","attestations":"write"}</code> <code>android-release</code> | <code>—</code> |

- **plan** <code>Require a v*.*.* tag ref</code> → <code>actions/checkout</code> → <code>Validate tag, version, and main ancestry</code>
- **verify** <code>{"branch":"${{ needs.plan.outputs.sha }}","packaged_smoke_only":"false","strict_perf_gate":"true"}</code>
- **acceptance-release** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Build app → build-oxespace</code> → <code>Run acceptance suite (Linux, shard ${{ matrix.shard }}/4)</code> → <code>Upload test results (actions/upload-artifact, acceptance-release-${{ github.run_id }}-linux-shard-${{ matrix.shard }}, 7 d)</code>
- **android-build** <code>actions/checkout</code> → <code>Setup Android toolchain and KVM → setup-android</code> → <code>Build the unsigned release APK</code> → <code>Build the minified app and its smoke test</code> → <code>Smoke test the minified build</code> → <code>actions/upload-artifact (actions/upload-artifact, unsigned-apk, 1 d)</code>
- **package-desktop** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Restore verified same-OS build → build-oxespace</code> → <code>Package installer and verify fuses (${{ matrix.label }}) → package-electron</code> → <code>E2E packaged Linux build</code> → <code>E2E packaged Windows build</code> → <code>Generate SBOM, checksums, and validate release artifacts</code> → <code>Upload immutable release payload (Windows) (actions/upload-artifact, release-${{ needs.plan.outputs.version }}-${{ matrix.label }}, 30 d)</code> → <code>Upload immutable release payload (Linux) (actions/upload-artifact, release-${{ needs.plan.outputs.version }}-${{ matrix.label }}, 30 d)</code>
- **publish-desktop** <code>actions/checkout</code> → <code>Node.js 22</code> → <code>Download verified Windows release payload (actions/download-artifact, release-${{ needs.plan.outputs.version }}-windows-x64)</code> → <code>Download verified Linux release payload (actions/download-artifact, release-${{ needs.plan.outputs.version }}-linux-x64)</code> → <code>Generate combined checksums</code> → <code>Attest build provenance</code> → <code>Create or refresh draft GitHub release</code> → <code>Download draft and verify the published payload</code> → <code>Publish verified release and confirm live</code>
- **sign-android** <code>Check the signing secrets</code> → <code>Android build-tools</code> → <code>actions/download-artifact (actions/download-artifact, unsigned-apk)</code> → <code>Sign the APK</code> → <code>Verify the signature and name the file</code> → <code>Attest the APK's provenance</code> → <code>Wait for live release and attach APK</code>

## [Visual L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/visual.yml#L1) · ativo · 4 jobs

Compara telas em PR e sob demanda. A atualização manual regenera e revalida snapshots, com gravação em job separado. O resultado é independente de ci-result.

- Eventos e filtros <code>{"pull_request":{"branches":["main"],"types":["opened","synchronize","reopened","ready_for_review"],"paths":["src/**","shared/locales/**","e2e/visual/**","playwright.visual.config.ts",".github/workflows/visual.yml"]},"workflow_dispatch":{}}</code>
- Concorrência <code>{"group":"visual-${{ inputs.mode &#124;&#124; 'compare' }}-${{ inputs.mode == 'baselines' &amp;&amp; (inputs.platform &#124;&#124; 'linux') &#124;&#124; 'all' }}-${{ github.event.pull_request.number &#124;&#124; inputs.branch &#124;&#124; github.ref }}","cancel-in-progress":"${{ github.event_name == 'pull_request' &#124;&#124; (inputs.mode &#124;&#124; 'compare') == 'compare' }}"}</code>
- Permissões globais <code>{"contents":"read"}</code>
- Referências a secrets <code>[]</code>

| Job | Runner e limite | Depende de | Permissões e ambiente | Matriz e estratégia |
|---|---|---|---|---|
| [compare L58](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/visual.yml#L58) | <code>${{ matrix.os }}</code> 45 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>{"fail-fast":"false","matrix":{"include":[{"os":"ubuntu-22.04","label":"linux","platform_label":"linux-x64","run":"bash scripts/run-with-xvfb.sh"},{"os":"windows-2022","label":"windows","platform_label":"windows-x64","run":""}]}}</code> |
| [compare-issue L173](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/visual.yml#L173) | <code>ubuntu-24.04</code> 5 | <code>["compare"]</code> | <code>{"issues":"write"}</code> <code>—</code> | <code>—</code> |
| [baselines L212](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/visual.yml#L212) | <code>${{ inputs.platform == 'windows' &amp;&amp; 'windows-2022' &#124;&#124; 'ubuntu-22.04' }}</code> 45 | <code>—</code> | <code>{"contents":"read"}</code> <code>—</code> | <code>—</code> |
| [commit L285](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/workflows/visual.yml#L285) | <code>ubuntu-24.04</code> 10 | <code>["baselines"]</code> | <code>{"contents":"write"}</code> <code>—</code> | <code>—</code> |

- **compare** <code>actions/checkout</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Build app → build-oxespace</code> → <code>Warm-up (result ignored) [tolera true]</code> → <code>Compare with the baselines [tolera ${{ github.event_name == 'pull_request' }}]</code> → <code>Side-by-side review</code> → <code>Upload the review (actions/upload-artifact, visual-review-${{ matrix.label }}, 14 d)</code> → <code>Surfaces that changed</code> → <code>Record issue metadata for non-PR failures</code> → <code>Upload issue metadata (actions/upload-artifact, visual-issue-meta-${{ matrix.label }}, 1 d)</code>
- **compare-issue** <code>actions/download-artifact (actions/download-artifact, visual-issue-meta-*)</code> → <code>Open or update per-platform issue</code>
- **baselines** <code>actions/checkout</code> → <code>Record the tested commit</code> → <code>Setup OXESpace (Electron + native) → setup-oxespace</code> → <code>Build app → build-oxespace</code> → <code>Warm-up (result ignored) [tolera true]</code> → <code>Generate the baselines</code> → <code>Verify stable, run 1</code> → <code>Verify stable, run 2</code> → <code>Upload the baselines (actions/upload-artifact, visual-baselines-${{ env.SHOTS }}, 14 d)</code> → <code>Upload the diffs when it is not stable (actions/upload-artifact, visual-diffs-${{ env.SHOTS }}, 7 d)</code>
- **commit** <code>Check the branch name and the tested commit</code> → <code>actions/checkout</code> → <code>actions/download-artifact (actions/download-artifact, visual-baselines-${{ inputs.platform == 'windows' &amp;&amp; 'win32' &#124;&#124; 'linux' }})</code> → <code>Commit the images and push, without force</code>

## Composite [build-oxespace L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/actions/build-oxespace/action.yml#L1)

<code>Check third-party notices and bundled licenses (Windows)</code> → <code>Setup Rust toolchain (for oxe-pty-daemon)</code> → <code>Cache Cargo dependencies (oxe-pty-daemon)</code> → <code>Build renderer, main process, and native Rust PTY daemon (bundle budgets)</code> → <code>Upload same-OS build output (actions/upload-artifact, ${{ inputs.artifact-name &#124;&#124; format('app-build-{0}', inputs.platform-label) }}, 1 d)</code> → <code>Upload main-process source maps (actions/upload-artifact, main-sourcemaps-${{ inputs.platform-label }}, 90 d)</code> → <code>Download same-OS build output (actions/download-artifact, ${{ inputs.artifact-name &#124;&#124; format('app-build-{0}', inputs.platform-label) }})</code> → <code>Restore executable bit on downloaded Rust daemon (Linux)</code>

## Composite [package-electron L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/actions/package-electron/action.yml#L1)

<code>Package with electron-builder</code> → <code>Verify no source maps in app.asar</code> → <code>Read and verify B13 Electron fuses</code> → <code>Verify the .deb secures the chrome-sandbox helper</code> → <code>Prepare isolated inspect-enabled test copy</code>

## Composite [setup-android L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/actions/setup-android/action.yml#L1)

<code>Java ${{ inputs.java-version }}</code> → <code>Android SDK</code> → <code>Gradle</code> → <code>Enable KVM</code>

## Composite [setup-oxespace L1](https://github.com/propagno/oxespace/blob/585f88d7522266339249a00b0f0dd56cfaf09975/.github/actions/setup-oxespace/action.yml#L1)

<code>Node.js (with npm cache)</code> → <code>Node.js (without npm cache)</code> → <code>Linux system dependencies</code> → <code>Install dependencies without lifecycle scripts</code> → <code>Electron version</code> → <code>Cache the Electron download</code> → <code>Install the pinned Electron runtime</code> → <code>Node runtime fingerprint for native cache (Linux)</code> → <code>Cache node-pty native build (Linux)</code> → <code>Build native modules for Node</code> → <code>Prepare native modules for Electron</code> → <code>Assert no live OXESpace env reaches the run</code>

## Referências externas em workflows e composites

- <code>ReactiveCircus/android-emulator-runner@a421e43855164a8197daf9d8d40fe71c6996bb0d</code> × 2
- <code>Swatinem/rust-cache@d1527c8f67ef9af357290475d4af4b0fab8f12e0</code> × 1
- <code>actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8</code> × 2
- <code>actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9</code> × 3
- <code>actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1</code> × 41
- <code>actions/dependency-review-action@a1d282b36b6f3519aa1f3fc636f609c47dddb294</code> × 1
- <code>actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333</code> × 13
- <code>actions/setup-java@77dd5b2ce225ea11469928ac317850245a74ae78</code> × 1
- <code>actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1</code> × 9
- <code>actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9</code> × 31
- <code>android-actions/setup-android@be39fa834029ff78f1a44aa3bb0819b8fc2bd8fd</code> × 2
- <code>dtolnay/rust-toolchain@df2a88e9fe4098bad09cb42c3dec7187f15861fc</code> × 1
- <code>gradle/actions/setup-gradle@8da46b539cd8fe6ab27ca75128919a18d757604c</code> × 2

O inventário marca tolerâncias explícitas em steps. Sem política universal de retry, um comando com saída de erro normalmente interrompe a sequência. As condições if, always e os scripts podem alterar o resultado. A cadeia de caches está nos composites acima e na análise de custo. A duplicação de setup já foi reduzida. Priorizar a extração de decisões sobre artefatos e a lista de plataformas, mantendo a diferença de confiança entre validar e publicar.
