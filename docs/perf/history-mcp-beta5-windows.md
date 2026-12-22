# Onda 3 · Histórico e processos MCP

Base 53327c324, v1.6.24-beta.5, Windows 11 x64, i7-11370H e 16 GiB em 21/12/2026. Node 22.22.2, Electron 44.12.2 e dados gerados localmente. Outros processos estavam ativos. As medições descrevem os componentes testados e não estimam o uso total da instalação.

## H1 · Indexação de históricos

O índice mantém o cursor e as mensagens na mesma transação. Para cada arquivo novo o código procurava mensagens antigas em uma coluna sem índice antes de inseri-las. Um perfil de 500 arquivos registrou 500 exclusões, 990 ms nessas buscas e 3.134 ms ativos em 171 fatias. A conclusão observada levou 5.911 ms, incluindo inicialização, espera e detecção pelo cliente.

Agora uma substituição só apaga entradas quando já há um cursor anterior. O inventário trata caminhos repetidos uma vez por passagem. O worker dedicado devolve o controle ao event loop a cada fatia de 12 ms e inicia a próxima com `setImmediate`. O serviço fora do worker conserva o intervalo de 10 ms. O fechamento cancela a continuação e o cliente progressivo mantém seu prazo de interesse. A variante com `unref` na continuação demorou 6,8 s em uma rodada exploratória e foi descartada. A descoberta nativa e o formato de armazenamento permanecem inalterados. A causa medida estava nas consultas redundantes e nos intervalos do worker.

### Comparação

Dez pares alternados, sem aquecimento prévio em cada processo. Cada rodada abre um SQLite vazio em disco. A fixture `seedSearchHistory` tem 500 arquivos, 25.919.360 bytes e dois registros de 9 MiB. O teste executa o worker compilado com esbuild, descobre os dois diretórios sintéticos localmente e consulta a cada 150 ms. Não inclui o caminho de descoberta do daemon. A primeira resposta pode ser parcial. Para as buscas aquecidas foram feitas vinte consultas positivas por rodada.

| Métrica | Controle | Candidata |
|---|---:|---:|
| Mediana de conclusão observada | 3.276,75 ms | 907,02 ms |
| Pior conclusão | 5.784,76 ms | 1.412,57 ms |
| Mediana da primeira resposta | 75,60 ms | 92,73 ms |
| Mediana do pico de RSS do processo | 103,31 MiB | 102,83 MiB |
| P95 de busca aquecida | 1,60 ms | 2,27 ms |

A conclusão melhorou em todos os pares e a mediana caiu 72,3%. Os resultados completos das consultas `aftermarker` e `largemarker` foram idênticos nos vinte processos. O p95 aquecido continua abaixo de 10 ms. A primeira resposta ultrapassou o limite relativo de 10% na série inicial. Em uma série independente de 40 pares encerrados logo após a primeira resposta, as medianas foram 100,62 e 104,93 ms (+4,3%) e o p95 ficou em 156,02 e 170,11 ms. As séries têm objetivos diferentes. A primeira resposta requer nova medição no aplicativo empacotado antes de promover. Não comparar diretamente com os 12,11 s de outra coleta.

Reverter H1 restaura a consulta anterior e o temporizador sem migração de dados. Não excluir índices nem históricos.

## M1 · Servidores MCP sem estado

O recurso é experimental, com adesão por servidor dentro do perfil já autorizado para o projeto. A declaração `statelessServers` indica que o servidor é estático, reconectável e sem estado. O piloto é restrito ao subconjunto de `lazyServers` e mantém o isolamento de conta, provider, projeto, permissão e configuração. Após cinco minutos sem trabalho elegível, o relay libera seu filho. O processo intermediário permanece. A próxima chamada só segue depois de comparar o handshake e as ferramentas. Nenhuma operação enviada é repetida. A política completa está em [perfil MCP](../validation/claude-mcp-profile.md).

### Comparação

Três pares alternados por tamanho de grupo. Cada servidor Node sintético mantém 16 MiB alocados. O coletor psutil inclui lançadores e hosts de console nas árvores locais. O teste de capacidade acelera somente o relógio de ociosidade do relay por um hook externo de teste. Os números são medianas de USS em MiB e p95 de chamada de retorno ao serviço. Os clientes são sintéticos e não representam instâncias reais de Playwright ou Azure DevOps.

| Clientes | Direto em repouso | Piloto em repouso | Direto ativo | Piloto ativo | Piloto após novo repouso | P95 primeira ativação do piloto |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 25,10 | 10,00 | 25,10 | 34,41 | 10,10 | 106,79 ms |
| 3 | 75,35 | 29,97 | 75,35 | 105,17 | 30,20 | 127,78 ms |
| 5 | 125,61 | 51,79 | 125,61 | 176,12 | 52,25 | 94,84 ms |

Com cinco clientes, a economia de USS em repouso foi 58,8%. O custo ativo adicional de 40,2% excedeu a tolerância de 5% já na leitura estabilizada. Não houve amostragem contínua do pico. São cinco processos Node em repouso e dez ativos no piloto, contra cinco em ambos os estados no controle. A memória ociosa caiu porque os servidores saíram, mas seus intermediários continuaram residentes. Manter desligado por padrão. Não configurar servidores de navegador ou de estado desconhecido.

Em um teste adicional de 610,6 s com um cliente, sem acelerar o temporizador, observamos dois processos Node antes do vencimento e um após cinco minutos nos dois ciclos. A primeira chamada reativou o servidor em 78,84 ms. Após nova ociosidade o retorno levou 89,42 ms. A sessão encerrou sem precisar de limpeza forçada. Já havia queda da USS do Windows antes do vencimento. A comprovação de liberação neste teste usa a contagem dos processos reais.

## Validação e limites

Passaram 72 testes de nove arquivos no runtime Electron, incluindo descoberta do catálogo na CLI Codex instalada com perfil temporário e sem inferência. Os testes cobrem falha e rollback de fatia SQLite, duplicação de inventário, reescrita, exclusão, linhas incompletas, Unicode, registros grandes, encerramento entre fatias, catálogo alterado, perfis, negação, chamada pendente, cancelamento e resultado desconhecido sem repetição. Também passaram a verificação nativa, contratos MCP, limites de arquivo, compilação do worker, o TypeScript da área e ESLint dos arquivos TypeScript alterados. Foi verificada a sintaxe do relay com Node.

Faltam qualificação no aplicativo empacotado, build e verificações globais desta onda, Linux e macOS, perfis de uso prolongado com providers reais e o cenário de três terminais e cinco chats no Ubuntu. Os testes locais não autorizam ativação geral nem publicação.
