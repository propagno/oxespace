# OXESpace 1.6.30 · Encerramento e diagnóstico de abertura

28/12/2026 · Windows x64, i7-11370H, 8 CPUs lógicas, 15,79 GiB de RAM, Electron 44.12.2. Base `v1.6.30` (`a40bc0c91`). Execuções locais na mesma máquina compartilhada, perfis descartáveis, um worker e zero retentativas automáticas. A instalação de uso diário continuou ativa.

## Encerramento pelo Windows

Na validação anterior, um erro EBUSY ao remover o diretório de teste coincidiu com um daemon órfão, 16 PowerShell e 16 OpenConsole. A árvore pertencia ao perfil temporário. O erro original foi perdido. Essa ocorrência não demonstra que um fechamento normal da aplicação deixe PTYs vivos. Um daemon destacado pode preservar sessões após uma queda para permitir reconexão.

O controle sem depurador da janela mede a saída dos 16 shells e do daemon antes da limpeza. A confirmação exige a sequência de pedido, resposta e desconexão. A espera de stdio após o observador terminar fica limitada a três segundos. Em falha, o lançador aguarda até cinco segundos pela saída do filho que iniciou. A limpeza usa o endpoint derivado do perfil temporário, valida credencial, PID e versão no handshake e pede shutdown autenticado. Não inicia outro daemon. Só remove o perfil depois da limpeza. Em falha dupla mantém os dois erros e, se a identidade não for confirmada, conserva o descritor para investigação.

A política de encerramento e recuperação de sessões reais permanece intacta. Não há migração de banco nem alteração do protocolo Rust.

| Ensaio | Resultado |
|---|---|
| Falha induzida no observador após capturar 17 processos, na instalação e no pacote U | Erro primário preservado, sem EBUSY e zero dos 17 PIDs vivos após a limpeza em cada execução |
| Perfil inválido e falha do teste | Descritor de outro perfil rejeitado antes da conexão e preservação dos dois erros e do descritor |
| Pacote experimental T, janela sem depurador | 704 e 675 ms, confirmações em 388 e 359 ms, zero sobreviventes |
| Pacote final U, janela sem depurador | 821 ms, confirmação em 457 ms, desconexão em 458 ms, código zero e zero sobreviventes |
| Recuperação empacotada U | Envio interrompido preservado e sem duplicação ao reabrir |

A falha foi induzida em cópia local do observador PowerShell, após identificar os 16 shells e o dono. A versão permanente do teste de integração simula a perda do cliente e uma exceção durante o uso do perfil. Uma falha do próprio processo de testes ainda pode impedir a limpeza local.

## Inicialização

T antecipou os imports de mídia, auditoria, canais e delegação. Comparação de duas séries de dez pares com ordem alternada. Cada célula em milissegundos apresenta a mediana da versão instalada seguida da mediana de T. As fases são concorrentes.

| Indicador | Primeira série | Segunda série |
|---|---:|---:|
| Serviços do workspace | 864,5 → 401,5 | 359,5 → 275 |
| MCP e auditoria | 24,5 → 468 | 19,5 → 49 |
| IPC completo | 1.368 → 1.349 | 664 → 650 |
| Primeira pintura de conteúdo | 2.472,5 → 2.377,5 | 1.481 → 1.493 |
| Interação | 2.542 → 2.469,5 | 1.531 → 1.532,5 |

T ganhou até a interação em 5/10 pares em cada série. As medianas das diferenças pareadas foram +53 e −7,5 ms. O trabalho mudou de intervalo e a latência total não teve ganho consistente. A antecipação de imports foi retirada. O experimento local está em `dist/experiment-T.patch`.

U mantém a ordem de registro original. Um único carregamento do módulo de conversas alimenta o catálogo de modelos e o gerenciador. Há dois novos intervalos no diagnóstico existente. `thread-runtime-import` inclui a espera assíncrona pelo módulo. `thread-manager-create` mede a construção síncrona após os pré-requisitos. Não somar essas medidas a workspace ou IPC. Não são coletados IDs de conversa, caminhos ou conteúdo.

| Perfil U | Importação | Criação do gerenciador | IPC | Interação |
|---|---:|---:|---:|---:|
| Vazio | 40 | 16 | 1.008 | 2.175 |
| 30 projetos | 44 | 9 | 563 | 1.471 |
| Uma raiz indisponível | 44 | 9 | 557 | 1.400 |

Uma observação por cenário. As oito aberturas do teste específico de U tiveram mediana de 1.575,8 ms até interação. A janela pronta passou com 1.280,4 e 1.442,8 ms nas séries aquecidas. A interação reprovou com 1.591,3 e 1.556,3 ms contra 1.500 ms. Não elevar o limite. A primeira pintura de conteúdo já atingiu mediana de 1.535,1 ms. A mediana do intervalo entre a janela pronta e essa pintura foi 192,4 ms, e da pintura até a interação foi 30,4 ms. Da navegação ao fim da resposta do documento foram 429,9 ms. Os intervalos são calculados por abertura e suas medianas não são aditivas. Priorizar o carregamento do documento local e o trabalho anterior à pintura. Esses tempos não identificam sozinhos a causa. No teste de 5.000 eventos o p95 de digitação até pintura durante streaming foi de 38,4 ms.

## Reprodução e limites

Usar as configurações Windows da seção de reprodução de [PERFORMANCE-beta1.md](PERFORMANCE-beta1.md) com versão 1.6.30 e executáveis correspondentes. Gerar uma cópia de inspeção verificada para Playwright, mantendo o executável original separado para o fechamento pela janela. Nunca usar o perfil do usuário. Não sobrepor builds à carga. No laboratório foram compilados main e preload em produção, com o renderer e os componentes nativos inalterados da instalação verificada. Pacote em diretório, sem assinatura ou publicação.

```powershell
$env:OXESPACE_REQUIRE_RUST_DAEMON='1'
$env:OXE_BENCH_QUIT_16='1'
node scripts/test-electron.mjs tests/integration/disposable-pty.test.ts tests/unit/quit-marks.test.ts tests/startup-timing.test.ts tests/runtime-diagnostics.test.ts --maxWorkers=1
$env:OXESPACE_PACKAGED_VERSION='1.6.30'
$env:OXE_BOOT_PAINT='1'
$env:OXESPACE_PERF_GATE='1'
$settings = @('--config','playwright.tools.config.ts','--workers=1','--retries=0')
npx playwright test @settings e2e/quit-many-shells.spec.ts -g 'Windows window close'
npx playwright test @settings e2e/perf/workspace-startup.spec.ts e2e/packaged-recovery.spec.ts
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'boot: window interactive' --repeat-each=2
npx playwright test @settings e2e/perf-benchmark.spec.ts -g 'thread: 5,000 events'
```

Validação dirigida de U com 151 testes em dez arquivos. Após o ajuste de encadeamento de erros, os 33 testes de encerramento e PTY passaram novamente. Também passaram a verificação de tamanho, o lint dos arquivos alterados e a checagem de tipos da aplicação e dos testes de ponta a ponta. Sem suíte global, Linux, macOS, providers reais ou estabilidade de oito horas nesta rodada. Os dados locais agregados estão em `dist/result1631.json`. Para reverter, retirar o conjunto de diagnóstico de inicialização e reconstruir main e pacote. A correção da infraestrutura de testes pode ser mantida de forma independente.
