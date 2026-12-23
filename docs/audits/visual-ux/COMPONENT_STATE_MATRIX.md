# Matriz de estados

**AS-IS** por símbolo em [components.tsv](data/components.tsv), colunas de estados e semântica. Um termo pode pertencer ao CSS compartilhado, a um comentário ou a um filho. Não representa um teste positivo. **TO-BE** abaixo por família. Não aplicar estados incompatíveis, por exemplo hover em texto informativo ou selected em botão de comando simples.

|Família|Repouso e interação|Persistência e exceções|Ensaio de contrato|
|---|---|---|---|
|Button, IconButton, ação de toolbar|Nome, hover, focus-visible, active|Disabled com motivo, busy preserva largura, erro recupera ação|Tab, Space, Enter e toque disparam uma vez. Nome durante loading.|
|Switch, Checkbox, Radio, toggle, amostra|Foco e pressão independentes de checked ou pressed|Disabled mantém leitura. Falha reverte e avisa.|Setas no grupo e Space. Distinguir seleção sem cor.|
|Input, TextArea, busca, Slider|Vazio, preenchido, foco, edição|Invalid, read-only copiável, disabled, salvando|Valor persiste no erro. Reset respeita escopo.|
|Select, combobox, paleta|Fechado, expanded, opção ativa e selecionada|Filtrando, sem opções, falha, dados antigos|Setas não confirmam prematuramente. Escape restaura foco.|
|Menu, submenu, contexto|Hover e foco equivalentes, aberto, item marcado|Indisponível explica impedimento. Perigo separado.|Setas, Home, End, Escape por nível e retorno ao dono.|
|Tooltip, InfoHint, Popover|Atraso cancelável, visível, dispensado|Reposição, gatilho desmontado|Cruzar ponteiro, tocar ajuda, Escape.|
|Dialog, confirmação, drawer|Aberto com foco inicial e fundo inerte|Dirty, salvando, erro, fechar|Tab em ciclo interno. Nenhuma aprovação implícita.|
|SettingsRow e section|Padrão, personalizado, herdado|Override, dependente, desfazer, falha|Mudar escopo com edição não salva.|
|ListItem, TreeItem, Sidebar, tabs|Atual, selecionado, expandido, foco distinto|Reordenando, removido, vazio, offline|Fechar selecionado foca vizinho. Alternativa ao arraste.|
|Splitter, painel e terminal|Foco, movimento, limite|Desconectado, redimensionado, saída rápida|Teclado, reconexão e preservação da sessão.|
|Tabela, diff e arquivo|Linha atual, seleção, inserção e remoção|Conflito, binário, read-only, sem alterações|Sinais além da cor e cabeçalhos associados.|
|Badge, indicador, spinner, progress e skeleton|Idle, running, progresso conhecido ou desconhecido|Success, warning, failure, interrupção|Sem animação contínua obrigatória. Fim anunciado uma vez.|
|Notice, toast, vazio, erro, offline|Entrada, leitura, ação e saída|Retry, desfazer, expiração, reconexão|Não perder operação enquanto foco está na mensagem.|
|Atividade, plano, ferramenta e subagente|Resumo, expandido, streaming|Cancelado, parcial, erro, repetição|Nova saída não recolhe detalhes nem rouba rolagem.|
|Aprovação e MCP|Escopo, risco, pendente, decisão|Quarentena, expirada, rejeitada, concluída|Decisão única, resultado persistente e log correlacionado.|

Repetir nos dois modos, com contraste de foco, ampliação de texto e redução de movimento. Android requer ensaio nativo equivalente com TalkBack. Em todos os casos distinguir foco de seleção e estado transitório de resultado.
