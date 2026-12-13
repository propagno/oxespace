# Registro de lacunas

30 lacunas consolidadas. P0 significa comprometimento crítico demonstrado ou caminho crítico direto estabelecido, nenhum confirmado. P1 alto prejudica confiança, distribuição ou colaboração. P2 médio requer controle adicional. P3 fica para refinamentos sem impacto demonstrável, incorporados como melhorias nas respectivas áreas. Severidade considera controles existentes. Confiança alta indica configuração, execução ou ausência delimitada diretamente verificável. Média indica inferência de cobertura ou alcance parcial. Causas são explicações de engenharia, impactos são riscos salvo incidente específico. Não se infere incidente de uma configuração.

Estimativa em dias-pessoa (d/p) de implementação inicial, sem aquisição, fila ou parecer externo. Não somar mecanicamente, há controles compartilhados. Escopo indica família afetada e é limitado pelo título e evidência. Dependências por wave, W0 começa com o levantamento desta auditoria. IDs de ensaio no [plano de validação](CICD_TEST_STRATEGY.md). YAML em .github/workflows, composites em .github/actions, consultas e runs detalhados no [índice](CICD_EXECUTIVE_SUMMARY.md). Decisões de contenção anteriores à correção estrutural no [roadmap](CICD_IMPLEMENTATION_ROADMAP.md).

### GAP-CICD-001 · Tag reutilizada

**P1 · Entrega · confiança alta**. V1.6.14 associada a três SHAs. Evidência em release.yml:77–103, runs 48403093229, 48411191453, 48419774445.\
Causa provável — identidade da tentativa confundida com a versão. Impacto potencial — origem ambígua.\
Escopo — release.yml, desktop e Android, operadores e usuários. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — bloquear movimento e separar candidato. Aceite — segunda associação recusada.\
Depende de levantamento. W0, 2 d/p, risco da mudança alto. Validar por T44.

### GAP-CICD-002 · Origem de prévias e APK

**P1 · Entrega · confiança alta**. Ancestral apenas stable e Android por tag. Evidência em release.yml:94–104,212.\
Causa provável — plano sem pin uniforme. Impacto potencial — código divergente entre alvos.\
Escopo — release.yml, desktop e Android, operadores e usuários. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — validar origem de todos e usar SHA. Aceite — ref fora da base falha antes de obter credenciais.\
Depende de levantamento. W0, 2 d/p, risco da mudança alto. Validar por T22, T37.

### GAP-CICD-003 · Resultado com escrita

**P1 · Entrega · confiança alta**. Processamento de insumos candidatos em job com escrita condicional. Evidência em ci.yml:1101–1149,1193–1209 e nightly.yml:101–146.\
Causa provável — relatório e autoridade juntos. Impacto potencial — confiança excessiva em dados de execução.\
Escopo — release.yml, desktop e Android, operadores e usuários. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — separar emissão e usar ferramentas da base. Aceite — nenhum job que processa código candidato pode escrever status privilegiado.\
Depende de levantamento. W0, 3 d/p, risco da mudança alto. Validar por T17, T37.

### GAP-CICD-004 · Revisão e integração

**P1 · Entrega · confiança alta**. Zero aprovações, check não strict. Evidência em GET branches/main/protection e PR 1413.\
Causa provável — proteção única sem validação de concorrência. Impacto potencial — integração obsoleta ou sem revisão.\
Escopo — release.yml, desktop e Android, operadores e usuários. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — validar resultado atualizado e revisão sensível. Aceite — B após merge de A exige revalidação.\
Depende de levantamento. W0, 2 d/p, risco da mudança alto. Validar por T18, T19.

### GAP-CICD-005 · Promoção parcial

**P1 · Promoção · confiança alta**. Desktop público antes do APK e caminho com clobber. Evidência em release.yml:443–500,597–616 e assets v1.6.18.\
Causa provável — publicadores paralelos. Impacto potencial — janela incompleta e substituição possível.\
Escopo — release.yml, todos os pacotes, operadores. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — consolidar em draft imutável. Aceite — falha em qualquer alvo mantém tudo privado.\
Depende de W0 e W3. W4, 5 d/p, risco da mudança alto. Validar por T24, T26, T28.

