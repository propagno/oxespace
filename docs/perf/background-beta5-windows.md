# Saída de jobs e concorrência local no Windows

Base v1.6.24-beta.5, 53327c324, Windows 11 x64, i7-11370H, 16 GiB. Testes locais em 21/12/2026 com Electron 44.12.2, Node 22.22.2 e dados sintéticos. Perfil temporário, um worker por suíte. A medição exclui rede e inferência.

## C1 · IPC de saída

O renderer já consolida atualizações da store em 50 ms. O main ainda enumerava janelas e enviava cada linha separadamente. A agregação contábil isolada de 100 PIDs sintéticos usou 63 a 94 ms de CPU por mil chamadas. Mantivemos a frequência do monitor e o daemon. Um worker ou uma passagem adicional por Rust não eliminaria os envios por linha.

A saída de cada rajada síncrona segue no canal existente em lotes de até 128 eventos ou 32.768 unidades UTF-16 de texto. Os limites por linha e por histórico continuam no serviço. Uma microtarefa envia a sobra, e uma mudança de estado drena o que a precede. O preload aceita o formato unitário e o agrupado e preserva os callbacks individuais. Atualizar main e preload juntos. A notificação interna de invalidação ocorre uma vez por envio. O snapshot segue disponível pelo mesmo contrato. A fila do chat, os eventos de provider e as aprovações não passam pelo agrupador.

### Evidência

- Microbenchmark em janela oculta com 12.000 linhas por rodada, rajadas de 400, dois aquecimentos por variante e dez pares alternados. Houve 12.001 envios por rodada no controle e 121 com lotes, incluindo o evento final. Mediana até a confirmação do receptor de 99,5 para 14,5 ms. CPU total do main de 1.295 para 95 ms. O contador no Windows é granular, por isso somamos as rodadas.
- Um processo filho real escreveu 12.000 linhas Unicode e um trecho sem quebra. O teste com BackgroundManager, manipuladores IPC e preload compilado recebeu as 12.001 linhas sem divergência em 508 envios de saída. O buffer final continha as últimas 1.000 linhas e o último texto era `fim`. O número de envios varia com os blocos entregues pelo SO.
- O benchmark original `e2e/oxechat-stream-perf.spec.ts` passou com dez turnos após aquecimento. P95 de 24,3 ms entre o item recebido por IPC e o quadro com o texto em 200 observações. Esse intervalo começa no renderer. Não mede o tempo dentro do adaptador nem o instante físico de apresentação da GPU.

### OxeChat com saída concorrente

Duas sessões do benchmark de streaming, com a ordem invertida na segunda. A cada trecho, injetamos 400 eventos de saída alternando três identificadores de job. O teste usa a mesma aplicação compilada, o mesmo preload e alterna o envio unitário e o agrupador da candidata no main. Os eventos de saída são sintéticos. Não há três compiladores ou providers reais neste ensaio. A janela de CPU vai do início do handler de envio até o último trecho da resposta. Duas rodadas de aquecimento por sessão, 30 turnos medidos por variante. P95 por posto mais próximo.

| Medida | Por linha | Em lotes |
|---|---:|---:|
| Envios de saída em 30 turnos | 300.000 | 3.000 |
| CPU acumulada do main | 7.422 ms | 1.891 ms |
| Confirmação visual da mensagem p95 | 10,1 ms | 23,6 ms |
| Primeiro quadro de resposta p95 | 71,6 ms | 71,5 ms |
| Primeiro quadro de resposta máximo | 74,1 ms | 78,7 ms |
| Trecho IPC até quadro p95, 600 amostras por modo | 23,8 ms | 23,5 ms |

O receptor conferiu a sequência de 640.000 eventos com os aquecimentos, sem divergência. O consumo de CPU no intervalo caiu 74,5% e a diferença de p95 até o primeiro quadro foi de 0,1 ms. Não inferimos aceleração perceptível da resposta. A confirmação visual do envio piorou no p95, embora ainda abaixo da meta de 100 ms. A primeira rajada de saída é injetada por temporizador após o envio. Duas sessões não isolam a causa da variação. Repetir em hardware de referência. A redução de CPU é específica da carga de saída intensa, sem extrapolação para todo o aplicativo.

## C2 · Controle opcional de builds locais

O comando `/bg` aceita espera. A opção experimental `OXESPACE_SERIAL_BUILDS=1` é lida ao criar o gerenciador. Continua desligada por padrão. Abrange os comandos exatos `npm run build`, `npm run typecheck`, equivalentes com pnpm e yarn, `cargo build` e `cargo check` com ou sem `--release`. Nomes de scripts não garantem que o trabalho seja finito ou pesado. O enquadramento é uma heurística de escalonamento. A confirmação continua obrigatória. MCP revisado, servidores de desenvolvimento, shells manuais e comandos internos de Codex, Claude e demais providers mantêm seus caminhos. Não há evidência de redução de memória do compilador iniciado diretamente por um provider.

- Um build por gerenciador, com até 32 aguardando, FIFO por workspace e rotação entre workspaces. Duas leituras consecutivas de memória disponível a intervalos de 250 ms usando `lowHeadroom`. A reserva permanece até o fechamento dos canais do processo. Um script persistente pode segurar a vaga. Após dez minutos um job ainda na fila falha.
- O painel exibe a espera e permite cancelar antes do spawn. O lançamento exige workspace com acesso total, mesmo diretório real e raiz válida. O agendamento não congela o conteúdo do projeto. Uma nova sessão reconcilia jobs interrompidos sem repetir comandos.
- Quatro pares alternados no Windows com dois projetos temporários, cada um com `npm run build` alocando 80 MiB por um segundo, e um comando leve. O coletor externo usou psutil para somar memória privada dos descendentes, com pausa de 40 ms entre leituras. A mediana dos picos caiu de 332,63 para 166,39 MiB. A duração mediana subiu de 1.625,5 para 4.086,5 ms (+151,4%). As partidas ocorreram entre 530 e 542 ms no primeiro projeto e entre 2.561 e 2.576 ms no segundo. O comando leve concluiu em até 57 ms com fila. A duração ultrapassou a tolerância de +15%. Repetir com builds representativos antes de avaliar ativação adaptativa.

## Decisão de integração

C1 é independente de C2. Reverter o patch de transporte como unidade para voltar ao envio individual. Para desativar C2, cancelar as pendências pelo painel e reiniciar sem a variável. Não promover a fila como padrão. O ensaio no Windows não qualifica Linux, macOS, provedores ao vivo, instalação empacotada ou desempenho sustentado. Continuam abertos o perfil completo dos adaptadores e a comparação do monitor fechado, indicador e painel durante builds reais.
