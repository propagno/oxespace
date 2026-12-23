# I1 · Abertura, primeira interação e saída durante a carga

Base 53327c32451de431c8abc95e67831c4dfb2da65f (1.6.24-beta.5). Windows 11 x64 10.0.26300, i7-11370H, 16 GiB, Node 22.22.2, Electron 44.12.2. Ensaios locais de 21/12/2026, em série, com perfis sintéticos. O executável instalado permaneceu intacto.

## Diagnóstico e decisão

- O evento de janela visível pode ocorrer mesmo se a página falhar. A coleta exige janela visível, controle de criação de workspace, abertura do formulário, foco no campo, confirmação da letra x e dois frames. O tempo da ação inclui o custo de automação do Playwright. A tecla isolada começa depois do foco. Esses números não são latência de inferência nem tempo de digitação puro.
- Os novos marcos no processo principal usam o canal local e a lista fechada de fases existentes. Banco, núcleo, serviços do workspace e MCP/auditoria estão dentro de ipc-handlers. O PTY está dentro do núcleo. Os tempos não são aditivos. window-visible é o primeiro show desde a origem de tempo do processo. A preparação do lançador é registrada separadamente.
- O cliente aguardava 100 ms mesmo quando apenas a primeira conexão ao daemon Rust esbarrava no endpoint ainda indisponível. Depois de lançar o binário, ENOENT e ECONNREFUSED usam esperas de 10, 20, 40, 80 e depois 100 ms. Permanecem o prazo de tentativas de 5 s, o handshake, a reutilização de sessão viva, o processo único e o intervalo de 100 ms para outros erros e para Node. O ganho veio da política de conexão no TypeScript. O binário Rust não mudou. Um worker, outra fronteira nativa ou adiar a reconciliação não eliminariam essa espera com a mesma simplicidade.
- Em três saídas pedidas antes da pintura a interface ainda não escutava. Cada uma expirou em incident.app.closeUnanswered. O serviço de encerramento registrou cerca de 210 ms na drenagem observada. O atraso de 3 s precedia essa etapa. Durante carga do documento principal, a entrega agora aguarda did-finish-load e confere janela, pedido ativo e ausência de hold. O prazo original já está correndo. Respostas de outra janela continuam bloqueadas. Cancelamento, trabalho não salvo, encerramento forçado por ausência de resposta e atualização preservam as regras anteriores.

## Comparação

Duas séries de quatro ciclos pareados, alternando a ordem em cada ciclo. Um processo por vez, 24 aberturas por variante. Cada ciclo usa perfis separados, abre primeiro sem banco, depois reabre e cria um workspace, por fim restaura e exige xterm montado. Os perfis novos não representam cache frio do sistema operacional. O primeiro ciclo de cada série também conta. A e B contêm as ondas anteriores e a mesma instrumentação. A diferença é apenas a espera do cliente do daemon. A correção da saída foi avaliada separadamente depois. Main e preload compilados em produção, renderer da onda de encerramento reutilizado nas duas variantes. Execução local sem instalador e sem inferência.

| Métrica em ms | Controle p50 | Candidata p50 | Variação | Controle p95 | Candidata p95 |
|---|---:|---:|---:|---:|---:|
| PTY | 147 | 86 | −41,5% | 159 | 102 |
| Janela visível | 2.293,5 | 2.145,5 | −6,5% | 3.134 | 2.895 |
| Controle visível e janela aberta | 2.590 | 2.492,5 | −3,8% | 4.257 | 3.432 |
| Processo até tecla confirmada | 3.751 | 3.542 | −5,6% | 4.814 | 4.615 |
| Início da ação até confirmação | 1.055 | 985,5 | −6,6% | 1.626 | 1.538 |
| Foco até confirmação | 122 | 119,5 | −2,0% | 201 | 204 |

O p95 usa o posto superior. Com 24 observações por variante é descritivo. O p99 seria o máximo. A tecla isolada chegou a 418 ms na candidata. O PTY melhorou nos 24 pares, a janela em 12 e a primeira ação em 17. O total inclui variação da carga local e do renderer. Atribuir toda a diferença de abertura ao PTY extrapolaria a evidência.

| Medianas em ms por perfil, 8 pares | Janela controle → candidata | Processo até tecla controle → candidata |
|---|---:|---:|
| Novo | 2.904 → 2.253,5 | 4.039,5 → 4.101 |
| Reaberto sem workspace | 1.613 → 2.272 | 3.131,5 → 3.318 |
| Restaurado | 2.293,5 → 1.409,5 | 3.989 → 3.668 |

