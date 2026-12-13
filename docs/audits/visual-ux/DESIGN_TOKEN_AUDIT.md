# Tokens, densidade e temas

[Catálogo por valor, seletor e linha](data/style-tokens.tsv) • [leituras diretas](data/style-reads.tsv) • [media queries por arquivo](data/style-files.tsv) • [método](CURRENT_DESIGN_SYSTEM_AUDIT.md). Escopo do censo automático: todos os CSS de `src`, inclusive gerado. O total de **2.287 declarações, 242 nomes distintos** inclui reatribuições e variáveis locais. Não representa 242 decisões independentes. Variáveis injetadas apenas por JavaScript ou bibliotecas ficam fora da definição censitária.

## O que governa a interface

* `src/design/tokens/palette.ts:2–59` declara rampas OKLCH. `semantic.ts:64–102,170–185` compõe superfícies, texto, acento, identidade, ANSI e profundidade. `schemes.ts:440–464` aplica cada família. `css.ts:98–101` produz sobrescritas diferenciais. Alterar a fonte TS e revisar o artefato de `scripts/build-tokens.mjs`, sem editar CSS gerado.
* `src/styles/tokens.generated.css:92–123` tem quatro superfícies brancas no Minimal claro. Foco, borda de foco e acento coincidem em #1f6284. Compartilhar valor hoje não autoriza fundir papéis. Usar `--bd-control` para delimitação necessária e reservar `--bd-subtle` para divisão decorativa. Não usar `--tx-disabled` como metadado.
* Fora do gerado há 48 nomes distintos, inclusive overrides de raios. Manter `--button-h`, `--dialog-w`, `--search-h` e `--thread-reading-max` locais. Auditar `--gh-*` por equivalência antes de promover ou remover. Para menu, tooltip, tabs, input, sidebar e toast priorizar row, control, layer e surface existentes. Terminal e diff precisam dos adaptadores especializados. Opacidades locais, por exemplo `--pulse-opacity`, e consultas de mídia não justificam uma escala global por si sós.
* Dos 24 nomes sem `var()` literal nos fontes pesquisados, 16 são ANSI lidos dinamicamente em `src/components/Terminal/terminalViewHelpers.ts:203`. Monaco consome `--diff-add-strong` em `src/lib/monacoTheme.ts:47`. Verificar consumidores JS, CSSOM e exportações Android antes de excluir candidatos como `--pane-shadow` e `--nav-row-h`. Não há prova de código morto por ausência de leitura direta.

## Escala a preservar

Fonte em `src/design/tokens/scales.ts:3–65`. Medidas web em CSS px. Usar o token disponível, inclusive em composição.

|Papel|Compacto|Confortável e decisão|
|---|---|---|
|Texto|11, 12, 13, 14, 16, 20, 28|12, 13, 14, 15, 17, 20, 28. Metadado não essencial nos menores, corpo md, títulos lg ou xl. Reservar display para momentos raros.|
|Pesos e entrelinha|400, 500, 600, 700 e 1,25 / 1,4 / 1,55|Inter UI e IBM Plex Mono para código. Alinhar números tabulares, deixar nomes quebrarem em detalhe e mostrar o valor completo via foco e toque em listas truncadas.|
|Barras e linhas|24/32/36 e 28/44|24/36/40 e 32/48. Para toque ampliar área acionável sem inflar glifos.|
|Controles|24/28/32|28/32/36. Não confundir mínimo de ponteiro com meta de conforto táctil.|
|Espaço|0, 2, 4, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48|Priorizar passos de 4. O comentário da escala reserva 20 e 40 para legado e omite o passo implementado de 10.|
|Forma e elevação|4/6/8/12 e pílula. Camadas 1/10/100/200/300/400/500.|Respeitar raio temático. Overlay precede modal, toast e tooltip na escala. Testar portais e contextos de empilhamento.|
|Movimento|120/200/320 ms, confirmação sustentada 1200 ms|Transições básicas caem para zero em redução, spin passa a 2,4 s. Verificar loops e confirmação separadamente.|

A ponte `src/styles/tokens.css:9–10` ainda mantém 22 px. Ver [alinhamento](OBSIDIAN_MINIMAL_ALIGNMENT.md) e `src/components/Threads/ThreadView.css:333`. Validar ambos os consumidores antes de aposentar a exceção.

## Cobertura de cor

`src/design/tokens/schemeIds.ts:6–20` lista Minimal, Mandacaru, Xingó, Terracota, Atalaia, Xilogravura, Obsidian, Flexoki, Nord, Catppuccin, Dracula, Gruvbox e Solarized. Há claro e escuro, superfícies padrão e pura. Android oferece Minimal e os cinco sergipanos em `mobile/android/app/src/main/java/com/oxespace/mobile/ui/theme/OxeTokens.kt:357,1491–1496`. Não prometer os sete clássicos adicionais no telefone.

Executado na raiz `node node_modules/vitest/vitest.mjs run tests/design-tokens.test.ts tests/design-lint.test.ts --testTimeout=30000 --reporter=dot`. **546 de 546 passaram** em 3,72 s na repetição. Primeira tentativa com limite normal teve timeout isolado de 5 s no scanner Loader2 (`tests/design-lint.test.ts:131`). Os limites de dívida em `tests/design-lint.test.ts:18–24` usam critérios de contagem diferentes do PostCSS desta auditoria.

Asserções em `tests/design-tokens.test.ts:98–189` incluem texto 4,5:1, foco e controles 3:1, seleção, ANSI com exceções, diff, sintaxe, workspaces e preferência de contraste maior. O teste valida pares calculados. Não cobre todas as composições com gradiente, opacidade, fundo externo, zoom ou modo forçado. No modo claro o terminal seleciona a paleta ANSI escura local (`terminalViewHelpers.ts:197–211`). Comparar capturas dos 16 valores sobre o fundo efetivo antes de alterar esse mapeamento. Temas arbitrários do usuário e contraste dos pixels nativos permanecem não verificáveis nesta etapa.

## Verificação independente dos valores Android

O [inventário Compose](data/style-android.tsv) deriva das atribuições em OxeTokens.kt, gerado por scripts/android/generate.mjs. São 110 papéis de cor em cada combinação de seis esquemas e dois modos. O scanner calculou [72 razões de contraste](data/style-android-contrast.tsv) para pares opacos em sRGB linearizado pelo método de [luminância relativa da WCAG](https://www.w3.org/TR/WCAG22/#dfn-relative-luminance). Os mínimos por par foram 15,910:1 e 8,321:1 para textos primário e secundário sobre a base, 6,869:1 para muted sobre raised, 6,629:1 sobre o acento, 6,203:1 para foco sobre a base e 14,408:1 no terminal. Não há reprovação nesses pares isolados. Composição de camadas, contorno e espessura de foco ainda exigem teste nativo.
