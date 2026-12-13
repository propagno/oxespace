# Acessibilidade · verificação parcial AA

Referencial [WCAG 2.2](https://www.w3.org/TR/WCAG22/), [APG tooltip](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/) e [APG modal](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/). APG orienta desenho e interação. As associações abaixo são pontos de investigação, sem declaração de conformidade. Aplicar ao Android como referência funcional, considerando a semântica nativa.

## Automação e inspeção manual

Quatro testes Playwright concluídos em 6,6 min com axe em modo legado, tags A/AA 2.0, 2.1 e 2.2 AA. 78 capturas antes de varreduras + [oito desvios de alcance](evidence/desktop/axe2.jsonl) no roteiro original. 16 [repetições e extensões](evidence/desktop/retry.jsonl) com lista de violações vazia. Sem violações reportadas pelo helper nesses estados. A suíte [exclui widgets](../../../e2e/helpers/a11y.ts) xterm, Monaco e diff e filtra alguns alvos cobertos por overlays. Em [amostra adicional](evidence/desktop/sample.json) de Settings, 26 regras com passes e zero violações, com pendências de foco sob aria-hidden (3 nós), contraste (9) e correspondência de label e nome (5). Não contar esses nós como violações. Revisar por estado, composição alfa e árvore acessível.

Leitura manual de screenshots, foco DOM e código, com entradas sintetizadas por Playwright. [Foco](evidence/desktop/pt-help-focus.png) mostra anel e texto. [Após Escape](evidence/desktop/pt-help-esc.png), o foco foi para o textarea do xterm. Esse caso sobreviveu ao axe. A chamada focus() é programática. A [tecla Tab](evidence/desktop/pt-tab.png) foi ensaiada separadamente. Sem sessão manual com leitor de tela ou pessoa usuária.

|Critério|Resultado no recorte|Prova a exigir|
|---|---|---|
|1.4.1, 1.4.3 e 1.4.11|Pedido tem ícone, risco textual e borda. [Tokens](DESIGN_TOKEN_AUDIT.md) não avaliam todos os pixels.|Medir texto normal 4,5:1, grande 3:1 e informação não textual necessária 3:1 nas combinações relevantes. Registrar exceções, incluindo controles inativos. Repetir em seleção, foco e high contrast.|
|1.4.4 e 1.4.10|001–003, 016 e 018 expõem pressão sob escala. Grade de terminal pode exigir duas dimensões. Navegação comum merece avaliação separada.|Fonte 200%, janela equivalente a 320 CSS e zoom nativo. Verificar retorno após recolher a barra.|
|1.4.13, 2.1.1 e 2.1.2|005, 007 e 009. Não se demonstrou prisão permanente de foco.|Atravessar tooltip, dispensar sem perder o pai e percorrer menus com setas.|
|2.4.3, 2.4.7 e 2.4.11|Anel em InfoHint, contexto perdido com Escape. Ordem completa e foco em portais NV.|Percorrer em ambas as direções, fechar por camada e testar rodapé sticky, modal e retorno.|
|2.5.3, 2.5.7 e 2.5.8|Nome genérico em 006. Área clicável não se deduz do tamanho de SVG.|Conferir nome contém texto visível e alternativa sem arraste. Medir 24×24 CSS ou exceções aplicáveis como espaçamento. Meta interna móvel 48 dp.|
|3.3.1–3.3.3, 4.1.2 e 4.1.3|Erro de cota com ações, 008 contradiz expectativa de estado, 015 exige contexto.|Testar campo inválido com descrição vinculada, anúncio único de falha, progresso sem spam e pedido sem foco roubado.|

Pendentes testes físicos NVDA, TalkBack, alto contraste do SO, IME, leitura do terminal e ordem integral com teclado. A emulação de redução em metrics exercitou abertura de Painéis. Ela não comprova interrupção de motion de todos os indicadores.
