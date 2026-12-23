# Governança proposta para OxeSpace

Modelo liderado pelo criador, com delegação por módulo. A decisão final sobre propósito, marca, experiência e compatibilidade estratégica permanece com o fundador. O proprietário técnico decide implementações dentro do contrato publicado, registra o motivo de exceções e devolve divergências de produto ao fundador. Comitê só quando houver vários grupos com autonomia real. Evitar tornar toda correção uma decisão do fundador.

| Decisão | Caminho mínimo | Autoridade |
|---|---|---|
| Guia, ajuste local ou bug | PR direto, evidência, revisão por área e [gates](CI_QUALITY_GATE_MATRIX.md) | Mantenedor do módulo |
| Funcionalidade ou novo provider | Issue com exemplo, limites e critérios, plano curto e fixtures | Owner de runtime e produto se alterar promessa pública |
| Timeline, schema, presentation engine, registry, nova tool MCP | Especificar entradas, erro, efeito, consentimento, orçamento e compatibilidade. ADR para quebra de fronteira | Runtime e segurança para efeitos externos |
| Terminal, preload, IPC, bancos, updater e credenciais | Discussão privada quando sensível, modelo de ameaça, migração e recuperação | Revisor de segurança e responsável da área |
| Design System e voz | Reuso, comparação antes/depois, teclado, PT e EN | Design, com criador em mudança de identidade |
| Quebra ou direção transversal | RFC curta em issue, alternativas, impacto, janela de transição, decisão datada no mapa de arquitetura | Criador após parecer técnico |
| Release e incidente | Check de proveniência, aprovação e runbook, registro de quem fez o quê | Operador delegado pode conter incidente imediatamente, promoção exige autorização definida |

Registro de decisão com contexto, alternativas, decisão, owner, contratos afetados, testes e campo substitui. PR e issue bastam para decisões reversíveis. Recurso por comentário com evidência nova, segunda avaliação por mantenedor sem conflito e decisão fundamentada no mesmo tópico. Conduta deve prever canal privado alternativo se a denúncia envolver o owner.

## Continuidade

Hoje .github/CODEOWNERS:3–11 aponta para uma pessoa e os dois environments têm o mesmo reviewer. Isso não prova exclusividade de acesso à conta. Convidar suplente após revisões consistentes, conceder primeiro triagem, depois revisão no módulo e por último operação de release após simulado. Usar contas individuais com autenticação forte e acessos recuperáveis. Revisar trimestralmente grants, contatos de emergência, chaves e expirações. Se a conta do fundador ficar indisponível, congelar promoções, usar custodiante previamente nomeado e canais oficiais alternativos. Sem custodiante válido, não imitar a identidade de publicação. Validar recuperação da conta e cadeia de confiança antes de retomar. Considerar organização apenas se necessária para continuidade administrativa.

Acompanhar tempo até primeira revisão, idade do PR bloqueado e primeira contribuição concluída. Publicar semanalmente prioridades e situação dos incidentes resolvidos sem expor dados sensíveis. Releases registram issues resolvidas e impactos. [Contrato de contribuição](CONTRIBUTION_SPECIFICATION.md) e [IA](AI_CONTRIBUTION_CONTRACT.md) definem o mesmo padrão de aceite.

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
