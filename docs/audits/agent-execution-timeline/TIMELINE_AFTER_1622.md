# OxeChat · Timeline após a 1.6.22

Candidata local em `feat/oxechat-timeline-consistency`, base `5018ea7d2eb32c779a4f5346d7925446b256f60a`, tag v1.6.22. Sem alteração de versão, schema SQLite ou promoção. As referências TL22 apontam para a auditoria da versão instalada de 15/12/2026. Objetivo de aceite — a mesma ocorrência conserva estado, identidade, direitos e opções em todos os modos. Não inferir conclusão ou quantidade sem evidência.

## Contratos e regressões

| TL22 | Entrega e regra | Evidência a repetir |
|---|---|---|
| 01 | ThreadActivityGroup e foldSummaryText separam pasta, busca e leitura. Uma atividade em andamento usa presente. Saída vazia, truncada ou com cabeçalho não comprova contagem. A quantidade de linhas reconhecidas em formato arquivo/linha é uma aproximação dos resultados, sem estimar ocorrências dentro da mesma linha. Sem extremos de tempo válidos, omitir duração. | thread-activity-parity, thread-activity-lifecycle |
| 02 | ToolRecovery mantém Continuar e Dispensar fora do detalhe opcional. Continuar pede verificação antes de repetir. A resolução preserva o vínculo com a ocorrência. | thread-interrupted-tool, thread-activity-parity, thread-activity-lifecycle |
| 03 | ThreadTimelineEntry fornece a conversa para ThreadSubagentActivity usar runningTaskTargets e ThreadBackgroundStop. O mesmo controle confirma alvos vivos e compartilha recibo no renderer. A autoridade permanece no processo principal. | thread-timeline-provider-state, thread-release-1620, thread-stop-task |
| 04 | Alt+Shift+J segue a primeira pendência, inclusive no painel oculto fora da página. Pedido local exige ID, geração e estado pendente. | oxe477-approval-carousel, thread-events |
| 05 | A UI usa o canal respondPending já existente. A geração exibida acompanha a decisão no cartão, painel e lote. Recusa encerra o envio sem tentar de novo por ID. Um preload antigo sem esse canal conserva o fallback anterior, sem a garantia da geração. | oxe477-approval-carousel, thread-approval-card, thread-plan-review |
| 06 | ThreadStreamEvent.owner identifica o grupo de fragmentos pela geração e pelo turno de origem. A fila descarta conteúdo incompatível. Renderer ignora frames de outro dono e espera reconciliação persistida. Fallback sem dono apenas para snapshots sem geração nem turno. Atualizar main e renderer juntos. | thread-stream-ownership, thread-stream-targets, thread-live-stream |
| 07 | ThreadFileActivity distingue Neste turno de Na conversa em ThreadDockChanges. Mantêm-se as duas operações de reversão. A igualdade das somas não prova igualdade das versões ou dos arquivos. | thread-dock-changes e cena workbench |
| 08 | A ação rápida requer comando visível. ThreadRowAttention verifica dimensões ao renderizar, redimensionar e clicar. Acima de duas linhas ou com corte horizontal, encaminha para revisão. Tolerância vertical de um pixel para arredondamento do Chromium. | thread-sidebar-pending-requests e cena approval |
| 09 | ThreadSidebarRow mostra desfecho de falha ou interrupção do pai junto à quantidade de tarefas com sinal válido. | oxe-s-sidebar-calm, thread-background-status |
| 10 | ThreadAnnouncer diferencia a identidade da pendência da contagem e renova o nó da frase em nova ocorrência sem remontar a região de status. Mantém limitação temporal de anúncios. | thread-announcer. Falta leitor de tela físico. |
| 11 | O vínculo da mídia exige escopo compatível com turno, ferramenta, agente e tentativa. Ambiguidades ficam na galeria. Com agente ou tentativa explícitos o extrator TypeScript mantém a identificação que o extrator nativo ainda não fornece. | thread-activity-parity, thread-media-window |
| 12 | Consulta tabular processada sob demanda com prévia de até 50 linhas e 20 colunas e área navegável. Saídas além do orçamento de parse ficam em texto. | thread-activity-parity |
| 13 | useThreadVirtualizer reutiliza estimativas por identidade do estimador e prefixo comprovado. Invalida medidas fora do DOM ao mudar largura, com compensação para leitura. O caminho de append ainda compara chaves e copia buffers. | thread-virtualizer-stability verifica uma estimativa adicional em 12.000+1 e o deslocamento em largura 1200→640 com 500 linhas simuladas |
| 14 | threadDelta copia eventos quando há uma edição visível. threadLiveStream evita ordenar fragmentos contíguos. Não se removeu a imutabilidade do histórico. | thread-delta, oxechat-perf-frontend-proof |
| 15 | thread-activity-lifecycle cobre modo padrão nos dois temas em inglês e pt-BR. O catálogo detalhado permanece independente. A fixture de teste usa conteúdo sintético. | procura em execução sem zero inventado, recuperação acionável, foco e segundo plano |
| 16 | perf-benchmark e perf-harness mantêm o percurso de novos IDs e acrescentam fragmentos da mesma resposta após 12 mil eventos. Intervalo solicitado de 24 ms, sincronização simulada a cada quatro partes. Verifica sequência textual integral, número mínimo de amostras e mesmo orçamento de digitação. | benchmark opt-in e teste curto oxechat-stream-perf |

