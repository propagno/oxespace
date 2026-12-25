# OxeChat · recursos e abertura após a 1.6.27

Worktree de implementação com base em `0fe5dcbd4`. Referência do protocolo em [qualificação de recursos](resources-1624.md), [capacidade Ubuntu](ubuntu-mcp-capacity.md) e [perfis por projeto](claude-mcp-profile.md).

## Medição de controle no Windows

Windows 11 x64, Core i7-11370H, 16 GB, 24/12/2026. Extração dos dois instaladores locais, sem instalar nem substituir a versão em uso. Comparação do executável de cada cópia com o original via `scripts/check-fuses.mjs` confirmou apenas o byte do inspetor alterado. O código de cada pacote permaneceu intacto.

- SHA-256 de app.asar 1.6.26 — `DCAE1C81A31AD2A52EFD9D5FA415CCE3E672FF58210A22861E5D9AF4DC5D704D`.
- SHA-256 de app.asar 1.6.27 — `2D346DCB724789647045CD59CA020F0F87647D81628484EF288B9CA10AB4209E`.

Use duas cópias instrumentadas e verificadas, nunca a instalação pessoal. Defina `OXE_RESOURCE_CONTROL` e `OXE_RESOURCE_CANDIDATE` com caminhos absolutos dos executáveis. Rode com um worker, sem repetição automática.

```sh
npx --no-install playwright test --config playwright.tools.config.ts --workers=1 --retries=0 e2e/perf/resource-pairs.spec.ts
```

Cada linha `[resource-pair]` preserva versão, ordem, intervalos de startup em ms e grupos em bytes. Perfis vazios diferentes a cada abertura, atualizações desligadas, diretórios de contas temporários e nenhuma mensagem enviada. Ordem alternada. Após o botão de workspace e a marca de interatividade, esperar cinco segundos. Se houver sondagem de agente ou cobertura parcial, conferir novamente por até cinco leituras espaçadas em dois segundos. Um lado inválido exige repetir o par inteiro. Comparar somente inventários equivalentes. Tempo até interatividade é contado pelo processo, sem incluir a espera da amostra.

| Par | Ordem | Privada 26 / 27, MiB | RSS 26 / 27, MiB | Interativa 26 / 27, ms |
|---|---|---|---|---|
| 1 | AB | 249,06 / 257,32 | 573,87 / 578,08 | 2.862 / 3.127 |
| 2 | BA | 253,32 / 250,73 | 574,96 / 571,96 | 3.580 / 3.087 |
| 3 | AB | 246,78 / 249,79 | 567,35 / 571,04 | 3.214 / 3.135 |
| 4 | BA | 246,55 / 247,98 | 569,05 / 569,54 | 3.623 / 3.258 |
| 5 | AB | 258,81 / 248,51 | 579,94 / 569,41 | 1.579 / 2.742 |
| Mediana | | 249,06 / 249,79 | 573,87 / 571,04 | 3.214 / 3.127 |

Seis PIDs por amostra final. A mediana das diferenças pareadas de memória privada foi +1,43 MiB, variando de −10,30 a +8,26 MiB. A amostra não reproduziu o pico de vários GiB. Houve compilação concorrente no host e a RAM disponível variou, especialmente no quinto par. Tratar a comparação como exploratória. Não inferir diferença causal de abertura nem de memória sob carga. Ambas as medianas de abertura justificam a investigação das fases. O critério oficial de desempenho exige o teste específico de abertura.

A tentativa com identificação do executável pelo launcher do Windows foi descartada e a validação passou a usar o caminho do próprio Electron. Outra rodada foi interrompida por RAM livre inferior a 3 GiB. Na rodada seguinte, o quinto par não estabilizou e foi repetido integralmente. Houve esperas de fechamento superiores a quatro segundos no ambiente compartilhado. Este cenário não qualifica encerramento de PTYs, repouso prolongado, uso de provedores reais ou a candidata modificada.

## Propriedade e decisões

