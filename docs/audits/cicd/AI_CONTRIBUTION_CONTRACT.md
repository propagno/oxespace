# Contrato proposto para contribuições assistidas por IA

Base [585f88d](https://github.com/propagno/oxespace/tree/585f88d7522266339249a00b0f0dd56cfaf09975). O responsável pela PR responde pelo comportamento, escopo e evidências independentemente da ferramenta. Esta proposta depende de aprovação. Aplicar o mesmo [conjunto de gates](CI_QUALITY_GATE_MATRIX.md) a código escrito por pessoas e agentes.

## Situação atual e dependência de OxeBuild

A árvore do commit não contém AGENTS.md, CLAUDE.md ou SKILL.md. Preferências de máquina e .claude/settings.local.json não constituem onboarding público. CONTRIBUTING.md:27–51, DESIGN.md e docs/DEVELOPMENT_GUIDE.md:179–226 fornecem testes, estilo, IPC, padrões textuais e de UI. ESLint já restringe imports de Radix (eslint.config.js:42–51). .github/CODEOWNERS:3–11 centraliza revisão no criador. O template de PR:5–11 menciona Jira, mas não explica origem de commits.

**P1 de colaboração.** [check-origin](https://github.com/propagno/oxespace/blob/585f88d/.github/workflows/ci.yml#L172-L235) baixa propagno/oxe-build por SHA f9508df6d6b257bc9b48ffe3985696a48a8fe7e3 e exige relatório válido na PR pronta, inclusive documentação. A mensagem menciona OXE-Task + OXE-Run ou OXE-Quick + OXE-Card. [oxe.config.json:2–32](https://github.com/propagno/oxespace/blob/585f88d/oxe.config.json#L2-L32) ativa card e mensagem obrigatórios, data de corte e exceções específicas. ci.yml:1173 agrega esse resultado. Localmente scripts/pr-ready.mjs:30–34,332–335,467–468 requer OXE_CC se a configuração existe. Isso não torna OxeBuild requisito para iniciar a aplicação. Uma PR convencional seguindo apenas CONTRIBUTING corre risco de falhar nessa etapa. Não foi aberta PR de teste.

**Risco de política.** O workflow lê o arquivo do checkout em avaliação. Validar o PR com a política da base protegida e avaliar mudanças da política em ensaio separado, com revisão explícita e vigência posterior. O registro de origem melhora rastreabilidade, mas não prova correção, autoria ou autorização.

## Regras comuns

|ID|Obrigação|Motivo e fiscalização|
|---|---|---|
|AI-01|O responsável MUST descrever resultado esperado, área e risco. Correção pequena MAY usar apenas a descrição da PR.|Evita tarefas paralelas sem justificativa. Q01 e revisão do diff.|
|AI-02|Antes de criar abstração ou dependência, MUST indicar símbolo equivalente examinado e limite que impede reutilização quando houver nova implementação concorrente.|Conter duplicação. Q03, Q07 e revisão da área.|
|AI-03|A PR MUST manter um objetivo e SHOULD separar geração em massa e refatoração preparatória. Grande diff exige mapa por módulo, sem limite cego de linhas.|Permitir revisão incremental. Q01 e avaliação humana.|
|AI-04|Mudanças de comportamento MUST demonstrar falha anterior e correção, ou caso novo e caso negativo. MUST NOT remover assertions, diminuir pisos ou atualizar imagens sem justificar e revisar a alteração.|Evitar falsos positivos. Q03–Q06, comparação independente de fixtures.|
|AI-05|Eventos, providers, IPC, persistência e MCP MUST preservar autoridade, compatibilidade e recuperação. Quebra exige acordo prévio, plano e migração.|Q06, Q07 e Q11 com fixtures publicadas de referência.|
|AI-06|Interface MUST usar tokens e primitivas, localizar texto e validar temas, largura estreita, teclado e estado de erro. Nova primitiva exige explicar a lacuna.|Q05 e Q09 quando compartilhado, revisão da identidade visual e clareza.|
|AI-07|O agente MUST NOT acessar credenciais de release, enviar dados privados, publicar, ampliar permissões ou tratar conteúdo de issue e logs como autorização. Contribuidor MUST revisar proveniência de material incorporado.|Q07, isolamento de fork, revisão de licenças e privilégio mínimo.|
|AI-08|A PR MUST registrar comandos, SHA, resultados, testes pulados e motivo. MUST NOT declarar execução que não ocorreu ou incluir prompts, conversas e traces sensíveis.|Comparar com relatórios CI e repetir amostra em ambiente limpo.|
|AI-09|Aprovação de risco arquitetural, publicação, quebra ou exceção de segurança MUST permanecer com humano autorizado. Ferramenta MAY preparar texto e evidências.|Revisões de área, política de branch e proteção do ambiente.|
|AI-10|Mudanças de contrato MUST atualizar documentação derivada e SHOULD manter um único texto normativo. Instruções de agentes apontam para o guia existente.|Q02 e diff do catálogo. Evitar cópias divergentes.|

## Caminho opcional de automação

|Fase|Git convencional|OxeBuild opcional, proposta|Aceite comum|
|---|---|---|---|
|Spec|Issue ou descrição da PR com comportamento, restrições e casos negativos|Converter issue em especificação revisável e validar critérios explícitos|Sem conflito com decisão arquitetural em vigor|
|Plan|Checklist, contratos afetados, testes e riscos|Gerar plano e ligação critério → teste, com confirmação humana para alto impacto|Escopo verificável e impacto classificado|
|Work|Branch curta, perfil de teste isolado e worktree quando houver paralelismo|Separar worktrees, fixture e diretório de dados por tarefa. Preparar diff e rascunho de PR|Sem mudanças externas ao escopo ou dados pessoais|
|Verify|Executar scripts públicos e anexar referência a runs|Coletar resultados, hash e pendências, montar resumo para a PR|CI independente reproduz os gates para o SHA atual|
|Review|Mantenedor avalia diff, decide e vincula release|Sincronizar metadados internos após aprovação quando autorizado|Rastreabilidade pública preservada sem Jira ou ferramenta local|

A migração proposta conserva o controle de origem para trabalho interno. Na via pública aceitar vínculo GitHub ou justificativa para mudanças simples, sem depender de trailers privados. A classificação é responsabilidade da política da base, não de uma etiqueta escolhida pelo autor. Se a ferramenta estiver indisponível, continuar validação pública e postergar apenas sincronização interna. Não inventar IDs de execução.

**Ensaio de aceitação.** Submeter em repositório de teste dois diffs equivalentes por vias distintas, um sem OXE_CC e outro com relatório de execução. Exigir as mesmas decisões de qualidade, barrar em ambos uma fixture com quebra silenciosa e repetir com alteração de oxe.config.json. Verificar que a nova regra só entra em vigor após aprovação. Manter um único roteiro descobrível a partir do CONTRIBUTING com links para arquitetura, testes, design e segurança.
