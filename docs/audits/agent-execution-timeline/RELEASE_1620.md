# Agent Execution Timeline · candidata a 1.6.20

Pacote cumulativo sobre `5494d71892f8697cc704480f1718c6dd5dcac7e0` na worktree `feat/timeline-next-validation`. Os limites de validação anteriores em EVOLUTION_NEXT correspondem à entrega de base. Este documento registra o incremento. Não há alteração da versão do aplicativo ou promoção.

## Comportamento e evidências

| ID | Decisão implementada | Aceite e evidência |
|---|---|---|
| TL20-01 | shared/threadBackground.ts calcula as tarefas com sinal válido. A loja compara o resumo inteiro, incluindo renovações com a mesma contagem. Painel, lista de agentes, sessões remotas e verificação de edição concorrente usam a validade temporal. | thread-session-panel, thread-background-status e thread-release-1620 exercitam contagem e expiração. O painel de sessão diferencia agentes visíveis do total informado. |
| TL20-02 | threadActivity prioriza decisão, turno ativo e trabalho de fundo. threadNavigationStatus preserva a indicação de falha ou interrupção junto ao trabalho em andamento. ThreadFailureCard permanece no histórico. | thread-background-status e parallel-agents cobrem término do pai, sinal vencido, desconexão e filho ativo. A apresentação não altera permissões. |
| TL20-03 | threadStopState distribui o pedido por conversa e ocorrência entre controles do mesmo renderer, inclusive remontagem. O runtime continua validando alvos e deduplicando por adapter, ID e início. | thread-release-1620, thread-stop-task e oxe-q-live-line verificam aceite, recusa, mudança de alvo e duplicação. O recibo local expira após 30 s por alvo. Não representa confirmação de término. |
| TL20-04 | ThreadLiveActivity usa o maior valor entre o total válido e as tarefas confirmadas na página atual. Não cria IDs ou botões para destinatários ausentes. | thread-timeline-provider-state verifica três tarefas informadas, uma carregada e apenas um destinatário acionável. |
| TL20-05 | A recuperação SQLite inclui pedidos ainda pendentes mesmo se o pai estiver inativo. Sem a conexão que autorizava a decisão, o pedido é encerrado como connection-lost. | thread-crash-resume cobre duas passagens de recuperação, uma resolução e reabertura do banco. thread-provider-recovery cobre o caminho de reinício após conclusão. |
| TL20-06 | O E2E aceita um provedor explícito em OXE_TIMELINE_LIVE, usa um projeto descartável com acesso de leitura e verifica o histórico reaberto, sem armazenar credenciais no relatório. | Os CLIs instalados de Codex, Claude e Antigravity passaram nos testes de protocolo. A inferência autenticada foi exercitada apenas no Codex. Na primeira tentativa, o harness tentou obter o processo após fechar o Electron. Corrigido o ciclo de vida do teste, a segunda solicitação passou com um turno, uma resposta, nenhuma ferramenta e nenhuma duplicação após reiniciar. |
| TL20-07 | O cenário funcional cobre inglês e português, ambos os temas, acesso à pendência por teclado, ocultar e restaurar. | 7/7 cenários funcionais, incluindo aprovação em zoom de 200%, e 18/18 comparações visuais Windows com atualização de referências desligada. As quatro referências já revisadas na etapa anterior acompanham o patch. |
| TL20-08 | OXE_TIMELINE_12K habilitado nos três pontos do workflow de performance do CI. Mesmos limites de 50 ms para digitação e 250 ms para inserção. | 5 mil e 12 mil passaram. Com 12 mil, 10 linhas montadas na amostra inicial. P95 bruto de 44,2 ms para digitação durante o stream (39), 112,4 ms por inserção (30) e 19,7 ms por quadro de scroll (150), sem quadros acima de 50 ms. A margem de digitação de 5,8 ms justifica repetir na integração. |
| TL20-09 | O harness ativa OXESPACE_QUIT_TRACE. O cenário autenticado exige código de saída zero e duração inferior a 15 s na primeira saída, antes de reabrir o mesmo perfil temporário. | Windows com Codex, primeira saída 1206 ms, segunda 1109 ms. O trace interno registrou 395 e 208 ms sem passos pendentes. A duração externa inclui saída e fechamento dos canais do Electron. Não foi provada a eliminação de atrasos sob contenção. |
| TL20-10 | ThreadTimeline usa entradas de geometria derivadas sem escrever em refs durante render. Indicadores de atividade leem o relógio compartilhado. | Build, typecheck, tipos E2E, tamanho e actionlint passaram. ESLint nos arquivos alterados registrou 0 erros e 55 avisos. Em dez arquivos comparados com a etapa anterior, os avisos caíram de 64 para 55. useThreadVirtualizer concentra 35. |

