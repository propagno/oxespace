# OXESpace · Auditoria visual e de experiência

**Decisão proposta** — aprovar a wave 0 para recuperar espaço de trabalho sob ampliação, corrigir a saída das dicas, uniformizar o menu de revisão e impedir que painéis deixem de ser testados silenciosamente. Preservar a base visual e migrar por consumidor. Nenhuma correção implementada.

**59,5/100** na [rubrica de maturidade](VISUAL_MATURITY_SCORECARD.md). [18 gaps](UX_GAP_ANALYSIS.md) com **0 P0, 6 P1, 10 P2 e 2 P3**. O valor representa verificações no recorte. Não é percentual de conformidade WCAG ou resultado de teste com usuários.

## Evidência de maior impacto

|Fluxo|Observação|Decisão de produto|
|---|---|---|
|[Conversa Android](evidence/mobile/320-600-2-true-thread.png) e [terminal](evidence/mobile/320-600-2-true-terminal.png)|A 320 dp e fonte 200%, sobram ações mas somem o campo da conversa e a grade de saída.|Dar prioridade geométrica a entrada, conteúdo e decisão. Conservar todas as operações.|
|[Shell ampliado](evidence/desktop/native-320.png)|Dos 320 CSS px, 280 ficam com a sidebar e 40 com o trabalho.|Adaptar a sidebar ao espaço útil e restaurar a preferência ao ampliar.|
|[Ajuda em foco](evidence/desktop/pt-help-focus.png) → [Escape](evidence/desktop/pt-help-esc.png)|A janela de configurações fecha e o foco volta ao terminal.|Dispensar só a camada ativa.|
|[Menu de painéis](evidence/desktop/light-tools-menu.png)|A suíte conclui mesmo quando seletores não alcançam destinos. O menu de hunks também tem contrato próprio de teclado, identificado no código.|Usar contratos comuns e verificar alcance separadamente de violações axe.|

## Escopo e confiança

**Limite temporal** — Na comparação final, os arquivos de src e shared copiados para o build continuavam idênticos. Quatro arquivos do backend haviam mudado em paralelo (app-settings-actions.ts, tool-handlers.ts, tool-registry.ts e action-audit.ts) e surgiu script-approval.ts. As provas não validam essas alterações posteriores. Nenhuma delas foi revertida ou editada pela auditoria.

12/12/2026, Windows, versão declarada 1.6.14, HEAD destacado sem branch ativa, commit 585f88d7522266339249a00b0f0dd56cfaf09975. Árvore inicial com 20 arquivos rastreados modificados e duas entradas não rastreadas. Inclui mudanças de thread, locales e Usage. O commit isolado não reproduz o código de trabalho. Outras auditorias locais apareceram durante o trabalho e foram usadas como referência sem edição. O build temporário preservou o diretório out do projeto.

- [32 famílias](VISUAL_SURFACE_INVENTORY.md) mapeadas estaticamente, 28 com alguma exposição visual ou acionamento, quatro sem prova principal. [954 registros candidatos](COMPONENT_INVENTORY.md) em 468 arquivos, incluindo módulos e auxiliares. 519 indícios de menu em 140 arquivos. Não há contagem confiável de componentes únicos validados em execução.
- 10.153 posições de texto incluindo Android derivado e 3.391 indícios inline com triagem automática e revisão editorial por amostra. 180 folhas CSS, 242 nomes de variáveis e 2.287 declarações contando sobrescritas. Não se leu manualmente cada combinação dinâmica.
- [Galeria com filtro](evidence/index.html) e [método](evidence/README.md). 164 PNG Electron e 84 Compose. 12 larguras CSS de 320 a 2560, mínimo nativo, zoom, 13 esquemas em dois modos via atributos no shell e 12 perfis Android. A galeria foi testada no Edge e as 248 imagens decodificaram. Capturas inspecionadas por amostra.
- 546 testes de tokens e lint aprovados após ampliar timeout. Quatro testes de acessibilidade passaram com oito falhas de alcance. Nova série de 16 varreduras com seletores atualizados não reportou violações. Isso não cobre todo o app. Ver [limites do axe](ACCESSIBILITY_AUDIT.md).
- Sem sessão em dispositivo físico, emulador Android interativo, versão iOS identificada, TalkBack, NVDA, IME real ou pesquisa humana. Sem validação ponta a ponta de CLIs, operações de agentes, MCP, Jira, Docker, serviços remotos, PTY real, autenticação, custos ou gravação destrutiva. Menus, textos, estados e temas sem prova específica continuam NV. O benchmark é documental. Não considerar a auditoria exaustiva.

