# MCP • transporte, revalidação e paginação

12/12/2026. [Resultados brutos](results.json) e [ensaio local](benchmark.cjs). Rodar na raiz com as dependências do projeto instaladas. O script substitui apenas o results.json deste diretório.

```powershell
node docs/validation/mcp-runtime/benchmark.cjs
```

## Medição

Os 532 POSTs de descoberta passaram pelo registro real com callback de autorização simulado. A primeira listagem de cada processo buscou o catálogo. Para a lista integral de 85 ferramentas, o p95 quente foi 11,84 ms quando o servidor reenviou tudo e 8,92 ms com revalidação por ETag. Para mil, 119,03 e 58,17 ms. A ponte repetiu a consulta ao servidor em cada página, inclusive após a revogação simulada de um nome. Nos seis tamanhos, a primeira resposta após revogar já omitiu o nome, e a restauração o devolveu.

Tempos em milissegundos, exceto a coluna de bytes. A coluna registro mede a construção de capabilityRegistry com entradas prontas. Fria mede a primeira listagem após handshake. Quentes usam 30 listas por braço. Paralelo usa cinco lotes de quatro pedidos em uma ponte com cache quente. Bytes medem o corpo médio das respostas HTTP privadas, incluindo o envelope JSON-RPC. O cliente legado recebe a lista inteira pelo stdio nos dois braços.

|N|Registro|Fria|Controle p50 / p95|Revalidação p50 / p95|Paralelo p95|Bytes controle / revalidação|
|---:|---:|---:|---:|---:|---:|---:|
|50|1,42|175,17|6,51 / 65,83|3,34 / 6,27|13,91|42.820 / 165|
|85|2,44|97,20|10,13 / 11,84|6,37 / 8,92|17,02|76.754 / 165|
|100|1,91|68,73|10,26 / 14,54|6,40 / 9,26|23,03|89.910 / 165|
|250|6,43|144,75|22,37 / 37,01|13,01 / 17,25|38,05|229.285 / 165|
|500|11,84|91,76|40,86 / 64,30|23,41 / 35,72|122,19|458.941 / 165|
|1.000|25,20|183,90|91,15 / 119,03|44,34 / 58,17|263,69|920.903 / 165|

Após fechar a ponte legada, o ensaio abriu um novo processo e usou [server/discover com metadados por requisição](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). Cada percurso exige ordem idêntica e todos os nomes em collectToolPages. A primeira página após reconectar teve de recompor o cache. As demais consultaram a versão ativa. Os percursos excluem spawn e discover.

|N|Páginas|Primeiro percurso (ms)|Repetição (ms)|
|---:|---:|---:|---:|
|50|1|98,61|127,91|
|85|1|107,49|40,70|
|100|1|133,22|19,37|
|250|2|92,53|17,90|
|500|4|301,16|40,99|
|1.000|8|164,33|64,67|

## Condições e limites

- Node 22.22.2 em Windows, Intel i7-11370H. Uma execução em ambiente compartilhado, tamanhos em ordem crescente e braço de controle antes da revalidação. A partida legada variou entre 690,24 e 4.044,17 ms. Variações de CPU e GC limitam comparações de cauda. CPU no JSON refere-se ao processo pai, que inclui cliente e stub. As latências incluem o parse e coleta pela biblioteca do cliente. Não são metas de produção.
- Ponte JS real com ambiente mínimo, RPC loopback de teste e coletor de páginas do aplicativo. O stub chama a implementação de capabilityRegistry com as 85 entradas ativas, prefixo para 50 e clones com sufixos distintos para cenários maiores. Cada clone usa a declaração de permissões correspondente numa cópia em memória. O callback do ensaio autoriza os nomes exceto durante a simulação de revogação. Não mede banco, Electron, política real, custo de handlers, sessões simultâneas independentes, soak prolongado, uso de modelos ou cobrança.
- O cache economiza serialização e tráfego entre main e ponte. Não reduz automaticamente a quantidade de definições no modelo. A [auditoria original](../../audits/mcp/MCP_PERFORMANCE_BENCHMARK.md) usou outro catálogo e outro procedimento. O controle relevante para a comparação está nesta mesma execução.

## Compatibilidade

O servidor stdio aceita o fluxo legado 2025-06-18 e a revisão [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio). No fluxo moderno, o perfil contém os grupos elegíveis desde o início e as páginas têm até 128 entradas. O cursor é vinculado à versão da lista, workspace e identidade da execução ou da ponte. A tentativa de reutilização em outro processo sem a mesma execução exige nova listagem. O fluxo legado mantém a página única e a ativação de grupos sob demanda. Para cliente legado que ignora atualizações, iniciar a ponte com `--static-tools`. Para reverter a negociação mantendo os controles locais, usar `--legacy-only`. Ambos os modos continuam sujeitos à autorização no servidor.

O McpManager é cliente legado de servidores externos e consome cursores em stdio e HTTP. A notificação legada de alteração em stdio provoca nova coleta e avaliação de confiança do catálogo inteiro. [Teste de páginas e cancelamento](../../../tests/integration/mcp-protocol-pages.test.ts), [teste do consumidor](../../../tests/integration/mcp.service.test.ts) e [teste de perfis](../../../tests/integration/mcp-bridge-tool-groups.test.ts).
