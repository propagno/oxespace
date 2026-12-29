# Mapa de superfícies

O mapa agrupa 32 famílias por tarefa. Para gerar os índices do desktop a partir da raiz da worktree, execute `node docs/audits/visual-ux/data/inventory.cjs`. Um diretório de saída opcional permite comparar revisões sem sobrescrever uma coleta anterior.

O [índice técnico](data/components.tsv) inclui o caminho, o grupo do diretório, o símbolo, a linha, as tags JSX, os indícios de estado, os tokens lidos no módulo, os papéis e as teclas. O [registro de menus](data/menus.tsv) inclui chamadas em arquivos TS. O [catálogo](data/catalog.tsv) conta usos JSX e exemplos diretos em DesignSystem. As contagens históricas de 954 registros e 468 arquivos usavam outra metodologia e não são metas de cobertura.

Um símbolo pode produzir várias telas. Código sem JSX, importações com apelidos e usos indiretos por composição exigem revisão manual. TooltipProvider, TitleTooltips e Toaster dependem do host do aplicativo. SidebarFooter também é importado com apelido. O gerador atual cobre o renderer e os catálogos en e pt-BR. Os levantamentos de Android e de estilos são históricos e independentes.

**Escopo**. Revisão estática de todas as famílias. A coluna de risco é uma hipótese a verificar ou critério de projeto, salvo problema demonstrado na [análise de gaps](UX_GAP_ANALYSIS.md). Renderização, estados transitórios, comportamento assistivo e execução externa são não verificáveis neste inventário quando faltam sessão, fixture, dispositivo ou captura específica. Ver [matriz de rastreabilidade](UX_TRACEABILITY_MATRIX.md) para o subconjunto com evidência adicional. “NV” no Android significa que não foi demonstrada equivalência funcional com a superfície desktop. Onde há referência Android ela identifica somente código correlato em mobile/android/app/src/main/java/com/oxespace/mobile. Janela estreita do Electron não equivale ao app Compose.

|ID e grupos do índice|Função, padrão e estados a examinar no desktop|Android correlato ou NV|Risco a testar e recomendação de interação|
|---|---|---|---|
|01 App.tsx, main.tsx, app, i18n, Startup|Inicialização, restauração e idioma. Espera ou falha.|Android/mobile e Android/ui|Preservar foco ao sair da espera e anunciar falha.|
|02 Onboarding, About, Brand, Branding|Primeiro uso, apresentação e créditos.|Android/components Brand e SergipeCanvas|Separar marca decorativa da tarefa inicial.|
|03 Workbench, Navigation, Sidebar|Shell, barra de título, destinos, seleção, recolhimento.|HomeScreen e LiveHome|Expor destino atual e nome mesmo recolhido.|
|04 Workspace|Seletor de projeto, criação e edição de workspace.|WorkspaceChip|Distinguir nomes iguais pelo caminho. Verificar cancelamento.|
|05 Grid, Panes|Divisões, painéis ativos e persistência.|NV|Alternativa por tecla ao arraste e mínimos úteis.|
|06 Terminal|Abas, seleção, busca, menu e sessão encerrada.|TerminalScreen e TerminalKeys|Verificar teclado virtual e retorno à sessão após colar.|
|07 Threads, ThreadSidebar e ThreadSidebarRow|Localizar, alternar e retomar conversa.|ThreadScreen|Anunciar seleção sem apagar estado em execução.|
|08 Threads, ThreadComposerForm, ThreadConfigurationBar|Compor, anexar, escolher modelo, iniciar e enfileirar.|ThreadScreen, equivalência de configuração NV|Rascunho e custo visíveis antes de enviar.|
|09 Threads, ThreadTimeline e ThreadActivityGroup|Mensagens, exploração, comando, saída, resumo e erro.|Timeline e ToolCard|Preservar âncora e estado expandido ao receber eventos.|
|10 Threads, ThreadPlan, ThreadRequestCard, Approvals, Attention|Plano, pendência, aprovação e rejeição.|NeedsYou, RequestScreen, CriticalDelayAllow|Recurso, risco e consequência legíveis antes da decisão.|
|11 Agents, AgentSessions, OxeAgents, Delegation|Contas, agentes, sessão e delegação.|Android/agents|Não confundir provedor configurado e agente ativo.|
|12 Activity, Indicators, Background|Atividade, estado e trabalho em segundo plano.|StatusGlyph, equivalência NV|Evitar anúncios duplicados e indicar operação que exige ação.|
|13 Channels|Conversa de canal e estado de leitura.|ChannelScreen|Separar histórico de mensagens novas.|
|14 Changes, Review, Threads/ThreadPatch|Inspecionar arquivos, hunks e revisão de turno.|ConversationExtrasViews, paridade NV|Usar sinais de adição e remoção e foco da alteração.|
|15 GitHub, Worktree|Integração de repositório, PR e isolamento de alterações.|NV|Explicitar branch e destino antes de operação destrutiva.|
|16 Editor, PathMenu, Search|Navegar arquivos, pesquisar e abrir caminho.|NV|Desambiguar caminhos e manter resultado ativo por teclado.|
|17 CommandBar, CommandMenu, commands, SlashOverlay, Keyboard|Paleta, comando, atalho e sugestões.|NV|Separar execução de filtragem. Mostrar atalho sem exigir teclado.|
|18 Settings, SettingsCenter, SettingsHost|Buscar seção, mudar escopo, salvar pendências.|SettingsScreen e SettingsAnatomy|Preservar escopo e rascunho na troca.|
|19 Theme, Settings/AppearanceSettings, DesignSystem, design|Tema, densidade, idioma, escala, prévia e identidade.|Android/theme e Android/components|Não prometer contraste pela aparência do nome da paleta.|
|20 Settings/PolicySettings, AgentPermissionsSettings, AccessSettings|Política, permissões, confiança e exceções.|Risk, cobertura NV|Separar informações de inspeção de avisos obrigatórios.|
|21 MCP, Threads/ThreadMcpServerList|Servidores, catálogo, ferramentas, recursos e quarentena.|NV|Recolhimento durante busca precisa obedecer ao usuário.|
|22 Integration, Remote, Android, Settings/DevicesPairing|Conexão, pareamento e gestão de dispositivos.|Android/pairing, LocalNetworkAccess|Explicar perda de acesso e identificar dispositivo antes de revogar.|
|23 Containers|Operações de contêiner e estados de execução.|NV|Diferenciar ambiente parado de erro de conexão.|
|24 OxeQuery|Banco de dados, consulta e resultados.|NV|Manter conexão visível e cabeçalho da tabela associado.|
|25 HttpCalls|Preparar solicitação e inspecionar resposta.|NV|Distinguir erro de transporte de resposta HTTP.|
|26 WebPreview, Preview, ExternalLinks|Inspecionar resultado e abrir destino externo.|NV|Exibir origem e preservar confirmação de confiança.|
|27 Media, common|Prévia, ajuda flutuante e contingência de erro.|MarkdownView, equivalência NV|Dispensar camada sem fechar contexto pai.|
|28 Usage|Consumo, limites e atualização.|NV|Mostrar janela temporal e dados indisponíveis sem simular zero.|
|29 Updates, Diagnostics|Versão, atualização e diagnóstico.|NV|Permitir copiar detalhe após falha, sem expor segredo.|
|30 CloseGuard|Proteger trabalho no fechamento.|NV|Ação segura com foco inicial e cancelamento previsível.|
|31 ui, Display, ToastStack, Overlay, Field|Formulários, diálogo, menu, feedback, loading, offline e vazios.|Android/components|Usar os [contratos por família](COMPONENT_STATE_MATRIX.md).|
|32 Android/ui, Android/live, Android/settings|Tarefas específicas do telefone, sem assumir que exista equivalente desktop.|SecureScreen, LiveHome, NotificationPermission, SettingsScreen|Confirmar retorno após permissão, rotação e retomada offline em hardware.|

