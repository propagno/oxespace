# OxeChat e runtime nativo em 1.6.19

Base de trabalho `35356f52b4f1db0a789faf52bc4b203ed4846930`. Continuação de
[rust-chat-waves-1618](rust-chat-waves-1618.md). A entrega é local. A publicação pertence à frente de release.

## Decisões por onda

| Onda | Prioridade e decisão | Critério verificável |
| --- | --- | --- |
| 0 | Fixar a base consolidada e repetir os contratos com o mesmo Electron. | As quatro reproduções de troca de dono do processo e uma de invalidação do cache falhavam na base. |
| 1 | P1. Limitar saída por conexão no daemon Rust existente. Dados e controle usam a mesma FIFO, com reservas distintas. | 8 MiB de dados e duas vezes o limite de frame mais delimitadores para controle. Cada item custa no mínimo 2 KiB até o flush. Escrita bloqueada por 15 s encerra a conexão. São limites da fila, não do RSS. |
| 2 | P1. A projeção incremental aceita o sufixo de metadados e reutiliza a contagem enquanto os arrays de arquivos e as raízes permanecem idênticos. | Comparar com projeção completa. Preservar ordem, grupos e histórico. O painel oculto adia o cálculo detalhado. |
| 3 | P0. Checkpoint da Timeline v3 deriva de fatos persistidos e sanitizados, sem incorporar edições especulativas. | Sequência contínua, tamanho, digest das revisões utilizadas, rewind e rollback. O replay público continua verificando a cauda completa. O banco e o schema permanecem compatíveis. |
| 4 | P1. Dividir hashes em até 500 caminhos, no máximo duas raízes por verificação em massa. Compartilhar varreduras em andamento por workspace e raiz. | 1.001 caminhos em 500 + 500 + 1. Resultado invalidado não repovoa o cache. Fallback em disco em caso de falha. Ordenação estável da paleta e das menções, mesmo com empate. |
| 5 | P0. Revalidar propriedade no registro de agentes após esperas e compartilhar pedidos de parada concorrentes. | Uma saída tardia não encerra nem remove o substituto. A identidade do registro não constitui prova de identidade de um processo externo ao aplicativo. |
| 6 | Qualificar o binário com o cliente real e comparar o mesmo SHA nas plataformas suportadas. | A matriz de distribuição e a ativação dependem das verificações abaixo. |

O transporte tenta uma nova conexão autenticada no endpoint atual quando perde uma sessão anexada.
Uma segunda queda em menos de cinco segundos encerra os proxies locais para evitar um ciclo.
Não repete comandos nem injeta o ring buffer no fluxo ativo. A saída produzida durante a lacuna pode
não aparecer no cliente. O processo continua sob o daemon se este sobreviver. A recuperação não recria
processos mortos. A política de aprovação de ferramentas fica intacta.

O modo experimental `OXE_RUST_CHAT=checkpoint-auto` conserva a seleção por volume e densidade.
Após resposta inválida ou indisponibilidade, a mesma contagem usa o algoritmo local por um segundo
antes de tentar novamente. O padrão segue `resources`. O evento de diagnóstico não inclui conteúdo.
O custo de transportar referências do renderer, abrir outro processo ou duplicar o índice persistente
não se justifica pelos ensaios atuais. A invalidação por raiz é conservadora porque GitDiffFile não
informa o tipo de mudança estrutural. A janela de validade anterior continua valendo sem watcher.

## Reproduzir

Usar worktree isolada, banco de testes, ABI do Electron e um worker por vez.
Executar `cargo test --locked --manifest-path native/Cargo.toml -p oxe-pty-daemon -- --test-threads=1`
e compilar o executável do mesmo checkout. Apontar `OXESPACE_RUST_PTY_DAEMON` para esse binário.
Definir `OXESPACE_REQUIRE_RUST_DAEMON=1` e `OXE_CHAT_CONTRACT=1` para
`npm run test:electron -- tests/integration/rust-pty-daemon.test.ts --maxWorkers=1`.

Para medir separadamente, definir `OXE_JOURNAL_BENCH=1`, `OXE_STREAM_PROJECTION_BENCH=1`
e `OXE_PICKER_BENCH=1`. Executar
`npm run test:electron -- tests/integration/thread-execution-v3.test.ts tests/unit/thread-history-projection.test.ts tests/unit/top-ranked-paths.test.ts --maxWorkers=1 --silent=false`.

## Promoção e reversão

O job rust-qualification de nightly.yml exige despacho pelo mantenedor em main, suite rust.
Para candidato externo à main, usar full ou stress e o SHA exato de integration/stable-1619.
Comparar o mesmo pacote em Windows x64, Linux e macOS x64/ARM64. Validar o fluxo de streaming
até conteúdo visível, aprovação, cancelamento, reinício e recuperação. Bloquear promoção se houver
divergência do replay, duplicação, comando reenviado ou crescimento contínuo de memória.
O resultado anterior de 1.6.18 não qualifica este código.