A meta global de −15% até a janela não foi alcançada. A piora de 40,9% da mediana da janela no perfil reaberto exige réplica em ambiente controlado. A primeira ação no agregado ficou dentro da tolerância proposta de +5% no p95. A variação por perfil desaconselha promover o ajuste do PTY com base apenas no agregado. Nenhum serviço obrigatório foi postergado.

## Saída antecipada

No controle, fechar e liberar o perfil levou 3.644, 3.562 e 3.607 ms. Na correção, 801, 1.555, 1.603, 1.500 e 686 ms. A mediana comparável caiu de 3.607 para 1.500 ms. Nos cinco ensaios corrigidos, o processo terminou em 761, 1.502, 1.551, 1.449 e 647 ms. Todos começaram com janela oculta e antes de ready-to-show. Saída zero e nenhuma ocorrência de closeUnanswered nos cinco. Separadamente, a troca por Ctrl+2 e Ctrl+1 voltou ao terminal e o processo saiu em 543 ms. O cenário de saída antecipada não substitui o teste de 16 shells.

## Integração e reversão

Tratar instrumentação, política de tentativas do PTY e entrega do pedido de fechamento como mudanças separáveis. A correção de fechamento não depende da alteração de tentativas. Reverter a mudança específica se houver perda de confirmação, duplicação de diálogo, falha de autenticação ou regressão reproduzível de latência. Não alterar o prazo de proteção ao trabalho não salvo. Não há migração de dados ou alteração de protocolo.

## Verificações integradas e limites

Passaram 111 testes em 14 arquivos das frentes de inicialização, histórico, jobs, MCP e PTY. Após o ajuste de saída passaram mais 99 testes em cinco arquivos, incluindo cancelamento, diálogo mantido, pedido expirado, atualização e agentes. Passaram também a compilação de main e preload, a verificação nativa ABI 149, os limites dos bundles, o carregamento dos workers, o ESLint dos arquivos alterados e a checagem TypeScript a partir do ponto de entrada do main. O verificador de tamanho passou para os arquivos rastreados na worktree de ensaio. As medições usam o mesmo oxe-pty-daemon.exe de 7.980.544 bytes.

A suíte E2E executou quatro cenários com um worker. Passaram a verificação da proporção de baselines, o consumo do preload em repouso e a retomada de transcrições sintéticas (200 MB e mais 12 de 10 MB). Uma amostra registrou 468,4 ms para listar a frio, 123,5 ms para importar, 56,1 ms de maior pausa do main na importação e 77 ms para abrir a conversa. As medianas de working set do renderer em repouso foram 146,2 MB com preload desligado, 149,2 MB com configurações e 151,9 MB com a visão e configurações. Não representam a árvore de processos.

**Reprovado** o primeiro conteúdo em perceived-perf.spec.ts. O primeiro ensaio do OxeChat a frio deu 253,7 ms. A confirmação do projeto fez duas rodadas de cinco aberturas e manteve três violações. A tabela usa o maior resultado das duas medianas conforme o teste.

| Superfície | Medido | Limite |
|---|---:|---:|
| OxeChat frio | 244,1 ms | 192,5 ms |
| Configurações de agentes frias | 58,1 ms | 57,7 ms |
| OxeCode aquecido | 63,1 ms | 54,2 ms |

O teste usa OXESPACE_E2E_MOCK_NATIVE=1, que exclui a inicialização do daemon e a proteção de fechamento real. As medições de primeiro paint e primeiro paint com conteúdo não estavam disponíveis na rodada inicial. Não atribuir a reprovação a uma mudança de PTY nem relaxar os limites.

O controle instrumentado, com o mesmo renderer e sem as duas mudanças funcionais, também reprovou em cinco aberturas. O primeiro conteúdo levou 254,2 ms no OxeChat a frio, 64,7 ms nas configurações de agentes e 65 ms no OxeCode aquecido. O feedback inicial do OxeChat levou 100,4 ms. A comparação não demonstra que a nova espera do PTY causou essas violações. O próximo diagnóstico deve medir as tarefas de renderização entre o clique, a barra lateral e a timeline, preservando os limites.

A disponibilidade de RAM ficou abaixo de 2 GiB ao final da confirmação. A progressão até 16 shells exige pelo menos 2 GiB livres antes de cada etapa. Os resultados anteriores de encerramento não qualificam esta combinação. Permanecem pendentes a suíte global, rebuild completo do renderer, pacote, matriz Linux e macOS, carga prolongada com providers reais, recuperação forçada da combinação e nova progressão de encerramento. A execução local não autoriza publicação.