## Uso

- O rodapé pode ocultar duração e modelo. Avisos e quantidades de falhas permanecem visíveis.
- Alt+Shift+J na conversa ativa leva ao primeiro pedido disponível na timeline. Os cartões continuam acessíveis por seus controles individuais.
- A classificação de falha recuperada exige sucesso posterior da mesma chamada, turno nativo, agente e ferramenta com tentativa explicitamente maior. Providers sem esse vínculo continuam exibindo a ocorrência original.
- O armazenamento local guarda somente as chaves de expansão com limite de 40 conjuntos e 100 chaves por conjunto. As preferências de resumo e de grupos são independentes. O histórico não é alterado.
- Ao sair do fim da thread, o botão de retorno sinaliza novas atividades mesmo sem outra mensagem. Voltar ao fim limpa o aviso. A paginação de mensagens antigas não conta como novidade.

## Testes e limites

A regressão ampliada inicialmente registrou 380 de 381 testes. O relógio ocioso manteve uma leitura futura após uma mudança de horário nos testes. liveClock.ts agora trata o recuo e amostra a hora por renderização para conferir sinais entre ticks, sem criar outro intervalo. Os dois novos casos de regressão passaram. Resultado final de 383/383 em 39 arquivos. Os cenários visuais, funcionais, de desempenho e de inferência acima foram medidos antes desse último ajuste de relógio e devem ser repetidos na candidata integrada.

Para reproduzir, executar após o build no Windows em um checkout de teste com as dependências do projeto. O teste com inferência exige autorização separada e fica desativado por padrão.

```powershell
$env:OXE_STREAM_PROJECTION_BENCH='1'
npm run test:electron -- --maxWorkers=1 --testTimeout=90000 thread-release-1620 parallel-agents thread-session-panel quit-shutdown agents-read-model remote-filters thread-active-writers thread-background-prompt thread-crash-resume thread-timeline-provider-state oxe-q-live-line thread-background-status thread-turn-presentation thread-timeline-model thread-stream-projection thread-stop-task thread-announcer thread-scroll thread-dock-requests thread-event-reducer thread-rail thread-sidebar-row thread-navigation-status thread-stream-replay thread-faults thread-late-tool-result thread-history.test thread-virtualizer-stability thread-background-projection thread-terminal-status thread-crash-recovery claude-conversation codex-conversation antigravity-conversation thread-subagent thread-timeline-disclosure thread-live-activity onda1-thread-polish-motion
node node_modules/@playwright/test/cli.js test thread-activity-lifecycle.spec.ts thread-events.spec.ts --workers=1
node node_modules/@playwright/test/cli.js test --config playwright.visual.config.ts thread-states.spec.ts --workers=1 --update-snapshots=none
$env:OXE_TIMELINE_12K="1"
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts perf-benchmark.spec.ts -g "events, scroll" --workers=1
```

A regressão visual foi executada no Windows. Não houve execução Linux, macOS, leitor de tela físico, suíte global completa ou CI remoto. O Docker local não conseguiu conectar ao mecanismo Linux. As referências Linux continuam pendentes de revisão na plataforma. O teste de reinício após resposta completa não demonstra retomada de todas as tarefas em um serviço externo. Nenhuma aprovação antiga é reenviada automaticamente.

## Integração

Aplicar somente `timeline-1620.patch` na raiz de uma árvore limpa. Este pacote substitui integralmente os anteriores. Conferir primeiro com `git apply --check timeline-1620.patch`. Requalificar na candidata consolidada, especialmente os arquivos de runtime de conversa e workflow de performance. Para desfazer antes de mudanças subsequentes, validar com `git apply -R --check timeline-1620.patch`. Não remover dados locais do usuário.