### GAP-CICD-006 · Autenticidade da atualização

**P1 · Cliente · confiança alta**. EXE sem assinatura e feed sem verificação independente no cliente. Evidência em README:104, electron/main/updater.ts:112–175.\
Causa provável — confiança comum no publicador. Impacto potencial — atualização indevida se canal comprometido.\
Escopo — release e updater, Windows e Linux, usuários e suporte. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — autenticar índice e verificar identidade, suspender autoaplicação sem prova. Aceite — cliente rejeita replay e byte divergente.\
Depende de W3–5. W6, 9 d/p, risco da mudança alto. Validar por T29, T31.

### GAP-CICD-007 · Assinatura desktop

**P1 · Cadeia · confiança alta**. Atestação disponível mas EXE sem Authenticode. Evidência em README:104 e release.yml:405–412.\
Causa provável — assinatura de plataforma fora do pipeline. Impacto potencial — alerta de instalação e identidade fraca.\
Escopo — CI e release, todos os pacotes, mantenedores. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — avaliar certificado, timestamp e rotação ou limitar a instalação verificada manual. Aceite — assinatura válida ou canal automático suspenso.\
Depende de W0 e W4. W5, 5 d/p, risco da mudança alto. Validar por T25, T43.

### GAP-CICD-008 · Custódia concentrada

**P1 · Entrega · confiança alta**. Um revisor, autoaprovação e bypass permitidos. Evidência em GET environments, .github/CODEOWNERS:3–11.\
Causa provável — mesma pessoa em ambos os ambientes. Impacto potencial — indisponibilidade ou erro de aprovação.\
Escopo — release.yml, desktop e Android, operadores e usuários. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — registrar suplência e ensaio isolado. Aceite — segundo operador conclui sem conta compartilhada.\
Depende de levantamento. W0, 3 d/p, risco da mudança alto. Validar por T43, T45.

### GAP-CICD-009 · Entrada externa

**P1 · Comunidade · confiança alta**. Origem interna exigida sem instrução pública. Evidência em ci.yml:172–235,1173, oxe.config.json:2–20, run 48573534792.\
Causa provável — trailer e política do próprio candidato. Impacto potencial — PR legítimo bloqueado ou regra afrouxada.\
Escopo — ci.yml e templates, todos, externos e bots. Risco de segurança baixo, de distribuição indireto.\
Estado esperado e ação — ler política da base e aceitar evidência Git. Aceite — fork e bot sem OXE passam política sem privilégio.\
Depende de W0. W1, 3 d/p, risco da mudança médio. Validar por T05, T36.

### GAP-CICD-010 · Seleção do bridge

**P1 · CI · confiança alta**. Bridge sozinho gera listas vazias. Evidência em scripts/related-e2e.mjs:17–24,169,216–221.\
Causa provável — mapa de impacto incompleto. Impacto potencial — regressão MCP antes de main.\
Escopo — ci.yml e android.yml, todos, autores e QA. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — mapear bridge, fallback seguro e teste do seletor. Aceite — mudança isolada agenda handshake e autorização.\
Depende de W0–1. W2, 2 d/p, risco da mudança baixo. Validar por T08, T11.

### GAP-CICD-011 · Contratos históricos

**P1 · Contratos · confiança média**. Testes locais sem comparação global N−1. Evidência em tests/thread-adapter-conformance.test.ts:10–12, tests/mcp-tools-contract.test.ts:14–46.\
Causa provável — baseline parcial. Impacto potencial — quebra silenciosa de cliente e replay.\
Escopo — CI e visual, desktop e interfaces compartilhadas, integradores e design. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — versionar fixtures e diff bloqueante. Aceite — mutação incompatível de tool e evento falha.\
Depende de W1–2. W7, 8 d/p, risco da mudança alto. Validar por T09, T10, T16, T39, T40.

### GAP-CICD-012 · Upgrade e dados

