# Desempenho, custo e falhas do Actions

## Painel proposto e denominadores

Coleta semanal via APIs de leitura, janelas móveis de 28 e 90 dias. Guardar agregados por workflow, evento, plataforma e classe de risco. Informar tamanho da amostra. Não ranquear pessoas. Associar release a SHA, run, tentativa, digests e issues de incidente. Conservar apenas metadados necessários.

| Dimensão | Como calcular | Decisão |
|---|---|---|
| Qualidade | Sucesso na primeira tentativa sobre execuções encerradas sem cancelamento. Medir cancelamentos separadamente. Flake candidato é teste que alterna resultado no mesmo SHA e ambiente sobre testes repetidos | Revisar semanalmente os três cenários mais recorrentes e expirar quarentenas |
| Fila e revisão | p50/p95 até primeiro job, primeiro check útil, primeira revisão humana e merge após ready. Separar draft, espera do autor e aprovação de ambiente | Revisar fila se PR aguardando revisão passar de cinco dias úteis |
| Entrega | Contar releases stable completas por semana. Medir intervalo do merge até disponibilidade de todos os alvos. Falha de mudança é versão publicada que exige contenção ou hotfix dividida por versões publicadas | Investigar cada incidente e medir tempo de detecção até mitigação e correção. Séries de incidentes de produção NV |
| Sustentabilidade | Idade de alertas e dependências por ecossistema, issues abertas por idade, tempo do primeiro clone até smoke em sessão voluntária e taxa de primeiro PR retido por política interna | Rever exceções com mais de 30 dias e testar guia trimestralmente |
| Capacidade | Minutos somados por SO e evento, cache hits sobre restaurações elegíveis, bytes-dia de retenção e tamanho por pacote | Avisar se o mesmo formato cresce mais de 10% entre estáveis. Investigar crescimento antes de ampliar quota |

