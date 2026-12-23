# OxeSpace · auditoria de engenharia e colaboração

**12 de dezembro de 2026 · proposta para aprovação · 63,8/100.** O projeto já compila e distribui por CI. Recomendo aceitar contribuições externas acompanhadas e adiar a ampliação da distribuição automática até proteger a identidade da versão, a promoção completa e a autenticação do feed. A principal fragilidade é a distância entre o que o código verifica, o que o GitHub exige e o que o cliente consegue validar.

## Decisão imediata

- **30 lacunas, 16 P1 e 14 P2.** Nenhum P0 confirmado. Os pushes [48403093229](https://github.com/propagno/oxespace/actions/runs/48403093229), [48411191453](https://github.com/propagno/oxespace/actions/runs/48411191453) e [48419774445](https://github.com/propagno/oxespace/actions/runs/48419774445) associaram v1.6.14 a três SHAs. As duas primeiras execuções falharam. Sem prova de substituição de binário público. Interromper reuso de tag e exigir SHA autorizado para todo alvo e prévia.
- O APK de [v1.6.18](https://github.com/propagno/oxespace/releases/tag/v1.6.18) apareceu dois segundos após a publicação. A janela pode persistir se a segunda operação falhar. Um único publicador deve conferir o draft completo. Não ligar imutabilidade antes de retirar anexos tardios e adaptar a contenção de incidentes.
- [Main](BRANCH_AND_MERGE_STRATEGY.md) exige apenas CI result, sem aprovação mínima nem atualização obrigatória da base. Dois ambientes protegidos por tags v* usam o mesmo único reviewer com autoaprovação permitida. Restringir escrita e formar suplente. Revisar 22 alertas de desenvolvimento da main, 17 altos e 5 médios. Não há confirmação de comprometimento.
- [Check-origin](https://github.com/propagno/oxespace/actions/runs/48573534792) já bloqueou atualização de dependências. Tornar a evidência Git suficiente para fork e bot, com política lida da base. Conservar verificações de qualidade e o fluxo opcional OxeBuild.

## Corte, método e alcance

Fonte primária [HEAD destacado 585f88d7522266339249a00b0f0dd56cfaf09975](https://github.com/propagno/oxespace/tree/585f88d7522266339249a00b0f0dd56cfaf09975), versão 1.6.14, commit de 09/12. As 25 entradas locais iniciais e alterações concorrentes ficaram fora da base. Consultas GitHub de leitura em 12/12 e [comparação com main 9f48321bc0616ea266f56ea5a4cb77ead388ceec](https://github.com/propagno/oxespace/compare/585f88d...9f48321), 1.6.18. São 20 commits adiante e 370 arquivos no diff local, Electron passou de 44.10.0 a 44.12.2. Sem diferenças em .github, electron-builder.yml, oxe.config.json e build.gradle.kts do app. Não extrapolar o ensaio local para o código Rust e UI posteriores. Rascunhos locais de Timeline, MCP e Visual foram considerados propostas de contrato, fora da baseline publicada.

- Inventário de 5.153 arquivos rastreados. 8/8 workflows e 4 composites, 51 jobs antes da expansão, 5 YAML ativos e 3 desativados manualmente (Jira, merge train, nightly). Dependabot dinâmico e registro remoto residual não contam como arquivos. 109 referências externas fixadas por SHA. [11 projetos de referência](BENCHMARK.md).
- 1.336 branches e 115 tags na consulta paginada, 106 releases visíveis, 97 estáveis e 9 prévias, 24 com APK, nove tags sem release visível. Nos 89 runs disponíveis de release.yml, 49 sucessos, 38 falhas, dois cancelados. Uma validação que barra uma versão ruim é um controle útil.
- Outra janela, 100 runs de todos os fluxos de 09 a 12/12, 56 sucessos, 24 falhas e 20 cancelamentos. 1.086 registros de jobs em 28 runs. PR verde p95 de 34,5 min e release verde p95 de 63 min incluindo espera. O SHA de 1.6.18 consumiu cerca de 219,2 min de runner na main e 302,5 na release. Não somar janelas nem converter em preço sem fatura.
- [Régua](ENGINEERING_MATURITY_SCORECARD.md) com 26 áreas e 97/104 critérios avaliados, 93,3%. NV indica não verificável ou não avaliado. URLs de API exigem acesso apropriado e refletem estado futuro quando revisitadas. Arquivos e linhas referem-se ao commit-base salvo indicação. Achados distinguem comportamento observado, risco potencial e causa provável. Os [45 cenários](CICD_TEST_STRATEGY.md) são um plano de aceitação.
- Limites — 100 PRs recentes e fila aberta, sem revisão manual integral de 1.336 branches ou de cada teste. Sem PR real de fork, publicação, execução de instaladores oficiais, revalidação criptográfica local dos binários, ensaio de recuperação de conta, auditoria de chaves privadas, Linux ou Android locais. Fatura, cache hit global, direitos de todos os assets e configuração de controles externos não comprovados. Nenhuma regra, release ou permissão alterada.

## Respostas às 17 decisões

1. **Contribuições externas** — com acompanhamento. O guia e a CI divergem sobre a origem dos commits.
2. **Autonomia de setup** — build, verificação nativa, 12 testes de contrato e um smoke Electron com mocks passaram em clone limpo no Windows preparado, sem demonstrar autonomia universal em máquina recém-instalada. Ver [ensaio local](DEVELOPER_EXPERIENCE_AUDIT.md).
3. **Sustentabilidade dos workflows** — parcial. Composites e CI reutilizada são bons fundamentos. Agendas desligadas, custo de rechecks e exceções exigem gestão.
4. **Regressões** — a CI barra tipos, bundle, testes e outros erros reais. Android, seleção MCP, histórico de contratos e visual têm cobertura desigual.
5. **Releases confiáveis** — há entrega automatizada comprovada, com risco de publicação parcial e retomada não idempotente.
6. **Rastreabilidade** — parcial. Atestações, digests e SHA são úteis. Nome de tag sozinho e checksum hospedado junto do ativo não bastam.
7. **Ameaça externa** — risco indireto por revisão fraca ou mistura de níveis de confiança. Nenhum acesso direto de fork a assinatura demonstrado.
8. **Versão** — raiz e tag final alinhadas. Fallback Android, canais, documentação e versões de contratos pedem validação.
9. **Plataformas** — evidência de entrega Windows x64 EXE, Linux x64 AppImage e deb, companion Android 9+ APK. Não afirmar macOS, demais arquiteturas desktop, iOS ou toda distribuição Linux.
10. **Atualização** — proteção insuficiente para confiança independente no feed. Windows sem assinatura de editor. APK tem caminho de assinatura separado.
11. **Dependência pessoal** — builds remotos existem. Decisão, aprovação e recuperação dependem fortemente do responsável atual.
12. **Práticas ausentes ou incompletas** — promoção única, reconciliação por digest, compatibilidade N−1, revisão independente e medição contínua de deriva.
13. **Preservar** — identidade local, design Minimal e nordestino, testes nativos, CI reutilizável, pins, SBOM, atestações, suporte bilíngue e reporte privado.
14. **Contratos** — associar invariantes a fixtures, replay, diff semântico, testes de protocolo, imports e revisão de apresentação.
15. **IA** — responsável humano, evidência reproduzível e gates iguais para o mesmo risco.
16. **Escala** — selecionar por impacto com fallback integral, equilibrar shards, medir custo por família e evitar novos canais e serviços sem demanda.
17. **Mínimo profissional** — W0 de contenção, W1–2 para entrada e bloqueios, W3–6 para instalação, promoção, assinatura e recuperação. Antecipar contratos críticos de W7 e sucessão desde W0. Aprovação sugerida agora para o plano da W0, sem autorizar mudanças remotas por este relatório.

## Índice dos entregáveis

1. [CICD_EXECUTIVE_SUMMARY](CICD_EXECUTIVE_SUMMARY.md)
2. [REPOSITORY_ARCHITECTURE_AUDIT](REPOSITORY_ARCHITECTURE_AUDIT.md)
3. [GITHUB_WORKFLOW_INVENTORY](GITHUB_WORKFLOW_INVENTORY.md)
4. [BRANCH_AND_MERGE_STRATEGY](BRANCH_AND_MERGE_STRATEGY.md)
5. [CI_QUALITY_GATE_MATRIX](CI_QUALITY_GATE_MATRIX.md)
6. [TEST_COVERAGE_AND_STRATEGY_AUDIT](TEST_COVERAGE_AND_STRATEGY_AUDIT.md)
7. [CROSS_PLATFORM_BUILD_MATRIX](CROSS_PLATFORM_BUILD_MATRIX.md)
8. [RELEASE_ENGINEERING_AUDIT](RELEASE_ENGINEERING_AUDIT.md)
9. [VERSIONING_AND_RELEASE_CHANNEL_SPEC](VERSIONING_AND_RELEASE_CHANNEL_SPEC.md)
10. [DISTRIBUTION_AND_UPDATE_AUDIT](DISTRIBUTION_AND_UPDATE_AUDIT.md)
11. [SOFTWARE_SUPPLY_CHAIN_SECURITY_AUDIT](SOFTWARE_SUPPLY_CHAIN_SECURITY_AUDIT.md)
12. [GITHUB_ACTIONS_SECURITY_AUDIT](GITHUB_ACTIONS_SECURITY_AUDIT.md)
13. [DEPENDENCY_MANAGEMENT_AUDIT](DEPENDENCY_MANAGEMENT_AUDIT.md)
14. [CI_PERFORMANCE_AND_COST_ANALYSIS](CI_PERFORMANCE_AND_COST_ANALYSIS.md)
15. [DEVELOPER_EXPERIENCE_AUDIT](DEVELOPER_EXPERIENCE_AUDIT.md)
16. [OPEN_SOURCE_READINESS_AUDIT](OPEN_SOURCE_READINESS_AUDIT.md)
17. [OPEN_SOURCE_GOVERNANCE_SPEC](OPEN_SOURCE_GOVERNANCE_SPEC.md)
18. [AI_CONTRIBUTION_CONTRACT](AI_CONTRIBUTION_CONTRACT.md)
19. [LICENSING_AND_COMPLIANCE_AUDIT](LICENSING_AND_COMPLIANCE_AUDIT.md)
20. [CICD_GAP_ANALYSIS](CICD_GAP_ANALYSIS.md)
21. [TARGET_PIPELINE_ARCHITECTURE](TARGET_PIPELINE_ARCHITECTURE.md)
22. [RELEASE_ENGINEERING_SPECIFICATION](RELEASE_ENGINEERING_SPECIFICATION.md)
23. [CONTRIBUTION_SPECIFICATION](CONTRIBUTION_SPECIFICATION.md)
24. [CICD_TEST_STRATEGY](CICD_TEST_STRATEGY.md)
25. [CICD_IMPLEMENTATION_ROADMAP](CICD_IMPLEMENTATION_ROADMAP.md)
26. [ENGINEERING_MATURITY_SCORECARD](ENGINEERING_MATURITY_SCORECARD.md)
27. [CICD_TRACEABILITY_MATRIX](CICD_TRACEABILITY_MATRIX.md)

Anexo comparativo [BENCHMARK](BENCHMARK.md).

Verificação de consistência documental — todos os 30 IDs aparecem no registro, no roadmap e na matriz. A matriz referencia os 11 gates, as 10 waves e os 45 ensaios. Os links locais foram conferidos por caminho.