| Origem | Evidência e autoridade | Ação admissível |
|---|---|---|
| Janela, renderer e GPU | `app.getAppMetrics`, raiz Electron e amostras do daemon | Reportar conjunto de trabalho e métricas privadas quando disponíveis. O monitor não encerra processos. |
| Job gerenciado | Registro em `backgroundRoots` ligado ao job e workspace | A fila existente admite apenas os jobs elegíveis. Cancelamento segue o serviço e as permissões originais. |
| Adaptador gerenciado | Registro atual do processo do agente, contexto e geração | Suspensão respeita fila, atividade, aprovação, concessões e delegados. O contador de PIDs não é autorização. |
| CLI aninhado ou iniciado manualmente | Descendência ou grupo de terminal, sem garantia de controle individual | Observar. Somente o dono do terminal ou da tarefa pode controlar sua execução pelo fluxo existente. |
| MCP interno gerenciado | Gerenciador de servidores, confiança e requisições em curso | Compartilhar apenas início compatível, preservar o ciclo de vida existente. |
| MCP stdio por perfil de projeto | Opt-in explícito no transporte de Claude, Codex ou Antigravity, filtrado pela política e escopo | Reutilizar descoberta estática somente quando elegível. Não compartilhar chamadas, sessão, autorização nem navegador. CLI com configuração própria fica sob controle do provider. |
| Daemon, PTY sem aba e outros | Grupos do daemon e PID com início confirmado quando disponível | Mostrar como tal. Sem interromper o trabalho ao perder associação com a aba ou durante a leitura. |

O coletor Rust já obtém memória privada no Windows com verificação da criação do processo e PSS no Linux em amostras com cobertura. A revisão do host verifica se o objeto de registro do job ou adaptador ainda é o mesmo após a consulta assíncrona com raízes filtradas. Se mudou, a amostra fica parcial e a associação antiga é descartada. A próxima leitura reavalia o dono. Contadores ausentes continuam indisponíveis. Nenhuma alteração do protocolo do daemon.

O painel preserva a série histórica de RSS e identifica separadamente a métrica principal. O detalhe do pico representa até 120 leituras dos últimos dez minutos enquanto o monitor estiver visível. Armazena cinco contribuintes por amostra e o restante agregado, sem PIDs, títulos, caminhos, comandos, tokens ou persistência em disco. Uma lacuna entre amostras ou um pico parcial limita a interpretação. O indicador não pode reconstituir o pico da captura anterior à implementação.

## Experimentos e reversão

- A descoberta de teste atravessa o transporte real, um cliente sintético e o relay em subprocessos. O filtro antes descartava a chave de descoberta sem estado e o segundo cliente iniciava novamente o backend. Para cada um dos três perfis, as duas descobertas agora requerem uma partida do backend de teste. A rota convencional permaneceu em uma. O opt-in e a política de confiança continuam iguais. O teste não mede memória dos clientes reais. Em caso de regressão, retirar o piloto do perfil de teste e usar conexão direta na próxima partida, sem repetir chamadas.
- As fases `workspace-*` dividem o bootstrap em intervalos consecutivos. Consultar duração e, quando disponível, tempo ocioso do loop. Não somar com o intervalo pai. Atividade do loop pode envolver outros serviços. A instrumentação não prova a causa de I/O nem adia os serviços. Comparar com vários projetos e caminhos indisponíveis antes de alterar a ordem.
- Apresentação, associação de donos, instrumentação e transporte podem ser revertidos separadamente sem migração de dados. Antes de qualquer promoção, qualificar o pacote candidato em repouso, com provedores ativos e sob pressão, incluindo a matriz de Ubuntu e testes de encerramento com observador independente.

## Validação da candidata local no Windows

Build de produção do diretório de trabalho, lançado pelo Electron de desenvolvimento com o daemon Rust da 1.6.27. A primeira compilação deixou 4,6% de margem no arquivo de entrada do renderer, abaixo dos 5% exigidos. Adiar a importação do indicador até a barra de status estar pronta reduziu o arquivo de 292.060 para 286.741 bytes. A compilação seguinte passou com 6,3% de margem, sem alterar o orçamento. Essa diferença mede o tamanho da entrada. O módulo continua disponível sob demanda.

O teste de abertura conferiu a ordem dos 14 intervalos dentro de `workspace-services` e contou os projetos registrados por IPC. A primeira montagem agrupou as pastas sob um repositório Git ancestral e foi descartada. Na repetição cada projeto recebeu seu próprio repositório. Após a segunda abertura um deles foi movido com o aplicativo fechado.

