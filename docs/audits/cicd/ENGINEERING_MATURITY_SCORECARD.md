# Maturidade de engenharia

## Régua aplicada antes da consolidação

Quatro dimensões com o mesmo valor nominal de 25 pontos. D exige definição versionada, escopo e caminho explícito. A exige automação ou processo repetível acionado no fluxo relevante. V exige evidência observada de validação de sucesso e falha. R exige recuperação, revisão periódica ou continuidade testada. Para cada critério 2 significa demonstrado no escopo, 1 parcial (só parte dos alvos ou etapas), 0 controle observável insuficiente no percurso testado, x não avaliado por falta de acesso ou prova. R em nível 1 inclui procedimentos documentados sem ensaio integral. Práticas propostas não pontuam. Notas são julgamento de engenharia por rubrica, não probabilidade de falha.

Nota da área = 50 × soma dos códigos numéricos / quantidade avaliada. Peso 2 para controles diretamente envolvidos em aprovar, produzir, proteger, entregar e recuperar releases. Demais áreas peso 1. Média ponderada sem arredondar notas intermediárias, divisor 36. Cobertura 97/104 critérios (93.3%). Um x é excluído do denominador daquela área. A cobertura mede evidência classificada, não linhas executadas, segurança garantida ou percentual de cenários ensaiados.

| Área | Peso | D / A / V / R | Nota | Base e limite |
| --- | --- | --- | --- | --- |
| Organização do repositório | 1 | 2 / 2 / 1 / 1 | 75.0 | [módulos delimitados, automação de fronteiras parcial](REPOSITORY_ARCHITECTURE_AUDIT.md) |
| Branches | 1 | 2 / 1 / 1 / 1 | 62.5 | [proteção real, integração concorrente aberta](BRANCH_AND_MERGE_STRATEGY.md) |
| CI | 2 | 2 / 2 / 2 / 1 | 87.5 | [agregação e falhas observadas, seletores incompletos](CI_QUALITY_GATE_MATRIX.md) |
| Entrega contínua | 2 | 2 / 2 / 1 / 1 | 75.0 | [dois ambientes, promoção parcial](RELEASE_ENGINEERING_AUDIT.md) |
| Engenharia de release | 2 | 2 / 2 / 1 / 1 | 75.0 | [verificação real, tags reutilizadas](RELEASE_ENGINEERING_AUDIT.md) |
| Estratégia de testes | 1 | 2 / 2 / 2 / 1 | 87.5 | [suítes e regressões observadas, histórico incompleto](TEST_COVERAGE_AND_STRATEGY_AUDIT.md) |
| Build multiplataforma | 2 | 2 / 2 / 1 / 1 | 75.0 | [matriz real, instalação externa ao gate](CROSS_PLATFORM_BUILD_MATRIX.md) |
| Reprodutibilidade | 1 | 2 / 1 / 1 / x | 66.7 | [locks e clone local, equivalência independente NV](DEVELOPER_EXPERIENCE_AUDIT.md) |
| Gestão de versões | 1 | 2 / 1 / 1 / 1 | 62.5 | [validação da tag, deriva mobile e canais](VERSIONING_AND_RELEASE_CHANNEL_SPEC.md) |
| Integridade de artefatos | 2 | 2 / 2 / 1 / 1 | 75.0 | [atestação e digests, mutabilidade](RELEASE_ENGINEERING_AUDIT.md) |
| Assinatura de código | 2 | 1 / 1 / 1 / x | 50.0 | [APK coberto, EXE pendente, custódia NV](DISTRIBUTION_AND_UPDATE_AUDIT.md) |
| Atualização | 2 | 2 / 1 / 1 / 1 | 62.5 | [cliente e backup, autenticação incompleta](DISTRIBUTION_AND_UPDATE_AUDIT.md) |
| Cadeia de suprimentos | 2 | 2 / 1 / 1 / 1 | 62.5 | [controles parciais e alertas](SOFTWARE_SUPPLY_CHAIN_SECURITY_AUDIT.md) |
| Segurança de Actions | 2 | 2 / 1 / 1 / 1 | 62.5 | [pins e isolamento, escrita a separar](GITHUB_ACTIONS_SECURITY_AUDIT.md) |
| Dependências | 1 | 2 / 1 / 1 / 1 | 62.5 | [revisão e bot, ecossistemas restantes](DEPENDENCY_MANAGEMENT_AUDIT.md) |
| Desempenho da CI | 1 | 1 / 1 / 1 / 1 | 50.0 | [orçamentos parciais e tentativas](CI_PERFORMANCE_AND_COST_ANALYSIS.md) |
| Experiência de desenvolvimento | 1 | 2 / 1 / 1 / 1 | 62.5 | [setup documentado, ABI divergente](DEVELOPER_EXPERIENCE_AUDIT.md) |
| Onboarding | 1 | 1 / 1 / 0 / x | 33.3 | [origem bloqueia contribuição padrão, primeiro fork NV](OPEN_SOURCE_READINESS_AUDIT.md) |
| Documentação | 1 | 2 / 1 / 1 / 1 | 62.5 | [guias e exemplos, deriva entre fontes](OPEN_SOURCE_READINESS_AUDIT.md) |
| Governança aberta | 1 | 1 / 1 / 0 / x | 33.3 | [entrada parcial, revisão independente não exigida, sucessão real NV](OPEN_SOURCE_GOVERNANCE_SPEC.md) |
| Governança arquitetural | 1 | 2 / 1 / 1 / 1 | 62.5 | [testes parciais, contratos futuros separados](TEST_COVERAGE_AND_STRATEGY_AUDIT.md) |
| Governança de IA | 1 | 1 / 1 / 0 / x | 33.3 | [regras comuns sem contrato público específico, operação privada NV](AI_CONTRIBUTION_CONTRACT.md) |
| Licenciamento | 1 | 2 / 1 / 1 / x | 66.7 | [notices validados em parte, diligência jurídica NV](LICENSING_AND_COMPLIANCE_AUDIT.md) |
| Observabilidade | 1 | 1 / 1 / 1 / 1 | 50.0 | [runs e issues sem série sistêmica validada](CI_PERFORMANCE_AND_COST_ANALYSIS.md) |
| Recuperação | 2 | 2 / 1 / 1 / 1 | 62.5 | [runbook e ensaio parcial, dependência de owner](RELEASE_ENGINEERING_AUDIT.md) |
| Sustentabilidade operacional | 1 | 1 / 1 / 1 / x | 50.0 | [automação e owner concentrado, suplência NV](OPEN_SOURCE_GOVERNANCE_SPEC.md) |

**Consolidada 63.8/100**. O índice permite acompanhar o progresso sob a mesma régua. Nenhum total compensa um bloqueador de segurança. Para liberar promoção profissional, exigir aceites P1 de integridade e recuperação, evidência por plataforma e fluxo externo comprovado. Reavaliar após cada wave e guardar evidência do delta.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
