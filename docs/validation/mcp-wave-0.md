# MCP • validação da Wave 0

12/12/2026. Mudanças locais sobre 585f88d7522266339249a00b0f0dd56cfaf09975. O [inventário da auditoria](../audits/mcp/MCP_TOOL_INVENTORY.md) representa o estado anterior. O registro preserva os 84 nomes. A descrição de run_script agora informa a aprovação. Os custos e a nota anteriores permanecem históricos.

|Achado|Controle implementado|Limite de homologação|
|---|---|---|
|001|Execução Code com acesso completo, aprovação crítica de uso único, hash do arquivo ou package.json, nova descoberta, validação de escopo, política e localização antes do job. Dois pedidos simultâneos não consomem a mesma aprovação única.|O hash cobre o arquivo de entrada. Não cobre dependências transitivas ou substituição do arquivo entre a última leitura e a abertura pelo shell. Homologar scripts confiáveis por sistema operacional.|
|002|A ponte identifica o processo com nonce aleatório. Para cliente sem execução, a pessoa aprova uma leitura elegível por vez, vinculada a workspace, raiz física, ferramenta e hash dos argumentos. Credencial inválida não recebe fallback. A listagem externa restringe o workspace.|O nonce distingue solicitações, sem atestar identidade civil ou binário. O bearer local continua necessário. Sem concessão persistente entre reinícios. Validar OxeChat, Code e host externo real em janela Electron.|
|003|O RPC ignora cache de resultados para OxeQuery e clientes externos. A autenticação de execução precede o uso do cache. Metadados e máscaras voltam ao gateway.|Pode aumentar latência de introspecção. Não usar restauração de cache sem política de revogação por recurso.|
|004|Redação de texto e JSON antes de compactação, cache e arquivo, inclusive credenciais conhecidas da chamada. Redação no audit de ações. Leituras externas não salvam saídas grandes. Arquivos novos usam modo 0600 onde suportado.|A filtragem depende de padrões e campos conhecidos. Não examina pixels, arquivos históricos ou todos os formatos proprietários. O diretório de dados do app continua compartilhado pelo usuário do SO.|

O limite provisório de 64 chamadas simultâneas por servidor protege a admissão. Não substitui o orçamento por árvore de agentes da Wave 5. O limite de 8.192 caracteres de texto para revisão externa e a espera inicial de cinco segundos são escolhas iniciais de operação, sujeitas à homologação. Pendente não implica autorização.

## Reprodução focal na raiz

```powershell
node node_modules/vitest/vitest.mjs run tests/integration/mcp-wave-zero.test.ts tests/integration/mcp-internal.local-rpc.test.ts tests/integration/mcp-internal.tool-handlers.test.ts tests/integration/background.service.test.ts tests/unit/oxe486-mcp-compactor-cache-deltas.test.ts --no-cache --maxWorkers=2
```

A rodada ampliada incluiu 26 arquivos e 250 testes aprovados com os timeouts padrão. Incluiu Android, roteamento de aprovação, OxeQuery, cache, RPC, CLI, planos, bridge, handlers e orçamento. Em rodada anterior concorrente com o compilador, quality_check excedeu o timeout de 5 s. A repetição final passou sem mudar o timeout do projeto.

## Migração e reversão

Reiniciar as pontes antigas após a atualização. Uma ponte externa sem nonce pode listar os contratos, mas precisa da nova versão para solicitar leitura. Manter o workspace explícito. Se uma solicitação estiver pendente, repetir no mesmo processo com os mesmos argumentos após o aceite. Clientes com execução válida continuam usando suas credenciais existentes.

Se houver incompatibilidade, usar uma execução iniciada pelo OxeSpace ou a GUI enquanto se corrige o adaptador. Não restaurar confirmação automática, seleção por foco ou atendimento de metadados pelo cache. Nenhuma migração de banco foi aplicada. O aceite de release ainda requer ensaio de migração e rollback em instalação isolada e revisão dos responsáveis pelos domínios.