| Cenário | Até interatividade | Serviços do workspace | Importações dentro dos serviços |
|---|---:|---:|---:|
| Perfil novo | 1.766 ms | 294 ms | 170 ms |
| 30 projetos registrados | 1.538 ms | 338 ms | 187 ms |
| 30 projetos, um caminho indisponível | 2.361 ms | 356 ms | 205 ms |

Uma observação por cenário. As importações foram o maior intervalo interno nas três aberturas. Repetir em ordem alternada antes de escolher o que adiar. As condições diferem da comparação entre instaladores.

Para repetir em série, gerar o build e apontar `OXESPACE_RUST_PTY_DAEMON` para o daemon Windows qualificado. Usar `OXESPACE_PTY_HOST=rust-daemon`, `OXESPACE_REQUIRE_RUST_DAEMON=1` e `OXE_VERIFY_PRIVATE_MEMORY=1`.

```sh
npx --no-install playwright test --config playwright.tools.config.ts --workers=1 --retries=0 e2e/perf/workspace-startup.spec.ts
npx --no-install playwright test --config playwright.acceptance.config.ts --workers=1 --retries=0 resource-memory.spec.ts --grep "private memory in the real monitor"
```

- Passaram `npm run build`, `npm run typecheck` e `npm run lint`, incluindo contratos MCP e limites de arquivos. ESLint registrou 324 avisos e zero erros no repositório. O único aviso nos arquivos alterados, no efeito em `AppStatusBar.tsx`, também ocorre na base limpa. A suíte completa de testes, a matriz de sistemas operacionais e a qualificação de release ficaram fora desta rodada.
- Passaram 158 testes dirigidos em 28 arquivos com `npm run test:electron` e um worker. Cobertura de recursos, troca de dono, inicialização, MCP, transporte, replay, fila, suspensão, barra de status, design e tradução.
- Passaram a abertura nos três cenários e as duas verificações de interface em português e inglês. Temas claro e escuro, larguras de 900 e 1.280 px, teclado e visibilidade da janela. Uma comparação visual local adicional conferiu o rodapé antes de abrir o diálogo e a expansão do pico com Enter. As capturas ilustram a apresentação e não constituem um par de consumo.
- A candidata não foi instalada ou publicada. A coleta original de 92 PIDs não contém leitura privada simultânea. Repetir com carga controlada de agentes e MCP, acompanhar o retorno ao repouso após o prazo de suspensão e separar a memória de compiladores antes de alterar políticas de concorrência ou encerramento.

## Segundo lote · Monitor e fila de comandos locais

O rodapé e o painel mantêm a mesma leitura principal. O painel prioriza RAM, CPU e memória disponível, mantém o pico histórico em RSS e permite filtrar por nome ou PID exato. Ordenação decrescente por memória, CPU ou número de processos, com desempate pelo PID de origem. As barras representam a fração da memória atribuída a cada grupo no total da aplicação, inclusive durante a busca. Se algum grupo não tiver o contador principal, todas as linhas usam RSS identificado. A filtragem é local. Projetos, provedores e o histórico continuam abrangendo a amostra completa. A série de CPU usa um caminho SVG independente da quantidade de medições. O primeiro Esc no campo preenchido limpa a busca. O segundo fecha o diálogo.

### Operação do piloto