**P1 · Build · confiança alta**. V1.3.3 fixa e install-over separado. Evidência em upgrade-rehearsal.native.test.ts:34,149–263, manual-ops.yml:351–595.\
Causa provável — última stable fora do caminho obrigatório. Impacto potencial — perda ou migração não detectada.\
Escopo — CI, manual-ops e release, Windows, Linux e Android conforme alvo, QA e usuários. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — exigir stable atual, backup e restauração. Aceite — sentinelas intactas após interrupção.\
Depende de W2. W3, 5 d/p, risco da mudança alto. Validar por T32, T33.

### GAP-CICD-013 · Validação Android

**P1 · CI · confiança alta**. Gate separado e emulador pode pular. Evidência em android.yml:8–32,149 e issue 1408, ci.yml:1173–78.\
Causa provável — resultado obrigatório não agrega Android. Impacto potencial — regressão móvel integrada.\
Escopo — ci.yml e android.yml, todos, autores e QA. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — chamar job reutilizável e validar contagem. Aceite — APK crítico sem teste real bloqueia.\
Depende de W0–1. W2, 4 d/p, risco da mudança médio. Validar por T42.

### GAP-CICD-014 · Versões e canais

**P2 · Promoção · confiança alta**. Fallback 1.4.0, colisão possível e sufixos inconsistentes. Evidência em build.gradle.kts:17–19,121–125, release.yml:94, docs/ci-cd.md:128.\
Causa provável — vários parsers. Impacto potencial — canal incorreto e código não crescente.\
Escopo — release.yml, todos os pacotes, operadores. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — centralizar SemVer, notas e código monotônico. Aceite — 1.6.100 e sufixo estranho rejeitados pela política inicial.\
Depende de W0 e W3. W4, 3 d/p, risco da mudança médio. Validar por T21, T22.

### GAP-CICD-015 · Rebuild independente

**P2 · Build · confiança média**. Major Node flutuante e downloads nativos. Evidência em setup-oxespace/action.yml:58–70,106–163, package.json:42.\
Causa provável — inventário de inputs incompleto. Impacto potencial — rebuild não comparável.\
Escopo — CI, manual-ops e release, Windows, Linux e Android conforme alvo, QA e usuários. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — registrar toolchain e reconstruir frio. Aceite — duas árvores explicam diferenças normalizadas.\
Depende de W2. W3, 4 d/p, risco da mudança médio. Validar por T01, T03, T44.

### GAP-CICD-016 · Instalação por SO

**P1 · Build · confiança alta**. Install-over sob demanda, smoke empacotado não cobre todo instalador. Evidência em manual-ops.yml:5–13, run 48929726643.\
Causa provável — teste real fora da promoção. Impacto potencial — falha de instalação ou remoção.\
Escopo — CI, manual-ops e release, Windows, Linux e Android conforme alvo, QA e usuários. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — VM por formato e smoke funcional. Aceite — cada formato abre e remove em perfil novo.\
Depende de W2. W3, 6 d/p, risco da mudança alto. Validar por T20, T30.

### GAP-CICD-017 · SBOM parcial

**P2 · Cadeia · confiança média**. Inventário npm omit dev. Evidência em release.yml:322–353, package.json:oxeBundledDependencies.\
Causa provável — escopo npm menor que payload potencial. Impacto potencial — componentes invisíveis.\
Escopo — CI e release, todos os pacotes, mantenedores. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — reconciliar arquivos e gerar índice assinado. Aceite — inventário inclui todos os componentes distribuídos.\
Depende de W0 e W4. W5, 5 d/p, risco da mudança alto. Validar por T21, T29.

### GAP-CICD-018 · Alertas e ecossistemas

**P1 · Entrega · confiança alta**. 22 alertas dev e automação só npm e Actions. Evidência em GET dependabot/alerts, dependabot.yml:1–30, security-audit-tools.mjs:58–68.\
Causa provável — triagem e exceções sem prazo no filtro. Impacto potencial — risco residual na construção.\
Escopo — release.yml, desktop e Android, operadores e usuários. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — classificar alcance e datar exceções, incluir Gradle e Cargo. Aceite — todos altos com decisão e exceção vencida falha.\
Depende de levantamento. W0, 3 d/p, risco da mudança médio. Validar por T12, T14, T36.

