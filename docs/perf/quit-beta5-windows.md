# Qualificação do encerramento com PTY · Windows

Base de comparação v1.6.24-beta.5 (53327c324), Windows 11 x64, i7-11370H, 16 GiB. Resultados locais de 21/12/2026. A candidata usa o mesmo daemon, addon e ConPTY da instalação. Pacote local sem assinatura. Os 120 caminhos e versões dos manifestos em node_modules dentro do ASAR coincidiram com o controle. Os testes de Playwright usam uma cópia com o byte de inspeção habilitado e conferido por scripts/check-fuses.mjs.

## O que foi isolado

- No controle, o lançador de um teste saiu em 588 ms. Mesmo após a espera de diagnóstico de 1.500 ms, os descritores 1 a 4 não tinham indicado fim de fluxo. O teste continua exigindo até 1.000 ms. A cadeia de verificação de versão do Cursor permaneceu viva depois do Electron em outras amostras. A correlação não prova quem reteve cada handle na falha original.
- A primeira execução só apresenta Claude e Codex. A consulta inicial agora verifica esses perfis, reutiliza um resultado completo válido e não grava o resultado parcial como verificação global. A verificação manual continua abrangendo os seis providers. A montagem do teste com perfil novo exercita esse caminho. Uma sessão já configurada pode ter outros custos.
- A espera pela resposta do daemon de até 1.500 ms podia consumir todo o orçamento compartilhado de 1.200 ms, inclusive quando os shells já tinham encerrado. O cliente de saída passa a limitar essa espera ao prazo de drenagem de 800 ms por padrão. O trace distingue a expiração da resposta das contagens de shells. A confirmação de saída continua exigindo a observação dos processos. O modo de destacar sessões continua separado.

## Protocolo

Usar um pacote de teste novo, com perfil isolado, atualizador desabilitado e um worker. Conferir os fuses do pacote e a diferença de um byte da cópia antes de definir OXESPACE_PACKAGED_EXECUTABLE. Executar em PowerShell na raiz da worktree, com folga de memória. Parar na primeira falha e conservar os logs. Não abrir a instalação em uso via Playwright.

```powershell
$env:OXESPACE_UPDATE_FEED_URL = 'http://127.0.0.1:1/'
$env:OXE_QUIT_LADDER = '1'
$env:OXE_QUIT_ROLES = '1'
$env:OXE_BENCH_QUIT_16 = '1'
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 quit-many-shells.spec.ts
```

Executar três progressões. Em seguida repetir dez vezes com o filtro adicional `-g "sair com 16|voltam na reabertura"` para obter dez pares novos e restaurados. Manter a ordem dos dois testes em cada par. O ensaio estrito ativa os dois workspaces pela barra lateral antes de verificar os 16 PIDs distintos. A reabertura normal continua permitindo workspaces ocultos adormecidos. Rodar também packaged-recovery.spec.ts em perfil novo.

O relógio de saída começa no pedido de encerramento e termina no evento exit do lançador. O relógio de canais começa nesse exit e termina no close do processo filho. O observador de EOF apenas escuta eventos. A proteção de limpeza do harness ocorre depois da coleta dos descritores. Nas fixtures, um neto mantém stdout ou stderr aberto, envia um último trecho após a saída do pai e termina. No controle sem neto, ambos os canais encerram normalmente.

## Sondagem lenta reproduzível

Em um diretório descartável fora do projeto, criar os dois arquivos abaixo. Colocar esse diretório no início do PATH somente do processo que inicia os testes. Usar um perfil novo em cada execução com o filtro `-g "1 confirmed"`. Aguardar o término da simulação entre as versões e conferir quantas chamadas foram registradas. O comando simulado não acessa conta ou rede.

`cursor-agent.cmd`

```batch
@echo off
if /I "%~1"=="--version" node "%~dp0delayed.cjs"
```

`delayed.cjs`

```js
const fs = require('node:fs')
const log = require('node:path').join(__dirname, 'versions.txt')
fs.appendFileSync(log, 'started\n')
setTimeout(() => {
  fs.appendFileSync(log, 'finished\n')
  console.log('synthetic 1.0')
}, 5500)
```

Em um par com esse atraso, o controle chamou a CLI, saiu em 561 ms, ultrapassou o prazo dos canais e concluiu close() 4.189 ms após a saída. A candidata não criou essa árvore, saiu em 512 ms e liberou os canais em 39 ms. Uma tentativa preliminar com o nome incorreto cursor.cmd não acionou a simulação e ficou fora do par. Essa reprodução isola a sondagem automática, sem generalizar o resultado para verificações manuais ou outros descendentes.

## Resultados

| Cenário na candidata | Aprovações | Mediana de saída | p95 de saída | Máximo | Máximo dos canais após saída |
|---|---:|---:|---:|---:|---:|
| Três progressões de seis casos | 18/18 | 798 ms | 1.105 ms | 1.105 ms | 48 ms |
| Série independente com 16 shells | 20/20 | 931 ms | 1.242 ms | 1.369 ms | 53 ms |

A série independente teve mediana de 1.012 ms nas criações e 755 ms nas restaurações. O p95 usa o posto superior. Todas as saídas tiveram código zero e nenhum shell ou dono do PTY monitorado permaneceu vivo. A maior duração de close() após a saída foi 54 ms. Os testes de recuperação preservaram a operação interrompida em estado desconhecido durante duas reaberturas, sem reenvio.

Na comparação direta sem Playwright, o executável instalado e o da candidata receberam perfis separados derivados do mesmo banco sintético com um PowerShell. Foram dez pares, alternando a ordem a cada par. Um segundo após a detecção do shell, o coletor enviou WM_CLOSE à janela do processo testado, aguardou a saída e verificou os filhos conhecidos após um segundo. Não houve código de erro ou sobrevivente observado.

| Executável | Tempos de saída em ms, na ordem de cada grupo | Mediana | Máximo |
|---|---|---:|---:|
| Instalado | 937, 393, 416, 377, 405, 385, 382, 373, 389, 417 | 391 ms | 937 ms |
| Candidata | 450, 398, 391, 408, 457, 413, 382, 375, 420, 387 | 403 ms | 457 ms |

Não foi reproduzido o pico anterior de 4.469 ms no controle desse ensaio. Os pares não demonstram redução de latência típica. As séries locais aprovam os limites nos casos executados e não garantem estabilidade em toda máquina, com outros CLIs ou sob pressão de memória. Repetir no Linux e macOS e em uso prolongado antes de promover. Em caso de regressão, reverter de forma independente a sondagem inicial e o limite do cliente de saída, preservando as verificações de EOF e PIDs.
