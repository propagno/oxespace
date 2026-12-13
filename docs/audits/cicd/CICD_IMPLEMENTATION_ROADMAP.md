# Roadmap para aprovação

Ordem crítica W0 → W1 → W2 → W3 → W4 → W5 → W6. Iniciar contratos W7 após W2, antecipando fixtures críticas na W0. Medir W8 desde o primeiro dia. Iniciar formação de suplente e triagem na W0 e institucionalizar na W9. W0 não espera aquisição de certificados. Na próxima candidata, até resolver os bloqueios, não reutilizar tags, conferir SHA e origem de prévias, impedir retry sobre versão pública, reter promoção incompleta e usar distribuição assistida verificável onde falta autenticação independente. Se o cliente atual não permitir contenção segura, suspender promoção. Não habilitar imutabilidade enquanto o APK depender de upload posterior e a contenção editar manifestos.

Escopo proposto, sem alterações aplicadas. Em cada wave o responsável do módulo apresenta a evidência ao mantenedor. DoD exige todos os aceites e ensaios dos IDs vinculados na [matriz](CICD_TRACEABILITY_MATRIX.md), revisão de um teste negativo, documentação atualizada e retorno exercitado em ambiente descartável. Evidência inconclusiva mantém o item aberto. Custos incrementais abaixo são hipóteses de planejamento, não fatura.

## W0 · Linha de base e contenção

Exportar políticas, caracterizar tags, isolar escrita e revisar avisos e suplência. Entregar GAP-CICD-001, GAP-CICD-002, GAP-CICD-003, GAP-CICD-004, GAP-CICD-008, GAP-CICD-018. Depende de inventário desta auditoria.

- Arquivos previstos — ci.yml, nightly.yml, release.yml, dependabot.yml. GitHub — main, v*, environments, alertas.
- Migração — Capturar estado, dry run em réplica, restringir primeiro os caminhos de escrita. Retorno — Congelar promoção e retornar ao último fluxo restrito, nunca relaxar proteção.
- Risco — bloqueio do único operador. Custo previsto — 2 h por semana na triagem inicial.
- Aceite — segunda associação recusada. ref fora da base falha antes de obter credenciais. nenhum job que processa código candidato pode escrever status privilegiado. B após merge de A exige revalidação. segundo operador conclui sem conta compartilhada. todos altos com decisão e exceção vencida falha.

## W1 · Entrada pública

Guia único, versões e caminho sem integração interna. Entregar GAP-CICD-009, GAP-CICD-021, GAP-CICD-022. Depende de W0.

- Arquivos previstos — CONTRIBUTING.md, README, docs, oxe.config.json. GitHub — templates e labels.
- Migração — Aceitar as duas formas de evidência em paralelo em simulação, publicar guia e testar fork. Retorno — Reverter seletor e fazer triagem manual sem retirar CI.
- Risco — filtro permissivo. Custo previsto — um teste de onboarding por versão minor.
- Aceite — fork e bot sem OXE passam política sem privilégio. perfil novo reproduz os comandos e ABI. guia reflete 1.x e schema 118 no corte.

## W2 · Integração

Agregar Android e provar seleção conservadora. Entregar GAP-CICD-010, GAP-CICD-013. Depende de W0–1.

- Arquivos previstos — ci.yml, android.yml, scripts/related-e2e.mjs. GitHub — check obrigatório CI result.
- Migração — Comparar seleção e suíte inteira em sombra, exigir zero regressão omitida antes de ativar. Retorno — Restaurar suíte completa com mesmo nome de check.
- Risco — fila e falsos verdes. Custo previsto — runners adicionais temporários.
- Aceite — mudança isolada agenda handshake e autorização. APK crítico sem teste real bloqueia.

## W3 · Build e plataformas

Matriz de instalação, upgrade e reconstrução. Entregar GAP-CICD-012, GAP-CICD-015, GAP-CICD-016. Depende de W2.

- Arquivos previstos — manual-ops.yml, composites, upgrade-rehearsal, electron-builder.yml. GitHub — artefatos e retenção.
- Migração — Extrair verificação reutilizável, executar em VM por SO, bloquear promoção após dois ensaios verdes. Retorno — Suspender alvo sem evidência e reter release anterior.
- Risco — VM e licenças de SO. Custo previsto — duas VMs efêmeras por candidata mais emulador.
- Aceite — sentinelas intactas após interrupção. duas árvores explicam diferenças normalizadas. cada formato abre e remove em perfil novo.

