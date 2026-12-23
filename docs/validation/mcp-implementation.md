# Implementação do roadmap MCP

Registro de execução do [roadmap aprovado](../audits/mcp/MCP_IMPLEMENTATION_ROADMAP.md) sobre a base 585f88d7. Os documentos de auditoria preservam o estado anterior. As entregas abaixo estão no diretório de trabalho. Publicação, aceite dos responsáveis por domínio e homologação em clientes reais são etapas distintas.

## Decisões

1. Compartilhar comandos de aplicação nas fronteiras onde há dois chamadores. O contrato de criação normaliza o diretório e lê a política do projeto. O serviço existente reutiliza um workspace pelo diretório. A aprovação no adaptador protege o uso pelo agente. O comando de job usa a mesma implementação para IPC e MCP.
2. Derivar bindings de TOOL_REGISTRY, das ações de domainTool e de MCP_COVERAGE. A propriedade do domínio e a política vêm do manifesto existente. Uma ferramenta simples tem um binding mesmo se interpretar subcomandos internamente. Uma ferramenta criada por domainTool possui um binding por ação. Isso explica a diferença entre os [bindings gerados](mcp-capabilities.md) e a contagem de verbos nominais da auditoria. Não há dispatch arbitrário por IPC.
3. Usar exposição híbrida. O cliente pode enumerar um conjunto estável ou aproveitar grupos e busca. A ponte filtra o perfil e o servidor avalia política novamente. A exposição é uma preferência de descoberta. Uma resposta positiva da busca não concede autorização. Revalidação parcial poupa tráfego local. Clientes podem inserir o catálogo completo no modelo mesmo com cache HTTP.
4. Manter o resultado textual e acrescentar um envelope estruturado. O schema tipa o envelope comum. Os dados de cada serviço preservam formatos legados. O identificador de operação correlaciona o ciclo de chamada. A identidade de execução e o workspace isolam a consulta. O nonce separa clientes externos. O sinal de cancelamento é cooperativo. Cada job tem ciclo próprio.
5. Manter o registro de operações separado das credenciais e projetá-lo na atividade existente. Para deduplicar uma chamada do provedor é necessário identificador explícito. Sem essa prova os recibos permanecem reconhecíveis pela origem. O estado incerto exige reconciliação antes de nova tentativa.

## Rastreio da entrega

Os IDs da tabela usam o prefixo GAP-MCP-. Os caminhos do processo principal partem de electron/main.

|Onda|IDs|Pontos de integração|Verificação e limite|
|---|---|---|---|
|0|001–004|mcp-internal/script-approval, rpc-protection e tool-executor|[Evidência e riscos residuais](mcp-wave-0.md), mcp-wave-zero e policy-tool-use-enforcement. Revalidar aprovação em janela real.|
|1|005–006|services/job-commands e workspace-commands, ipc/background e workspace, app-manage-tools, shared/mcp-coverage|mcp-coverage protege o inventário IPC, mcp-app-manage-tools cobre consentimento. O manifesto distingue ações humanas. Cobertura nominal não prova equivalência visual de todos os fluxos.|
|2|007–009,019|capability-registry, contract-validator, domain-tool, result-projection e resources/mcp-bridge|verify:mcp, mcp-protocol-pages e mcp-internal.local-rpc. Ajv valida sem coerção. Projeção respeita a política de retenção.|
|3|010–011|conversation/thread-mcp, tool-search e ponte|mcp-bridge-tool-groups, thread-mcp-budget e replay lexical. A interface estática atende clientes sem atualização dinâmica.|
|4|012–013|execution-ledger, operation-tools, thread-handoff-tools|mcp-execution-ledger, mcp-thread-handoff. A garantia de repetição é específica ao comando. Nunca reenviar uma escrita de efeito incerto.|
|5|014|services/execution-registry, delegação e admissão no executor|mcp-execution-budget. Os limites medem chamadas, bytes e expansão, sem supor tokens faturados.|
|6|015–016|operation-observer, services/agent-activity/mcp-projection, ThreadMcpReceipts e Diagnósticos|mcp-timeline-receipts e mcp-execution-ledger. Métricas recentes são uma janela limitada.|
|7|017–018|mcp-tool-pages, mcp.service, local-rpc-server e ponte|[Ensaio local](mcp-runtime/README.md), mcp.service e mcp-protocol-pages. A negociação de saída para servidores de terceiros permanece legada.|
|8|020–021|scripts/mcp-contracts.mjs, lint, shared/oxespace-mcp-tools e docs/MCP_AUTOMATION|O gate cobre catálogo, aliases de apresentação, contratos e ranking. A promoção requer ainda a matriz externa e o ensaio de reversão.|

## Como modificar um contrato

