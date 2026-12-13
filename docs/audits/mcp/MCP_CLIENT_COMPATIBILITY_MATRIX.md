# Compatibilidade por cliente e evidência

Caminhos relativos a electron/main/services/conversation. Plano significa nomes elegíveis antes de filtros adicionais. Carga real depende do binário e da conta. Separar emissão do evento, recepção, relistagem e atualização das funções disponíveis ao modelo.

|Consumidor|Evidência|Lista inicial de referência|Busca / mudança|Fallback e teste|
|---|---|---|---|---|
|Claude Code com ENABLE_TOOL_SEARCH=true ou 1|tool-groups.ts:55–110, thread-runtime.ts:105|60 em thread padrão|Busca do cliente. [T8](../../validation/tool-groups-cost-1.4.md) em 2.1.314 observou +1.686 tokens com 72 nomes antigos|Validar com busca ligada e sem ela em cada gateway|
|Claude sem garantia de busca, inclusive auto:N|mesmas linhas|7|enable legado depende de relistagem. T8 auto:5 não diferiu as definições|Perfil always autorizado antes de abrir conversa se não relistar|
|Codex|tool-groups.ts:28–31,55–110|61|T8 0.155.1 não relistou após enable. 19.958 vs 19.880 tokens com core antigo é inconclusivo para custo marginal pequeno|Pré-ofertar elegíveis, medir a cada versão. Busca local não instala ferramentas|
|Antigravity|tool-groups.ts:95–110, thread-mcp.ts:250–265|61 antes do filtro readOnly|agy 1.5.5 sem medição registrada de recarga|Não depender de notificação, testar em modo leitura|
|Code e projeto .mcp.json|agent-launch.service.ts:36–50 no diretório pai, tool-groups.ts:91–93|13 no plano de projeto padrão, variável em pane|Bridge duplicado pode ceder por PID. Processo sem configuração retorna 0|Parear com a aplicação, relançar perfil. Testar Copilot e CLIs manuais separadamente|
|McpManager do OxeSpace como cliente|../mcp.service.ts:106,545–559,654–674|primeira lista por inicialização|Sem loop de cursor ou relistagem identificados nesses caminhos, aceita string de versão|Testar duas páginas e mudança antes de ativá-las no próprio servidor|
|Cliente externo legado só stdio|B74–78,229–266 na [matriz](MCP_PROTOCOL_COMPLIANCE_MATRIX.md)|0 desconectado, até 84 conectado sem filtro|Nenhuma garantia de seleção, suporte a prompts ou refresh|Pareamento local com concessão explícita, lista completa autorizada|
|Cliente moderno exclusivo|[sonda](evidence/probe.json)|sem descoberta moderna|Incompatível com a interface atual|Adaptador de duas eras. Clientes duais podem voltar a initialize|
|VS Code / OpenCode|[VS Code](https://code.visualstudio.com/docs/copilot/customization/mcp-servers), [OpenCode](https://opencode.ai/docs/mcp-servers/)|não executados|Configuração e seleção próprias, não presumir ferramentas diferidas|Teste de instalação, confiança, nomes e chamada sem recarga|

O [benchmark histórico](../../validation/tool-groups-cost-1.4.md#real-session-t6-method-2026-10-30) usou consentimento, isolamento e versões anteriores. Não é uma repetição nesta árvore. Não inferir do comentário em thread-mcp.ts:23 que todos os prompts recebem todos os schemas. Nesta própria sessão a integração expõe metadados de ferramentas diferidas ao orquestrador. Isso não revela o corpo enviado ao provedor.

## Referências e limites de transferência

- [API OpenAI](https://developers.openai.com/api/docs/guides/tools-tool-search) distingue busca hospedada e executada pelo cliente, defer_loading por servidor ou função e namespaces. [Codex](https://developers.openai.com/codex/mcp/) é outra integração. Não deduzir comportamento da CLI da documentação da API.
- [Anthropic](https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-search-tool) oferece busca de ferramentas na plataforma. [Claude Code](https://code.claude.com/docs/en/mcp) aplica sua própria configuração. Tratar instruções como pista semântica, nunca autorização.
- [GitHub MCP](https://github.com/github/github-mcp-server) oferece toolsets configuráveis. Reaproveitar agrupamento por tarefa e perfis de leitura, sem fazer o catálogo depender de uma marca de modelo. [Microsoft](https://github.com/microsoft/mcp) reúne servidores especializados. Isolar credenciais e dependências quando necessário, medir custo de múltiplos processos.
- [FastMCP](https://gofastmcp.com/servers/visibility) fornece visibilidade por componentes. Separar filtragem de autorização efetiva e verificar revisão antes de usar estado por sessão. [SDK TypeScript](https://github.com/modelcontextprotocol/typescript-sdk) e [servidores de referência](https://github.com/modelcontextprotocol/servers) são candidatos para testes diferenciais de transporte, validação e recursos. Fixar versão testada, observar tamanho do bundle, cancelamento e compatibilidade antes de adotar. Nenhuma equivalência de desempenho presumida.

Matriz de homologação proposta por versão binária, SO, modo, revisão e cliente. Salvar transcript sanitizado de init/discover, hash e cardinalidade de cada página, tempos até relistagem, resultado da primeira chamada disponível, revogação e cancelamento. Falta de evidência mantém o perfil estático. Não houve execução autenticada de CLIs de terceiros nesta rodada.