Reverter cliente e daemon juntos em caso de falha de transporte. Para a rota opcional, retirar
checkpoint-auto do ambiente. As demais alterações permitem reverter os respectivos arquivos
sem migração de dados. A reversão não reconstrói automaticamente evidências já descartadas.

## Evidências no Windows x64

Código `38d778fe2`, Intel i7-11370H, 16 GB, Node 22.22.2, Electron 44.12.2, Rust 1.88.0.
Host compartilhado. Daemon em dev sem debug info, addon em release, renderer de produção.
Não comparar o desempenho do binário dev com o de um pacote de distribuição.

| Operação isolada em ms | p95 anterior | p95 candidato | Condição |
| --- | ---: | ---: | --- |
| Contagem de arquivos | 7,398 | 0,087 | 1.000 turnos, 5 aquecimentos e 50 amostras no mesmo ensaio |
| Seleção dos oito melhores resultados | 9,183 | 0,830 | 50 mil caminhos, ranking sintético, 5 aquecimentos e 50 amostras |
| Checkpoint v3 | 517,152 | 64,336 | SQLite em memória, 12–24 mil eventos, 3 aquecimentos e 20 amostras na worktree de implementação |
| Replay v3 | 19,910 | 23,887 | Mesma comparação, variação inconclusiva |

A nova rodada integrada retornou 31,613 ms de p95 no checkpoint e 18,035 ms no replay.
A diferença entre rodadas evidencia a variabilidade da máquina. Evitar extrapolar esses resultados
para uma instalação real. Métricas de CPU, memória sustentada e throughput ainda não foram comparadas.

O Playwright executou `oxechat-stream-perf.spec.ts` com `OXE_CHAT_BENCH=1`,
`OXE_CHAT_REPORT=1`, `OXE_CHAT_RUNS=30`, um aquecimento, um worker e zero retries.
O provider é simulado, com IPC real e medição de texto visível via requestAnimationFrame.
O ensaio não mede a rede, o modelo, o tempo de apresentação da GPU nem o daemon de terminal.

| Intervalo em ms | n | p50 | p95 | p99 |
| --- | ---: | ---: | ---: | ---: |
| Enter até mensagem do usuário | 30 | 9,7 | 15,3 | 15,5 |
| Enter até primeiro conteúdo | 30 | 62,8 | 84,1 | 89,9 |
| Digitação durante streaming | 30 | 10,9 | 15,8 | 17,2 |
| Item recebido até marcador visível | 600 | 19,6 | 27,0 | 30,7 |
| Intervalo entre mudanças visíveis | 689 | 27,2 | 50,3 | 67,0 |

A última métrica inclui a cadência da fonte simulada, com p95 de 34,6 ms entre chegadas.
Não representa tempo de renderização isolado. As amostras locais estão em
`dist/chat-samples-38d778fe2.json`. Regerar o resumo com `node scripts/chat-perf-report.mjs` e o caminho do arquivo.

Typecheck, build, orçamentos do bundle, importações e os dois testes do gerador de relatório passaram.
O Electron passou em 89 testes selecionados, mais 37 de regressão e 10 de contrato nativo.
Três sondas de carga opcionais do contrato ficaram desativadas. O teste real de reconexão confirmou
o mesmo PID e a continuidade das respostas sem repetir a primeira. A primeira rodada de contrato
exigiu compilar o addon ausente com `node scripts/build-chat-node.mjs`. ESLint nos arquivos alterados
registrou dez avisos e nenhum erro. Os testes da paleta emitiram avisos de act do React.
Rustfmt passou nos arquivos alterados. O check completo do daemon aponta diferenças preexistentes
em job.rs, rpc_remote.rs e rpc_wave2.rs a rpc_wave4.rs. Nenhum baseline foi alterado.

## Pendência de encerramento

O Cargo passou em 494 testes do workspace com um microbenchmark opcional ignorado.
O teste Playwright `quit-many-shells.spec.ts` reprovou com o binário dev e testes do Cargo
concorrentes. O limite é 2.000 ms. O aplicativo registrou a fase de saída em 1.280 ms,
mas a observação externa de término levou 7.671 ms. A liberação dos pipes ocorreu
78 ms depois. O código de saída foi zero e nenhum dos 12 PIDs observados sobreviveu.
A amostra não cobre todos os 16 shells. Terminais e MCP apareciam pendentes ao fim do
orçamento interno. A segunda parte serial, de reabertura, não executou. Os 15 testes de
shutdown e flush passaram, mas não medem o intervalo até o término observado pelo Windows.

A tentativa isolada aguardou memória disponível e não chegou a lançar o Electron.
Não há comparação pareada com a base sob a mesma carga e não está demonstrada a causa
da diferença. Manter o gate aberto. Repetir em host livre com o daemon de distribuição e
perfil temporário, sem outras compilações. Registrar a saída do processo principal, o evento
de saída observado pelo teste e a liberação dos pipes. Comparar o mesmo cenário na base
antes de atribuir o atraso à alteração. Não ajustar o limite para aprovar o candidato.

## Candidato a 1.6.20