Jira não recebe uma superfície própria sem evidência de rota dedicada. Integrações externas acessíveis apenas por ferramentas devem ser identificadas pelo servidor e capacidade, sem confundir catálogo com interface nativa.

## Timeline e MCP

- Em src/components/Threads/ThreadActivityGroup.tsx:120,200,289–302, a intervenção após interrupção e os botões de expansão já usam Button. O estado aria-expanded é reaproveitável. ThreadAnnouncer.tsx:41 fornece região polite e atômica. Não há aqui validação de ritmo com leitor. Manter a mensagem do usuário, a resposta e o resumo de trabalho separados. Comandos, diff, subagente e artefato abrem detalhes dentro do turno. Não colapsar aprovação, consequência nem falha acionável. Para planos, diferenciar revisar e executar. Correlacionar o resultado ao pedido e evitar que streaming mova a leitura.
- Em src/components/MCP/McpToolPickerPopover.tsx:106,155–162,246–280, o seletor exclui o servidor global oxespace e separa ferramentas de recursos. Buscar nome e descrição nesse seletor não comprova descoberta do MCP próprio. O [catálogo técnico existente](../mcp/evidence/catalog.json) é outra fonte. Explicitar o escopo de busca e oferecer inspeção de capacidades internas por domínio, respeitando permissões. Não inserir ferramentas internas no seletor sem validar o modelo de autorização.
- Linhas 299–353 forçam expansão na busca, anunciam quarentena e renderizam resultados por map. Linhas 379–424 filtram recursos confiáveis e permitem anexar. Preservar quarentena explícita. Em catálogo grande usar contagem filtrada e disclosure que aceite recolhimento manual. Medir latência antes de virtualizar. Schema, parâmetros, logs e saída detalhada são inspeção. Escopo e aprovação ficam na decisão. Conferir McpRunsNow, McpServerSafety e ThreadMcpDiagnose com servidor de teste e dados redigidos. A cobertura efetiva de logs, aprovação e execução ponta a ponta permanece NV sem essa sessão.

## Cobertura observacional consolidada

