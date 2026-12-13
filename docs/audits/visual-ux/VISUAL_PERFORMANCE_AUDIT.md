# Performance visual

Build temporário minificado, Windows, processo concorrente com outros ensaios. Medição exploratória única. Os arquivos de saída de out/renderer somam 324 JS com 24.764.702 bytes e 83 CSS com 1.256.515 bytes. Somam-se 21 TTF, 30 WOFF e 36 WOFF2. Monaco 4.576,86 kB, elk 1.513,33 kB, vendor 867,13 kB no log do Vite. O conjunto inclui chunks tardios. Não equivale à transferência ou parse inicial. [Configuração](../../../electron.vite.config.ts) separa Monaco, xterm, marcas, YAML e Markdown. Confirmar a ordem efetiva por trace antes de dividir mais.

[Prova CDP](evidence/desktop/perf.jsonl) e [roteiro](evidence/desktop/metrics.spec.ts). Contagens e tempos cumulativos desde Performance.enable após lançamento. Heap JS em bytes no instante. As pausas do teste e a carga da máquina impedem tratar diferenças como latência humana.

|Etapa|Layouts|Recálculos de estilo|Layout ms|Estilo ms|Heap JS|
|---|---:|---:|---:|---:|---:|
|Início|0|0|0|0|18415244|
|Dois terminais|91|178|97,7|194,1|38264840|
|Configurações|106|202|125,3|286,4|33439912|
|Voltar|110|215|126,1|315,2|35078772|
|Painéis|116|235|137,2|374,6|37750372|
|Após tentativa Editor|124|264|148,0|398,9|41868752|

A primeira amostra já continha dois layout shifts sem entrada recente, valores aproximados 0,567 e 0,053. O relógio e a recarga da preferência de aparência são confundidores. Não reportar isso como CLS de produção. Capturar fontes dos deslocamentos e vídeo do boot antes de imputar defeito. Em [probe](evidence/desktop/probe.jsonl), first-contentful-paint foi 260 ms na navegação observada. É um sinal do renderer, exclui custo anterior do processo. Repetições de paint dentro de uma mesma página não são amostras independentes. Fontes carregadas na primeira coleta CDP, sem garantia sobre reflow anterior. Nenhuma conclusão de vazamento.

## Investigações com critério de decisão

- ThreadTimeline.tsx:3 e ThreadView.tsx:106 usam virtualização com estimativa de altura. Medir 100, 1.000 e 10.000 itens com Markdown, atividade, falha e diff. Contar nós montados, p95 dos intervalos entre frames, distância da âncora antes/depois de anexar e commits React por turno. Comparar com o filtro MCP de 500 itens. Regressão se a leitura saltar quando o usuário estiver acima do fim.
- Executar ao menos 20 pares alternados base/PR por perfil fixo, inicialização fria e quente separadas. Medir processo até primeiro controle funcional, p50 e p95, tarefas acima de 50 ms, tempo entre troca de esquema e quadro estável, heap pós-ciclos iguais e tamanho efetivamente carregado. Registrar versões e ruído da base. Investigar piora repetida fora da faixa de variação da base. Aplicar orçamentos do projeto aos bundles.
- Em Android repetir em aparelho com Perfetto ou métricas de frames e IME. Medir composição, rolagem, bateria e memória após reconexões. Paparazzi não testa fluidez. Sem profiling React, dispositivo ou traces comparativos, renders redundantes, custo do catálogo de ícones e fluidez permanecem NV.
