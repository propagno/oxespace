# OxeSpace 1.6.14 • arquitetura observada

12/12/2026, HEAD destacado 585f88d7522266339249a00b0f0dd56cfaf09975. Árvore de trabalho com 20 arquivos rastreados alterados (incluindo thread-runtime.ts, thread.ipc.ts e orquestração) e duas entradas não rastreadas antes da auditoria. Evidências se referem à árvore local. I = electron/main/mcp-internal, S = electron/main/services, B = resources/mcp-bridge/oxespace-mcp.cjs.

## Topologia e inicialização

```mermaid
flowchart LR
  UI[Renderer] --> IPC[IPC Electron]
  IPC --> S[Serviços]
  O[OxeChat e Code] --> C[CLI cliente]
  E[Cliente externo pareado] --> B[Bridge por processo]
  C -->|stdio MCP| B
  B -->|HTTP privado loopback| R[RPC main]
  CLI[oxe CLI] --> R
  R --> T[TOOL_REGISTRY]
  T --> P[Política e cache]
  P --> H[Handlers]
  H --> S
  H --> D[(SQLite e Git)]
  H --> V[Buses do renderer]
  S --> D
  S --> N[PTY, rede, Docker e DB]
  S --> M[McpManager cliente]
  M --> X[Servidores de terceiros]
```

electron/main/index.ts:340,385–391 inicia assincronamente e registra parada. I/bootstrap.ts:139–199 materializa JS e CLI, recupera internal_mcp_meta, registra servidor no manager, injeta token, tenta porta persistida e depois efêmera, atualiza binding. I/ready.ts:9 e electron/main/bootstrap/workspace-services.ts:112 esperam disponibilidade. S/mcp-sync.service.ts:347 prepara flags, S/agent-launch.service.ts:36–50 e S/conversation/thread-runtime.ts:105 calculam planos. B29–45 tenta suprimir servidor duplicado pelo processo pai. B74–78,245–265 retorna lista vazia sem conexão normal. S/mcp.service.ts:654–674 gerencia o lado cliente, distinto da publicação.

## Fluxo efetivo

```mermaid
sequenceDiagram
 participant C as Cliente
 participant B as Bridge
 participant R as RPC
 participant P as Política
 participant H as Handler
 participant S as Serviço
 C->>B: initialize
 B-->>C: 2025-06-18 e tools
 C->>B: tools/list
 B->>R: POST /rpc
 R-->>B: activeTools completo
 B-->>C: interseção permitida
 C->>B: tools/call
 alt enable legado com grupos
 B-->>C: list_changed se novo e resultado
 else chamada encaminhada
 B->>R: nome, argumentos e contexto
 R->>P: bearer, lookup, toolCallBlocked
 alt cache hit elegível
 R-->>B: resposta em cache
 else miss
 R->>H: argumentos após extração de fresh
 H->>P: validação local e controles específicos
 H->>S: ação admitida
 S-->>H: efeito ou erro
 H-->>R: content
 R-->>B: limite, marcação e cache
 end
 B-->>C: resultado ou erro
 end
```

B131–219 usa HTTP, limite de espera e até 2 retries adicionais para leituras elegíveis. 10 s para lista, capabilities e open_web_preview, 20 s demais leituras, 120 s demais chamadas por tentativa. R = I/local-rpc-server.ts:30,76–106,257–333, limite de corpo 64 KiB, bearer comparado em tempo constante para comprimentos iguais, headers de execução, UUID e aviso após 5 s. R122–180 encontra o descritor, cria ToolContext e aplica política geral. R181–246 extrai fresh fora dos schemas que não o declaram, busca cache por execução ou workspace e cwd, executa e compacta antes da marcação de conteúdo externo. Erro lançado passa por errorResult fora da projeção normal. I/tool-result-cache.ts:4–20,108–115,232–286 tem 256 entradas, TTL por classe e invalidação manual. R334–367 controla servidor HTTP. B277–fim despacha concorrentemente sem fila explícita, ignora cancelamento e termina no EOF/sinal. Não se demonstrou interrupção do serviço quando a ponte encerra.

## Dependências e responsabilidades