- Escolha o domínio e verifique sobreposição no catálogo gerado. Registre o handler no módulo responsável e atribua o nível de acesso em shared/mcp-coverage.ts. Explicite pré-condições humanas e efeitos. Inclua nome de apresentação e grupo. Acrescente testes de efeito, autorização, rejeição, compatibilidade e recuperação.
- Rode `npm run verify:mcp`. O gate compila os schemas, testa uma instância sintética, omissão de cada obrigatório e propriedade desconhecida. Também compara nomes, tipos, campos e enums com a base da auditoria. O digest de cada linha detecta mudanças futuras de contrato e exposição documentada. Uma amostra estrutural válida pode falhar uma condição de negócio.
- Revise o custo por perfil e o replay lexical. Uma regressão exige investigação. Não ajuste o controle para acomodar uma falha. Após revisão, execute `npm run verify:mcp -- --write` e inspecione o diff. Atualize a versão para mudança incompatível, mantenha o caminho antigo enquanto houver consumidores e documente a migração antes de alterar a base de comparação.
- A estimativa histórica de Settings considera nome, descrição e entrada. O relatório gerado mede todo o array de descritores com o200k_base, incluindo saída. Nenhuma dessas medidas revela o gasto efetivo de um provedor. A busca retorna candidatos e pode sugerir ferramentas para perguntas conceituais.

## Evidência de compatibilidade

No Windows, Codex CLI 0.177.1 iniciou uma Thread efêmera sem inferência em diretório temporário, com CODEX_HOME separado. O teste usa o processo real da ponte, duas definições do catálogo e um RPC local simulado. Na tentativa moderna, o consumidor interpretou DiscoverResult como CallToolResult e não chegou a consultar o RPC. Reproduzimos a falha mesmo com resultType. A recusa da sondagem para a identificação exata codex-mcp-client 0.177.1 ativou initialize. O cliente enumerou oxespace_operations e oxespace_project_context. A ferramenta exclusiva de Code e o nome desconhecido ficaram fora da Thread.

O tratamento segue a [negociação entre revisões](https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning). O [schema oficial](https://modelcontextprotocol.io/specification/2026-07-28/schema) define resultType para as respostas modernas. A ponte marca respostas completas. A declaração de identidade do cliente seleciona apenas o formato. Reavaliar a exceção quando o cliente mudar. O teste sintético verifica que outras versões mantêm o caminho moderno.

```powershell
$env:OXESPACE_THREAD_SMOKE = '1'
node node_modules/vitest/vitest.mjs run tests/thread-mcp-native.test.ts tests/integration/mcp-bridge-tool-groups.test.ts tests/integration/mcp-protocol-pages.test.ts --maxWorkers=1
```

O benchmark de transporte antecede o último ajuste de enum e o marcador de resultado moderno. Para o tamanho final use o catálogo gerado. As três entradas de apresentação oxespace_container_stats, oxespace_http e oxespace_http_request servem apenas para reconhecer registros históricos.

## Implantação e reversão

1. Em perfil de homologação, com a aplicação fechada, faça cópia consistente da base e das configurações e verifique a restauração. Migrações 119 e 120 acrescentam operações e orçamento. Suba processo e ponte da mesma revisão. Verifique migração com perfil novo e cópia de versão anterior.
2. Execute descoberta, negativa de acesso, criação aprovada em pasta temporária, operação longa, reconexão e leitura paginada. Confirme que outra sessão não recupera a saída, que o recibo aparece e que a fila volta a zero. Repita em Code, Thread e cliente externo pareado. Nunca use credenciais produtivas em fixtures.
3. Em regressão de descoberta use --static-tools e, para handshake, --legacy-only. Em regressão de autorização suspenda o transporte afetado, revogue credenciais e conserve os registros. Drene trabalhos e reconcilie estados incertos antes de reabrir. Reinstale apenas revisão compatível com a base e os controles da onda 0. Não apague tabelas nem restaure uma cópia sobre dados novos sem reconciliar as escritas.
4. Libere por perfil após testes de contratos, limites, compatibilidade e aceite humano. Compare p95 no mesmo ambiente e hash do catálogo. Uma falha de isolamento, ação duplicada ou perda silenciosa de resultado bloqueia a expansão.

## Verificação local de 12/12/2026

A rodada consolidada passou 344 testes em 40 arquivos em 164,81 s. O recorte inclui a integração nativa, as integrações Git, workflows, delegação e os testes de orçamento. As primeiras execuções sob contenção tiveram timeouts. A execução final em série não teve falhas nem testes ignorados.

```powershell
$env:OXESPACE_THREAD_SMOKE='1'
node node_modules/vitest/vitest.mjs run tests/integration/delegation.test.ts tests/integration/coordination.workflow.test.ts tests/integration/thread-side-chat-runtime.test.ts tests/unit/mcp-agent-launch.test.ts tests/integration/mcp- tests/mcp-coverage tests/thread-mcp tests/unit/oxe487 tests/unit/oxe486 tests/approvals-impl tests/unit/approval-cancel tests/integration/policy-tool-use-enforcement tests/mcp-timeline-receipts tests/integration/thread-mcp-budget tests/integration/oxequery-mcp-tools --testTimeout=30000 --hookTimeout=30000 --maxWorkers=1 --no-cache
```

Também passaram npm run verify:mcp, npm run typecheck e npm run build com os limites de bundle e a inicialização dos workers. O build antecedeu o ajuste final na ponte stdio distribuída como recurso. A ponte final passou node --check e o ensaio nativo. ESLint focado sem erros, com avisos de diretivas antigas. A validação local não incluiu a suíte completa do produto, publicação, restauração de perfil real, execução por modelos pagos ou homologação nativa de outros provedores.
