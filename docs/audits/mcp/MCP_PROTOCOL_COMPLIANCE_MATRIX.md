# Conformidade do servidor próprio

Base oficial consultada em 12/12/2026. [latest](https://modelcontextprotocol.io/specification/latest) resolveu para [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28/changelog). O servidor implementa manualmente uma parte de [2025-06-18](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle). Sem versão de SDK MCP aplicável ao bridge. Não há dependência direta de @modelcontextprotocol/sdk nos manifests JS pesquisados. O pacote local oxed-mcp em native/crates é código próprio. Versão de produto 1.6.14, serverInfo 0.1.0, revisão do fio e SDK são quatro conceitos distintos.

B = resources/mcp-bridge/oxespace-mcp.cjs. R = electron/main/mcp-internal/local-rpc-server.ts. Legenda C implementada corretamente no recorte, P parcial, I incorreta para a revisão, N ausente, V fora da versão, – inaplicável. Ausência de opcional não implica violação. Sem certificação de conformidade.

|Capacidade|2025-06-18|2026-07-28|Evidência / limite|
|---|---|---|---|
|JSON-RPC, erros de parsing|P|P|B82–90,126–129,222–302 envia -32700 e -32601, sem validação completa de envelope e params|
|stdio UTF-8 por linha|C|C|B82–86,277–fim. Encerramento imediato, sem drenagem|
|initialize, initialized, ping|P|V|B222–244 versão fixa aceitável como única suportada, sem controle de sequência. Ignora notificações|
|Negociação de capabilities|P|I|B229–236 anuncia tools e listChanged condicional, sem interpretar capacidades por requisição|
|server/discover, UnsupportedProtocolVersionError|V|N|B272, [sonda](evidence/probe.json) -32601|
|tools/list|C|I|B245–256, R122–125. Ordem do array, uma página. Varia por efeito de enable na conexão|
|Paginação|N|N|Lista completa permitida. Cliente interno também lê só uma página|
|list_changed|P|I|B96–111 só em enable, sem subscriptions/listen e sem sinalizar mudanças de política|
|tools/call|P|P|B259–272, R127–250. Nome e existência antes do handler. Erros misturam RPC, texto e isError|
|Schemas de entrada e validação|P|P|84 objetos fechados declarados, validação inline, domain-tool.ts:119–173|
|outputSchema, structuredContent|N|N|catalog.json, tool-registry.ts:494–503. JSON dentro do texto não satisfaz o canal estruturado|
|Annotations|P|P|7/84 descritores com anotações. enable altera a visão local apesar de readOnlyHint, sem mudança de dado de negócio|
|Resources, templates, prompts|N|N|B229–275 sem declaração nem métodos|
|Logging MCP|N|N|Logs locais em R318–330. logging/setLevel removido na moderna, usar logLevel por chamada|
|Progress, cancellation|N|N|B222–228 descarta notificações. Sem ponte de progressToken e AbortSignal|
|Sampling, elicitation, roots|–|–|Servidor não pede recursos de cliente. Nova interação por múltiplas rodadas se necessária|
|Tasks|V|N|Jobs da aplicação não anunciam a extensão oficial|
|Streamable HTTP e gerência de sessão HTTP|–|–|R257–333 é RPC privado. mcp-http-transport.ts:168–176 é cliente de terceiros|
|Estado de sessão|C|I|B52–55,96–111 por processo legado. Para a revisão moderna representar estado de operação por identificador explícito|

O [contrato de tools legado](https://modelcontextprotocol.io/specification/2025-06-18/server/tools) admite sinal de mudança. Pelas [regras modernas](https://modelcontextprotocol.io/specification/2026-07-28/server/tools), a lista pode mudar ao longo do tempo e pela autorização apresentada, nunca variar por conexão ou efeito de outra requisição na conexão. Só sinalizar mudanças a assinantes interessados. As [mudanças de versão](https://modelcontextprotocol.io/specification/2026-07-28/changelog) deslocam Tasks experimental de 2025-11-25 para io.modelcontextprotocol/tasks, com tasks/get e tasks/update. Não transportar tasks/result bloqueante como contrato moderno.

## Reprodução e migração

Rodar na raiz `node docs/audits/mcp/evidence/probe.cjs`. Dois processos reais contra resposta de lista fixa local. Um inicia, lista uma tool, habilita grupo artificial e relista duas. O outro consulta discover. Sem Electron, credenciais de usuário ou ferramentas de negócio. O método não existe independentemente dos metadados. Não cobre cliente comercial nem disputa de sessão.

Implementar [duas eras](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning) na mesma entrada, com testes independentes. Aceitar requisição moderna direta, inclusive sem discover prévio. Interpretar protocolVersion e clientCapabilities em _meta, publicar identidade e extensões verificadas, retornar versões suportadas em erro próprio. Manter initialize para legado e observar [sonda stdio](https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/stdio). Não anunciar revisão nova apenas trocando constante. Disponibilizar snapshots de contexto, diffs e logs redigidos por URI como resources opcionais, templates com ACL por leitura e prompts para revisão guiada. Manter chamadas equivalentes para clientes só de tools e efeitos em tools.
