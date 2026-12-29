# E1 · Catálogo de conversas em observação

Base 1.6.25, 6a16b0a1a. Experimento de consistência local, desativado por padrão. Para usar em um perfil de teste, definir `OXESPACE_CATALOG_SHADOW=1` antes de iniciar o processo principal. Retirar a variável e reiniciar descarta toda a projeção. Não há migração, gravação, canal IPC novo ou mudança das respostas públicas.

## Contrato interno

O processo principal observa apenas resultados síncronos autorizados de `thread.list` e `thread.background` após a guarda de remetente. Não repete consultas, chamadas ao provider ou efeitos externos. Um remetente mantém uma projeção por quadro principal atual. Uma troca de quadro ou de contexto de autorização invalida a projeção. Uma leitura filtrada sem catálogo anterior aguarda uma leitura completa natural. Mudanças de projeto, workspace, conta, provider, geração, revisão de configuração e políticas observadas invalidam o escopo anterior. O histórico tem cursor próprio e independente.

- O cursor contém versão, geração efêmera do host, identificador aleatório de escopo e posição. Uma mudança efetiva avança a posição uma vez, com base, atualizações, exclusões e ordem opcional. A leitura completa é a autoridade para ordem. A leitura filtrada responde somente pelos IDs solicitados.
- A réplica lê um snapshot e depois aplica lotes em ordem, atomicamente. Duplicatas já aplicadas são ignoradas. Lacunas, base futura, escopo incompatível e expiração requerem recuperação explícita. Um consumidor novo inicia com reset do escopo atual.
- A linha da conversa representa ID, projeto, workspace, geração, pai de delegação, estado, estado do turno mais recente, horário de atualização, pin, arquivamento e contagem de atividades. Tarefas de shell usam a conversa proprietária, a origem e o ID da fonte. Não se infere a execução, o turno ou a tentativa a partir de dados ausentes na leitura. O estado do filho é independente do término do pai.
- Limites por catálogo de 2.048 registros de até 2.048 bytes, 64 IDs por filtro e janela de até 128 deltas, 30 segundos e 256 KiB serializados. Expiração na leitura ou escrita. Por janela há no máximo quatro escopos recentes de shell com até 128 registros cada. Entrada inválida, divergência ou excesso descarta a projeção. O serviço mantém sua resposta normal.
- O canal local de diagnóstico `oxespace.chat.catalog` publica tipo, contagens, tempos, tamanhos, sinal de reset, equivalência ou descarte. Não publica IDs, conteúdo de mensagens, títulos, comandos ou caminhos. Dados não são expostos ao renderer, web, mobile ou MCP. O modelo de confiança continua sendo o da guarda IPC.

## Verificação

Rodar `node scripts/test-electron.mjs --maxWorkers=1 --silent=false tests/unit/thread-catalog-shadow.test.ts tests/integration/thread-agent-summary.native.test.ts`. A simulação de 1.000 mutações em 100 conversas injeta perdas e duplica lotes. Ao recuperar, a réplica precisa coincidir com a fonte. No teste de bytes, uma de cada dez leituras é completa com reordenação e nove são filtradas por um único ID. Compara-se o mesmo subconjunto de campos serializado, antes da injeção de perdas.

A referência usou 1.904.955 bytes de JSON e os envelopes incrementais 407.588 bytes neste cenário determinístico. São tamanhos projetados. O IPC real mantém o payload atual e o modo experimental acrescenta trabalho local. Em leituras filtradas pequenas, o envelope pode custar mais que o registro. Antes de promover, medir a distribuição de leituras reais, a latência de aprovações, o custo de CPU e memória, e qualificar recuperação e invalidação com janelas concorrentes. A adoção no renderer e a associação de execuções e tentativas a partir de uma fonte canônica ficam para a próxima etapa.
