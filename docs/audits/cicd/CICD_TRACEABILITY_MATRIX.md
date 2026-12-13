# Matriz de rastreabilidade

IDs estáveis do [registro](CICD_GAP_ANALYSIS.md). A coluna de requisito resume o resultado pretendido. R remete à [especificação de release](RELEASE_ENGINEERING_SPECIFICATION.md), C à [contribuição](CONTRIBUTION_SPECIFICATION.md), Q aos [gates](CI_QUALITY_GATE_MATRIX.md), W ao [roadmap](CICD_IMPLEMENTATION_ROADMAP.md) e T aos [ensaios](CICD_TEST_STRATEGY.md). Regras transversais C03 e C11 valem para todos os PRs. VER-01 a VER-05 detalham R03, R04, R12 e R16. A matriz define o gate principal, cumulativo com os demais aplicáveis. Para T44 incluir tentativa de reassociação recusada em registro local. Em T29 e T36 anexar conferência de notices e cobertura do inventário.

| Gap | Evidência | Requisito | Norma | Fluxo | Gate | Wave | Aceite | Teste |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GAP-CICD-001 | release.yml:77–103, runs 48403093229, 48411191453, 48419774445 | bloquear movimento e separar candidato | R04 | release.yml | Q01 | W0 | segunda associação recusada | T44 |
| GAP-CICD-002 | release.yml:94–104,212 | validar origem de todos e usar SHA | R04 | release.yml | Q07 | W0 | ref fora da base falha antes de obter credenciais | T22, T37 |
| GAP-CICD-003 | ci.yml:1101–1149,1193–1209 e nightly.yml:101–146 | separar emissão e usar ferramentas da base | R02 | release.yml | Q07 | W0 | nenhum job que processa código candidato pode escrever status privilegiado | T17, T37 |
| GAP-CICD-004 | GET branches/main/protection e PR 1413 | validar resultado atualizado e revisão sensível | R01 | release.yml | Q01 | W0 | B após merge de A exige revalidação | T18, T19 |
| GAP-CICD-005 | release.yml:443–500,597–616 e assets v1.6.18 | consolidar em draft imutável | R09 | release.yml | Q08 | W4 | falha em qualquer alvo mantém tudo privado | T24, T26, T28 |
| GAP-CICD-006 | README:104, electron/main/updater.ts:112–175 | autenticar índice e verificar identidade, suspender autoaplicação sem prova | R10 | release e updater | Q11 | W6 | cliente rejeita replay e byte divergente | T29, T31 |
| GAP-CICD-007 | README:104 e release.yml:405–412 | avaliar certificado, timestamp e rotação ou limitar a instalação verificada manual | R07 | CI e release | Q07 | W5 | assinatura válida ou canal automático suspenso | T25, T43 |
| GAP-CICD-008 | GET environments, .github/CODEOWNERS:3–11 | registrar suplência e ensaio isolado | R14 | release.yml | Q07 | W0 | segundo operador conclui sem conta compartilhada | T43, T45 |
| GAP-CICD-009 | ci.yml:172–235,1173, oxe.config.json:2–20, run 48573534792 | ler política da base e aceitar evidência Git | C01 | ci.yml e templates | Q01 | W1 | fork e bot sem OXE passam política sem privilégio | T05, T36 |
| GAP-CICD-010 | scripts/related-e2e.mjs:17–24,169,216–221 | mapear bridge, fallback seguro e teste do seletor | C04 | ci.yml e android.yml | Q04 | W2 | mudança isolada agenda handshake e autorização | T08, T11 |
| GAP-CICD-011 | tests/thread-adapter-conformance.test.ts:10–12, tests/mcp-tools-contract.test.ts:14–46 | versionar fixtures e diff bloqueante | R12 | CI e visual | Q06 | W7 | mutação incompatível de tool e evento falha | T09, T10, T16, T39, T40 |
| GAP-CICD-012 | upgrade-rehearsal.native.test.ts:34,149–263, manual-ops.yml:351–595 | exigir stable atual, backup e restauração | R11 | CI, manual-ops e release | Q11 | W3 | sentinelas intactas após interrupção | T32, T33 |
| GAP-CICD-013 | android.yml:8–32,149 e issue 1408, ci.yml:1173–78 | chamar job reutilizável e validar contagem | R06 | ci.yml e android.yml | Q09 | W2 | APK crítico sem teste real bloqueia | T42 |
| GAP-CICD-014 | build.gradle.kts:17–19,121–125, release.yml:94, docs/ci-cd.md:128 | centralizar SemVer, notas e código monotônico | R03 | release.yml | Q08 | W4 | 1.6.100 e sufixo estranho rejeitados pela política inicial | T21, T22 |
| GAP-CICD-015 | setup-oxespace/action.yml:58–70,106–163, package.json:42 | registrar toolchain e reconstruir frio | R05 | CI, manual-ops e release | Q08 | W3 | duas árvores explicam diferenças normalizadas | T01, T03, T44 |
| GAP-CICD-016 | manual-ops.yml:5–13, run 48929726643 | VM por formato e smoke funcional | R06 | CI, manual-ops e release | Q08 | W3 | cada formato abre e remove em perfil novo | T20, T30 |
| GAP-CICD-017 | release.yml:322–353, package.json:oxeBundledDependencies | reconciliar arquivos e gerar índice assinado | R08 | CI e release | Q07 | W5 | inventário inclui todos os componentes distribuídos | T21, T29 |
| GAP-CICD-018 | GET dependabot/alerts, dependabot.yml:1–30, security-audit-tools.mjs:58–68 | classificar alcance e datar exceções, incluir Gradle e Cargo | R13 | release.yml | Q07 | W0 | todos altos com decisão e exceção vencida falha | T12, T14, T36 |
| GAP-CICD-019 | GET actions/permissions e code-scanning/alerts | validar SHA, scanner e diffs privilegiados | R13 | CI e release | Q07 | W5 | referência mutável e sentinela recusadas | T13, T37 |
| GAP-CICD-020 | THIRD_PARTY_NOTICES.md:1–6, src/design/tokens/schemes.ts:2,218 | conferir paletas, fontes, ícones e licenças por arquivo | R13 | CI e release | Q07 | W5 | sem recurso de origem indefinida no manifesto final | T29, T36 |
| GAP-CICD-021 | docs/DEVELOPMENT_GUIDE.md:16, CONTRIBUTING:43–57 | derivar ABI e apontar guia único | C02 | ci.yml e templates | Q03 | W1 | perfil novo reproduz os comandos e ABI | T01, T02, T04 |
| GAP-CICD-022 | docs/COMPATIBILITY.md:7, docs/PLATFORM_SPEC.md:50, README:101 | gerar referências e testar links | C08 | ci.yml e templates | Q02 | W1 | guia reflete 1.x e schema 118 no corte | T06, T39 |
| GAP-CICD-023 | bug_report.yml:17–24, PULL_REQUEST_TEMPLATE.md:5–8, CODEOWNERS:3 | corrigir entrada e publicar autoridade por área | C10 | triagem e revisão | Q01 | W9 | bug mobile classificável e suplente documentado | T05, T45 |
| GAP-CICD-024 | git ls-tree HEAD, CONTRIBUTING:43–51 | publicar contrato comum e apontar gates | C09 | CI e visual | Q03 | W7 | mesma avaliação com e sem assistência | T38 |
| GAP-CICD-025 | visual.yml:7–25 e issues 249,250 | promover casos estáveis, exigir revisão | C06 | CI e visual | Q05 | W7 | mutante de contraste e token recusado | T07, T15, T41 |
| GAP-CICD-026 | GET actions/workflows, runs 48882035584 e 48900625963 | retirar promessa ou reativar com alarme | R17 | CI, nightly e Android | Q10 | W8 | duas janelas perdidas geram aviso único | T23, T42 |
| GAP-CICD-027 | 100 runs e 48604571073, ci.yml:865–869 | medir primeira tentativa e balancear shards | R17 | CI, nightly e Android | Q10 | W8 | p95 até 25 min sem reduzir cenários críticos | T19, T23 |
| GAP-CICD-028 | release.yml:443–445, docs/ci-cd.md:134–150 | journal por digest e mecanismo de suspensão independente | R18 | release.yml | Q08 | W4 | retry idêntico não grava, colisão bloqueia | T26, T27, T28 |
| GAP-CICD-029 | docs/ci-cd.md:134–150, SECURITY.md:3–25 | simular revogação, comunicação e patch sem downgrade | R15 | release e updater | Q11 | W6 | suplente contém incidente e restaura dados em laboratório | T34, T35, T45 |
| GAP-CICD-030 | electron/main/updater.ts:110,172–174, docs/ci-cd.md:128 | limitar formatos e testar isolamento | R16 | release e updater | Q11 | W6 | stable nunca recebe prévia | T22, T31 |

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