## Ajuste posterior de tempos e compactação

Na 1.6.22 a linha de atividade podia mostrar “Using contextCompaction” junto do divisor de compactação. O tempo exibido no modo normal era o do turno. Uma ferramenta iniciada antes da resposta podia preencher a métrica “1º token”.

A linha ativa passa a indicar “Compactando contexto” com a duração da etapa, quando conhecida. O histórico preserva o desfecho. Em comandos comuns, “Turno” identifica o relógio contínuo e o título do contador informa o tempo da etapa. Os modos detalhados mostram os dois tempos. O aviso comparativo requer pelo menos duas execuções anteriores concluídas, com duração positiva. O limite é o maior entre 30 segundos e três vezes a mediana superior.

Os campos opcionais do turno persistem em `conversation_turns.data_json`. O Codex fornece `acceptedAt` no aceite do app-server. O Antigravity fornece `dispatchedAt` no envio local. O primeiro texto não vazio processado pelo reducer define `firstTextAt`. O agrupamento de deltas pode introduzir atraso nessa medição. A chegada ao modelo e a primeira pintura no renderer permanecem desconhecidas. Os históricos antigos não recebem horários estimados.

O painel mede primeira atividade e primeiro texto desde o início do turno. O tempo de conexão vai do início da conexão ao aceite observado. A compactação é contabilizada separadamente. Os intervalos sobrepostos dentro de cada categoria contam uma vez. Não somar esses valores para obter o tempo total.

Para reproduzir, executar os testes de `thread-event-reducer`, `thread-manager` e `thread-live-activity-motion`. O cenário de 10.001 mensagens anteriores verifica que a atualização de relógio não repete a filtragem do histórico. Ele não mede FPS ou uso de memória. Para homologação visual, verificar os dois temas e idiomas com compactação ativa, falha, reconexão e aprovação pendente. Regerar o pacote de integração antes de distribuir este ajuste.

## Qualificação Windows

- Módulos nativos Electron verificados para ABI 149. Build e verificação de orçamento passaram. Lint geral com zero erros e 341 avisos, sem relaxar regras. Tamanho dentro dos limites. ESLint direcionado após correções de foco e chaves sem erros.
- A primeira execução ampla teve timeout ao iniciar um worker sob carga. A repetição da seleção, com benchmark de projeção habilitado, passou em 338 testes de 47 arquivos.
- A comparação visual Windows identificou quatro mudanças em 18 cenas. Revisei nos dois temas a nova disposição do comando de aprovação na lateral e a identificação do escopo do turno. A diferença de 19 pixels no ícone do título por cena ficou abaixo da tolerância existente de 60 pixels. As quatro referências revisadas passaram em nova execução sem atualização automática. As outras 14 já tinham passado.
- Benchmark local de 12 mil eventos com 10 linhas montadas inicialmente. P95 bruto em ms de 22,3 em repouso, 30,8 com novas mensagens, 31,5 com 94 fragmentos da mesma mensagem e 38 teclas, 89,9 por inserção e 20,8 por quadro no scroll. Zero de 150 quadros acima de 50 ms. As fases são independentes. Esses testes passaram antes da última correção de chaves do compositor. Não são evidência de aumento de velocidade em toda carga.
- O ensaio curto inicial apresentou p95 de 126,6 ms do Enter ao primeiro quadro e p99 de 78,8 ms entre quadros, incluindo o pior caso de dez execuções no primeiro indicador. A sonda da auditoria tinha registrado 72,0 e 66,9 ms. Acompanhar variação em máquina dedicada.
- A primeira passagem funcional teve 19 sucessos de 20. Identifiquei uma colisão de chaves React entre o painel de pedidos e a barra de pull request. A tela conservava cópias da solicitação mesmo após o estado autoritativo ficar ocioso. As chaves agora têm prefixos distintos. A repetição de oito cenários com o build atualizado passou, inclusive a conversa completa com ocultação, Alt+Shift+J e remoção do pedido MCP após a resposta. São 20 cenários distintos aprovados entre as rodadas. As provas visuais e a suíte de 338 são anteriores ao ajuste final de chaves. O novo teste de conversa completa exercita o ajuste em Electron.
- As capturas de antes foram feitas em perfis sintéticos da auditoria e da comparação de referências. As capturas de busca posteriores usam sinal de conexão recente e foco na atividade. O tempo exibido na fixture não mede a duração real de uma busca. As máscaras magenta nas referências são do teste visual.
- Typecheck e build finais passaram. No segundo ensaio curto, em paralelo com a fase final da checagem de tipos, o p95 do primeiro quadro foi de 70,8 ms e o p99 do intervalo entre quadros de 66,7 ms. Em uma terceira passagem sem outras suítes deste trabalho em execução, primeiro quadro p50 de 58,4 e p95 de 67,2 ms. Intervalo entre quadros p95 de 48,2 e p99 de 66,9 ms. A meta proposta de p99 abaixo de 50 ms ainda não foi atingida. Não inferir desempenho de rede a partir dessa sonda.

