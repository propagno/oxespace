# Encerramento e repouso de agentes após 1.6.28

Referência em 25/12/2026, `b936c153d06f4a1906d11f335c5506bd0a21ed06`. Windows 11 x64 10.0.26300, i7-11370H, 16 GB, Node 22.22.2, Electron 44.12.2, Rust 1.88.0. Host de uso diário, sem controle de frequência. Perfis temporários sem atualização, com conta real somente no ensaio de conversas. Medições exploratórias em uma máquina. Nenhum percentil de cauda estimado.

## A · Saída com terminais

A cópia de teste do pacote habilita o inspector para o Playwright. O ASAR permanece idêntico ao distribuído. A candidata troca apenas o daemon. Identificadores SHA-256 para reprodução

- ASAR `B95781AA27BD56E4133396364B9C2931EF21B1AA9FA07B87AF60CB441AFFBDF2`
- Daemon de controle `D2120D6B4218E20D684257FC4B85BBDB738AFA1CEFD5B20411F114EFB474F45E`

Medições em ms de `app.quit()` à saída observada pelo lançador. No Windows esse ponto inclui o encerramento do intermediário de lançamento. O relógio do main permite separar espera da guarda, janela, drenagem, resposta ou timeout e fim da sequência. O callback de saída do JavaScript pode anteceder a saída efetiva. Os intervalos se sobrepõem.

| Ensaios na 1.6.28 | Saída | Observação |
| --- | --- | --- |
| Chat com monitor e zero shells | 967 | Ensaio separado durante a compilação. Resposta em 6 ms. |
| Escada 1 / 4 / 8 / 16 | 709 / 766 / 842 / 1223 | Todos passaram. |
| Criação imediata de 16 | 1307 / 1215 / 989 / **2498** | Última sem resposta. Interrupção da série. |
| Restauração de 16 | 811 / 1028 / 1516 | 16 processos vivos verificados em cada restauração. |

Na falha, o main marcou 310 ms entre o pedido ao daemon e a drenagem dos shells, 810 ms até o timeout e 877 ms entre a sonda e o fim da sequência. Pipes fecharam 61 ms após o evento de saída. Nenhum dos 17 PIDs monitorados permaneceu vivo. Sem resposta, a duração interna desse caso é desconhecida. Ainda é necessário separar o atraso posterior ao fim da sequência por processo.

### Experimento nativo

`cargo test --locked --release --manifest-path native/Cargo.toml -p oxe-pty-daemon --no-run`, depois executar o binário de teste com `measure_conpty_release --ignored --nocapture`, `OXE_PROBE_SHELLS=16` e `OXE_PROBE_LANES` igual a 4 ou 8. Dez pares alternando a ordem, sem aquecimento descartado, cmd.exe em diretório temporário. Cada execução confirmou 16 saídas e 16 liberações. Tempos de liberação em ms na ordem dos pares, arredondados a uma casa

| Paralelismo | Tempos | Mediana | Máximo |
| --- | --- | ---: | ---: |
| 4 | 271,1 / 259,6 / 317,6 / 385,3 / 320,5 / 284,6 / 273,6 / 239,4 / 249,4 / 269,8 | 272,4 | 385,3 |
| 8 | 206,5 / 213,2 / 249,2 / 245,0 / 237,2 / 233,7 / 248,2 / 197,3 / 220,9 / 178,7 | 227,3 | 249,2 |

Diferença mediana pareada de 57,8 ms. Redução de 16,5% entre as medianas do componente. A candidata mantém o comportamento para até oito sessões e permite até oito lotes acima desse volume no Windows. São no máximo sete auxiliares temporários e o chamador. As solicitações de parada continuam antes da liberação. O escopo aguarda todos os lotes e preserva a resposta original. A alternativa de aumentar o timeout deixaria o atraso no caminho do usuário. Para reverter, restaurar quatro lotes em `stop_sessions` e recompilar. Não há alteração de formato persistido ou protocolo.

### Reprodução integrada

Usar uma cópia de teste isolada, com `OXESPACE_PACKAGED_EXECUTABLE` apontando ao executável e `OXESPACE_RUST_PTY_DAEMON` ao binário em resources/bin da mesma cópia. Definir `OXESPACE_PTY_HOST=rust-daemon`, `OXESPACE_REQUIRE_RUST_DAEMON=1`, `OXE_BENCH_QUIT_16=1`, `OXE_QUIT_LADDER=1`, `OXE_QUIT_MARKS=1` e `OXE_QUIT_REQUIRE_DAEMON_REPLY=1`. Iniciar com 4 GiB livres ou mais, observar recursos antes de repetir e interromper a escalada na primeira falha. Repetir os pares com `OXE_QUIT_LADDER=0`. Usar uma saída distinta em cada execução.

```sh
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 --retries=0 --max-failures=1 e2e/quit-many-shells.spec.ts
```