### GAP-CICD-019 · Políticas de análise

**P2 · Cadeia · confiança alta**. Pins presentes sem imposição e API sem análise. Evidência em GET actions/permissions e code-scanning/alerts.\
Causa provável — enforcement parcial. Impacto potencial — regressão de política.\
Escopo — CI e release, todos os pacotes, mantenedores. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — validar SHA, scanner e diffs privilegiados. Aceite — referência mutável e sentinela recusadas.\
Depende de W0 e W4. W5, 3 d/p, risco da mudança médio. Validar por T13, T37.

### GAP-CICD-020 · Direitos de distribuição

**P2 · Cadeia · confiança média**. Notices do worker, escopo global não provado. Evidência em THIRD_PARTY_NOTICES.md:1–6, src/design/tokens/schemes.ts:2,218.\
Causa provável — inventário orientado ao worker. Impacto potencial — atribuição incompleta possível.\
Escopo — CI e release, todos os pacotes, mantenedores. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — conferir paletas, fontes, ícones e licenças por arquivo. Aceite — sem recurso de origem indefinida no manifesto final.\
Depende de W0 e W4. W5, 4 d/p, risco da mudança médio. Validar por T29, T36.

### GAP-CICD-021 · Guia e ABI

**P2 · Comunidade · confiança alta**. ABI 125 declarada contra 149 medida, fluxo único anunciado. Evidência em docs/DEVELOPMENT_GUIDE.md:16, CONTRIBUTING:43–57.\
Causa provável — instruções duplicadas. Impacto potencial — diagnóstico errado.\
Escopo — ci.yml e templates, todos, externos e bots. Risco de segurança baixo, de distribuição indireto.\
Estado esperado e ação — derivar ABI e apontar guia único. Aceite — perfil novo reproduz os comandos e ABI.\
Depende de W0. W1, 1 d/p, risco da mudança baixo. Validar por T01, T02, T04.

### GAP-CICD-022 · Documentação e compatibilidade

**P2 · Comunidade · confiança alta**. 0.x e migração 073 desatualizadas, promessa Linux ampla. Evidência em docs/COMPATIBILITY.md:7, docs/PLATFORM_SPEC.md:50, README:101.\
Causa provável — constantes mantidas à mão. Impacto potencial — expectativa incorreta.\
Escopo — ci.yml e templates, todos, externos e bots. Risco de segurança baixo, de distribuição indireto.\
Estado esperado e ação — gerar referências e testar links. Aceite — guia reflete 1.x e schema 118 no corte.\
Depende de W0. W1, 2 d/p, risco da mudança baixo. Validar por T06, T39.

### GAP-CICD-023 · Triagem e sucessão

**P2 · Governança · confiança alta**. Sem opção Android, Jira visível e owner único. Evidência em bug_report.yml:17–24, PULL_REQUEST_TEMPLATE.md:5–8, CODEOWNERS:3.\
Causa provável — processo voltado à equipe interna. Impacto potencial — dependência do fundador.\
Escopo — triagem e revisão, todos, comunidade. Risco de segurança médio, de distribuição indireto.\
Estado esperado e ação — corrigir entrada e publicar autoridade por área. Aceite — bug mobile classificável e suplente documentado.\
Depende de W1 e W8. W9, 2 d/p, risco da mudança baixo. Validar por T05, T45.

### GAP-CICD-024 · IA sem contrato público

**P2 · Contratos · confiança alta**. Sem entrada AGENTS na raiz. Evidência em git ls-tree HEAD, CONTRIBUTING:43–51.\
Causa provável — instrução local não portável. Impacto potencial — escopo e evidência variáveis.\
Escopo — CI e visual, desktop e interfaces compartilhadas, integradores e design. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — publicar contrato comum e apontar gates. Aceite — mesma avaliação com e sem assistência.\
Depende de W1–2. W7, 2 d/p, risco da mudança baixo. Validar por T38.

