# Evolução da timeline após a candidata 1.6.19

Base local `5494d71892f8697cc704480f1718c6dd5dcac7e0` de `integration/stable-1619`. Trabalho isolado em `feat/timeline-next-validation`. A numeração corresponde à revisão da base 35356f52b. Sem alteração de versão, promoção ou migração.

## Critérios para integração

| Achado | Mudança e condição de aceite | Evidência executável |
|---|---|---|
| TL19-01 | O reducer preserva a solicitação do filho quando o pai falha ou é interrompido. Após a resposta deve voltar ao desfecho anterior. Não iniciar failover sobre uma decisão viva. | thread-background-prompt, thread-event-reducer |
| TL19-02 | Preservar entrega reconhecida no histórico após erro posterior da execução. O campo opcional inputAcknowledged não retroage para eventos sem evidência. | thread-history |
| TL19-03 | Distinguir pedido pendente, trabalho de fundo, expiração da confirmação e término em threadBackground, navegação, timeline e anúncio. Não renderizar sucesso junto de comando ainda em execução. | thread-background-projection, thread-activity-lifecycle |
| TL19-04 | Ocultar só altera a apresentação. Para interromper, confirmar a lista de destinatários ativos. O orquestrador exige capacidade e valida o alvo. Aceitação não encerra antecipadamente a tarefa. Antigravity não anuncia parada nativa de tarefa. | thread-stop-task, oxe-q-live-line |
| TL19-05 | No Codex só reconciliar o resultado tardio com ocorrência desconhecida identificada sem ambiguidade. Preservar a posição e o turno atual. | thread-late-tool-result |
| TL19-06 | Uma orientação durante um comando preserva o início e o indicador da ferramenta. | oxe-q-live-line |
| TL19-07 | Diferenciar silêncio de uma execução confirmada sem duplicar o alerta. | oxe-q-live-line |
| TL19-08 | O atalho numerado deve levar o foco ao pedido por teclado. | thread-activity-lifecycle |
| TL19-09 | Anunciar alterações de atividade sem incluir o relógio no status ao vivo. | thread-announcer, thread-background-projection |
| TL19-10 | Reutilizar o prefixo apenas em extensão de texto com identidade comprovada. Em dúvida, recalcular. Comparar a projeção com a integral. | thread-stream-projection |
| TL19-11 | Reutilizar geometria com chaves estáveis, descartar medições obsoletas e preservar a âncora ao carregar histórico. | thread-virtualizer-stability, thread-scroll |
| TL19-12 | Exercitar 12.000 eventos com pelo menos 30 amostras de inserção e digitação. Exigir p95 até 250 ms para inserção e até 50 ms para digitação, no máximo um quadro acima de 50 ms em 150. | perf-benchmark, OXE_TIMELINE_12K=1 |
| TL19-13 | Executar cada estado visual de cada tema independentemente na geometria da referência. Examinar toda divergência antes de aprovar. | visual/thread-states |
| TL19-14 | Remover comparação repetida de atividade na memoização de ThreadTimelineEntry. | thread-timeline-model |

## Validação da evolução em Windows

A entrega é cumulativa e substitui o patch da base 35356f52b. Não aplicar ambos. A worktree anterior continua isolada. O identificador de origem identifica a base, não as alterações locais. Validar com `git apply --check timeline-validation.patch` na raiz de uma cópia limpa da base antes da aplicação.

### Integridade e navegação

- Um destinatário duplicado na mesma operação é contado uma vez. O orquestrador recusa destinatários ambíguos ou encerrados e exige suporte explícito do adapter. Painel e timeline reutilizam a promessa da operação em andamento na mesma instância do adapter. Uma recusa libera a próxima tentativa. Um aceite permite repetir após 30 segundos sem promover a tarefa para interrompida. Os 30 segundos são um limite local para reenvio e não um timeout declarado pelo provedor.
- A sequência de sinais no resumo de tarefas permite expirar um filho sem invalidar os demais. Ao recalcular um snapshot sem novos sinais, o runtime retém a incerteza até receber estado conclusivo. Os campos de resumo são opcionais. A apresentação não reconstrói fatos anteriores ausentes do histórico.
- As tarefas candidatas são indexadas por identidade de histórico em WeakMap. O índice pode atravessar extensões de texto comprovadas e não retém transcrições adicionais. Validade temporal e pedidos são avaliados separadamente. No acréscimo de uma mensagem do assistente, a projeção confirma a identidade dos eventos anteriores, o modo, as expansões, o estado do turno e os pedidos. Recalcula o último turno a partir da mensagem original do usuário. Em caso de colisão com chaves históricas usa a resolução completa. Mudanças anteriores descartam o atalho. A linha usa o relógio externo compartilhado. O controle de parada continua por sessão em memória. Após reiniciar o processo é necessário reconciliar com o provedor.