Exigir saída em até 2 s, resposta e desconexão em até 800 ms do pedido, pipes e fechamento do Playwright em até 1 s após a saída, código zero e nenhum sobrevivente observado.

### Resultados da candidata Windows

Daemon `89FF713D50AE2C28C0E5262D5DD2B5AAF1504258E7AC0694DD44B9FC44888C96` produzido por `node scripts/build-rust-daemon.mjs` com perfil release, lockfile e dois processos de compilação no máximo. A escada de 0 / 1 / 4 / 8 / 16 terminou em 564 / 473 / 660 / 841 / 957 ms. O cenário zero abre o monitor no Chat sem iniciar provedor. O primeiro ensaio de automação no Code vazio não encontrou o botão e foi corrigido antes de medir.

| Par | Criação, saída | Restauração, saída | Criação, confirmação | Restauração, confirmação |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 1047 | 702 | 442 | 401 |
| 2 | 988 | 771 | 405 | 377 |
| 3 | 1040 | 798 | 478 | 453 |
| 4 | 959 | 899 | 421 | 380 |
| 5 | 903 | 700 | 481 | 379 |
| 6 | 1105 | 777 | 535 | 397 |
| 7 | 1133 | 776 | 465 | 438 |
| 8 | 1053 | 808 | 508 | 431 |
| 9 | 933 | 769 | 423 | 426 |
| 10 | 1322 | 734 | 621 | 402 |
| Mediana | 1043,5 | 773,5 | 471,5 | 401,5 |

25 encerramentos aprovados, incluindo a escada. Em cada um dos 20 fechamentos dos pares, 17 PIDs observados e nenhum sobrevivente. Máximos de 622 ms para desconexão e 49 ms para fechamento dos pipes após a saída. O modo imediato preserva o teste original, o modo restaurado comprova 16 PIDs vivos antes de fechar. O teste confirma a restauração do layout e dos terminais, sem cobrir integridade de todos os dados pessoais.

O protocolo do controle parou na quarta criação. As séries integradas têm tamanhos e horários diferentes. A evidência pareada de ganho é restrita ao componente. O resultado integrado demonstra o cumprimento dos orçamentos nessa rodada no Windows, sem excluir recorrência intermitente.

Dois fechamentos adicionais com `OXE_QUIT_WIN_TIMES=1` usaram handles do Windows para registrar a saída real por função. Criação e restauração, respectivamente, tiveram último shell em 248 / 245 ms, daemon em 658 / 651 ms, processo Browser em 874 / 869 ms e lançador em 903 / 896 ms. O Playwright observou a saída em 907 / 897 ms, pipes fechados em mais 54 / 46 ms. A preparação do observador custou 287 / 166 ms antes do cronômetro. Ambos passaram, totalizando 27 fechamentos da candidata. A falha original não ocorreu com esse observador ativo.

## B · Memória após respostas de agentes

O ensaio `e2e/resource-live-load.spec.ts` agora aceita `OXE_RESOURCE_IDLE_WINDOW`. Sem essa variável o percurso original permanece. Cada rodada exige permissão para a conta indicada em `OXE_RESOURCE_LOAD` e faz um envio por conversa. Usar `OXE_RESOURCE_COUNT=2`, `OXE_RUST_CHAT=resources`, `OXESPACE_PTY_HOST=rust-daemon` e o caminho do daemon de controle, sem retries, com saída isolada. Os modos são `short` (5 + 2 minutos), `default` (15 + 2) e seus controles `short-control` e `control` (suspensão desligada por 7 e 17 minutos, respectivamente). A preferência só muda no perfil temporário. O modo padrão verifica a preferência inicial sem escrevê-la.

O trabalhador do Playwright consulta o diagnóstico a cada 5 s sem abrir o painel nem consultar o histórico durante o intervalo. O arquivo `idle-window.jsonl` guarda totais, grupos e índices locais de conversa. O coletor rejeita PID repetido, amostras parciais para fins de cobertura, lacunas superiores a 30 s, cobertura inferior a 80% e divergência entre suspensão persistida e saída dos grupos. A análise exige também pelo menos oito amostras úteis em cada minuto extremo. Mantém RSS separado da memória privada e só informa PSS com cobertura completa e recente. Reproduzir após compilar o aplicativo e selecionar o provedor autorizado

```sh
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts --workers=1 --retries=0 e2e/resource-live-load.spec.ts --grep "resource live load codex"
node scripts/summarize-resource-load.mjs --idle caminho/idle-window.jsonl
```

### Suspensão em cinco minutos no Windows, duas conversas Codex reais