- Escopo restrito a tarefas gerenciadas com autorização válida e `allowQueue` booleano verdadeiro, fora de tarefas revisadas e workspaces `thread:`. A solicitação passa pelo validador existente em `job-commands.ts`. A fila não intercepta comandos autônomos de provedores, terminais interativos ou processos iniciados fora desse caminho.
- O classificador compartilhado de comandos reconhece formas exatas de build e typecheck, além de `cargo test`, `vitest run` e `tsc --noEmit` e variantes explícitas em `shared/batch-command.ts`. Nenhum argumento é reescrito. Comandos compostos, observadores, wrappers não reconhecidos e `npm test` seguem o caminho direto. Scripts de projeto podem invocar etapas arbitrárias. A classificação serve apenas para agendamento.
- Para observar sem serialização, iniciar o perfil de teste com `OXESPACE_BUILD_ADMISSION=observe` e `OXESPACE_SERIAL_BUILDS=0`. Usar orçamentos inteiros positivos em MiB por classe em `OXESPACE_BUILD_BUDGET_MIB`, `OXESPACE_TYPECHECK_BUDGET_MIB` e `OXESPACE_TEST_BUDGET_MIB`. Sem estimativa, o diagnóstico retorna `unknown`. A observação registra `build-admission` com classe, decisão e identificador de tarefa anonimizado no gravador local. Uma decisão de espera não impede a partida nesse modo.
- A margem existente equivale ao menor valor entre 10% da RAM e 1.536 MiB. À margem se somam o orçamento da nova tarefa e a parcela ainda não observada das reservas ativas. Uma amostra privada completa reduz a reserva residual daquela tarefa. Após 7,5 s sem evidência atual, a simulação se torna inconclusiva. Não há nova sondagem do daemon nem gravação de comandos. No Linux, a falta de contador privado limita a simulação de sobreposição.
- Para ensaiar o bloqueio, iniciar um perfil separado com `OXESPACE_SERIAL_BUILDS=1` e `OXESPACE_BUILD_ADMISSION=pilot`. A fila mantém uma vaga até o fechamento do processo. O orçamento adicional se aplica apenas se configurado. Uma estimativa ausente preserva o controle de pressão anterior. O piloto exige duas leituras favoráveis para a mesma tarefa, permite que outro workspace avance e preserva a ordem local, o teto de 32 esperas e o prazo de dez minutos. Motivos de espera são transitórios e não criam eventos adicionais no registro do ciclo de vida. Cancelamento, autorização e revalidação de pasta permanecem no serviço existente.
- Para reverter, retirar os parâmetros experimentais na próxima inicialização após escoar as tarefas. A variável de serialização sozinha mantém a fila com a lista ampliada de comandos. Para voltar ao modo sem fila, desativá-la também. Nenhum parâmetro foi configurado na instalação pessoal.

### Medição de custo do compilador

Na recompilação de produção, 40 amostras de `Win32_PerfFormattedData_PerfProc_Process` entre 10h52min01 e 10h54min20 registraram de 2.107 a 3.755 MiB de conjunto de trabalho privado do Node que executava o Vite. O observador conferiu o PID e o horário de início. Intervalos de aproximadamente três segundos mais o tempo de consulta, em host compartilhado. O mínimo de memória livre visto em uma consulta separada foi de aproximadamente 640 MiB. O renderer compilou em 3 min 27 s. A observação parcial de um único processo não cobre toda a árvore nem estabelece um limite seguro. Repetir por classe de comando, incluindo pico da árvore, retomada e tempo em fila antes de definir padrões.

### Resultado do segundo lote

- Passaram o build com verificação de orçamento, as duas configurações de TypeScript, os contratos MCP e a verificação de tamanho. Nesta rodada o ESLint foi executado nos arquivos TypeScript alterados. Nenhum erro e um aviso já presente na base em `AppStatusBar.tsx`.
- A primeira regressão revelou notificações redundantes de estado pendente e uma consulta de teste ambígua entre o histórico e a lista ao vivo. Corrigidos os dois casos, 194 testes passaram em 35 arquivos com um worker. A simulação usou uma tarefa local que gravou um único marcador apesar da previsão de espera. O piloto impediu a partida de um trabalho sem margem e permitiu cancelá-lo antes de criar o processo.
- A primeira execução no Electron revelou que Esc no campo preenchido fechava o diálogo. A correção passou nos dois idiomas e nos dois temas, incluindo busca, ordenação por CPU, controle de pico e fechamento. Teste local adicional com viewport de 480 px confirmou a largura do diálogo, ausência de transbordamento horizontal das linhas e restauração do foco. O observador do Playwright registrou fechamento de 3.167 ms nesse último ensaio, saída do processo em 3.098 ms, sem rastreamento interno do encerramento. Acima da referência de 2 s. Repetir com instrumentação dedicada antes da promoção.
- Evidências locais em `dist/` da worktree. A captura anterior é `candidate.png`. As novas estão em `pw-monitor-v3/` e `monitor-compact.png`. Coleta parcial em `vite4.csv`. Logs em `suite4.log`, `types4.log`, `build4.log`, `lint4.log`, `monitor-v3.log` e `compact.log`. Esses artefatos temporários não integram o patch.
- A política de admissão continua experimental. Ainda faltam calibrar orçamentos por classe com repetições, medir os efeitos sob carga de provedores reais, validar Linux e macOS e qualificar o pacote. A decisão de ativação não deve se basear nesta execução isolada.