Essas adaptações de indicadores DORA usam distribuição desktop como fronteira de entrega. Download ou instalação bem-sucedida na base de usuários permanece desconhecido. Não introduzir telemetria individual. Segundo a [política de cobrança do GitHub](https://docs.github.com/en/billing/concepts/product-billing/github-actions), uso de runners hospedados padrão em repositório público pode ter custo marginal de execução zero. Não extrapolar para runners maiores, armazenamento ou serviços de assinatura. Para planejamento, dez repetições do par main e release de 1.6.18 representariam cerca de 5.217 minutos de runner mantendo a mesma matriz e duração. O valor é uma projeção de capacidade.

Amostra de 100 [runs mais recentes](https://api.github.com/repos/propagno/oxespace/actions/runs?per_page=100) entre 09/12/2026 18h24 e 12/12/2026 05h03 UTC por criação, em múltiplos SHAs, incluindo posteriores ao inventário. A janela curta e intensa de releases limita extrapolações. Houve 56 sucessos, 24 falhas e 20 cancelamentos. Doze runs tiveram mais de uma tentativa, nove terminaram verdes. Sem equiparar reexecução a flakiness. Durações em minutos de criação até updated_at, aproximação que inclui espera, aprovação e reexecução. P95 por posto superior. Frequência é contagem na janela.

| Fluxo | Total | Sucesso | Falha | Cancelado | Média todos | Média verde | P95 verde | Mais recente |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| release.yml | 8 | 5 | 3 | 0 | 44.3 | 46.8 | 63.0 | [48934116142](https://github.com/propagno/oxespace/actions/runs/48934116142) |
| ci.yml | 52 | 23 | 17 | 12 | 22.3 | 21.3 | 41.9 | [48931449166](https://github.com/propagno/oxespace/actions/runs/48931449166) |
| visual.yml | 20 | 13 | 0 | 7 | 12.5 | 14.7 | 17.3 | [48929732920](https://github.com/propagno/oxespace/actions/runs/48929732920) |
| manual-ops.yml | 9 | 9 | 0 | 0 | 7.2 | 7.2 | 8.3 | [48929726643](https://github.com/propagno/oxespace/actions/runs/48929726643) |
| android.yml | 6 | 4 | 2 | 0 | 4.2 | 4.1 | 6.7 | [48900625963](https://github.com/propagno/oxespace/actions/runs/48900625963) |
| nightly.yml | 3 | 0 | 2 | 1 | 35.0 | — | — | [48882035584](https://github.com/propagno/oxespace/actions/runs/48882035584) |
| dependabot | 2 | 2 | 0 | 0 | 4.7 | 4.7 | 4.8 | [48572575378](https://github.com/propagno/oxespace/actions/runs/48572575378) |
| jira-sync.yml | 0 | 0 | 0 | 0 | — | — | — | — |
| merge-train.yml | 0 | 0 | 0 | 0 | — | — | — | — |
| CI PR | 32 | 18 | 5 | 9 | 14.2 | 16.8 | 34.5 | [48929732974](https://github.com/propagno/oxespace/actions/runs/48929732974) |
| CI push | 20 | 5 | 12 | 3 | 35.1 | 37.6 | 50.3 | [48931449166](https://github.com/propagno/oxespace/actions/runs/48931449166) |

As duas últimas linhas detalham CI. Sem amostra para os dois workflows desativados sem execuções recentes. Nightly foi executado na janela, embora esteja desativado na consulta. Para aprofundar, consultamos /actions/runs/{id}/jobs?per_page=100 nos 24 runs com falha e nos quatro primeiros da janela em ordem decrescente (1.086 registros, incluindo skipped, visão latest). Falhas agrupadas pelo step inicial observado, omitindo agregadores de shards e CI result. Pode haver causas comuns em vários jobs.

## Incidentes observados

- [Check commit origin](https://github.com/propagno/oxespace/actions/runs/48573534792/job/149247891581) anotou ausência de OXE-Task ou OXE-Quick no bump fbc5da83d10a. Aceitar evidência equivalente de contribuição externa e automatizar o caso de atualizações.
- [Release](https://github.com/propagno/oxespace/actions/runs/48604571073/job/149392634673) bloqueada por crescimento do heap ao abrir Thread longa. [Outra](https://github.com/propagno/oxespace/actions/runs/48411191453/job/148691570187) registrou Settings Appearance cold em 55 e 56 ms ante baseline de 37 ms, e Agents warm em 51 e 51 ms ante 28 ms. Investigar alocações e comparar controle e candidato em máquinas equivalentes antes de alterar limites.
- [Carga Linux](https://github.com/propagno/oxespace/actions/runs/48641770826/job/149493810245) esgotou 30 s em locator.click. Separar tempo para preparar o cenário da medição de carga. Os [dois](https://github.com/propagno/oxespace/actions/runs/48670281830/job/149594194982) [últimos](https://github.com/propagno/oxespace/actions/runs/48900625963/job/150390429540) agendamentos Android falharam em connectedDebugAndroidTest, além da sincronização das issues. Houve erros adb, sem demonstração de causalidade. Guardar XML, estado do emulador e logcat saneado.
- A frequência de falhas por shard pode refletir agrupamento fixo de testes. Para confirmar intermitência, comparar primeira tentativa e reexecução no mesmo SHA, SO, teste e dependências, registrando o primeiro erro. Não atribuir todos os incidentes ao runner.

| Run | Arquivo | Tentativa | Steps falhos (distintos) |
|---|---|---:|---|
| [48900625963](https://github.com/propagno/oxespace/actions/runs/48900625963) | android.yml | 1 | Run instrumented tests, Sync the nightly instrumented issue |
| [48890712624](https://github.com/propagno/oxespace/actions/runs/48890712624) | ci.yml | 1 | Unit and integration tests (shard 1/4), Unit and integration tests (shard 2/8), Unit and integration tests (shard 8/8), Unit and integration tests (shard 4/4) |
| [48670281830](https://github.com/propagno/oxespace/actions/runs/48670281830) | android.yml | 1 | Run instrumented tests, Sync the nightly instrumented issue |
| [48641770826](https://github.com/propagno/oxespace/actions/runs/48641770826) | nightly.yml | 1 | Load test |
| [48604571073](https://github.com/propagno/oxespace/actions/runs/48604571073) | release.yml | 3 | E2E performance gate (Windows) |
| [48585382641](https://github.com/propagno/oxespace/actions/runs/48585382641) | ci.yml | 2 | Unit and integration tests (shard 8/8) |
| [48573534792](https://github.com/propagno/oxespace/actions/runs/48573534792) | ci.yml | 1 | Check commit origin trailers |
| [48572305382](https://github.com/propagno/oxespace/actions/runs/48572305382) | ci.yml | 2 | E2E smoke (Linux), E2E smoke (Windows) |
| [48453457923](https://github.com/propagno/oxespace/actions/runs/48453457923) | ci.yml | 1 | Unit and integration tests (shard 8/8), E2E smoke (Linux) |
| [48450242842](https://github.com/propagno/oxespace/actions/runs/48450242842) | ci.yml | 1 | E2E smoke (Windows) |
| [48420221127](https://github.com/propagno/oxespace/actions/runs/48420221127) | ci.yml | 1 | Performance gate, second run (fresh runner) |
| [48416061393](https://github.com/propagno/oxespace/actions/runs/48416061393) | ci.yml | 1 | E2E smoke (Windows), E2E smoke (Linux) |
| [48411191453](https://github.com/propagno/oxespace/actions/runs/48411191453) | release.yml | 1 | E2E smoke (Linux), E2E performance gate (Windows), E2E smoke (Windows) |
| [48411175867](https://github.com/propagno/oxespace/actions/runs/48411175867) | ci.yml | 1 | E2E smoke (Windows) |
| [48403093229](https://github.com/propagno/oxespace/actions/runs/48403093229) | release.yml | 1 | Build the unsigned release APK, E2E smoke (Windows), E2E smoke (Linux) |
| [48403074936](https://github.com/propagno/oxespace/actions/runs/48403074936) | ci.yml | 1 | E2E smoke (Windows), E2E smoke (Linux) |
| [48398138689](https://github.com/propagno/oxespace/actions/runs/48398138689) | ci.yml | 1 | Unit and integration tests (shard 4/8), E2E smoke (Linux), E2E smoke (Windows) |
| [48396382511](https://github.com/propagno/oxespace/actions/runs/48396382511) | ci.yml | 1 | Unit and integration tests (shard 8/8), E2E smoke (Windows), E2E smoke (Linux) |
| [48389407663](https://github.com/propagno/oxespace/actions/runs/48389407663) | ci.yml | 1 | Unit and integration tests (shard 3/4), Unit and integration tests (shard 5/8), Brand conformance (OXE-149) |
| [48389069872](https://github.com/propagno/oxespace/actions/runs/48389069872) | ci.yml | 1 | Check commit origin trailers |
| [48387829538](https://github.com/propagno/oxespace/actions/runs/48387829538) | ci.yml | 1 | Unit and integration tests (shard 8/8), E2E smoke (Windows), E2E smoke (Linux) |
| [48376954881](https://github.com/propagno/oxespace/actions/runs/48376954881) | nightly.yml | 1 | Load test, E2E smoke (Linux), Sync packaged-smoke issue |
| [48375319743](https://github.com/propagno/oxespace/actions/runs/48375319743) | ci.yml | 1 | E2E smoke (Windows) |
| [48374794488](https://github.com/propagno/oxespace/actions/runs/48374794488) | ci.yml | 1 | Unit and integration tests (shard 4/8), Unit and integration tests (shard 1/4), Unit and integration tests (shard 2/8), Unit and integration tests (shard 8/8), Unit and integration tests (shard 2/4) |

## Consumo observado

Cada linha soma intervalos started_at → completed_at dos jobs executados, sem arredondamento de cobrança, e mostra a espera entre criação do run e início do primeiro job. Não há separação confiável de fila por job, tempo de dependência ou aprovação. Para cada job, o anexo registra o step mais longo. Os quatro runs são exemplos verdes, sem tentativas extras.

| Run | Jobs executados | Até primeiro job (s) | Minutos de runner | Artefatos na amostra (MiB) |
|---|---:|---:|---:|---:|
| [48934116142](https://github.com/propagno/oxespace/actions/runs/48934116142) | 46 | 3 | 302.5 | 492.7 |
| [48931449166](https://github.com/propagno/oxespace/actions/runs/48931449166) | 37 | 4 | 219.2 | 139.0 |
| [48929732974](https://github.com/propagno/oxespace/actions/runs/48929732974) | 28 | 16 | 136.1 | 106.9 |
| [48929732920](https://github.com/propagno/oxespace/actions/runs/48929732920) | 2 | 15 | 24.1 | 8.2 |

A [página de 100 artefatos](https://api.github.com/repos/propagno/oxespace/actions/artifacts?per_page=100) fornece limite inferior por run. [Cache ativo](https://api.github.com/repos/propagno/oxespace/actions/cache/usage) de 54 entradas, 11.044.650.771 bytes. Taxa de acerto, armazenamento acumulado, franquia e fatura não avaliados. Exemplo de capacidade, 20 PRs semelhantes ao #1413 com Visual, cinco integrações e uma release consomem cerca de 4.603 minutos de runner. Calcular custo aplicando a tarifa efetiva por SO aos minutos faturáveis e somando armazenamento após franquia. Não extrapolar a partir de um único PR para aprovar gastos.

## Prioridades operacionais

1. CI push e Release do mesmo SHA 9f48321 consumiram juntas 521,7 minutos. A CI de release aplica performance estrita, portanto reaproveitar somente resultados com política, SHA, árvore, plataforma e toolchain idênticos. Não importar caches executáveis de PR para publicação. Comparar tempo de transferência a rebuild local antes de mover outputs entre jobs.
2. Acompanhar por quatro semanas P95 até quick ≤ 4 min, PR de código ≤ 25 min, docs ≤ 5 min, main ≤ 40 min, release ≤ 60 min separando aprovação humana, espera inicial ≤ 2 min. Medir também cancelamentos e minutos desperdiçados. Emitir warning ao exceder orçamento por duas semanas, preservar bloqueios de segurança.
3. Balancear shards por duração móvel, preservar seleção de E2E em PR com fallback completo para mudanças transversais. A CI já cancela PRs obsoletos e separa 8 shards Windows e 4 Linux de unitários. Conferir falsos negativos comparando suites completas após integração com seleção de PR. Reavaliar mensalmente cache-hit de npm, Electron, node-pty, Gradle e Rust. Guardar relatórios de falha saneados por 14 dias, sucessos por sete, checksums e proveniência junto da release.
4. Antes de reativar Merge train e Jira, simular o custo das agendas nominais de 144 e 96 disparos/dia, respectivamente, além de workflow_run. Monitorar fila, latência PR→merge, falhas pós-release por versão, tempo até contenção e restauração, backlog de vulnerabilidades e tamanho por formato. Calcular falha de mudança via incidentes atribuíveis a versões publicadas, separada de falha de pipeline.

## Anexo de tempos por job

Ordem dos quatro runs da tabela de consumo. Links abrem a sequência de steps. Durações em segundos.

| Job | s | Step mais longo | s |
|---|---:|---|---:|
| [Plan release](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503182861) | 13 | Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 | 8 |
| [Android build and minified smoke test](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503264495) | 895 | Smoke test the minified build | 336 |
| [Acceptance e2e (release gate, 4/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503264567) | 1139 | Run acceptance suite (Linux, shard 4/4) | 841 |
| [Acceptance e2e (release gate, 3/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503264568) | 628 | Run acceptance suite (Linux, shard 3/4) | 344 |
| [Acceptance e2e (release gate, 2/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503264573) | 723 | Run acceptance suite (Linux, shard 2/4) | 410 |
| [Acceptance e2e (release gate, 1/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503264630) | 753 | Run acceptance suite (Linux, shard 1/4) | 448 |
| [Verify Desktop (CI) / Changed paths](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503264955) | 7 | Resolve the commit every job checks out | 6 |
| [Verify Desktop (CI) / Quick checks (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321371) | 137 | Parallel quick checks (typecheck, lint, guardrails, notices & audits) | 114 |
| [Verify Desktop (CI) / Build (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321375) | 367 | Build and upload same-OS bundle | 316 |
| [Verify Desktop (CI) / Build (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321378) | 223 | Build and upload same-OS bundle | 203 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 2/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321553) | 531 | Unit and integration tests (shard 2/8) | 429 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 3/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321568) | 587 | Unit and integration tests (shard 3/8) | 426 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 5/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321570) | 459 | Unit and integration tests (shard 5/8) | 325 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 6/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321572) | 571 | Unit and integration tests (shard 6/8) | 422 |
| [Verify Desktop (CI) / Unit and integration tests (linux-x64, 1/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321576) | 565 | Unit and integration tests (shard 1/4) | 537 |
| [Verify Desktop (CI) / Unit and integration tests (linux-x64, 2/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321595) | 392 | Unit and integration tests (shard 2/4) | 371 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 8/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321597) | 540 | Unit and integration tests (shard 8/8) | 423 |
| [Verify Desktop (CI) / Unit and integration tests (linux-x64, 4/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321608) | 328 | Unit and integration tests (shard 4/4) | 307 |
| [Verify Desktop (CI) / Unit and integration tests (linux-x64, 3/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321611) | 436 | Unit and integration tests (shard 3/4) | 402 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 4/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321641) | 436 | Unit and integration tests (shard 4/8) | 328 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 7/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321645) | 401 | Unit and integration tests (shard 7/8) | 298 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64, 1/8)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150503321650) | 759 | Unit and integration tests (shard 1/8) | 629 |
| [Verify Desktop (CI) / Brand conformance (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167559) | 143 | Brand conformance (OXE-149) | 75 |
| [Verify Desktop (CI) / OxeQuery live tests (docker; PostgreSQL, MongoDB, SSH, TLS)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167587) | 90 | Live tests | 41 |
| [Verify Desktop (CI) / OxeQuery live tests (PostgreSQL 14-alpine, MongoDB 6.0)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167591) | 96 | Live tests | 38 |
| [Verify Desktop (CI) / OxeQuery live tests (podman; PostgreSQL, MongoDB, SSH, TLS)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167608) | 346 | Live tests | 169 |
| [Verify Desktop (CI) / axe scan (windows)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167613) | 268 | Scan | 200 |
| [Verify Desktop (CI) / Brand conformance (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167615) | 129 | Brand conformance (OXE-149) | 73 |
| [Verify Desktop (CI) / OxeQuery live tests (PostgreSQL 12-alpine, MongoDB 5.0)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167625) | 96 | Live tests | 39 |
| [Verify Desktop (CI) / OxeQuery live tests (PostgreSQL 17-alpine, MongoDB 8.0)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167641) | 85 | Live tests | 40 |
| [Verify Desktop (CI) / E2E and native tests (windows-x64, 1/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167695) | 495 | E2E smoke (Windows) | 357 |
| [Verify Desktop (CI) / axe scan (ubuntu)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167708) | 264 | Scan | 203 |
| [Verify Desktop (CI) / E2E and native tests (windows-x64, 3/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167715) | 560 | E2E smoke (Windows) | 499 |
| [Verify Desktop (CI) / E2E and native tests (linux-x64, 2/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167742) | 361 | E2E smoke (Linux) | 325 |
| [Verify Desktop (CI) / E2E and native tests (windows-x64, 2/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167791) | 466 | E2E smoke (Windows) | 397 |
| [Verify Desktop (CI) / E2E and native tests (linux-x64, 3/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167796) | 1215 | E2E smoke (Linux) | 1171 |
| [Verify Desktop (CI) / E2E and native tests (linux-x64, 4/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167816) | 675 | E2E smoke (Linux) | 366 |
| [Verify Desktop (CI) / E2E and native tests (linux-x64, 1/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167875) | 511 | E2E smoke (Linux) | 381 |
| [Verify Desktop (CI) / E2E and native tests (windows-x64, 4/4)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150505167888) | 698 | E2E smoke (Windows) | 365 |
| [Verify Desktop (CI) / Unit and integration tests (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150507142893) | 108 | Merge the shards and apply the coverage floor | 52 |
| [Verify Desktop (CI) / Unit and integration tests (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150507142895) | 70 | Merge the shards and apply the coverage floor | 37 |
| [Verify Desktop (CI) / CI result](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150511174809) | 27 | Merge the E2E reports per platform | 12 |
| [Package (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150511330440) | 218 | Package installer and verify fuses (windows-x64) | 80 |
| [Package (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150511330556) | 273 | Package installer and verify fuses (linux-x64) | 144 |
| [Sign, attest and attach Android APK](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150512706180) | 33 | Wait for live release and attach APK | 18 |
| [Publish Desktop Release](https://github.com/propagno/oxespace/actions/runs/48934116142/job/150512706218) | 31 | Create or refresh draft GitHub release | 7 |
| [Changed paths](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494456636) | 4 | Classify the changed files | 1 |
| [Build (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494526) | 356 | Build and upload same-OS bundle | 304 |
| [Build (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494527) | 202 | Build and upload same-OS bundle | 179 |
| [Quick checks (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494537) | 129 | Parallel quick checks (typecheck, lint, guardrails, notices & audits) | 102 |
| [Unit and integration tests (windows-x64, 1/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494635) | 700 | Unit and integration tests (shard 1/8) | 587 |
| [Unit and integration tests (windows-x64, 7/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494670) | 491 | Unit and integration tests (shard 7/8) | 380 |
| [Unit and integration tests (windows-x64, 3/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494714) | 602 | Unit and integration tests (shard 3/8) | 462 |
| [Unit and integration tests (windows-x64, 4/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494727) | 466 | Unit and integration tests (shard 4/8) | 326 |
| [Unit and integration tests (linux-x64, 4/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494733) | 527 | Unit and integration tests (shard 4/4) | 485 |
| [Unit and integration tests (windows-x64, 2/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494734) | 548 | Unit and integration tests (shard 2/8) | 431 |
| [Unit and integration tests (windows-x64, 6/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494735) | 439 | Unit and integration tests (shard 6/8) | 327 |
| [Unit and integration tests (linux-x64, 1/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494737) | 501 | Unit and integration tests (shard 1/4) | 471 |
| [Unit and integration tests (windows-x64, 8/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494776) | 383 | Unit and integration tests (shard 8/8) | 287 |
| [Unit and integration tests (windows-x64, 5/8)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494786) | 435 | Unit and integration tests (shard 5/8) | 321 |
| [Unit and integration tests (linux-x64, 2/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494787) | 532 | Unit and integration tests (shard 2/4) | 494 |
| [Unit and integration tests (linux-x64, 3/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150494494826) | 430 | Unit and integration tests (shard 3/4) | 394 |
| [axe scan (windows)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292255) | 228 | Scan | 180 |
| [OxeQuery live tests (PostgreSQL 12-alpine, MongoDB 5.0)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292297) | 96 | Live tests | 36 |
| [axe scan (ubuntu)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292302) | 241 | Scan | 192 |
| [OxeQuery live tests (docker; PostgreSQL, MongoDB, SSH, TLS)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292308) | 94 | Live tests | 39 |
| [OxeQuery live tests (PostgreSQL 14-alpine, MongoDB 6.0)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292325) | 100 | Live tests | 38 |
| [OxeQuery live tests (podman; PostgreSQL, MongoDB, SSH, TLS)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292326) | 92 | Live tests | 38 |
| [Brand conformance (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292347) | 126 | Brand conformance (OXE-149) | 73 |
| [Brand conformance (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292350) | 147 | Brand conformance (OXE-149) | 75 |
| [E2E and native tests (windows-x64, 3/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292400) | 506 | E2E smoke (Windows) | 458 |
| [E2E and native tests (linux-x64, 2/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292404) | 373 | E2E smoke (Linux) | 332 |
| [OxeQuery live tests (PostgreSQL 17-alpine, MongoDB 8.0)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292405) | 99 | Live tests | 45 |
| [E2E and native tests (linux-x64, 4/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292428) | 619 | E2E smoke (Linux) | 324 |
| [E2E and native tests (windows-x64, 2/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292432) | 427 | E2E smoke (Windows) | 363 |
| [E2E and native tests (linux-x64, 1/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292447) | 541 | E2E smoke (Linux) | 388 |
| [E2E and native tests (windows-x64, 4/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292457) | 720 | E2E smoke (Windows) | 378 |
| [E2E and native tests (windows-x64, 1/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292481) | 542 | E2E smoke (Windows) | 396 |
| [E2E and native tests (linux-x64, 3/4)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150496292526) | 1276 | E2E smoke (Linux) | 1211 |
| [Unit and integration tests (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150498042381) | 41 | Merge the shards and apply the coverage floor | 20 |
| [Unit and integration tests (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150498042394) | 112 | Merge the shards and apply the coverage floor | 61 |
| [Performance gate recheck plan](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150502622654) | 11 | Plan | 4 |
| [CI result](https://github.com/propagno/oxespace/actions/runs/48931449166/job/150502694607) | 15 | Merge the E2E reports per platform | 7 |
| [Changed paths](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488842723) | 7 | Classify the changed files | 3 |
| [Dependency review](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891720) | 7 | Run actions/dependency-review-action@a1d282b36b6f3519aa1f3fc636f609c47dddb294 | 4 |
| [Build (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891721) | 210 | Build and upload same-OS bundle | 192 |
| [Quick checks (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891729) | 121 | Parallel quick checks (typecheck, lint, guardrails, notices & audits) | 97 |
| [Build (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891762) | 363 | Build and upload same-OS bundle | 308 |
| [Check commit origin](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891781) | 20 | Check commit origin trailers | 7 |
| [Unit and integration tests (windows-x64, 6/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891832) | 349 | Unit and integration tests (shard 6/8) | 264 |
| [Unit and integration tests (windows-x64, 4/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891837) | 343 | Unit and integration tests (shard 4/8) | 253 |
| [Unit and integration tests (windows-x64, 3/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891842) | 513 | Unit and integration tests (shard 3/8) | 407 |
| [Unit and integration tests (windows-x64, 7/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891843) | 455 | Unit and integration tests (shard 7/8) | 331 |
| [Unit and integration tests (windows-x64, 2/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891846) | 429 | Unit and integration tests (shard 2/8) | 340 |
| [Unit and integration tests (windows-x64, 5/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891863) | 491 | Unit and integration tests (shard 5/8) | 369 |
| [Unit and integration tests (linux-x64, 4/4)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891865) | 440 | Unit and integration tests (shard 4/4) | 409 |
| [Unit and integration tests (linux-x64, 2/4)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891868) | 613 | Unit and integration tests (shard 2/4) | 574 |
| [Unit and integration tests (linux-x64, 1/4)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891871) | 691 | Unit and integration tests (shard 1/4) | 664 |
| [Unit and integration tests (windows-x64, 1/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891888) | 663 | Unit and integration tests (shard 1/8) | 558 |
| [Unit and integration tests (linux-x64, 3/4)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891907) | 328 | Unit and integration tests (shard 3/4) | 306 |
| [Unit and integration tests (windows-x64, 8/8)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150488891930) | 507 | Unit and integration tests (shard 8/8) | 340 |
| [axe scan (ubuntu)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150490811540) | 266 | Scan | 196 |
| [E2E impacted (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150490811577) | 237 | Run impacted smoke specs (Linux) | 133 |
| [axe scan (windows)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150490811600) | 259 | Scan | 201 |
| [Brand conformance (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150490811630) | 121 | Brand conformance (OXE-149) | 74 |
| [Brand conformance (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150490811660) | 145 | Brand conformance (OXE-149) | 81 |
| [Unit and integration tests (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150492449837) | 55 | Merge the shards and apply the coverage floor | 24 |
| [Unit and integration tests (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150492449910) | 119 | Setup OXESpace | 59 |
| [Package smoke (windows-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150493067996) | 209 | Package installer and verify fuses (windows-x64) | 75 |
| [Package smoke (linux-x64)](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150493068000) | 200 | Package installer and verify fuses (linux-x64) | 92 |
| [CI result](https://github.com/propagno/oxespace/actions/runs/48929732974/job/150494161057) | 7 | Set up job | 1 |
| [Compare windows surfaces](https://github.com/propagno/oxespace/actions/runs/48929732920/job/150488837172) | 814 | Build app | 393 |
| [Compare linux surfaces](https://github.com/propagno/oxespace/actions/runs/48929732920/job/150488837561) | 630 | Compare with the baselines | 349 |
