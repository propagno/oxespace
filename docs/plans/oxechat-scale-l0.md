# OxeChat · Ensaio de escala L0

Este ensaio compara duas repetições da mesma implementação (A/A). O objetivo é conhecer a dispersão local e rejeitar amostras incompletas antes de avaliar uma otimização. Nenhum limiar de tempo é usado para aprovar uma versão. A coleta não usa contas externas, servidores MCP instalados, perfis reais ou a instalação do usuário.

## Como executar

Usar a raiz do checkout com as dependências do projeto instaladas, Electron e módulos nativos compatíveis. O coletor requer Python 3 e psutil, também usados por `scripts/benchmark-lazy-mcp.py`. Não executar em paralelo com builds ou outros ensaios.

```sh
python -B scripts/test-benchmark-oxechat-scale.py
python -B scripts/test-benchmark-lazy-mcp.py
node scripts/test-electron.mjs --maxWorkers=1 tests/bench/oxechat-scale.test.ts
python -B scripts/benchmark-oxechat-scale.py --clients 3
python -B scripts/benchmark-oxechat-scale.py --clients 3 --full
```

Executar uma rodada curta antes de escalar. O padrão é um cliente. As opções de concorrência são 1, 3 e 5 clientes mantidos abertos, com ativação sequencial. Usar um comando anexado ou trabalho monitorado. O coletor imprime a pasta `dist/oxechat-scale-*` e cria `summary.json` só no fim das três fases. Sem esse arquivo a rodada é parcial. A interrupção por memória insuficiente preserva arquivos de fases já gravadas. Não mesclar tentativas. O limite preventivo de 2 GiB é verificado entre lotes, sem garantia sobre o pico dentro de cada um.

## O que é medido

- **Histórico.** Duas populações no SQLite em memória com os mesmos 13.512 eventos e 50 ou 5.000 turnos independentes. Verificação de todas as páginas de 50 eventos, IDs, conteúdo e cursores. A remoção de um evento em uma cópia deve falhar na verificação. Ler os últimos 250 eventos pelo caminho de produção. Medir separadamente leitura e structuredClone. Bytes de JSON estimam volume, sem medir o custo de IPC.
- **Markdown.** Repetir a mesma tabela de quatro colunas crescendo até 50, 100, 250 e 500 linhas. Cada repetição usa o separador de streaming e o parser síncrono do bloco aberto. Conferir contagem de linhas e células fora da região cronometrada. Não inclui React, destaque posterior, pintura ou latência de rede.
- **MCP.** Três rodadas de conexão direta, ponte com cache frio e ponte com cache aquecido. O servidor sintético reserva 16 MiB. Cada cliente realiza uma descoberta e duas chamadas. O arquivo de auditoria do backend registra as partidas, listagens e efeitos das chamadas em ordem. O teste rejeita faltas, duplicações ou inversões. A auditoria introduz I/O e deve ser idêntica nas duas versões. USS representa memória privada residente quando disponível. RSS somado pode duplicar páginas compartilhadas. O inventário distingue processos Node da ponte, servidor e auxiliares. Não extrapolar para Playwright, Azure DevOps ou CLIs reais.

## Como ler a evidência

O modo curto usa três pares de aquecimento e 12 pares medidos. O completo usa 30 e 300. A e B alternam a primeira posição dentro do mesmo processo Electron em modo Node. O relatório inclui p50, p95 por posto mais próximo, máximo e, a partir de 300 amostras, p99. O campo `absoluteGap` mostra a diferença absoluta dentro de cada par. No modo curto, p95 é o máximo. Comparar o efeito com as variações entre pares e entre execuções em condições equivalentes. O parâmetro `--full` muda os ensaios de componentes, sem aumentar as três rodadas MCP.

Guardar `environment.json`, `history-*.json`, `tables.json`, `components.json`, `mcp.jsonl`, `mcp.json` e `summary.json`. Registrar a revisão do ensaio e os patches não commitados junto ao SHA. O arquivo gerado `components.cjs` é local e não deve ser distribuído. A validação de interface, providers reais, recuperação e encerramento do pacote exige cenários separados.