### GAP-CICD-025 · Visual e acessibilidade

**P2 · Contratos · confiança alta**. Diferenças informativas fora do agregado. Evidência em visual.yml:7–25 e issues 249,250.\
Causa provável — baseline não estabilizada. Impacto potencial — regressão perceptível.\
Escopo — CI e visual, desktop e interfaces compartilhadas, integradores e design. Risco de segurança médio, de distribuição alto.\
Estado esperado e ação — promover casos estáveis, exigir revisão. Aceite — mutante de contraste e token recusado.\
Depende de W1–2. W7, 4 d/p, risco da mudança médio. Validar por T07, T15, T41.

### GAP-CICD-026 · Saúde dos schedules

**P2 · Operação · confiança alta**. Nightly desligado e falhas instrumentadas. Evidência em GET actions/workflows, runs 48882035584 e 48900625963.\
Causa provável — status remoto separado do YAML. Impacto potencial — cobertura silenciosa.\
Escopo — CI, nightly e Android, runners Windows e Linux, QA e mantenedores. Risco de segurança baixo, de distribuição médio.\
Estado esperado e ação — retirar promessa ou reativar com alarme. Aceite — duas janelas perdidas geram aviso único.\
Depende de W2. W8, 2 d/p, risco da mudança baixo. Validar por T23, T42.

### GAP-CICD-027 · Feedback e flake

**P2 · Operação · confiança média**. P95 PR verde 34,5 min e rechecks. Evidência em 100 runs e 48604571073, ci.yml:865–869.\
Causa provável — cauda e exceções de perf. Impacto potencial — espera e sinal reduzido.\
Escopo — CI, nightly e Android, runners Windows e Linux, QA e mantenedores. Risco de segurança baixo, de distribuição médio.\
Estado esperado e ação — medir primeira tentativa e balancear shards. Aceite — p95 até 25 min sem reduzir cenários críticos.\
Depende de W2. W8, 4 d/p, risco da mudança médio. Validar por T19, T23.

### GAP-CICD-028 · Reconciliação

**P1 · Promoção · confiança alta**. Retomada com sobrescrita e contenção por edição de feed. Evidência em release.yml:443–445, docs/ci-cd.md:134–150.\
Causa provável — procedimento depende de mutabilidade. Impacto potencial — retry inseguro após timeout.\
Escopo — release.yml, todos os pacotes, operadores. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — journal por digest e mecanismo de suspensão independente. Aceite — retry idêntico não grava, colisão bloqueia.\
Depende de W0 e W3. W4, 4 d/p, risco da mudança médio. Validar por T26, T27, T28.

### GAP-CICD-029 · Resposta e continuidade

**P2 · Cliente · confiança média**. Runbook depende de owner e feed mutável. Evidência em docs/ci-cd.md:134–150, SECURITY.md:3–25.\
Causa provável — não demonstrada operação com confiança revogada. Impacto potencial — recuperação tardia.\
Escopo — release e updater, Windows e Linux, usuários e suporte. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — simular revogação, comunicação e patch sem downgrade. Aceite — suplente contém incidente e restaura dados em laboratório.\
Depende de W3–5. W6, 4 d/p, risco da mudança médio. Validar por T34, T35, T45.

### GAP-CICD-030 · Promoção de canal

**P2 · Cliente · confiança alta**. Guia sugere rc, seleção beta ou latest. Evidência em electron/main/updater.ts:110,172–174, docs/ci-cd.md:128.\
Causa provável — taxonomia desigual. Impacto potencial — prévia sem caminho confiável.\
Escopo — release e updater, Windows e Linux, usuários e suporte. Risco de segurança alto, de distribuição alto.\
Estado esperado e ação — limitar formatos e testar isolamento. Aceite — stable nunca recebe prévia.\
Depende de W3–5. W6, 2 d/p, risco da mudança baixo. Validar por T22, T31.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
