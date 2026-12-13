# Registro de desvios

18 gaps. P0 crítico 0, P1 alto 6, P2 médio 10, P3 baixo 2. P1 inclui risco de teclado e falhas graves em configurações específicas. Nenhum caso prova perda universal de acesso. 014 é risco de cobertura, separado de defeitos de uso. Severidade é prioridade proposta.

D = observado em Electron, M = render Compose, E = estático de desktop. Confiança alta no fato observado ou expressão de código, média na interpretação causal e no impacto, que não foram testados com pessoas. Para E, reprodução interativa NV. Em M, desktop não implicado. Em D/E, Android não implicado. P/M/G estimam esforço relativo de alteração local, composição ou integração, seguidos do risco de implementação. [Matriz](UX_TRACEABILITY_MATRIX.md) contém provas, regras, cenários e entregas.

Causas comuns são prioridade de espaço fixa sob ampliação (001–003, 016, 018), componentes com contratos concorrentes (005–009, 011), cópia dispersa entre interface, teste e documentação (004, 010, 013, 014, 017) e priorização visual de informação secundária (012, 015). Mitigar primeiro o dano no fluxo e depois retirar a implementação redundante.

## GAP-UX-001 · Refluxo do compositor

**P1 · M · ThreadScreen · M/alto** · [320-600-2-true-thread](evidence/mobile/320-600-2-true-thread.png) · [mobile/android/app/src/main/java/com/oxespace/mobile/ui/live/ThreadScreen.kt:644–699](../../../mobile/android/app/src/main/java/com/oxespace/mobile/ui/live/ThreadScreen.kt#L644)

Parar o turno e Enviar ocupam a linha. O campo e o histórico somem na captura.

**Causa provável** — Ações não flexíveis e campo com peso residual. Perde contexto e entrada com fonte ampliada. A cápsula deixa de comunicar edição.

**Mudança e aceite** — Empilhar ações quando faltar largura. Campo, última mensagem e Parar simultaneamente visíveis a 320 e 390 dp com fonte 200%. Validar por S33 e R14 na wave 0.

## GAP-UX-002 · Grade sem espaço

**P1 · M · TerminalScreen · G/alto** · [320-600-2-true-terminal](evidence/mobile/320-600-2-true-terminal.png) · [mobile/android/app/src/main/java/com/oxespace/mobile/ui/live/TerminalScreen.kt:424–441,600–650](../../../mobile/android/app/src/main/java/com/oxespace/mobile/ui/live/TerminalScreen.kt#L424)

Nem uma linha de saída entre cabeçalho e teclado auxiliar. Colunas quebra no meio.

**Causa provável** — Altura de aviso, metadados e teclas compete com a grade. Dificulta conferir o comando com baixa visão e rompe a hierarquia monoespaçada.

**Mudança e aceite** — Refluir cabeçalho e recolher metadados opcionais. Mostrar cursor, saída e entrada juntos sem esconder aviso de segredo, inclusive com IME. Validar por S19 e R14 na wave 0.

## GAP-UX-003 · Tipo de pedido truncado

**P2 · M · NeedsYou · P/médio** · [320-600-2-true-live](evidence/mobile/320-600-2-true-live.png) · [mobile/android/app/src/main/java/com/oxespace/mobile/ui/live/NeedsYou.kt:243–283](../../../mobile/android/app/src/main/java/com/oxespace/mobile/ui/live/NeedsYou.kt#L243)

APROVAR CO… ao lado de 3 min. Risco ainda legível.

**Causa provável** — Limite de linhas com tempo concorrente. Leitura ampliada perde a natureza do pedido. A urgência domina a ação.

**Mudança e aceite** — Mover tempo para outra linha. Tipo e risco integrais a 320 dp, 200%, e acesso a Revisar. Validar por S33 e R07 na wave 7.

## GAP-UX-004 · Instrução de rede repetida

**P3 · M · HomeScreen · P/baixo** · [360-740-1-false-unpaired](evidence/mobile/360-740-1-false-unpaired.png) · [mobile/android/app/src/main/java/com/oxespace/mobile/ui/HomeScreen.kt:104–136](../../../mobile/android/app/src/main/java/com/oxespace/mobile/ui/HomeScreen.kt#L104)

Mesma condição de Wi-Fi em dois blocos.

**Causa provável** — Introdução e nota de privacidade repetem pré-requisito. Leitura e anúncio mais longos, menos espaço para parear.

**Mudança e aceite** — Dizer uma vez que os dispositivos precisam da mesma rede. Manter comunicação direta e ação de parear. Validar por S02 e R10 na wave 4.

## GAP-UX-005 · Escape encerra Configurações

**P1 · D · InfoHint · M/médio** · [pt-help-focus](evidence/desktop/pt-help-focus.png) · [src/ui/InfoHint.tsx:47–65](../../../src/ui/InfoHint.tsx#L47) + [src/components/Media/FloatingHoverCard.tsx:167–183](../../../src/components/Media/FloatingHoverCard.tsx#L167)

Foco abre dica em Dados e Sistema. Escape devolve foco ao xterm, conforme pt-help-esc. [Após Escape](evidence/desktop/pt-help-esc.png) e [foco registrado](evidence/desktop/probe.jsonl).

**Causa provável** — Ajuda controlada por foco sem dispensa local antes do pai. Usuário de teclado perde o contexto que tentava ler. A hierarquia das camadas falha.

**Mudança e aceite** — Primeiro Escape oculta só dica, mantém categoria e foco. Segundo fecha pai. Repetir com ponteiro e leitor. Validar por S09 e R11 na wave 0.

## GAP-UX-006 · Ajuda sem contexto localizado

**P2 · D · Settings / InfoHint · P/baixo** · [pt-help-focus](evidence/desktop/pt-help-focus.png) · [src/ui/Settings.tsx:65–66](../../../src/ui/Settings.tsx#L65) + [src/ui/InfoHint.tsx:38,61](../../../src/ui/InfoHint.tsx#L38)

Nome Details em PT no registro de foco. Descrição associada existe.

**Causa provável** — Fallback inglês sem campo. Lista de botões indistinguíveis no leitor e quebra de voz do produto.

**Mudança e aceite** — Nome traduzido por campo em todas as categorias. Verificar árvore PT/EN sem duplicar descrição. Validar por S31 e R05 na wave 3.

## GAP-UX-007 · Menu manual de hunks

**P1 · E · HunkOpenMenu · M/médio** · NV, estático · [src/components/Changes/HunkOpenMenu.tsx:15–50](../../../src/components/Changes/HunkOpenMenu.tsx#L15)

role menu com fechamento externo por mousedown, Line em inglês e sem handlers locais de setas e Escape.

**Causa provável** — Popup absoluto com camada 100 fora do contrato de Overlay. Risco alto ao navegar revisão por teclado. Foco, linguagem e posição divergem.

**Mudança e aceite** — Reusar Menu de Overlay. Abrir por teclado, percorrer 50 itens, fechar com Escape, restaurar foco e conter no canto em PT/EN. Validar por S05 e R08 na wave 0.

## GAP-UX-008 · Recolher ineficaz na busca

**P2 · E · McpToolPickerPopover · P/médio** · NV, estático · [src/components/MCP/McpToolPickerPopover.tsx:299–316,351](../../../src/components/MCP/McpToolPickerPopover.tsx#L299)

Com needle e ferramentas, isExpanded permanece verdadeiro mesmo com estado local falso.

**Causa provável** — OR prioriza abertura automática sobre ação explícita. Ação anunciada não altera grupo. Catálogo perde densidade controlável.

**Mudança e aceite** — Tratar ausência de escolha separadamente de false. Recolher e expandir com filtro preservado e árvore sincronizada em 500 tools. Validar por S39 e R13 na wave 6.

## GAP-UX-009 · Tooltip legado paralelo

**P2 · E · TitleTooltips · M/alto** · NV, estático · [src/ui/TitleTooltips.tsx:112–141,181](../../../src/ui/TitleTooltips.tsx#L112)

Remove title temporariamente, usa saída do alvo para restaurar e gera tooltip sem id próprio.

**Causa provável** — Interceptação global paralela a Radix. Risco para magnificação e descrição por leitor. Travessia e tempo divergem.

**Mudança e aceite** — Migrar por consumidor. Nome estável, descrição quando necessária, flutuação atravessável e Escape em todos os cantos. Validar por S08 e R11 na wave 3.

## GAP-UX-010 · Default contraditório

**P2 · E · Modo / marca · P/baixo** · [pt-settings](evidence/desktop/pt-settings.png) · [docs/design/brand.md:3–6](../../../docs/design/brand.md#L3) + [DESIGN.md:12](../../../DESIGN.md#L12) + [src/design/mode.ts:20](../../../src/design/mode.ts#L20)

Documento aposenta Mandacaru, código o adota. Registro de modo confirma mandacaru.

**Causa provável** — Autoridade editorial duplicada. Agentes podem escolher outra paleta e regredir contraste. Efeito acessível indireto.

**Mudança e aceite** — Conciliar carta e documentação com default exportado e validar perfil limpo em dois modos. Validar por S27 e R22 na wave 1.

## GAP-UX-011 · Ciclo na base

**P2 · E · Button / Overlay · M/médio** · NV, estático · [src/ui/Button.tsx:2](../../../src/ui/Button.tsx#L2) + [src/ui/Overlay.tsx:5](../../../src/ui/Overlay.tsx#L5)

Button importa Tooltip de Overlay, Overlay importa Button.

**Causa provável** — Módulo de overlays agrega base e composições. Risco de mudança em cascata na aparência e foco. Sem defeito de inicialização demonstrado.

**Mudança e aceite** — Extrair dependência inferior sem quebrar exports. Grafo acíclico entre módulos e testes de foco verdes. Validar por S42 e R06 na wave 3.

## GAP-UX-012 · Níveis tipográficos próximos

**P3 · E · Preview · P/baixo** · NV, estático · [src/styles/tokens.css:9–10](../../../src/styles/tokens.css#L9) + [src/styles/preview.css:30–39](../../../src/styles/preview.css#L30)

H1 e H2 com mesmo tamanho na prévia, escala com exceção de 22 px.

**Causa provável** — Mapeamento local de títulos. Possível perda de orientação visual. Sem evidência de erro na semântica HTML.

**Mudança e aceite** — Distinguir níveis por ritmo ou peso e justificar exceção. Comparar documento H1 a H3 em 100 e 200%. Validar por S42 e R03 na wave 2.

## GAP-UX-013 · Janela mistura destinos e edição

**P2 · D · appMenus · M/médio** · [light-retry-Window](evidence/desktop/light-retry-Window.png) · [src/components/Navigation/appMenus.ts:145–175](../../../src/components/Navigation/appMenus.ts#L145)

Layouts, ferramentas e submenu Editar convivem sob Janela.

**Causa provável** — Agrupamento por disponibilidade em vez de intenção. Percurso extra para edição e busca em grupos heterogêneos. Custo cognitivo provável.

**Mudança e aceite** — Manter atalhos e comandos. Separar edição e agrupar destinos como em Painéis. Verificar paridade de ações e ordem por teclado. Validar por S06 e R08 na wave 4.

## GAP-UX-014 · Painéis sem varredura efetiva

**P1 · D · a11y-surfaces · M/baixo** · [light-tools-menu](evidence/desktop/light-tools-menu.png) · [e2e/visual/a11y-surfaces.spec.ts:56–62,132–156](../../../e2e/visual/a11y-surfaces.spec.ts#L56)

Git, Editor e Containers / OxePod divergem de seletores exatos. Quatro tentativas claras não alcançadas.

**Causa provável** — Teste fixa cópia e rebaixa falha de alcance a minor. Regressões acessíveis e de acabamento passam sem inspeção. Sem prova de falha de uso nesses painéis.

**Mudança e aceite** — Usar IDs de panelCatalog com asserção separada do nome. Zero scan-not-reached em fluxos exigidos e teste negativo bloqueante. Validar por S42 e R19 na wave 0.

## GAP-UX-015 · Decisão ao lado de comando parcial

**P2 · D · ThreadRowAttention · M/alto** · [light-thread-approval](evidence/desktop/light-thread-approval.png) · [src/components/Threads/ThreadRowAttention.tsx:14–18,44–52](../../../src/components/Threads/ThreadRowAttention.tsx#L14)

Allow once junto a npm run typech… na lateral. Cartão principal mostra comando completo.

**Causa provável** — Atalho direto com title em linha curta para permissão simples. Leitura parcial antes da decisão. Ação secundária compete com o cartão. Sem evidência de bypass, pedidos críticos têm tratamento distinto.

**Mudança e aceite** — Preservar atalho e oferecer inspeção completa focável antes de aceitar, inclusive em thread inativa. Risco alto continua exigindo revisão. Validar por S22 e R12 na wave 6.

## GAP-UX-016 · Navegação ocupa a maior parte do topo

**P2 · D · SettingsCenter · M/médio** · [zoom-settings](evidence/desktop/zoom-settings.png) · [src/components/Settings/SettingsCenter.css:198–231](../../../src/components/Settings/SettingsCenter.css#L198)

Em 1280×800 com zoom 2×, categorias horizontais cortam Terminal e o conteúdo começa após cerca de metade da altura.

**Causa provável** — Busca, escopo e categorias empilhados. Menos linhas para baixa visão e varredura em dois eixos. Não demonstrada perda de controle.

**Mudança e aceite** — Compactar navegação em seletor de categoria e manter busca. Alcançar última categoria e primeira linha completa por teclado no zoom ensaiado. Validar por S34 e R07 na wave 5.

## GAP-UX-017 · Erro repete o título

**P2 · D · ThreadFailureCard · P/baixo** · [light-thread-usage-failure](evidence/desktop/light-thread-usage-failure.png) · [src/components/Threads/ThreadFailureCard.tsx:169–185](../../../src/components/Threads/ThreadFailureCard.tsx#L169) + [shared/locales/en/thread.json:815,869,3257](../../../shared/locales/en/thread.json#L815)

Usage allowance exhausted seguido da mesma conclusão em frase. A janela de renovação fica abaixo.

**Causa provável** — Título e mensagem derivados do mesmo código com dica adicional de backup. Leitura duplicada atrasa a informação útil e dá peso à configuração opcional.

**Mudança e aceite** — Priorizar cota e horário de retorno. Mover dica para ajuda, preservar troca automática explícita ao configurar, diagnóstico e repetição acessíveis. Validar por S23 e R10 na wave 4.

## GAP-UX-018 · Sidebar comprime área ativa no zoom

**P1 · D · App shell · M/alto** · [native-320](evidence/desktop/native-320.png) · [src/styles/base.css:28–45](../../../src/styles/base.css#L28) + [src/styles/split-grid.css:37–49](../../../src/styles/split-grid.css#L37)

A 320 CSS com zoom 3× a sidebar ocupa 280 e o terminal fica reduzido a uma faixa. Menu superior encoberto em parte.

**Causa provável** — Coluna persistente com restante flexível e overflow oculto. Magnificação deixa o conteúdo ativo ilegível e quebra alinhamento. Ensaio sob o mínimo físico, sem provar bloqueio após recolher.

**Mudança e aceite** — Recolher automaticamente com retorno explícito quando faltar espaço. Em 320 CSS manter prompt e controles de troca alcançáveis, sem colisão, restaurando preferência ao ampliar. Validar por S34 e R07 na wave 0.
