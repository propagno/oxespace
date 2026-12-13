# Especificação de contribuição aberta

Proposta para aprovação. MUST indica obrigação, MUST NOT proibição, SHOULD recomendação com exceção justificada, SHOULD NOT prática a evitar e MAY opção. A aplicação começa após a entrega do controle na [wave](CICD_IMPLEMENTATION_ROADMAP.md) correspondente. Registrar exceções temporárias com owner, risco residual e data limite. Integridade, custódia e isolamento não aceitam dispensa.

| ID | Área | Regra | Razão | Verificação |
| --- | --- | --- | --- | --- |
| C01 | Entrada | Correção pequena e docs MAY ir direto ao PR. Recurso novo SHOULD começar por issue. Git convencional MUST ser suficiente sem Jira ou OxeBuild | Remover dependência privada | PR de fork sem trailers passa política lida da base |
| C02 | Ambiente | Guia MUST oferecer clone, requisitos por SO, instalação, diagnóstico, build e teste sem conta de provedor | Reduzir atrito | Reproduzir em perfil novo e registrar tempos |
| C03 | Mudança | PR MUST informar objetivo, escopo, como testar, evidência e risco. Título SHOULD usar tipo(escopo) e resumo. Commits intermediários MAY ser livres | Permitir squash e notas úteis | Template e revisão do título final |
| C04 | Qualidade | Bug MUST ter regressão demonstrável. Mudança MUST satisfazer gates aplicáveis e justificar dependências. Seletor desconhecido MUST ampliar testes | Evitar falsos verdes | Teste negativo e amostra integral comparada |
| C05 | Segurança | Relato sensível MUST seguir SECURITY.md. Logs e fixtures MUST NOT conter dados privados | Evitar exposição | Push protection, scanner com sentinela sintética e revisão privada |
| C06 | Interface | UI MUST usar tokens e componentes existentes, testar teclado, temas, idiomas, tamanhos e anexar evidência para alteração percebida | Preservar identidade | Teste visual e aceite humano |
| C07 | Arquitetura | Novos providers, tools, persistência e permissões MUST declarar fronteiras e contrato antes da implementação. Quebra MUST incluir ADR, transição e revisão especializada | Evitar acoplamento involuntário | Teste de imports, contratos, segurança e aprovação |
| C08 | Documentação | Alteração observável MUST atualizar guia e exemplos. Conteúdo gerado SHOULD ser regenerado e comparado com fonte | Evitar instruções incompatíveis | Links, comandos e diff de documentação |
| C09 | IA | Responsável humano MUST revisar escopo e origem, reproduzir os testes e cumprir a mesma matriz de gates. Agente MUST NOT aprovar a própria mudança | Prevenir evidência fabricada | Reexecução em CI e revisão independente de alto risco |
| C10 | Manutenção | Mantenedor MUST registrar decisão, responsável, exceções e via de recurso. SHOULD revisar fila semanalmente e nomear suplentes | Dar previsibilidade | Amostra de PRs e exercício de sucessão |
| C11 | Revisão | Mudanças privilegiadas MUST obter análise de segurança e confirmação da autoridade de release. Contribuidor MUST NOT alterar o gate para aprovar a si mesmo | Proteger fronteira de confiança | Comparar políticas da base, revisão de owners e novo run após mudança |

Fluxo mínimo proposto para contribuição externa em branch fix/descricao a partir da main atualizada. Seguir [setup](DEVELOPER_EXPERIENCE_AUDIT.md), reproduzir a falha, registrar teste que falha antes e passa depois, enviar PR com evidência e responder à revisão. Mantenedor seleciona [gates](CI_QUALITY_GATE_MATRIX.md), confirma direitos e impacto, revisa diff final, integra e acompanha o push. Apenas a preparação central de release altera a versão do produto. Aplicar [governança](OPEN_SOURCE_GOVERNANCE_SPEC.md) e [contrato para IA](AI_CONTRIBUTION_CONTRACT.md).

[Índice e método](CICD_EXECUTIVE_SUMMARY.md) · [Rastreabilidade](CICD_TRACEABILITY_MATRIX.md)
