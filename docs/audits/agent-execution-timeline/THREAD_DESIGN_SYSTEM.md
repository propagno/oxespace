# Design System da thread

Proposta para a superfície de conversa e execução do OxeSpace. O texto da conversa define a coluna de leitura. Toda atividade inserida nela deve responder ao que aconteceu, onde e com qual resultado. A saída técnica fica em detalhe. Uma decisão pendente merece controle próprio, inclusive quando a conversa sai do campo de visão.

## Reaproveitamento e tokens

A base existente está em `src/styles/tokens.generated.css:9-35,47,92-145,210-263`. Usar o sistema de origem dos tokens e escopo da thread, preservando o arquivo gerado. Os aliases abaixo são propostas locais. Manter a preferência de leitura em `src/components/Threads/ThreadView.css:25`. As regras semânticas seguem [UI-01 a UI-16](THREAD_PRESENTATION_SPECIFICATION.md).

|Alias proposto|Valor inicial ou vínculo existente|Aplicação|
|---|---|---|
|--tl-body|--thread-reader-font-size com fallback atual de 15 px, --weight-regular, entrelinha 1,65|Mensagem e parágrafo. Título de seção 1,12 em, --weight-semibold, entrelinha 1,35.|
|--tl-action|--fs-sm, --weight-medium, --leading-normal|Alvo e ação principal, perguntas e decisão. Aceitar quebra de linha.|
|--tl-meta|--fs-xs, --weight-regular, --leading-snug|Duração, horário, origem e contadores tabulares. Reservar --fs-2xs para metadado redundante.|
|--tl-code|--font-mono e --thread-code-font-size, --leading-normal|Comando, diff e saída. Código inline acompanha o leitor. Não aplicar monoespaçada à conversa inteira.|
|--tl-gap-turn / --tl-gap-block|--space-6 / --space-3|Separar turnos por 24 px e blocos por 12 px no contêiner, sem margens duplas.|
|--tl-gap-row / --tl-gap-icon|--space-1 / --space-1-5|4 px entre ações e 6 px entre ícone e texto.|
|--tl-pad / --tl-gutter|--space-3 / --space-6|Padding de cartões e margem horizontal da coluna. Reduzir gutter para --space-3 em célula estreita.|
|--tl-row-min|--row-1, 28 px na base|Altura mínima de uma ação. Cresce com texto e zoom. Controles de toque ampliados.|
|--tl-stroke / --tl-corner|1 px --bd-subtle / --radius-md|Contorno apenas em decisão, evidência ou erro. --radius-sm para código e controles internos.|
|--tl-surface / --tl-detail|--surface-canvas / --surface-sunken|Prosa sem card externo. Detalhe técnico em superfície recuada. Decisão em --surface-raised.|
|--tl-focus|2 px --focus-ring|Anel contínuo, compensar offset em recortes. Não substituir por cor de destaque.|
|--tl-motion|--duration-fast e --ease-standard|Chevron e hover. Sem alteração animada de altura em streaming. Respeitar redução de movimento do SO e do aplicativo.|
|--tl-output-max|min(40vh, 20rem)|Altura para detalhe paginado, com região de rolagem focável. Um só scroll horizontal por bloco.|

## Vocabulário dos estados

O texto localizado é o significado principal. Usar StatusSignal quando houver variante compatível, ícone Lucide de 14 px para estado, 12 px para chevron e 16 px para ação primária. Ícone decorativo fica oculto da árvore acessível. Spinner substitui o ícone na mesma caixa durante atividade, com texto de estado fora da animação.

|Estado normalizado|Sinal sugerido|Texto e papel cromático|
|---|---|---|
|Pendente / em fila|Relógio|Aguardando envio / Na fila, --tx-secondary|
|Executando / transmitindo|Indicador em movimento limitado|Em execução / Recebendo resposta, --intent-info-fg|
|Aguardando / em nova tentativa|Relógio ou refresh|Aguardando resposta / Tentando novamente, --intent-info-fg|
|Aprovação / bloqueado|Mão ou cadeado|Precisa da sua decisão / Bloqueado, --intent-warning-fg|
|Concluído|Check|Concluído, --intent-success-fg no sinal e texto primário no resultado|
|Falha / timeout confirmado|Alerta|Falhou / Tempo excedido, --intent-danger-fg|
|Cancelado / interrompido|Quadrado|Cancelado / Interrompido, --tx-secondary. Preservar alerta de efeito incerto.|
|Desconhecido|Interrogação|Resultado não confirmado, --intent-warning-fg|

