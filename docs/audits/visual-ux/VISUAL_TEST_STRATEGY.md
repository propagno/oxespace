# Validação reproduzível

Plano de aceite. O [catálogo](evidence/README.md) identifica a execução de fato. D = Windows Electron 1440×900 CSS. M = Android 390×844 dp com insets, conferir também 320 dp. Outras dimensões sem unidade em CSS. Usar Mandacaru claro e escuro em cada linha salvo indicação específica. Em todos os casos começar com perfil descartável, hora e fontes fixas, repositório local de demonstração, serviços simulados e dados sem segredos. Rodar em EN e pt-BR. Antes da prova, conferir que a fixture atingiu o estado pedido.

Cada ID também nomeia a baseline proposta SO/esquema/idioma/viewport/ID-{antes,durante,depois}.png. Capturar no evento e após estabilização das fontes e do layout. Repetir duas vezes. Falha se qualquer condição visual ou acessível da linha faltar, houver perda de ação, colisão sem saída ou diff inexplicado. Aceite requer todas as condições, ausência dessas falhas e revisão da referência. Marcar NV se faltar fixture, dispositivo ou tecnologia assistiva.

| ID | Viewport | Pré-condição | Ação | Resultado visual exigido | Contrato acessível |
| --- | --- | --- | --- | --- | --- |
| S01 | D | Repo aberto | Alternar Code → Chat → Code | mesmo painel e caminho | Tab e modo anunciado |
| S02 | M | Pareado | Abrir conversa e voltar | mesma posição na lista | TalkBack anuncia destino |
| S03 | 960×640 | Dois painéis | Reduzir até mínimo | ações secundárias no overflow | alcançar última aba |
| S04 | 2560×1080 | Diff aberto | Dividir em três | diff preserva espaço e seleção | separador nomeado |
| S05 | D | 50 hunks | Abrir e ir ao último | rolagem interna e seleção visível | End e Escape |
| S06 | 1024×720 | Labels PT duplicados em comprimento | Abrir menu e comparar pares | sufixos distinguíveis sob demanda | nome integral |
| S07 | 960×640 | Última linha | Menu no canto inferior direito | reposicionado dentro da janela | Shift+F10 e retorno |
| S08 | D | Controle no canto | Pairar e cruzar popup | texto completo e persistente | Escape |
| S09 | D | Hint adjacente | Tab, aguardar e Escape | só ajuda fecha | descrição associada |
| S10 | M | Ajuda disponível | Tocar, ler, voltar | ajuda permanece até dispensa | ação equivalente acessível |
| S11 | D | Todas categorias | Rolar e trocar seção | título e seleção coincidem | ordem lógica e foco |
| S12 | D | Campo obrigatório | Salvar inválido e corrigir | erro inline some após correção | erro associado e anunciado |
| S13 | 960×640 | Termos longos | Percorrer modal até confirmar | rodapé alcançável | Tab contido e restauração |
| S14 | M | Modal longo | Abrir, rolar, voltar | sem corte pelas barras | retorno ao gatilho |
| S15 | 360×740 dp | IME instalado | Editar e enviar | cursor e envio acima do IME | foco permanece no campo |
| S16 | D | Sidebar aberta | Recolher | trilho identifica modo | expandido falso |
| S17 | D | Trilho | Expandir e escolher projeto | seleção única correta | expandido verdadeiro |
| S18 | D | Split 50/50 | Arrastar, ajustar por teclado, reabrir | sem inversão ou sobreposição | alternativa sem arraste |
| S19 | M | Terminal ativo | Digitar, rolar, enviar Ctrl+C em demo | última linha visível | teclas auxiliares nomeadas |
| S20 | D | 1000 eventos sintéticos | Ler no meio e anexar evento | âncora preservada | sem roubo de foco |
| S21 | D | Turno simulado | Iniciar e cancelar | ativo vira interrompido | status textual anunciado |
| S22 | D | Operação pendente simulada | Inspecionar, negar | escopo e decisão explícitos | sem aprovação implícita |
| S23 | D | Provider simulado com falha | Repetir | erro e recuperação sem duplicação | alerta único |
| S24 | D | Perfil novo | Abrir produto | ação inicial visível | nome da ação |
| S25 | D | Resposta atrasada 3 s | Abrir dados e aguardar | reserva de espaço e resultado | ocupado muda para pronto |
| S26 | M | Sessão conectada | Desligar rede e restaurar | offline e recuperação sem perder rascunho | anúncio de conexão |
| S27 | D | Mandacaru escuro | Inspecionar seleção e foco | papéis distinguíveis | contraste AA aplicável |
| S28 | D | Mandacaru claro | Repetir S27 | sem halo ou texto perdido | mesmo contraste mínimo |
| S29 | D | Atalaia e esquema editável se houver | Alternar e reiniciar | preferência persiste | estado textual |
| S30 | D | Mouse ausente | Criar workspace e fechar paleta | foco visível em cada etapa | sem armadilha |
| S31 | D e M | NVDA ou TalkBack | Ler turno e decisão | ordem visual coincide | nome, papel, valor e status uma vez |
| S32 | D | Movimento reduzido | Iniciar turno e abrir modal | sem pulso contínuo | estado estático |
| S33 | M | Fonte 200% | Percorrer configurações | refluxo e comandos alcançáveis | sem texto essencial cortado |
| S34 | 1280×800 | Zoom 200% e 400% | Percorrer formulário | sem scroll biaxial salvo exceção aplicável | foco não encoberto |
| S35 | D e M | PT, EN e expansão sintética | Comparar menus e validações | sem colisões | nome localizado |
| S36 | 844×390 dp | Conversa em edição | Girar e voltar | rascunho e seleção mantidos | foco recuperável |
| S37 | D | Dois repos | Alternar A/B/A | terminal e caminho de A | nome do workspace |
| S38 | D e M | Dois chats | Alternar durante execução | rascunhos separados | atividade vinculada à thread |
| S39 | D | 500 tools e 20 servidores | Filtrar, recolher e reabrir | contagem e grupos coerentes | aria-expanded correto |
| S40 | D e M | Fixture em branch temporária | Adicionar linha via composição atual | sem novo estilo equivalente | nome e descrição únicos |
| S41 | D | Fixture com token alterado | Comparar temas e reverter | diff detectado e reversível | revalidar contraste |
| S42 | D | Dois menus equivalentes | Comparar hunk e menu padrão | mesmo ritmo e saída | Escape e foco iguais |

Para controles aplicar também [estados](COMPONENT_STATE_MATRIX.md) em repouso, hover, foco, pressionado, selecionado, indisponível, pendente e falha onde existirem. Testar teclado real, toque e ponteiro separadamente. Revalidar todos os esquemas na troca de papéis semânticos. Baselines não são intercambiáveis entre plataformas.
