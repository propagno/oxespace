# 1.6.30 · Inventário inicial de execução

Base de referência [v1.6.29](https://github.com/propagno/oxespace/tree/25afbe85d549db62d925d3fa9759e39c95797307). Levantamento local para A1 e reprodução de falhas para A3 e G1. Os contratos de armazenamento, as regras de aprovação e as permissões dos providers permanecem válidos.

## Quem pode mudar o estado

| Superfície | Escritor e identidade | Confirmação, interrupção e recuperação | Evidência de teste |
|---|---|---|---|
| Chat | createThreadManager em electron/main/services/conversation/thread-runtime.ts seleciona o adaptador. ThreadOrchestrator controla a conversa. Identificar thread, provider, raiz, sessão e geração. | ThreadHistory.write grava eventos e ExecutionJournal.append na transação. Ações de controle passam pelo main. thread-crash-recovery.ts separa ferramenta interrompida de resultado confirmado. Reconstruir a projeção não autoriza novo envio. | tests/integration/thread-execution-v3.test.ts e tests/integration/thread-journal-integrity.test.ts |
| Code e PTY | TerminalManager.start em electron/main/services/terminal.service.ts vincula o PTY ao pane. ExecutionRegistry distingue proprietários e gerações. | Usar onExit como evidência de saída. Desmontar o terminal visual não equivale a encerrar o PTY. Ao voltar, reconciliar concessões com sessões vivas antes de qualquer nova partida. | tests/acceptance/oxe447/a3-execution-registry-reconcile.test.ts e tests/integration/process-tree.native.test.ts |
| Delegação | DelegationApplicationService e DelegationRepository persistem tarefa, execução de destino e vínculo nativo. | Apenas o destino ativo reporta progresso. No reinício, operações sem confirmação ficam incertas. Resume exige sessão e raiz exatas. Retry de provisionamento não repete o trabalho. | tests/integration/delegation.test.ts e e2e/delegation-worktree-continuity.spec.ts |
| MCP | electron/main/services/mcp.service.ts controla descoberta por servidor e geração. startHttp e startStdio usam sinal de cancelamento. | Uma resposta de descoberta antiga não autoriza sessão nova. Distinguir saúde do servidor da conclusão de cada ferramenta. Não inferir permissão pelo nome do processo. | tests/integration/mcp-delegation-unchanged.test.ts para a fronteira de delegação. Falta qualificar retomada real por provider. |
| Atividade | BackgroundManager em electron/main/services/background.service.ts controla jobs próprios. src/components/Background/commandObservations.ts lê relatos de ferramentas. | A observação é informativa. Um PID impresso não prova posse. Testar tempo de criação, reutilização, compartilhamento e permissões antes de expor novas ações de controle. | tests/integration/BackgroundJobsPanel.test.tsx e tests/unit/diagnostics/resource-monitor.test.ts |
| Revisão | PlacesChanges resolve worktree e grupo. O store persiste a nota. O callback onSend é a fronteira de entrega atual. | Revalidar o diff antes do envio. Não atribuir automaticamente uma nota anterior sem raiz. Entrega aceita pelo callback não comprova processamento remoto. | tests/oxe152/chat/oxe150-places-changes-comments.test.tsx |

## Primeiras lacunas e decisões pendentes

1. A revisão anterior usava caminho, lado e número da linha para toda a conversa. Duas worktrees produziram duas cópias visíveis de uma única nota. Sem aviso do observador, o envio não releu o diff. Manter as duas reproduções como regressão.
2. O benchmark de histórico faz duas gravações por amostra. Acrescenta uma mensagem e volta ao tamanho inicial. A segunda gravação estabelece checkpoint e poda os fatos anteriores. Medir o par separadamente de um append puro. Não extrapolar para tempo de resposta ou inferência.
3. Para B–E, revisar com o mantenedor identidade da tentativa, recibos duráveis de entrega e prova de propriedade de processos. Ainda faltam a comparação Linux, a matriz de execução com providers reais, cenários de queda no pacote e homologação de interface.
4. Para G, ainda faltam intervalos de linhas, resolução de notas, confirmação durável do lote e paridade com a superfície independente do Code. A revalidação no Chat verifica cada worktree na leitura. Git e o envio posterior ao agente não são uma operação atômica.