## Respostas para decisão

1. **Há identidade consistente?** Sim na base. Ramo, Mandacaru, contraste discreto e densidade de workbench reaparecem nas superfícies. Consistência parcial em estados, escrita e ampliação.
2. **O que a descaracteriza?** Orientações históricas conflitantes, controles locais com gestos diferentes e hierarquia que privilegia ações ou metadados sobre a tarefa.
3. **Há um Design System real?** Sim. Geração de temas, primitivas, composições, testes e exemplos já existem. O uso desses contratos varia.
4. **Por que surgem desvios?** Há caminhos paralelos para menus, ajuda e estilos. Documentação e seletores podem envelhecer independentemente do produto. Não há evidência de autoria por IA em cada gap.
5. **Quais textos reduzir?** Repetição de Wi-Fi, paráfrase do erro de cota e prefixos de comando. Manter janela de renovação, risco e consequência. Levar instrução de backup ao detalhe contextual.
6. **Quais menus reorganizar?** Janela mistura edição, layout e ferramentas. Harmonizar destinos com Painéis e levar hunks ao contrato de menu. Preservar paleta, atalhos e caminhos rápidos.
7. **Quais componentes consolidar?** Menu de hunks, Tooltip, InfoHint, caminho legado de title e linhas de configuração. Desfazer ciclo Button/Overlay sem trocar a stack.
8. **Onde o mobile falha?** Compositor, grade do terminal e título de aprovação em fonte ampliada. Teclado virtual e retorno de foco exigem prova em aparelho.
9. **O que impede acabamento profissional?** Quebra de palavras, comandos truncados junto a decisões, perda de contexto por Escape, nomes em idioma errado e regressões que a suíte não alcança.
10. **Como orientar agentes?** Exigir par existente, token, justificativa, estados e prova antes/depois por regra. Consultar o catálogo sob demanda. Revisão humana para marca e exceções.
11. **Como preservar o Nordeste?** Manter referência documentada a Sergipe e Aracaju nos esquemas, nomes e materialidade. Preservar a contenção do Minimal. Não atribuir significado cultural novo nem decorar alertas.
12. **Como evoluir?** Antecipar P1, estabilizar a base, migrar consumidores isolados e tornar obrigatórios apenas testes determinísticos. Acompanhar esforço de tarefa, acessibilidade e regressões em cada wave.

## Índice de decisão

- Diagnóstico — [sistema atual](CURRENT_DESIGN_SYSTEM_AUDIT.md), [identidade](OXESPACE_VISUAL_IDENTITY_SPEC.md), [Minimal](OBSIDIAN_MINIMAL_ALIGNMENT.md), [benchmark](VISUAL_BENCHMARK.md), [tokens](DESIGN_TOKEN_AUDIT.md), [estados](COMPONENT_STATE_MATRIX.md).
- Produto — [antipadrões](AI_UI_ANTIPATTERN_CATALOG.md), [escrita](UX_WRITING_AUDIT.md), [ajuda](PROGRESSIVE_DISCLOSURE_SPEC.md), [menus](MENU_AND_NAVIGATION_AUDIT.md), [responsividade](RESPONSIVE_DESIGN_AUDIT.md), [mobile](MOBILE_UX_AUDIT.md), [performance](VISUAL_PERFORMANCE_AUDIT.md).
- Aprovação — [arquitetura alvo](TARGET_DESIGN_SYSTEM_ARCHITECTURE.md), [constituição](OXESPACE_VISUAL_CONSTITUTION.md), [contrato para agentes](AI_UI_IMPLEMENTATION_CONTRACT.md), [gates](UI_QUALITY_GATES_SPEC.md), [42 cenários](VISUAL_TEST_STRATEGY.md), [rastreabilidade](UX_TRACEABILITY_MATRIX.md) e [roadmap](UX_IMPLEMENTATION_ROADMAP.md).
