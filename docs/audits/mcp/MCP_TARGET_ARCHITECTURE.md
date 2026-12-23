# Arquitetura proposta para aprovação

Manter o servidor próprio, uma fronteira de aplicação e dois adaptadores de protocolo compatíveis na mesma distribuição. Evoluir módulos TypeScript no main antes de introduzir novos processos. Separar consultas e comandos por tipo e política. Sem broker distribuído, serviço de embeddings ou barramento global obrigatório.

```mermaid
flowchart TD
 Ext[Cliente MCP] --> T[Transporte stdio]
 T --> V[Protocolo legado ou moderno]
 V --> D[Descoberta e exposição]
 C[Declarações de capacidade por domínio] --> D
 C --> K[Tipos, schemas, documentação e testes]
 C --> X[Executor compartilhado]
 D --> I[Índice autorizado]
 V --> X
 GUI[GUI via IPC] --> X
 CLI[CLI e automações] --> X
 X --> P[Identidade, validação e política]
 P --> A[Aprovações]
 A --> P
 P --> B[Orçamento e idempotência]
 B --> U[Serviço do domínio]
 U --> Z[Ports de DB, Git, PTY e renderer]
 U --> J[Execução durável]
 X --> E[Eventos canônicos e auditoria]
 J --> E
 U --> R[Redação, projeção e artefatos]
 R --> V
```

```mermaid
sequenceDiagram
 participant H as Host
 participant M as MCP
 participant C as Catálogo
 participant X as Executor
 participant P as Política
 participant S as Aplicação
 H->>M: list com identidade
 M->>C: snapshot autorizado e revisão
 C-->>H: lista estável via MCP
 H->>H: busca e composição de contexto opcionais
 H->>M: call
 M->>X: capabilityId, input, principal, lineage
 X->>C: contrato exato por versão
 X->>P: validar escopo, ação e alvo
 alt recusada
 P-->>X: deny
 X-->>H: erro seguro via MCP
 else permitida ou aprovada
 P-->>X: grant vinculado ao efeito
 X->>P: revalidar antes de cache e efeito
 X->>S: reservar orçamento e executar uma vez
 S-->>X: valor ou executionId
 X-->>H: projeção autorizada via MCP
 end
```

|Módulo lógico|Responsabilidade e contrato|Fronteira|
|---|---|---|
|Transporte e protocolo|Frames limitados, validação RPC, cancelamento, seleção de revisão, ClientFeatures por requisição moderna ou handshake antigo|Sem SQL, política de produto ou identidade derivada do nome da CLI|
|Registro de capacidades|Manifesto tipado local, schemas compilados, bindings por domínio e aliases|Sem segundo cadastro manual. Não executar plugins para listar|
|Exposição, descoberta e busca|list(principal, revision, cursor), search(query, filters). Ordenar, paginar sobre snapshot, incluir origem e versão|Filtrar ACL antes de ranquear. Sem concessão implícita|
|Dispatcher e políticas|execute(request, context), validar contrato, autenticar, autorizar recurso, obter aprovação, reservar orçamento, deduplicar|Serviço comum a IPC, MCP, CLI e automação. Checagens de integridade ficam no domínio|
|Serviço e portas|Regra de negócio, transação local, checkpoints, compensação|Recebe interfaces mínimas, sem dependência de ToolContext ou renderer global|
|Gerente de execução e orçamento|Adapta jobs, handoff e delegações ao ciclo comum. Reserva por raiz, prazo, cancelamento e reconciliação|Persistir só operações duráveis. Não duplicar scheduler|
|Projeção e redação|Autorizar campos, remover segredos, validar saída, paginar, guardar referências escopadas|Mesmo tratamento em falhas e cache, inclusive binários|
|Eventos, audit e métricas|Publicar ExecutionEvent, correlação entre spans, política, efeitos e terminal|Audit restrito e timeline consomem eventos comuns. Sem argumentos como labels|

### Decisões reversíveis

1. Manter stdio como transporte externo. HTTP privado não vira endpoint remoto por simples configuração. Se houver demanda remota, adaptador Streamable HTTP independente com autorização, limites e homologação específicos.
2. Distinguir registro de versões de cliente testadas de capacidades declaradas. Features desconhecidas usam mínimo interoperável. Cache de descriptors por revisão, concessão, versão de política e hash de catálogo. Estado privado do agente influencia ranking no host.
3. Começar por run_script e workspace.list. Extrair caso de uso, comparar decisões em modo sombra sem repetir efeitos, migrar GUI e MCP com flag. Usar handlers antigos como adaptadores temporários. Não duplicar escrita, reduzir proteção ou trocar nomes durante migração.
4. Eventos de execução e negações desde a primeira onda. Registrar operação antes de efeitos irreversíveis, reconciliar estado desconhecido. Entregar payloads pequenos tanto a clientes legados quanto modernos. O sucesso do transporte nunca significa sucesso do job.

Consulte [registro](MCP_CAPABILITY_REGISTRY_SPEC.md), [ciclo](MCP_EXECUTION_LIFECYCLE_SPEC.md), [timeline](MCP_TIMELINE_INTEGRATION_SPEC.md) e [estratégias](MCP_DISCOVERY_STRATEGY_ANALYSIS.md).
