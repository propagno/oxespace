# Sistema alvo e responsabilidades

Manter React, CSS Modules, tokens gerados, Radix e Compose. Compartilhar significado e critério de aceite entre plataformas. Cada uma mantém a implementação que respeita sua entrada e acessibilidade.

|Responsável|Fonte e saída|Limite e exemplo canônico|
|---|---|---|
|Marca e produto|[Identidade](OXESPACE_VISUAL_IDENTITY_SPEC.md), DESIGN.md e src/design/brand.ts|Aprovar Ramo, esquemas e ritmo. Corrigir divergências antes de gerar catálogo|
|Fundação|src/design/tokens e modo → CSS e adaptadores de editor/terminal|Primitivo fornece valor, papel semântico fornece intenção. Criar papel de componente só para variação recorrente impossível de representar hoje|
|UI base|src/ui, campos, Button, IconButton e overlay|Isolar Tooltip abaixo de Button. Dialog pode consumir Button. Manter exports públicos e impedir retorno cíclico|
|Composições|Settings, grupos de menu, estrutura de painel e lista|Modelo de linha com label, controle, descrição opcional, aviso e erro associados. Escopo e política de salvar pertencem à tela|
|Domínios|Workspace, revisão, threads, MCP, dados e terminais|Conservar estados e atalhos do domínio. Compor disclosure, status e ações comuns sem unificar árvore, diff e log em um componente universal|
|Companion|Compose e tema Android|Mesmos termos, prioridade e riscos. Medir texto e área disponível antes de escolher Row ou Column|
|QA e mantenedores|Fixtures, índice gerado e [gates](UI_QUALITY_GATES_SPEC.md)|Estado demonstrável por link e cenário executável|

## Contratos de composição

- Uma ação primária por decisão. Na aprovação, permitir negar e inspecionar com destaque suficiente. Estados de processo em texto e sinal redundante, metadados em segundo plano. Alertas próximos do objeto. Reservar toast para resultado transversal e evitar duplicar no log.
- Densidade modifica altura, intervalo e área de toque, preservando tipo, contraste e ordem. Reaproveitar opções existentes. Compacta para ponteiro, confortável para leitura, alvo de toque por modalidade. Se uma ação deixa de caber, mover secundárias para overflow nomeado antes de reduzir o conteúdo essencial.
- Ícones por intenção nos controles recorrentes. Registrar simbolo, label localizado, tamanho atual e exceções de logo junto ao exemplo. Centralizar apenas conflitos reais, sem wrapper para cada import.
- Timeline mantém autor, turno, plano, artefatos, subagentes, diffs e cartões de terminal como estruturas especializadas. Trabalhos concluídos podem recolher. Pedido pendente, erro e cancelamento ficam descobertos. Preservar âncora de leitura e botão para saltar ao fim. Tool, argumentos e resultado pertencem ao mesmo evento, com segredo omitido. Medir listas longas antes de virtualizar.
- MCP separa descoberta de autorização. Pesquisar nome, servidor e descrição. Filtrar domínio, confiança, habilitação e disponibilidade. Linha curta com origem e risco, inspeção de schema e exemplos sob demanda, log por execução, decisão vinculada ao efeito. Testar com servidor bloqueado e filtro ativo. O índice de UI não substitui o catálogo de capacidades do backend.

## Showcase vivo

Aproveitar e2e/visual/design-system.spec.ts e o catálogo do projeto. Associar a cada export estável uma fixture tipada, exemplo incorreto comentado, regra e consumidor. Gerar índice com caminho, props, tokens, estados, teste e revisão em CI. Publicar internamente só exemplos sem dados pessoais. Falhar referência órfã. Reusar a fixture em screenshot e no recurso consultável do [contrato](AI_UI_IMPLEMENTATION_CONTRACT.md). Migrar um consumidor por vez, mantendo adaptador até o último uso e retirando-o após paridade.

## Compatibilidade com os trabalhos paralelos

Consultados no diretório de trabalho durante a auditoria, ainda fora do commit base. O [sistema da thread](../agent-execution-timeline/THREAD_DESIGN_SYSTEM.md) propõe aliases locais tl-body, tl-action, tl-meta e tl-code. Tratar como intenções de leitura. Preservar tamanho do leitor e código, peso de ação e números tabulares. Só materializar alias repetido com variação própria. O titular dos estados continua sendo o modelo de eventos da [especificação](../agent-execution-timeline/THREAD_PRESENTATION_SPECIFICATION.md). Cobrir abertura de detalhes de subagente sem perder a posição do turno pai.

A [análise de integração MCP](../mcp/MCP_TIMELINE_INTEGRATION_SPEC.md) registra correlação incompleta entre solicitação, decisão, execução e efeito. Mostrar resultado desconhecido quando faltar confirmação. Não converter ausência de evento em sucesso. Associar aprovação, execução e inspeção pelo identificador definido na camada técnica. Não deduzir vínculo só pelo horário. Confrontar [registro proposto](../mcp/MCP_CAPABILITY_REGISTRY_SPEC.md) com a busca e distinção servidor/tool. A foto [connections](evidence/desktop/connections.png) prova o catálogo de servidores. O filtro especial de McpToolPickerPopover.tsx:106 impede inferir cobertura do servidor global próprio. Não se validou cadeia MCP ao vivo.