### Testes reais e reproduzíveis

| Verificação | Resultado e limite |
|---|---|
| `npm run verify:providers` | Claude 2.1.340 respondeu à inicialização e à interrupção cooperativa. Codex 0.177.1 iniciou o app-server e uma thread somente leitura, listou o estado MCP e respondeu à consulta de limites. |
| `npm run verify:providers -- --provider antigravity` | O CLI agy aceitou initialize em ACP v1 e session/new sem MCP configurado no pedido. Nenhuma mensagem enviada. |
| `OXE_CHAT_LIVE=codex OXE_CHAT_QUEUE=1` com Playwright em `oxechat-codex-live.spec.ts` | Perfil de teste em projeto descartável e somente leitura. Fila exibida, dois turnos concluídos, saldo de fila zero, 73 fragmentos recebidos e 22 ms da entrega IPC ao primeiro quadro nessa execução. Uma amostra, sem garantia de latência. |
| Electron com Vitest | Recorte inicial de 38 arquivos com 340 aprovações e um teste ignorado. Recorte adicional de 56 aprovações com um ignorado. O teste condicional foi ativado em uma rodada final com OXE_STREAM_PROJECTION_BENCH=1, que passou em 47/47 testes incluindo o relógio atualizado. Não somar as rodadas. |
| Playwright funcional | 7/7 em thread-activity-lifecycle e thread-events. Quatro combinações de idioma e tema, acesso à decisão com Enter, ocultação e retorno à atividade, resultado final, inspeção de eventos, troca de modo e zoom a 200%. |
| Comparações visuais | 18/18 cenários aprovados no Windows, em duas rodadas completas após a revisão, incluindo uma rodada no build final. Tolerância original de 60 pixels. |
| Build e qualidade | Typecheck e build final com verificação do bundle aprovados. Limite de tamanho aprovado. ESLint dirigido sem erros, com 61 avisos no primeiro recorte. Após corrigir o aviso novo do relógio, o recorte dos três arquivos revisados e os dois arquivos da última otimização passaram sem avisos. Há avisos pendentes em outros arquivos. |
| Desempenho | O teste de 12 mil eventos excedeu o limite de 50 ms de digitação durante streaming com 52,2 e 51,9 ms, e uma corrida atingiu 42,0 ms. Após otimizar a inclusão de mensagens do assistente, 4/4 cenários passaram em duas rodadas com 5 mil e 12 mil eventos. P95 de digitação durante streaming de 28,7 e 34,2 ms com 5 mil. Com 12 mil foram 32,9 e 34,8 ms, inserção em 90,2 e 92,6 ms, rolagem em 14,3 e 16,7 ms, nenhuma de 300 amostras de rolagem acima de 50 ms e 9 linhas montadas inicialmente. Ver medições brutas no pacote. |

### Decisões visuais

Os cenários independentes deixaram de herdar o provedor do caso de limite de uso. Autenticação, execução e comando longo agora declaram Codex explicitamente. As imagens de referência desses estados foram preservadas. As quatro referências Windows de pergunta e aprovação foram revisadas para registrar o atalho numerado com nome acessível e foco por teclado. No diff da primeira execução, a área do atalho concentrou 770 e 917 pixels alterados para aprovação e 840 e 1001 para pergunta, respectivamente nos temas claro e escuro. Em cada cena houve quatro pixels fora da área. A tolerância de 60 pixels foi mantida. As evidências do pacote distinguem expected (antes), actual (depois) e diff.

### Limitações para publicação

Sem homologação Linux ou macOS, leitor de tela físico, suíte global completa, reinicialização de uma sessão autenticada com tarefas pendentes ou inferência paga em Claude e Antigravity. As referências Linux das duas ações devem ser revisadas no ambiente Linux antes de promoção. Houve encerramentos lentos do Electron, inclusive intervenção do mecanismo de timeout do harness. A aprovação de um cenário funcional não qualifica o tempo de encerramento. Revalidar em máquina dedicada. As medições sintéticas não representam todas as cargas.

## Ordem de integração e limites

Aplicar em árvore limpa derivada da base e conferir conflitos com o runtime em evolução, especialmente em thread-orchestrator, codex-conversation, reducer, histórico e tipos compartilhados. Manter juntos os contratos do runtime e a projeção de atividade. Repetir testes na candidata resultante. Para desfazer em árvore sem mudanças posteriores, validar o patch reverso com git apply -R --check antes da reversão. Não reverter dados do usuário.