## W4 · Engenharia de release

Plano versionado, preparação via PR e um publicador. Entregar GAP-CICD-005, GAP-CICD-014, GAP-CICD-028. Depende de W0 e W3.

- Arquivos previstos — release.yml, scripts/release-*, docs/ci-cd.md. GitHub — tags, draft e concorrência.
- Migração — Ensaiar 3 falhas induzidas, reconciliar e congelar artefatos aprovados. Retorno — Pausar draft, conservar digests e retomar apenas com SHA idêntico.
- Risco — legado android-only incompatível. Custo previsto — uma revalidação por promoção.
- Aceite — falha em qualquer alvo mantém tudo privado. 1.6.100 e sufixo estranho rejeitados pela política inicial. retry idêntico não grava, colisão bloqueia.

## W5 · Integridade

Identidade, inventário e controles verificáveis. Entregar GAP-CICD-007, GAP-CICD-017, GAP-CICD-019, GAP-CICD-020. Depende de W0 e W4.

- Arquivos previstos — release.yml, bundled-dependencies.mjs, NOTICE. GitHub — OIDC, ambientes e políticas de ações.
- Migração — Rotacionar em laboratório, validar pacotes, testar contenção do feed antes de habilitar imutabilidade. Retorno — Suspender emissão e manter último pacote íntegro, sem remover assinatura.
- Risco — custo de certificado e continuidade de chave. Custo previsto — scanner e verificação por alvo, certificado sob cotação.
- Aceite — assinatura válida ou canal automático suspenso. inventário inclui todos os componentes distribuídos. referência mutável e sentinela recusadas. sem recurso de origem indefinida no manifesto final.

## W6 · Distribuição e retomada

Autenticar feed e ensaiar incidente. Entregar GAP-CICD-006, GAP-CICD-029, GAP-CICD-030. Depende de W3–5.

- Arquivos previstos — electron/main/updater.ts, docs/ci-cd.md, SECURITY.md. GitHub — releases e advisories.
- Migração — Entregar primeiro cliente verificador por via manual autenticada, ensaiar coexistência antes de trocar índice. Retorno — Congelar feed experimental e corrigir avançando versão.
- Risco — clientes antigos não verificam índice novo. Custo previsto — teste N−1 por release e exercício trimestral.
- Aceite — cliente rejeita replay e byte divergente. suplente contém incidente e restaura dados em laboratório. stable nunca recebe prévia.

## W7 · Contratos e IA

Snapshots versionados, revisão visual e regras comuns. Entregar GAP-CICD-011, GAP-CICD-024, GAP-CICD-025. Depende de W1–2.

- Arquivos previstos — tests, e2e, src/design, shared, AGENTS.md. GitHub — templates e owners.
- Migração — Coletar referência aprovada, injetar quebras e promover testes estáveis. Retorno — Voltar teste instável a aviso com owner e revisão humana obrigatória.
- Risco — baselines aprovadas mecanicamente. Custo previsto — revisão por contrato alterado.
- Aceite — mutação incompatível de tool e evento falha. mesma avaliação com e sem assistência. mutante de contraste e token recusado.

## W8 · Eficiência e operação

Indicadores, agenda saudável e sharding medido. Entregar GAP-CICD-026, GAP-CICD-027. Depende de W2.

- Arquivos previstos — ci.yml, nightly.yml, scripts/ci. GitHub — schedules e caches.
- Migração — Medir quatro semanas antes e depois, liberar por grupo. Retorno — Restaurar plano anterior se falhar cobertura ou p95.
- Risco — otimização de média esconde cauda. Custo previsto — relatório semanal sem SaaS.
- Aceite — duas janelas perdidas geram aviso único. p95 até 25 min sem reduzir cenários críticos.

## W9 · Escala comunitária

Entrada, ownership e sucessão. Entregar GAP-CICD-023. Depende de W1 e W8.

- Arquivos previstos — ISSUE_TEMPLATE, PULL_REQUEST_TEMPLATE, CODEOWNERS, CONTRIBUTING. GitHub — triagem, reviews e acessos.
- Migração — Delegar triagem, formar suplente, ensaiar revisão independente. Retorno — Suspender grants novos conservando canal de emergência.
- Risco — fila de aprovação. Custo previsto — revisão semanal e simulado trimestral.
- Aceite — bug mobile classificável e suplente documentado.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