Limites da qualificação — testes em perfis descartáveis, sem inferência de produção. As medições de UI não incluem latência do provedor. Não houve homologação em Linux, macOS, NVDA, CI remoto, suíte global completa ou medição de memória de longa duração. O ensaio de largura simula geometria por DOM de teste. Não comprova todos os cenários de reflow por fonte, DPI e densidade. Aprovação e stop reais em várias janelas, interrupções de conexão reais e recuperação com múltiplos provedores ainda precisam de homologação. Não atualizar automaticamente referências em outra plataforma.

## Reprodução

```powershell
npm run verify:native
npm run typecheck
npm run lint
npm run build
$env:OXE_STREAM_PROJECTION_BENCH='1'
npm run test:electron -- --maxWorkers=1 --testTimeout=90000 thread-activity-parity thread-announcer thread-virtualizer-stability thread-timeline-provider-state thread-dock-changes thread-file-activity thread-turn-changes oxe-s-sidebar-calm thread-release-1620 thread-background-status thread-stop-task thread-background-projection oxe-q-live-line thread-subagent thread-sidebar-row thread-navigation-status thread-scroll thread-sidebar-pending-requests oxe477-approval-carousel thread-dock-requests thread-approval thread-pending-response thread-request-registry thread-requests thread-stream-ownership thread-live-stream thread-stream-targets thread-delta.test oxechat-perf-frontend-proof thread-stream-projection thread-crash-resume thread-event-reducer thread-faults thread-late-tool-result thread-history.test thread-stream-replay f5-reasoning-actions thread-terminal-status thread-interrupted-tool fold-summary-text thread-media-window media-gallery-and-pr-tracker oxe375-mcp-typing thread-tool-step-names thread-timeline-model thread-timeline-disclosure oxechat-glossary
node node_modules/@playwright/test/cli.js test thread-activity-lifecycle.spec.ts thread-events.spec.ts thread-plan-review.spec.ts thread-approval-card.spec.ts thread-view.spec.ts --workers=1
node node_modules/@playwright/test/cli.js test --config playwright.visual.config.ts thread-states.spec.ts --workers=1 --update-snapshots=none
$env:OXE_TIMELINE_12K='1'
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts perf-benchmark.spec.ts -g 'events, scroll' --workers=1
$env:OXE_CHAT_BENCH='1'
node node_modules/@playwright/test/cli.js test oxechat-stream-perf.spec.ts --workers=1
```

## Integração autorizada

O pacote cumulativo desta rodada contém `timeline.patch` baseado em v1.6.22. Não reaplicar o pacote de 1.6.20. Conferir o SHA-256, usar uma candidata limpa e validar `git apply --index --check timeline.patch` antes de `git apply --index timeline.patch`. Conferir o diff e repetir os testes na candidata. Para reversão local imediata, validar `git apply -R --index --check timeline.patch` e reverter com `git apply -R --index timeline.patch` apenas antes de alterações subsequentes. Preservar as mudanças paralelas em erros compactos, primeiro turno e desempenho de provedores, em especial no orquestrador, projeção, fixtures e contratos de IPC. Nenhum merge ou publicação está incluído.
