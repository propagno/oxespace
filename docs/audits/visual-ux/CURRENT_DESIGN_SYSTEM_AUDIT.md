# Sistema atual e arquitetura frontend

**Diagnóstico.** Existe um sistema operacional de design, com geração multiplataforma de papéis, componentes, testes e uma página de exemplos. A aplicação ainda permite caminhos paralelos para resolver o mesmo problema. O ponto de controle mais econômico é a fronteira entre uma função do produto e as primitivas de UI.

## Estrutura efetiva do renderer

|Camada|Evidência estática|Manter e ajustar|
|---|---|---|
|Execução|Electron Vite, React e React DOM ^19.3.1, Zustand ^5, react-i18next, react-resizable-panels ^2, todos em `package.json`. Versões declaradas.|Separar estado persistente, foco transitório e estado de execução. Garantir que o redimensionamento não remonte editor ou PTY.|
|Componentes|`src/ui/Overlay.tsx:3–9,108–110,427–429` combina Radix UI ^1.8.1 com Button e CSS Modules. cmdk, Lucide e simple-icons também constam das dependências.|Reusar contratos locais e deixar foco e colisão no componente compartilhado. Não acrescentar outra família de overlays.|
|Especialistas|Monaco, xterm com WebGL, React Markdown, KaTeX e Mermaid. Adaptadores `src/lib/monacoTheme.ts:47–49` e `src/components/Terminal/terminalViewHelpers.ts:197–211`.|Documentar exceções de canvas, ANSI e editor. Verificar dentro do widget após troca de tema. CSS externo sozinho não cobre seus pixels.|
|Android|`mobile/android/app/src/main/java/com/oxespace/mobile/ui/theme/OxeTheme.kt:40–74,144–157` adapta cores locais a Material 3 em Compose.|Compartilhar papéis e exemplos de estado. Preservar escala nativa em sp e densidade de toque.|
|Catálogo vivo|`src/components/DesignSystem/DesignSystemPage.tsx:3–15,18–45` já importa tokens e componentes e lista oito seções. O rótulo “1.5.2 Primitives” ainda expõe a versão histórica.|Usar esta página como ponto de demonstração. Gerar tabela de papéis a partir do mesmo mapeamento de nomes usado no gerador. Acrescentar exemplos equivalentes de menu de diff, Settings e decisão de agente.|

## Custo de coexistência

[Levantamento por CSS](data/style-files.tsv) de 180 arquivos em `src`. Excluindo caminhos com “generated”, PostCSS contou 7.783 regras (inclui quadros de animação), 67 declarações com `!important`, 1.155 declarações de espaço com px, 470 de altura com px e duas com literais de cor detectados pelo padrão do script. As regras globais de layout concentram 37 usos de `!important` e ThreadView.css outros 14. Em `src/styles/layout.css:901–904`, display e dimensões são anulados juntos. Antes de remover a precedência, reproduzir colapso com painéis redimensionáveis e estilos inline. O campo de profundidade mede fragmentos separados por espaços e serve para triagem. Não calcula a especificidade CSS.

[139 atributos style](data/style-inline.tsv) capturados por AST incluem geometria válida. Em `src/components/Changes/HunkOpenMenu.tsx:38`, porém, posicionamento absoluto, camada 100 e alinhamento inferior são independentes do menu compartilhado. O problema atravessa semântica, tradução e foco. O registro de [259 imports](data/style-icons.tsv) conta declarações e preserva aliases, sem contar ícones únicos nem SVG desenhado manualmente.

O [grafo](data/style-cycles.tsv) contém dois retornos por imports relativos. `src/ui/Button.tsx:2,40` usa Tooltip de Overlay e `src/ui/Overlay.tsx:5,108` usa Button. Extrair Tooltip e seu provider para um módulo folha com reexportação compatível. Confirmar ausência do ciclo e testar ícone com foco, diálogo e cancelamento. O retorno settings.store ↔ keybindings exige verificar a emissão final antes de refatorar. O scanner considera declarações estáticas TS e ignora imports inteiramente marcados como tipo. Importações dinâmicas, aliases e poda no bundle podem mudar o grafo. Nenhuma falha de inicialização foi inferida.

## Reproduzir

Na raiz com dependências instaladas, executar `node docs/audits/visual-ux/data/scan-styles.cjs`. O script lê CSS, TS e TSX do renderer e os tokens Android gerados. Grava apenas oito TSV da auditoria, sem executar o APK. O [inventário de tokens](DESIGN_TOKEN_AUDIT.md) delimita os testes executados. O [inventário de componentes](COMPONENT_INVENTORY.md) descreve a cobertura por superfície. Não inferir autoria humana ou de IA por estilo de código.
