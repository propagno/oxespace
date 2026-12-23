# Inventário de componentes

O [registro técnico](data/components.tsv) localiza declarações candidatas, linha, composição, papéis, estados, CSS, tokens, variantes e referências nominais em testes. O caminho relativo é a chave comum com o [mapa de superfícies](VISUAL_SURFACE_INVENTORY.md). Para reproduzir, executar `node docs/audits/visual-ux/data/inventory.cjs` na raiz com dependências instaladas. Leitura do renderer e do app Android, sem execução de cada variante.

O extrator usa AST TypeScript para declarações capitalizadas com indícios de JSX, lazy, memo e forwardRef. Conserva uma linha de módulo se faltar candidato. Compose usa @Composable e declaração nomeada. Pode incluir constantes, omitir wrappers e incluir auxiliares nas fronteiras de funções Kotlin. Os tokens de CSS importado pertencem ao módulo inteiro. Atributos e dimensões são indícios, inclusive nos filhos. Os quatro primeiros arquivos de teste que citam o símbolo ajudam a localizar o contrato. Não garantem execução ou cobertura. Ausência de referência também não prova ausência de teste.

## Decisões por família

|Responsabilidade e fonte em src/ui|Decisão e sobreposição|Contrato de adaptação|
|---|---|---|
|Button.tsx, Button e IconButton|Manter. Revisar botões locais por intenção e tamanho antes de migrar. Ícone sem texto requer nome independente de title.|Aumentar área acionável sem aumentar glifo. Ação rara com label no overflow.|
|Field.tsx:14–60, TextField, TextArea, Select|Manter vínculo de erro e hint. Select nativo para opções simples. Combobox pesquisável só quando houver busca real.|Não substituir label por placeholder. Na largura curta, campo abaixo do nome.|
|Field.tsx:62–155, Checkbox, Switch, Slider|Preservar diferenças entre seleção, mudança imediata e intervalo. Toggle de botão usa aria-pressed.|Prever alternativa a arrastar e leitura do valor.|
|Field.tsx:161–225, SegmentedControl, SwatchPicker, Kbd, FieldError|Manter navegação de rádio e atalho. Testar opção selecionada desabilitada e grupo vazio.|Não identificar amostra apenas pela cor. Atalho complementa menu tocável.|
|SearchInput.tsx e CommandPalette.tsx|Separar filtrar de executar. Compartilhar limpar, sem resultados e nome.|Não perder query, seleção ou foco ao mudar tamanho.|
|Overlay.tsx:153–405, Dialog, Popover, Menu, AnchoredMenu e MenuEntry|Manter base de sobreposição. Comparar Modal e ConfirmDialog pelo retorno de foco antes de depreciar caminhos. Separador por intenção.|Drawer ou diálogo total quando o conteúdo não couber. Não criar uma segunda árvore de ações.|
|InfoHint, Tooltip e auxiliares|Consolidar ativação conforme [política](PROGRESSIVE_DISCLOSURE_SPEC.md).|Acionamento explícito para toque.|
|Display.tsx:17–57, Badge, StatusDot, Panel, Toolbar|Manter. Diferenciar estado, metadado e ação. Evitar Card dentro de Panel sem unidade selecionável ou independente.|Mostre estado por nome e símbolo. Mover comandos secundários para menu.|
|Display.tsx:57–194, EmptyState, ErrorState, SuccessState, OfflineState, Notice e Skeleton|Variantes compactas para listas. Erro local não ocupa tela inteira. BrandLoader para espera inicial. Spinner e progresso só com duração indeterminada e determinada respectivamente.|Preservar dimensão do conteúdo e retorno. Anunciar transição uma vez.|
|Toast, ToastStack e Settings.tsx:80|Reutilizar desfazer quando aplicável. O helper retorna false se apply falha. Validar tratamento no chamador.|Não esconder erro persistente no toast. Proteger ação de teclado virtual.|
|Settings.tsx:12–78, SettingsSection e SettingRow|Manter wide, htmlFor e inlineDescription. Consolidar rótulo contextual. Não duplicar a linha por feature.|Ação dependente explica bloqueio junto ao controle.|
|Splitter, PaneHeader, ToolPanel, DockPanel e Sidebar|Reusar contêiner e foco. Separar geometria de seleção de destino.|Alternância de painel único em largura estreita.|
|Tabs, ListItem, TreeItem, Table e Diff nas features|Inventariar pelo papel em components.tsv. Preservar semântica específica de árvore de arquivos, grade de dados e Markdown. Não criar uma tabela universal.|Manter foco e seleção identificáveis. Rolagem horizontal local para conteúdo bidimensional.|
|Android ui/components, OxeButton, OxeIconButton, OxeTextField, SettingsAnatomy, StatusGlyph, Notice e CriticalDelayAllow|Preservar implementação Compose. Compartilhar intenção e roteiro, não JSX. Não diluir confirmação crítica em botão genérico.|TalkBack, alvo e estado em rotação precisam de ensaio nativo.|

Antes de criar uma primitiva, reproduzir a lacuna em duas composições ou demonstrar um risco de interação próprio. Manter APIs em uso durante a migração. Depreciar apenas depois de paridade de teclado, toque, foco e tema. Para comportamento esperado consultar a [matriz](COMPONENT_STATE_MATRIX.md).