Electron de desenvolvimento com os arquivos main, preload e renderer extraídos da 1.6.28. Conta autorizada, repositório sintético e duas conversas somente leitura. Cada conversa recebeu a única resposta esperada e um evento final válido. Prazo de 5 minutos. As 84 amostras em 7 minutos foram utilizáveis e continham memória privada. Na primeira amostra sem os grupos, aos 345,6 s da janela, os 22 processos dos agentes já não apareciam. A consulta final confirmou as duas suspensões.

| Mediana | Primeiro minuto (12 amostras) | Último minuto (12 amostras) |
| --- | ---: | ---: |
| Processos | 28 | 6 |
| Processos nas árvores dos agentes | 22 | 0 |
| Memória privada residente total | 551,8 MiB | 227,2 MiB |
| Memória privada nas árvores de agentes | 295,6 MiB | 0 MiB |

O mecanismo de suspensão já fazia parte da versão. O ensaio mede duas fases da mesma execução. Os 324,6 MiB de diferença total incluem variação dos outros grupos. Não há atribuição individual de MCP dentro de uma árvore de agente nem prova de que a mesma queda ocorra com Claude no Ubuntu. O teste verifica ausência dos grupos registrados. A ausência de processos que tenham escapado da árvore exige um observador externo.

Durante a fase ativa houve compilação Rust no host. A preparação local levou 2599 e 3148 ms. A primeira consulta ao monitor levou 4554 ms e as cinco seguintes ficaram entre 55 e 78 ms. Repetir isoladamente, separando a partida do coletor nativo e a concorrência com o provedor, antes de decidir sobre a CPU ou latência. Apenas uma conversa emitiu o primeiro trecho para o observador de interface. Não preencher o outro tempo com zero.

### Controle com suspensão desligada

Outras duas conversas Codex responderam corretamente em um perfil novo. Em 84 amostras válidas com contadores privados, o controle permaneceu com 28 processos e nenhuma conversa suspensa. Mesma janela de 7 minutos, sem reutilizar as conversas anteriores. Cada mediana abaixo usa 12 amostras.

| Métrica | Controle inicial | Controle final | Suspensão inicial | Suspensão final |
| --- | ---: | ---: | ---: | ---: |
| Memória privada total, MiB | 544,2 | 495,7 | 551,8 | 227,2 |
| Privada dos agentes, MiB | 291,9 | 277,8 | 295,6 | 0 |
| Soma residente, MiB | 1421,6 | 1391,1 | 1438,1 | 592,6 |
| PIDs dos agentes | 22 | 22 | 22 | 0 |

Diferença de 268,6 MiB entre os minutos finais. O controle perdeu 48,5 MiB mesmo mantendo os processos. A diferença entre as duas quedas foi 276,1 MiB. Não aplicar esse número a uma atualização de versão. Os ensaios são sequenciais, com um par e quatro envios reais no total. A atividade externa variou, incluindo compilação e verificações Rust em parte das coletas. Mínimos de RAM disponível durante as janelas de 4,21 GiB com suspensão e 3,35 GiB no controle. A primeira consulta do monitor no controle levou 762 ms. Os custos de preparação local foram 1908 e 1834 ms. Repetir em condições equivalentes para comparar latência.

O prazo padrão de 15 minutos e as regras de elegibilidade permanecem iguais. Antes de propor uma mudança de política, executar `default` e `control`, medir pico ativo e retomada e discriminar MCP, CLI e processos sem dono. Priorizar o cenário Ubuntu com três terminais e cinco conversas Claude, incluindo custos de Azure DevOps, Playwright e OXESpace. A autorização para o ensaio aqui cobre a conta Codex.

## Verificação e limites

- 150 testes aprovados pelo daemon em release, um trabalhador de teste. Os dois benchmarks manuais ficam fora desse comando. A sonda de ConPTY foi executada separadamente na base. Clippy passou com `--release --locked -p oxe-pty-daemon --all-targets --no-deps` no workspace nativo. Verificação de ABI Electron 149 aprovada.
- `rustfmt --edition 2021 --config skip_children=true --check` passou nos três arquivos Rust alterados. `cargo fmt --manifest-path native/Cargo.toml -p oxe-pty-daemon -- --check` falhou em `rpc_remote.rs`, `rpc_wave2.rs`, `rpc_wave3.rs` e `rpc_wave4.rs`, sem alterações desta frente. Preservar o verificador e tratar o desvio na base.
- Dez suítes dirigidas do Electron com 65 testes aprovados e seis testes do sumarizador Node aprovados. O typecheck completo passou. ESLint passou nos arquivos alterados e o limite de tamanho foi verificado. A automação do monitor e as janelas de repouso são opt-in.
- Pendentes menu e fechamento pela janela, saída contínua, falha real do daemon, recuperação forçada, demais plataformas, validação prolongada, suíte completa e empacotamento assinado. A série com o daemon trocado numa cópia local não substitui a prova de instalação e atualização. Nenhuma autorização de promoção está implícita nestes resultados.