As 32 famílias passaram por leitura estática. Para contar exposição visual, requer-se ao menos um frame associado à função principal ou a um estado dela. Não implica que todas as variantes foram exercitadas. Referências abaixo são IDs de arquivos em [desktop](evidence/desktop/) e [Android](evidence/mobile/). Tudo que não tem estado reproduzido permanece NV. A [galeria](evidence/index.html) permite buscar cada ID.

|Famílias|Evidência representativa e limite|
|---|---|
|01–06|light-empty, pt-hover, min, light-new-workspace-wizard, native-1280 e collapsed. Inicialização já renderizada, shell e terminais mock. Boot intermediário, PTY real e persistência de split NV.|
|07–10|light-thread-conversation, light-dialog-thread-new, light-thread-workbench, light-thread-approval e light-thread-question. Fixtures de conversa, composição, atividade e decisão. Sem turno pago, aprovação real ou subagente externo.|
|11–12|light-dialog-agent-config, light-dialog-delegation-create e panel-Background-tasks. Sem execução nativa em segundo plano.|
|13|Canais NV, sem sessão de mensageria configurada.|
|14–17|light-changes, light-review-classic, light-retry-Git, light-dialog-worktree-removal, light-retry-Editor, light-retry-Find-in-files, light-command-palette e light-command-bar. Repositório de teste, sem push ou remoção.|
|18–22|pt-cat-0 até 7, scheme-*, light-dialog-thread-confirm-full-access, connections, panel-Integration e panel-Android-device. Sem salvar preferências perigosas, parear ou autenticar.|
|23–27|panel-Containers, light-oxequery, light-oxequery-connection-dialog, panel-HTTP-calls, light-web-preview e pt-help-focus. Somente entrada ou overlay, sem validar serviços reais e mídia.|
|28–30|NV para painel completo de consumo, diagnóstico/atualização e guarda de fechamento. light-thread-usage-failure representa só a mensagem de cota. Sem conta real, atualização ou encerramento com sessão persistida.|
|31–32|light-tools-menu, workspace-context, light-dialog-thread-rename, zoom-settings e matriz Compose. Estados arbitrários do Toaster, teclado virtual e interações físicas NV.|

Resultado de exposição por família 28/32. Para entradas em painel sem asserção de conteúdo em sweep, contar apenas o acionamento e captura, sem garantir que os dados terminaram de carregar.

## Walkthrough por tarefa

Contar um clique, preenchimento ou combinação de teclas por ação do usuário. Excluir preparação de fixture, esperas e consultas do harness. Custos locais observados no roteiro, sem inferir mínimo, frequência ou tempo humano. “Previsto” é leitura cognitiva, sem confirmação final. Não houve pesquisa com pessoas.

|Tarefa e ponto inicial|Interações e feedback|Conclusão|
|---|---|---|
|Abrir workspace a partir do início|4 em a11y-surfaces, novo, caminho, layout 1 e lançar. O helper pode ainda sair da primeira execução.|Um terminal na asserção. Separar saída automática do primeiro uso ao medir pessoas.|
|Selecionar projeto, criar thread e escolher provider|Projeto registrado pelo helper. Dialog de nova conversa e contas disponíveis na fixture.|Seleção manual, troca de conta, início real e custo NV. Medir erros de escopo antes do envio.|
|Iniciar, acompanhar e cancelar|Turno entregue pela fixture. Status aparece na lateral e cartão no centro.|Acompanhamento visual parcial. Início, cancelamento e transição de volta NV.|
|Revisar alteração|2 desde a barra com Changes visível, abrir e escolher app.ts. Classic custa mais um clique.|Comparação exibida. Menu de hunks requer S05.|
|Abrir e alternar terminal|Wizard produz terminais. Duas áreas e linhas de sessão em native-1280.|Foco após Escape comprovado. Troca manual e sessão real NV.|
|Criar worktree|2 para alcançar painel, Painéis e Worktrees. Existe modal na thread.|Criação pela interface e persistência NV. Git da fixture criou árvore fora da UI.|
|Encontrar configuração e provider|Ctrl+, e uma categoria, 2 ações. Oito destinos percorridos. Contas também em diálogo da thread.|Acesso observado. Digitar credencial, alterar e salvar NV.|
|Ativar integração|Painéis e Integration, 2. Dispositivos via Configurações.|Ativação remota NV. Preservar aviso e estado de teste de conexão.|
|Descobrir e executar MCP|1 clique em MCP abre diretório de servidores. Busca e instalação são etapas distintas.|Tool própria e execução NV. Não confundir instalação com autorização.|
|Aprovar e investigar falha|Estados de pedido e cota injetados. Ação curta lateral e detalhes no cartão.|Não se clicou em permitir. Retentativa, efeito e logs correlatos NV.|
|Alternar threads e workspaces|Duas conversas visíveis, troca de modo por um clique no sweep.|Troca manual A/B/A sob carga NV. Ver S37–38.|
|Responder do telefone|Percurso previsto em MOBILE_UX_AUDIT.md. Aprovação, terminal e conversa renderizados.|Sem toque nem pareamento. Usar S02, S15 e S19 em hardware.|
