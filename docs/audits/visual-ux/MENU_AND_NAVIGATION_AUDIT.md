# Menus e arquitetura da informação

[Índice por arquivo e linha](data/menus.tsv). 519 indícios em 140 arquivos, classificados por expressão em 364 de ações, 109 de escolha, 31 de navegação e 15 de inspeção. São pontos de inspeção, incluindo tipos, imports e gatilhos. Não são 519 menus. O extrator considera o primeiro sinal de cada linha. Composições indiretas, menus nativos e ações geradas em runtime podem escapar. O comportamento individual de cada instância sem captura é não verificável. A frequência real de uso exige dados de tarefas.

## Navegação global

O construtor src/components/Navigation/appMenus.ts:68–175 deriva rótulos do catálogo de comandos, cria motivos de indisponibilidade e muda a ação principal conforme a vista. Isso reduz duplicação. Quantidades abaixo excluem separadores e contam submenu como um item no nível atual. Os números são limites estruturais, pois fromAction pode retornar null.

|Menu|Composição estática|Decisão|
|---|---|---|
|OXESpace|Até 8 entradas, incluindo versão inativa, settings.about e help.about|Comparar destinos dos dois About. Se distintos, nomear pelo resultado, por exemplo “Versão e atualizações” e “Créditos”. Não apagar sem verificar destino. Manter saída separada.|
|Workspace|Até 6, com criação contextual, projeto, paleta, configuração local, MCP e uso|Preservar criação contextual e atalho. Sinalizar escopo de uso e MCP quando global. Não mover por suposição de frequência.|
|Exibir|3 zoom, sidebar, vistas em rádio e até 2 submenus|Manter item atual marcado e limites de zoom anunciados. Separar aparência de densidade e verificar nomes longos.|
|Janela|Até 14 entradas, incluindo arranjo, ferramentas, contêineres opcionais e Editar com 6 comandos|Primeiro candidato à reorganização. Recortar e colar sob Janela exigem prever hierarquia espacial para uma tarefa de edição. Testar Editar no primeiro nível em janela ampla, preservar menu contextual e atalhos. Agrupar ferramentas por tarefa sem adicionar níveis a comandos frequentes.|

A indisponibilidade com motivo em cada ação e toast na ativação (linhas 73–81) é defensável para teclado. Em grupos com o mesmo impedimento, testar uma mensagem visual compartilhada e razão programática por item. A generalização “requer workspace” deve ser conferida quando houver outro impedimento. Não transformar cada entrada em tutorial.

## Superfícies contextuais

|Evidência relativa a src|Análise e critério de revisão|
|---|---|
|ui/Overlay.tsx:224–328,357–405|MenuEntry aceita hint, ícone, atalho, grupos e perigo. orderMenuEntries separa ações destrutivas no fim. Testar os caminhos especializados de Navigation/AppMenuBar.tsx também. Confirmar um único separador, sem cabeçalho órfão e com retorno ao dono.|
|components/Settings/SettingsCenter.tsx:61–105,264–271,340|Comentário antigo cita nove seções. Cadastro ativo possui oito e 15 páginas. Geral agrega notificações, Aparência e Agentes têm uma página cada, Segurança tem duas, MCP uma, Terminal duas, Integrações duas e Dados quatro. Busca muda granularidade para página. Mostrar breadcrumb de seção e escopo no resultado, preservar IDs para links. Testar busca de diagnóstico e histórico na categoria ampla Dados.|
|components/Threads/ThreadContextMenu.tsx:42–99|Quatro ações em campo, duas em seleção e duas em mensagem. Preservar variação por alvo, verificar read-only, citação de Markdown e retorno ao campo. Atalhos Ctrl literais divergem de formatChord em appMenus. Confirmar plataformas atendidas.|
|components/Terminal/terminalContextMenu.tsx:50–58|Copiar, colar, selecionar tudo, limpar e opcionalmente enviar ao chat. Conferir limpeza versus seleção, foco de terminal e atalho de interrupção. Evitar transportar Ctrl+C de campo de texto automaticamente.|
|components/Threads/ThreadConfigurationBar.tsx:71,155|Modelo, esforço e permissões por popover. Em narrow há entrada de ajustes do turno. Preservar valor atual e sinal de permissão ampliada fora do overflow. Validar fechamento em cascata com confirmação.|
|components/MCP/McpToolPickerPopover.tsx:299–316|Busca força expansão mesmo após comando de recolher. Priorizar override manual até próxima consulta. Escopo e riscos em [mapa](VISUAL_SURFACE_INVENTORY.md).|
|components/Threads/ThreadSidebarRow.tsx:27–35, Sidebar, Workspace e Grid|Separar seleção da linha de ações adjacentes. Revelar também com focus-within, manter botão acionável por toque. Conferir foco de filho delegado ao recolher pai.|
|OxeAgents, Agents, Changes, GitHub, Containers, Editor, PathMenu e OxeQuery no índice|Seletores de entidades devem indicar alvo atual e nome completo na inspeção. Menus de linha, célula, referência e conexão não devem agir sobre a seleção anterior. Validar clique direito na última linha, seleção por teclado e cancelamento.|
|Android/live e Android/settings|Menus nativos e ações condicionadas por sessão requerem aparelho ou emulador conectado. Preservar ação visível para operações frequentes, sheet para opções e voltar por nível. Não inferir paridade pelo renderer.|

## Modelo de item e teste

Ícone opcional, verbo ou destino, estado, atalho e indicador de submenu. Uma linha adicional somente se mudar a escolha ou explicar impedimento. Não utilizar ícone de marca para indicar confiança. Primeiro ações do objeto, depois opções e inspeção, por último perigo. Usar lista de escolha para valor persistente e menu para comando. Nunca reaproveitar role menu em formulário.

Comandos e paleta devem resolver a mesma ação e refletir atalhos configurados. Testar primeira e última opção, setas, Escape, letras, submenu junto à borda, item desabilitado, perda do alvo, mudança de idioma e toque. Em listas grandes preservar busca e opção ativa no scroll. Medir conclusão e erros ao comparar a estrutura atual e a proposta com usuários.