```mermaid
graph TD
 REG[tool-registry] --> AG[agent-tools]
 REG --> DOM[domain-tool]
 REG --> H[tool-handlers]
 REG --> Q[oxequery-tools]
 REG --> G[execGit]
 DOM --> A[AgentActions]
 A --> AP[Approval broker e audit]
 AG --> DOM
 AG --> PT[Terminal e owner]
 H --> BG[BackgroundManager]
 Q --> GW[OxeQuery gateway]
 REG --> L[tool-search-entry]
 L -. lazy .-> SEARCH[tool-search]
 SEARCH --> POL[tool-policy]
 POL --> GR[conversation groups]
```

O servidor é adaptador e plano de controle. A ponte também implementa descoberta. O CLI oxe é outro cliente do RPC (resources/mcp-bridge/oxe-cli.cjs:94–97,253–314). Serviços compartilhados evitam reimplementar Git e jobs, mas a política é repartida. IPC de background propaga confirmação (electron/main/ipc/background.ipc.ts:11–27) e I/tool-handlers.ts:220–240 a fornece diretamente. I/thread-handoff-tools.ts:130–195 coordena SQL e envio. I/tool-registry.ts:206–239 executa quatro consultas Git em paralelo no próprio registry. I/agent-tools.ts:642–655 fecha terminal, remove owner e avisa workspace. I/tool-handlers.ts:379–421 depende do renderer para preview. São responsabilidades de aplicação misturadas ao transporte. ToolContext (I/tool-registry.ts:45–94) agrega banco, serviços, callbacks de janela e buses opcionais. Viola segregação de interfaces e torna disponibilidade implícita. Não houve evidência de ciclos no recorte estático de 87 módulos alcançados por import-statement no metafile esbuild do registry com packages external. Imports dinâmicos, tipos e ciclos de eventos ficam fora desse teste.

## Cobertura funcional versus GUI

|Fronteira|Caminho atual, prefixo oxespace_ omitido|Paridade e dono proposto|
|---|---|---|
|Workspace, projeto e panes|list_workspaces, project_context, list_panes, workspace_change.notify|Workspace. electron/main/ipc/workspace.ipc.ts:77–145 também cria, religa raiz, ativa, exclui e divide. Faltam equivalentes diretos|
|Conversas, providers e agentes|thread_create/send/read, threads, threads_change, agents, agents_change, oxeagents, oxeagent_open|Runtime. Envio IPC thread.ipc.ts:523 e handoff com propriedade distinta. Seleção de provider no handoff não equivale à administração de contas|
|Delegação, canais, automação|delegation_*, delegate_task, work_*, channels*, channel_work|Orquestração. Sem superfície própria completa de schedules.ipc.ts|
|Git e worktrees|git, git_change, github*, list/create/remove_worktree|SCM. Branch, diff, checkpoints e PR agrupados, remoção com guarda específica|
|Arquivos e terminal|search.files/text, git.file_at_ref, terminal.output, scripts e jobs|Developer tools. Sem CRUD completo de file-system.ipc.ts ou shell arbitrário como tool direta|
|Tasks e integrações|tasks*, skills*, integration, github*|Produtividade. Sem família Jira específica. Não inferir que toda integração sugerida exista na GUI|
|DB, Mongo e containers|db_*, mongo_*, containers_list, container_logs, container_action|OxeQuery. Gateway e autorização próprios. Não cobre API HTTP arbitrária|
|Preview e Android|preview_interact, open/capture_web_preview, device_screenshot, android_*|Dispositivos e preview. Dependem de estado e presença do serviço|
|MCP, política e administração|mcp_servers*, settings, diagnostics, usage, capabilities e tools_*|Plataforma. app-manage-tools.ts:57–78 limita gestão a start/stop. Cadastro e confiança humanos. Sem mutação ampla de segurança|

Mapa de interfaces, não uma prova de equivalência de todas as telas. O [inventário](MCP_TOOL_INVENTORY.md) detalha handlers. Registrar lacunas de GUI como capacidades candidatas com consentimento e escopo explícitos. Ações de confiança devem poder ser solicitadas e acompanhadas sem dar ao solicitante poder de aprovar a si mesmo.