## Composição e contratos

|Primitiva proposta|Dados obrigatórios|Variantes, composição e reuso|
|---|---|---|
|ConversationMessage|key, role, phase, conteúdo autorizado, delivery|Usuário, comentário, final, parcial. Reaproveitar ThreadMessageRow e ThreadMarkdown. Anexos abaixo da autoria. Rodapé reservado para ações.|
|ExecutionRow|key, operação, alvo seguro, estado, ações permitidas|Exploração, comando, MCP, alteração, compactação, agente e retry. Uma coluna de sinal, conteúdo flexível e metadado final. Eliminar decisões por nome nativo de ToolStep.|
|DisclosureGroup|key, título, contagem, gravidade, childrenIds, expanded|Exploração, lote de testes, trabalho por turno e filhos. Usar Button e aria-expanded ou details nativo com summary único. Não misturar dois controles de abertura.|
|EvidencePanel|ownerId, tipo, versão ou indisponibilidade, estado de carga|TerminalOutput, ThreadPatch, mídia e artefato. Vazio, carregando, parcial, pronto, indisponível e erro. Preview por demanda e aviso de truncamento.|
|DecisionCard|requestId, geração, escopo, risco, opções, estado|ThreadRequestCard em linha e acesso fixo sincronizado. Recusa e aceite distintos. Espera de confirmação desabilita novo envio. Histórico sem controles ativos.|
|PlanProgress|planId, revision, steps|ThreadPlan e dock com fonte comum. Fração apenas para total conhecido e não nulo. Exibir passo atual por texto.|
|StatusRegion|ownerId, fase, texto seguro, capacidade de cancelar|ThreadLiveActivity, conexão, fila e espera, com ThreadAnnouncer como coordenador de anúncios.|
|TurnOutcome|turnId, resultado, efeitos, solicitações, tempos opcionais|ThreadFailureCard, interrupção ou resumo concluído. Ações secundárias após mensagem principal.|
|InspectorPane|threadId, cursor, filtro, seleção|ThreadEventsPanel associado à entidade. Seq e tipo visíveis, campos técnicos permitidos sob expansão.|

### Ordem de leitura

1. Solicitação, anexos, origem e estado de entrega.
2. Comentários e atividades na ordem de compromisso, com introdução de plano ou artefato no ponto de criação. Resumo autorizado usa título secundário e expansão.
3. Intervenção no ponto de bloqueio e atalho persistente com contagem. Se houver vários pedidos, navegar sem mover a linha de origem e sem duplicar foco de resposta.
4. Resposta final, mudanças confirmadas, duração e resultado. Em erro, mensagem e recuperação precedem o diagnóstico. Filho ainda ativo conserva sinal próprio.

### Adaptação e aceite

- Referir a largura da célula, inclusive em grade. Acima de 760 px centralizar a medida de leitura. Entre 481 e 760 px permitir quebra dos metadados. Até 480 px mover metadados para a linha seguinte e empilhar decisões. Caminho longo pode abreviar trechos intermediários se a versão completa estiver acessível por teclado. Em aprovações, garantir leitura integral antes de aceitar.
- Hover usa --fill-hover. Focus-visible mantém anel e revela as mesmas ações. Toque não depende de hover. Estado pressionado usa --fill-pressed. Disabled conserva texto e motivo compreensível. Evitar ação crítica apenas por atalho. Enter e Espaço alternam disclosure, Escape fecha painel transitório e devolve foco.
- Validar temas light e dark, inclusive superfície alternativa, com pares computados em estado normal, foco, hover, seleção e erro. Metas de projeto de 4,5:1 para texto corrente e 3:1 para sinal e foco contra o fundo. Verificar separadamente modo de alto contraste, fontes ampliadas e animação reduzida. Nenhum resultado medido é pressuposto.
- Capturar regressão em largura de célula 320, 480, 760 e 1200 px, zoom 100% e 200%, pt-BR e en, com relógio e dados fixos. Incluir Markdown incompleto, estado desconhecido, falha, nova tentativa, diff grande, aprovação com alvo extenso e múltiplos filhos. Comparar árvore acessível e geometria da mesma operação por provider, ignorando apenas marca, dados e capacidades legitimamente distintos.
- Aprovar quando não houver sobreposição, ação sem nome acessível, foco perdido, corte de alvo crítico, progresso inventado ou scroll horizontal da conversa. Bloco de código ou diff pode rolar internamente. Registrar falhas de contraste computado separadamente das diferenças de imagem.
