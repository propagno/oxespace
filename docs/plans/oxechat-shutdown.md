# C0 · Diagnóstico do encerramento com terminais

Objetivo da 1.6.25 em 6a16b0a1a. Distinguir o tempo até a confirmação do usuário, a drenagem de sessões, a liberação dos recursos do daemon, a saída do Node, o desaparecimento dos processos e o EOF dos canais. Esta etapa mantém os prazos, as decisões da guarda de fechamento e as políticas de kill e detach.

## Reprodução

Use uma worktree isolada, dependências nativas verificadas e os builds de produção do Electron e do daemon correspondentes à revisão. Verifique a memória e a ausência de builds concorrentes. Use o executável local em out/native. No Windows, um exemplo em PowerShell segue abaixo.

```powershell
$env:OXESPACE_PTY_HOST = 'rust-daemon'
$env:OXESPACE_RUST_PTY_DAEMON = (Resolve-Path out/native/oxe-pty-daemon.exe).Path
$env:OXE_BENCH_QUIT_16 = '1'
$env:OXE_QUIT_LADDER = '1'
$env:OXE_QUIT_ROLES = '1'
$env:OXE_QUIT_MARKS = '1'
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 --max-failures=1 e2e/quit-many-shells.spec.ts
```

O ensaio cria perfis temporários. Pare a escalada ao primeiro estouro. Para investigar o mesmo degrau, acrescente por exemplo `--grep "ladder with 8"`. Alterne `OXE_QUIT_ROLES` entre 1 e 0, com as mesmas marcas. Para medir sem a instrumentação adicional, use também `OXE_QUIT_MARKS=0`. Uma repetição bem-sucedida não apaga uma violação anterior.

## Leitura da cronologia

- O processo principal emite marcas apenas com `OXESPACE_QUIT_TRACE=1`. O teste configura essa variável. Subtraia `probe.atMs` para obter o tempo relativo no relógio monotônico do main. O prefixo externo de recebimento pode atrasar. O pedido pode se repetir depois da confirmação e no fim da drenagem. Somente `accepted` indica o início efetivo do desligamento.
- O daemon que iniciou com a mesma opção inclui na resposta de shutdown apenas duas durações além da contagem normal. `stopMs` cobre bloqueio de novas sessões, coleta e solicitação de término. `releaseMs` mede o retorno da liberação das referências locais em Rust, inclusive espera pelas threads auxiliares. Outros donos ainda podem reter recursos. A granularidade é de milissegundos inteiros. Zero inclui valores abaixo de 1 ms.
- O cliente mantém o resultado público `{ terminated }`. Sem os campos, considere a duração desconhecida. Um erro após o prazo local pode ser consequência do descarte da própria conexão. O cliente não espera uma segunda resposta. Uma resposta confirmada também não prova a morte de um processo.
- `surface … destroyed` indica a destruição dos webContents. O evento `process exit` pertence ao Node. A amostragem externa indica quando um processo deixou de ser observado, com a incerteza registrada em `longestSampleGapMs`. No Windows, o launcher pode ser cmd.exe. Não some intervalos sobrepostos nem misture origens de relógio.
- O teste conserva o limite de 2.000 ms para a saída do launcher, código zero, nenhum sobrevivente conhecido, EOF em stdout e stderr e até 1.000 ms após a saída para os canais e a automação. Exija 1, 4, 8 e 16 shells vivos, mais dez ciclos de criação e restauração dos 16 por plataforma antes de promoção. A saída imediata e as decisões de aprovar ou cancelar continuam com cobertura separada.

## C1 · Confirmação do daemon e saída real no Windows

Para qualificar um build instrumentado com o daemon Rust, use também `OXE_QUIT_REQUIRE_DAEMON_REPLY=1`. O teste exige pedido, resposta e desconexão, nessa ordem. A expiração local prevalece sobre um erro posterior ao descarte do cliente. Sem a opção, um controle sem marcas pode registrar `unobserved`. Se houver marcas do daemon, uma sequência incompleta ou falha reprova o cenário. O resultado de saída do lançador continua registrado separadamente.

No Windows, habilite `OXE_QUIT_WIN_TIMES=1` para obter horários de saída por função. O observador usa Windows PowerShell local, sem alterar a política de execução, e recebe apenas PIDs da instância de teste. Retém os handles antes do pedido de saída e lê ExitTime após a saída. O limite conjunto de 20 s para a leitura não altera os prazos da aplicação. Um horário nulo é inconclusivo. A preparação (`observerSetupMs`) inclui a consulta às funções do Electron e ocorre antes do cronômetro. Compare com execuções sem observador. O registro `debuggerWaitMs` marca a chegada do aviso em stderr, sem medir o fim da desconexão. O relógio de parede do Windows pode sofrer ajustes.

Em `OXE_QUIT_WIN_TIMES=early`, com `OXE_QUIT_ROLES=0`, o observador captura apenas o lançador e as funções do Electron presentes no carregamento da janela. O pedido de saída não aguarda a aquisição de handles. Neste modo `observerSetupMs` mede somente a preparação restante imediatamente antes do cronômetro. O teste continua exigindo os 16 shells vivos, verificando seu encerramento e o do daemon no modo de qualificação. Os horários individuais desses processos requerem o modo `1`.

## Decisão

Na primeira escada local com o renderer da 1.6.25 e o daemon em release, o Windows registrou 681, 959 e 2.220 ms para 1, 4 e 8 shells. No último degrau a liberação interna consumiu 738 ms. O Node sinalizou saída em 829 ms. O processo Browser só apareceu como encerrado na amostra de 2.092 ms. Uma repetição sem sondagem excedeu o orçamento com 3.109 ms e sem confirmação do daemon no prazo. Nenhum desses dados isola uma causa única.

C1 permanece bloqueada para promoção. Parear medições sem builds concorrentes, variando uma dimensão por vez, antes de alterar o paralelismo de liberação ou o ciclo de vida do Chromium. Para desativar a captura, remova a variável de trace no lançamento de ambos os processos. Para retirar a instrumentação, reverta o patch C0. Não há migração de dados.