A rodada seguinte usa a mesma branch isolada. A main de referência avançou para `8fb240574`
e o pacote local ainda carrega a versão 1.6.19. A [matriz verde da main](https://github.com/propagno/oxespace/actions/runs/49185760666)
qualificou somente aquela revisão. Não reutilizar o resultado para promover o candidato.

### Estado conversacional

O teste de abertura recebeu um snapshot em execução e reteve uma linha ociosa na lista.
Outras duas reproduções fizeram uma leitura anterior chegar após o início do turno seguinte.
A seleção agora atualiza lista e janela em conjunto. Revisões inferiores dentro da mesma
época são rejeitadas também na atualização incremental e no cache. Uma nova época pode
reiniciar a numeração. Sem cursor, a comparação por revisão não se aplica.

No Windows, `e2e/oxechat-codex-live.spec.ts` com `OXE_CHAT_LIVE=codex` exercitou a conta
conectada, em projeto descartável e modo de leitura. Repetir com `OXE_CHAT_QUEUE=1` para o cenário
de fila, que exige indicador de execução e atividade visível durante o primeiro turno.
Os seis turnos terminaram, a fila voltou a zero e a resposta final preservou o contexto.
Amostras de uma conversa, em milissegundos, sem inferir percentis de quatro observações.

| Turno | Enter até mensagem | Enter até primeiro IPC | IPC até primeiro quadro | Fragmentos |
| --- | ---: | ---: | ---: | ---: |
| Resposta curta | 29 | 9993 | 28 | 1 |
| Tabela | 22 | 3494 | 24 | 150 |
| Código e resumo | 24 | 6046 | 265 | 34 |
| Retomada de contexto | 34 | 7089 | 22 | 3 |

O intervalo até IPC inclui preparação, transporte e provider. O pico local de 265 ms excede
a meta inicial. Não há dados suficientes para atribuí-lo ao Markdown ou ao provider.

### Decisão de ativação

Manter `resources` como padrão e `checkpoint-auto` opcional. Em
`node scripts/bench-checkpoint-node.mjs`, três aberturas com 6 aquecimentos e 60 amostras
por caso verificaram 990 chamadas nativas. Nos lotes densos de 32 arquivos, o p95 local
foi 2,223 / 1,506 / 1,517 ms e o automático 1,333 / 0,737 / 0,312 ms.
Lotes esparsos custaram 0,056 / 0,045 / 0,047 ms no modo local e 0,101 / 0,058 / 0,067 ms
no automático. A primeira carga isolada levou 177,567 ms. No pacote Windows, a primeira
contagem com carga levou 71,770 ms. Medir a frequência dos lotes elegíveis e o custo frio
nas demais plataformas antes de mudar o padrão. O rollback consiste em remover a opção.

### Encerramento e recuperação no Windows

Em `b1062c1d6` o daemon sinaliza as árvores de processos antes de liberar os consoles.
O Electron reconcilia o desaparecimento dos PIDs após a perda do canal. Erros de permissão
não comprovam saída. A correção de estado do OxeChat está em `a19e9c466`.

Com o daemon release em `OXESPACE_RUST_PTY_DAEMON`, executar
`playwright test quit-many-shells.spec.ts --workers=1 --retries=0` em perfil descartável.
Tempos até a saída observada pelo teste, em ms, com limite original de 2000 ms.

| Rodada | Criação | Reabertura | PIDs observados restantes |
| --- | ---: | ---: | ---: |
| 1 | 1161 | 480 | 0 |
| 2 | 1239 | 704 | 0 |
| 3 | 2602 | não executada | 0 |
| 4, CPU inicial 18%, 7269092 KiB livres | 1128 | 507 | 0 |

Na terceira rodada, o processo registrou saída em 1230 ms. A diferença até a observação
externa segue sem causa confirmada. O teste verifica 16 painéis, com inicialização sob
demanda. A quarta rodada observou 12 PIDs na criação e 4 após reabrir. Manter em aberto
a estabilidade do limite no Electron. Não inferir melhoria relativa com cargas diferentes.

Para isolar o daemon, definir `OXE_BENCH_QUIT_16=1` e `OXE_CHAT_CONTRACT=1` e executar
`vitest run tests/integration/rust-pty-daemon.test.ts --maxWorkers=1 --silent=false`.
Com 16 PIDs de cmd.exe distintos e vivos, do pedido de shutdown até confirmar a saída
de todos, duas amostras deram 421,629 e 391,127 ms. A sondagem usa intervalo de 10 ms.
O ensaio exclui inicialização e encerramento do Electron. A suíte com chat passou em
11 casos, com três medições opcionais desativadas.

O teste `e2e/packaged-recovery.spec.ts` passou com o daemon final em cópia de teste
do pacote Windows sem assinatura, com inspeção habilitada. Após matar o Electron do
perfil temporário, envio e ferramenta sintéticos foram recuperados como interrompidos
sem duplicação em duas inicializações. A prova cobre estado local. Retomada do provider
e qualificação do instalador assinado permanecem fora desse ensaio.
