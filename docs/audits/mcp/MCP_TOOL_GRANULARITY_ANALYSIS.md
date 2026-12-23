# Granularidade e contratos

No [snapshot](evidence/catalog.json), 27 de 84 descritores possuem properties.action.enum, somando 128 alternativas. Contar as demais como uma cada produz 185 rotas sintáticas. Há aliases e outros discriminadores, portanto não é contagem de casos de uso únicos.

|Modelo|Exemplo e benefício|Custo e decisão|
|---|---|---|
|Especializada|thread_create → thread_send → thread_read separa entrega de observação. list_worktrees → create_worktree permite inspecionar antes|Mais turnos, mas idempotência e autorização específicas. Manter quando identidade do alvo ou reversibilidade mudar|
|Agrupada|git oferece 6 consultas e github 11, uma chamada para status. git_change reúne 12 mutações|O enum ajuda seleção local. Não inferir argumentos de push pelo schema de stage. Validar por ação e mostrar pré-condições|
|Composta|project_context reúne quatro leituras Git em uma chamada. delegate_task encapsula coordenação|Custo interno e falha parcial escondidos. Expor estado por etapa, resultados ausentes e recuperação. Manter operações elementares|
|Dispatcher aberto|Um invoke com string e objeto reduziria nomes|Perde contrato visível e separação de política. Sem ganho de conclusão medido. Rejeitado como caminho obrigatório|

## Conflitos demonstráveis

- electron/main/mcp-internal/domain-tool.ts:119–145 une properties com Object.assign e enum, obrigatórios condicionais em prosa. agent-tools.ts:325,364 declara mínimos diferentes para timeoutMs de wait e bus_wait. A última propriedade substitui a anterior. Testar fronteiras por ação, projetar alternativas com discriminador e fornecer schema simples compatível quando o host rejeitar construções complexas.
- tool-registry.ts:209–238 aceita query para project_context sem usar o valor. Limita topLevel a 200 sem cursor. Preservar o parâmetro no adaptador antigo, documentar que é ignorado e decidir em versão nova entre filtragem real e depreciação. B em resources/mcp-bridge/oxespace-mcp.cjs:49,61 aponta para ferramentas nem sempre ofertadas e ping ausente do catálogo. Método RPC ping é distinto.
- delegation-tools.ts:201–256 preserva nomes work_*. Medir uso antes de descontinuar. thread_send exige destino da origem, threads_change.send representa outro contrato. agents envolve panes e oxeagents perfis pessoais. Acrescentar esses substantivos e exemplos negativos às descrições. search consulta código, tools_search consulta catálogo.
- terminal.output e workspace_change.notify têm apenas uma ação hoje. Manter nomes para clientes existentes. Evitar repetir o padrão de action obrigatório para uma única nova consulta. Ausência de telemetria impede classificar qualquer uma como inutilizada.

## Fluxos e decisão

Com workspace já ativo, create_worktree → thread_create → thread_send → thread_read → git.diff exige pelo menos cinco chamadas se o destino for configurado no checkout correto e a leitura bastar. Revisar o diff da origem não prova o resultado do filho. Fixar checkout, revisão e executor explicitamente. Criar e ativar workspace independente ainda exige GUI. list_scripts → run_script → get_job_output exige três ou mais chamadas, sem garantia de término na primeira leitura. Em oposição, git.status requer uma. Nunca somar listagem de protocolo como chamada do agente.

Aprovar tool independente se muda escopo, risco, efeito irreversível, contrato de retry ou evento terminal. Agrupar consultas se compartilharem autorização, tipo de alvo e projeção, com testes válidos e inválidos por alternativa. Compor apenas quando traces mostrarem sequência repetida, ganho de chamadas e conclusão sem piora de precisão ou aprovações, e houver responsável pela compensação. Para fluxos raros de grande schema preferir descoberta por domínio. Não fazer batch arbitrário de mutações. Um plano de trabalho pode ser retomável, com checkpoints por etapa e vínculo à raiz. Falha em enviar mensagem preserva a thread criada e oferece retomada. Exclusão de worktree com alterações requer nova decisão humana.
