# Arquitetura atual da execução em Thread Mode

**Escopo.** Desktop Electron, versão 1.6.14, HEAD destacado em `585f88d7522266339249a00b0f0dd56cfaf09975`, com alterações locais, inclusive no orquestrador, IPC, contratos, runtime e Codex. Os números apontam para essa árvore de trabalho. A análise segue os caminhos chamados pelo produto. Os diagramas são rastreamentos estáticos de runtime, sem afirmar que houve uma sessão real autenticada. O fluxo principal é estruturado, mas preserva uma projeção mutável. A ordem observada no banco representa posições na projeção, não a ordem integral dos frames recebidos.

Convenções de caminho para as referências abaixo

- **C/** representa `electron/main/services/conversation/` e **V/** representa `src/components/Threads/`.
- **O** representa `C/thread-orchestrator.ts`, **H** representa `C/thread-history.ts` e **A** representa `C/thread-orchestrator-helpers.ts`.
- **K** representa `C/kernel/event-reducer.ts`, **IPC** representa `electron/main/ipc/thread.ipc.ts` e **T** representa `shared/types/thread.ts`.
- Os nomes em código nesta página identificam contratos existentes. O [inventário](EVENT_INVENTORY.md) distingue os eventos da aplicação dos eventos nativos.

## Caminho dos dados

```mermaid
flowchart LR
    V[ThreadView] --> P[preload]
    P --> I[IPC thread.send]
    I --> O[ThreadManager / ThreadOrchestrator]
    O --> Q[Fila e operações]
    O --> F[createThreadManager / fábrica]
    F --> A[Adapter + processo da CLI]
    A --> D[Decodificação de linhas e protocolos]
    D --> E[ThreadEvent]
    E -->|delta| B[ThreadDeltaStream]
    B -->|texto ao vivo| L[Buffer do renderer]
    B -->|lote| R[applyEvent]
    E -->|demais| R
    R -->|pedido| X[ThreadPolicy + registry]
    X -->|resposta| A
    R --> K[reduceThreadEvent + efeitos]
    R -->|contexto custo localização conexão| M[Metadados]
    K --> H[ThreadHistory / SQLite]
    M --> H
    Q --> H
    H -->|janela ou diferenças| S[Store e cache]
    S --> V
    L --> V
    V --> U[Timeline builder e janela virtual]
    N[Histórico nativo] -->|importação paginada| H
```

```mermaid
sequenceDiagram
    actor U as Pessoa
    participant V as ThreadView
    participant O as Orquestrador
    participant H as Histórico
    participant A as Adapter
    U->>V: Enviar texto e anexos
    V->>O: send via IPC
    alt ocupada ou iniciando
      O->>H: enfileirar
    else turno normal
      O->>H: operação, turno e mensagem de usuário
      O-->>V: aceite local
      par início do ambiente
        O->>O: baseline e checkpoint
      and conexão
        O->>A: preflight e start se necessário
      end
      O->>A: send
      loop atividade
        A-->>O: evento normalizado
        opt texto incremental
          O-->>V: chunk com offset
        end
        O->>H: redução e gravação
        H-->>V: releitura após notificação de mudança
        opt intervenção
          U->>V: responder
          V->>O: requestId e decisão
          O->>A: validar e encaminhar
        end
      end
      A-->>O: completed
      O->>H: estado e pendências
      O->>O: finalizar diff e checkpoint se aplicável
      O->>O: avaliar drenagem ou failover
    end
```

A seta de retorno do histórico abrevia uma notificação do main seguida de leitura iniciada pelo renderer. O desenho omite comandos imediatos e a resposta automática da política. Um aceite do IPC pode anteceder uma recusa de autenticação. A mensagem não prova recebimento pelo agente.

## Responsabilidades e limites

| Etapa e evidência | Entrada → saída e dependências | Autoridade, falhas e concorrência |
|---|---|---|
| Composição, V/ThreadView.tsx:437–469,779, electron/preload/api.ts:69, IPC:521–523 | Texto, marcadores e IDs de anexos → sendTyped/send ou steerTyped/steer. IPC valida texto e lista de até oito IDs | A linha outgoing é local e transitória. O marcador diferencia a origem. Uma submissão e a orientação de um turno em andamento têm semânticas distintas |
| Thread, C/thread-manager.ts:26, O:357–417 | A classe herda send. Origem, configuração, anexos e contexto → comando imediato, fila ou recordTurnStart e save | starting e busy reservam antes de awaits. Bloqueia conflito com CLI ou configuração. Aguarda finalização. Promise.race separa aceite de execução. Falha ao preparar libera reserva. Risco residual de gravação entre recordTurnStart e o segundo try, fora do tratamento de falha de lançamento |
| Lançamento, O:418–452,919–936, A:346–395 | Baseline, preflight, conexão, perfil e sessão nativa → adapter.start, send e transições sent e acknowledged | Reutilização condicionada a canReuse e sessão disponível. Supervisor controla espera após falha. Encerra adaptador e normaliza exceção. Stop durante lançamento é lembrado, verificado e pode produzir interrupted |
| Integração, C/thread-runtime.ts:30–38,77–124,140–143 | Provedor, diretório, conta, regras MCP e acesso → fábrica de três adapters e AgentProcessTransport | Política de organização, ambiente por conta e permissões do provider são dependências de execução. Erro libera vínculo MCP. Erro de autenticação invalida conta em cache |
| Transporte e parser, C/process-transport.ts:150–198,240–264, C/json-lines.ts:2–30,72–80 | stdin escrito por linhas e stdout em buffers → JSON objeto. stderr tem canal diagnóstico distinto | Limita tamanho de linha, rejeita JSON inválido, array e objeto ausente. Fila de entrada acima de 1 MiB recusa nova escrita. Isso não demonstra controle de vazão de saída até a UI |
| Normalização, T:5,609–699, A:375–387, O:710–719,750–780 | Callback do adapter → ThreadEvent → filtro, contexto, custo, localização, sessão, pedido ou reducer | Callback confere propriedade do adapter e captura geração. applyEvent trata contexto, custo e localização antes do teste de geração. Risco residual se chegar evento obsoleto pelo mesmo dono. Falha de leitura elimina adapter. storeContext e storeCost capturam exceções amplamente, inclusive possíveis erros de escrita |
| Kernel, K:78–114,145–232, O:783–805,863–900 | Snapshot e evento com relógio, contagem de pendências e flags → mutação em memória, intervalo de escrita e efeitos antes/depois | ThreadOrchestrator coordena I/O. Diferentes efeitos e escrita não formam uma transação única. Preserva solicitações de tarefas de fundo ao concluir o turno. Executa failover após falha, antes da microtask de drenagem |
| Entrega ao vivo, C/thread-delta-stream.ts:3–8,37–84, O:71–76,710–719, IPC:254 | delta por mensagem → chunks com offset para janelas e lote para reducer | Temporizadores nominais de 16 e 80 ms, flush antes de outro tipo. Concatena por ID, inclusive em sequência A/B/A, sem guardar intercalação original. Falha do listener é tolerada. Uma queda antes do commit pode perder texto já visto |
| Persistência e sincronização, H:55–61,123–171,414–475, O:265–300, IPC:361–365 | Snapshot → SQLite → ThreadSnapshot ou ThreadDelta com seq, epoch e revision, T:699–718 | Estado persistido governa releituras. Reset se época divergir, cursor futuro, legado sem cursor ou mais de 500 linhas alteradas. Paginação nativa pode mudar época |
| Estado visual, src/app/threadChangeSync.ts:11–29, src/store/thread.store.ts:146–154,395–420, src/store/threadDelta.ts:11–28 | Mudanças agrupadas por thread → refresh via diferenças ou leitura de janela | Cache é derivado. applyThreadDelta rejeita sequência com buracos ou contagem divergente. A diferença pode ser desligada em localStorage. Ver também o canal rápido abaixo |
| Projeção, V/ThreadView.tsx:291–299,669–699,778 | Eventos, modo, busca, pedidos e dobras → createThreadTimelineBuilder, fold e flatten → ThreadTimelineWindow e ThreadTimelineEntry | Identidade da janela depende do ID da thread. Seleção e expansão influenciam o que se vê. Não se pode reconstruir a execução pelo DOM virtualizado |

## Semântica que chega à thread

Claude decodifica stream-json com mensagens parciais em C/claude-conversation.ts:128,154–155. Codex liga stdout ao AgentRpcPeer do app-server em C/codex-conversation.ts:136–143. Antigravity usa o peer com notificações e requisições do host, C/antigravity-conversation.ts:147–149,197–227. Portanto stdout é o transporte de mensagens estruturadas. Neste caminho não há reconstrução principal por captura de tela, ANSI ou leitura de prompts de PTY. O terminal de projeto, o MCP e a conversa lateral são dependências ou fluxos distintos. A lateral, por exemplo, usa sideId e envia eventos ao solicitante em IPC:344–349. Há tratamento textual secundário, por exemplo na sumarização de saída anterior em C/fork-context.ts:14–18,56–64.

**Perda e identidade.** O contrato do adapter entrega a união T:609–676, sem envelope obrigatório em cada callback. O envelope persistido é construído depois da redução em H:456–464 e C/thread-event-envelope.ts:42–59, schemaVersion 2. O kernel procura mensagem por ID e papel para concatenar texto. Acima de 262.144 unidades UTF-16, slice descarta o restante sem marcar truncamento nesse ramo, inclusive com possibilidade de cortar um par substituto. O limite incide em dois lugares, no lote e em K:190–198. Não equivale a um limite de bytes. O canal live não envia o chunk que cruza o teto. Um delta repetido que transpõe o adapter não contém offset de origem para deduplicação no kernel. O offset do renderer só protege a reconciliação do texto já processado.

**Concorrência e conclusão.** K:205–220 procura type e id retroativamente sem exigir turnId nem agentId. Em ferramentas, C/kernel/tool-call-machine.ts:10–24 preserva estados completed e failed e permite esclarecer unknown. A fusão ainda admite outros campos do evento tardio. Se IDs forem reutilizados em turnos diferentes, o resultado anterior pode receber conteúdo novo. K:139–188 altera o status do turno somente quando running, mas também atualiza o status da conversa e anexa completed. Dois terminais contraditórios que cheguem ao reducer podem, portanto, divergir. Isso não demonstra que um adapter real envie ambos. Ferramentas em curso sem resultado viram unknown. Já os arquivos de turn-diff são marcados conforme êxito do turno, inclusive failed na interrupção, o que não prova o efeito de cada arquivo. O:470–474 e 551–558 separam interrupção do processo e orientação no turno.

**Escala.** O main carrega todos os eventos em leitura fria e todas as linhas de turnos mesmo nas leituras incrementais (H:55–61,167–180). K:182 usa uma busca interna de resoluções para cada aprovação, quadrática no pior caso. A janela padrão de 250 eventos e o cache protegem parte da apresentação, sem demonstrar latência estável em 10 mil eventos. Priorizar o teste com resolução tardia de um pedido antigo, que maximiza o sufixo revisitado em H:418–430.

**Intervenção.** A:323–335 avalia request, anexa política e registra callback com expiração para respondRequest. O:801–813 agenda a política automática depois do anúncio para acomodar a dupla request e approval do Claude. K:62–72,201–204 tenta não exibir espera quando a decisão é automática. Na conclusão, O:783 e K:174–184 preservam requests ligados a tarefas por taskId, mas encerram as entradas legadas approval ainda sem resolução. Assim, contar só approval não expressa todas as intervenções vivas. Uma projeção deve consultar as pendências atuais mesmo fora da janela carregada.

**Projeção incremental.** V/threadLiveText.ts:12–72 possui assinatura compartilhada com contagem de consumidores e limpeza no último desmontar. Filtra primária e secundária no renderer, agrega por frame e reaplica texto que ainda supera a leitura durável por src/store/threadLiveStream.ts:26 em diante. Descarta caudas fora de running ao aplicar. O mapa produced guarda o snapshot que o próprio fluxo gerou para evitar recursão. Não recebe a mesma poda por ID que tails no código inspecionado. Trocar repetidamente de conversa sem zerar os consumidores pode reter snapshots. É risco de memória, sem medição de heap. O indicador de aprovação pode trocar o caminho rápido pela atualização persistida.

## Persistência, reconstrução e retomada

Base relacional em `electron/main/db/migrations/` com 053_threads.sql:1, 054_thread_history.sql:3, 055_thread_operations.sql:3,19 e 056_thread_checkpoints.sql:4. As fontes têm autoridades diferentes.

| Fonte | O que recupera | Limite verificado |
|---|---|---|
| conversation_threads, conversation_events, conversation_turns | Cabeçalho, mensagens materializadas, eventos e turnos. read e readWindow migram JSON legado quando history_version é falso, H:55–61,123–130 | history_version 1 em H:475 indica formato de armazenamento. A leitura dos eventos usa JSON.parse, sem validar cada payload contra uma versão do contrato nessa etapa |
| conversation_event_envelopes e conversation_operations | Metadados por seq e ciclo de operações, H:362–402,428–466 | UPSERT por thread e seq preserva event_id anterior da posição. A gravação pode deletar a cauda. Atualizar um item antigo reavalia o sufixo. Não há histórico integral de versões nesse conjunto |
| conversation_artifacts | Patches separados, SHA-256 sobre conteúdo armazenado, origem e truncamento, H:14–15,441–455, O:281–283 | Apenas os primeiros 100 arquivos por evento tool ou turn-diff sobrevivem a slice nesse ponto. Patch limitado a 512 KiB e total a 64 MiB por thread. Estouro de bytes é sinalizado. Não há contagem do excedente de arquivos neste ramo |
| conversation_native_history | Página de mensagens de sessão importada, H:339–353, A:111–124, O:287–300 | INSERT OR IGNORE de message, com cursor. Não substitui eventos de ferramentas não importados |
| Checkpoints | Evidência para desfazer mudanças de arquivos, C/thread-checkpoints.ts:457,592, O:423–428,779–781 | Não restaura a memória do processo nem o stream de tokens. Operações abertas na queda são tratadas separadamente |
| Requests e autorização | Registro vivo por thread, callbacks e concessões locais, C/thread-request-registry.ts:41–62, C/thread-policy.ts:59,127–139 | Uma linha no histórico não autoriza responder sem execução viva. O registro pode divergir temporariamente da janela |

H:418–475 transaciona escrita das linhas de histórico, mas O:795–797 executa efeitos externos antes e depois. Portanto há consistência local da transação e janelas de incerteza entre cliente, SQLite e processo externo. O banco é a referência local persistida da conversa, sem constituir fonte única para provar o efeito externo, reproduzir cada evento ou restaurar autorizações. Preservar a projeção para leitura rápida e separar futuras preferências de expansão por pessoa, thread e identidade estável do item. Preferências antigas não devem esconder intervenções novas.

```mermaid
flowchart TD
    B[Construção do orquestrador] --> S[runStartupRecovery]
    S --> C[Marcar checkpoints abertos como falhos]
    S --> T[Selecionar conversas voláteis]
    T --> V[settleVolatileThreadSnapshot]
    V --> R[Pedidos cancelados e ferramentas incertas]
    V --> Q[Fila sem reenvio automático]
    V --> P[Salvar e reconciliar operações abertas]
    P --> W[Janela durável]
    W --> A{Evidência nativa disponível?}
    A -->|sim| O[Conferir sessão e turno antes de incorporar]
    A -->|não| U[Resultado desconhecido e decisão explícita]
```

| Situação | Caminho e resultado estático | O que fica em aberto |
|---|---|---|
| Fechamento normal | O:683–707 descarrega deltas, interrompe timers, aguarda finalizadores, trata busy, encerra adapters e invalida pedidos | Não garante que o processo remoto desfez uma ação |
| Reinício ou crash | O:143–150, A:38–89 e C/thread-recovery.service.ts:11–51 tratam conversas voláteis. Turno running vira interrupted, ferramenta em curso e arquivo afetado ficam unknown, subagente running é interrompido, pedido pendente é cancelado com connection-lost e envio incerto na fila vira unknown | O estado externo precisa de confirmação. C/thread-crash-recovery.ts:45–66 registra continued antes de aguardar o novo envio. Em recusa, o item pode sair da lista de opções mesmo sem retomada |
| Troca de thread ou workspace | src/store/thread.store.ts:153–185 guarda seleção, cache e raiz sincronizada. O:69–80 mantém estado principal por ID. V/threadLiveText.ts:54–63 seleciona janelas ativas | A troca visual não comprova parada do agente. Testar isolamento com duas janelas, troca rápida e evento atrasado |
| Troca de provider ou conta | C/provider-failover.ts:126–133,154–161 e C/thread-account-failover.ts:21–54,62–85 separam sessão reutilizável de continuação por contexto em nova geração. O aviso de troca é codificado como tool modelSwitch | O rótulo de ferramenta não significa uma chamada real. A continuação não preserva capacidade de restaurar a sessão nativa em outro provider |
| Queda e reconexão | O:767–775 atualiza conexão com close e nativeSignal, A:360–394 verifica cooldown e liga nova instância. O:303–313 e C/thread-observe.ts:34–75 verificam sessão, geração e turno, podendo usar reader para recuperar saída quando há evidência | Observe pode retornar unknown. O fechamento da conexão, isoladamente, não comprova o resultado nem resolve todas as pendências |
| Retomada explícita | O:640–648 serializa recover com configuração e chama applyNativeRecovery. A:346–347 fornece nativeSessionId ou origem de fork ao start. C/codex-conversation.ts:376–410 distingue atividade e resultado confirmado | Retomar transporte, reconciliar resultado e importar páginas são ações independentes. Ver [compatibilidade](PROVIDER_COMPATIBILITY_MATRIX.md) |

**Retenção.** C/thread-retention.ts:4–8,19–36 aplica 30 dias a operações completed, failed ou cancelled e a checkpoints além dos 20 mais recentes por thread. A rotina não remove nessa passagem eventos, artefatos ou operações unknown. C/thread-permissions.ts:40,134–150 define corte de 180 dias para a auditoria. O:142–152 tenta podar ambos ao iniciar e repete a limpeza de operações e checkpoints a cada 24 horas. Não há prova de purga efetiva em uma instalação específica. Confirmar separadamente logs externos, backups e transcrições mantidos pelas CLIs.

## Segurança e decisão humana

| Superfície | Controle comprovado | Risco e verificação necessários |
|---|---|---|
| Ações de shell, arquivos, MCP e rede | C/thread-policy.ts:70–122 combina organização, regras, HTTP, acesso e grants. C/kernel/permission-policy.ts:375–450 avalia MCP, comandos e caminhos. C/thread-runtime.ts:86–114 aplica restrições ao configurar MCP | As decisões dependem de pedidos efetivamente encaminhados e do modo do agente. Verificar cada provider com ambiente descartável e negações observáveis. A existência do cartão não prova bloqueio de efeitos externos |
| Resposta | IPC:587–596, O:530–547, C/thread-request-registry.ts:23–26,44–88,104–126 verificam execução, geração quando informada, proteção de instruções, respostas concorrentes, perguntas e expiração. O caminho compatível pode usar adapter.approve | Exigir geração listada e validar autorização novamente na decisão. A via respond de IPC passa ID e resposta sem geração listada. Não foi demonstrada execução indevida. Confirmar expiração concorrente, negação imperativa e decisão repetida |
| Auditoria | O:543–547 e C/thread-policy.ts:143–154 registram decisão humana ou automática após o encaminhamento. C/thread-permissions.ts:134–146 insere e consulta thread_audit | Falha de auditoria é capturada silenciosamente. Decisão aplicada pode não deixar registro completo. Vincular intenção e resultado por ID e sinalizar falha sem repetir a operação |
| Segredos, cabeçalhos e saída | C/thread-failure.ts:9–12 mascara padrões de erro, C/fork-context.ts:14–18 remove ANSI e mascara texto. O runtime prepara credenciais MCP pelo ambiente em C/thread-runtime.ts:77–88 | Proteção localizada. H:299–305,441–456 serializa conteúdo e devolve payload truncado ao debug. V/ThreadEventsPanel.tsx:86–87 usa pre, que não mascara o texto. C/thread-portable.ts:49–63 inclui artefatos e filtra session, sem mascaramento geral nessa operação. Truncar ou escapar HTML não garante sigilo |
| Entrega entre janelas | IPC:254 transmite chunks a todas as BrowserWindows não destruídas. V/threadLiveText.ts:54–63 filtra por thread somente no renderer | Superfície de distribuição maior que a vista ativa. Verificar escopo de confiança e assinatura antes de emitir. Não se comprovou leitura por destinatário indevido |
| Markdown, links e HTML | V/ThreadMarkdown.tsx:462–468,665–691 sanitiza a árvore e diferencia links externos, locais e referências. src/lib/externalLinks.ts:35–42,120–121 filtra protocolos. V/markdownImage.ts:8–23 restringe imagens. V/ThreadMath.tsx:43–66 usa trust false e sanitização. V/ThreadMermaid.tsx:90–101,183 usa modo strict e DOMPurify | Controles reduzem superfície de XSS. Validar worker e caminho síncrono, markup incompleto, rotas locais e URLs adversas. Não foi feita demonstração de XSS nem certificação de ausência |
| Texto não confiável, ANSI e injeção indireta | C/thread-context-sources.ts:39–43,221–260 e C/side-chat-context.ts:46–50,93–101 limpam parte do contexto antes da reutilização | Conteúdo de ferramenta pode ainda conter instruções persuasivas. Manter proveniência, exibir controles de forma inerte, separar dados de autoridade e nunca inferir consentimento de texto. Testar canários sintéticos em chunks separados, UI, IPC, exportação, logs e banco |

Não houve leitura de credenciais, inspeção de prompts privados ou coleta de conteúdo de usuários para construir esta página. Os achados tratam caminhos de dados e controles. Para o desenho normativo, ver [arquitetura proposta](TARGET_ARCHITECTURE.md) e [estratégia de testes](TEST_STRATEGY.md).
