# Registro de capacidades • proposta

A unidade é o caso de uso versionado. Uma ferramenta existente com várias ações projeta várias capacidades. Aliases apontam para a mesma declaração. O domínio publica contratos de aplicação sem importar Electron ou MCP. O adaptador associa representações de transporte. Nenhuma tabela gerada é editada manualmente.

```ts
type Capability<I, O> = {
  id: string
  domain: string
  name: string
  owner: string
  version: string
  description: string
  permissions: readonly string[]
  requiredState: readonly string[]
  risk: 'read' | 'write' | 'admin' | 'destructive'
  effects: readonly string[]
  input: Contract<I>
  output: Contract<O>
  dependencies: readonly PortKey[]
  available: (state: FeatureSnapshot) => Availability
  modes: readonly ('sync' | 'job' | 'interactive')[]
  timeoutMs: number
  retry: 'safe' | 'keyed' | 'never'
  event: string
  bindings: readonly { tool: string, action?: string, deprecatedSince?: string }[]
  execute: (ctx: AuthorizedContext, args: I) => Promise<Outcome<O>>
}
```

Tipos ilustrativos. Contract é um schema com tipo inferido e validador de runtime. FeatureSnapshot só contém disponibilidade estável e dependências. Mudanças locais transitórias produzem estado de execução indisponível, sem variar a lista moderna por chamada. Availability inclui motivo público seguro. AuthorizedContext é criado pelo executor com principal, alvo, execução, concessão efetiva, prazo, signal e portas. Não desserializar esse tipo do cliente.

|Exemplo proposto|Contrato e binding preservado|Condição e política|
|---|---|---|
|scm.status v1|oxespace_git, action status → resumo de alterações|Raiz autorizada, Git disponível, leitura, retry seguro|
|jobs.runScript v1|oxespace_run_script, scriptId e cwd relativo → executionId e jobId legado|Script redescoberto, aprovação por digest e raiz, job, retry por chave|
|threads.sendOwned v1|oxespace_thread_send → estado de entrega|Origem proprietária, orçamento e registro de chave. Nunca reenviar entrega incerta|
|workspace.activate v1 candidato|Nome novo após análise de colisão, workspaceId → estado ativo|Troca de contexto explícita, teste GUI/MCP e evento workspace.activated|

### Pipeline e extensões

- Cada pacote exporta uma coleção imutável. O build descobre módulos em diretórios controlados e falha por colisão de ID, de binding (nome, ação, versão), enum sem implementação, schema inválido, owner ausente ou dependência circular. Validar hash no carregamento, inicializar serviços pesados só na chamada.
- Gerar índices por ID, nome, alias e domínio, tipos de IPC, projeções MCP, dados para Settings, documentação e fixtures. Compor parâmetros por ação com validação discriminada. Se cliente suporta só subconjunto, emitir representação conservadora testada e manter validador real. Não publicar permissões privadas nem confiar no risco informado pelo chamador.
- Planner resolve interseção de grants e funcionalidades instaladas. Filtrar busca antes de construir snippets. Cursor opaco ligado a principal, revisão, filtros e snapshot. Recusar cursor expirado ou após mudança de concessão. Separar catálogo externo por servidor e hash de contrato, com nova confiança para mudança relevante. Nenhum servidor externo registra execução interna.
- Gerar matriz de paridade IPC × capacidade × binding × evento. Para cada comando novo registrar cobertura, dependência interativa ou decisão humana exclusiva justificada. GUI pode conservar fluxo próprio de apresentação. Políticas e efeitos vêm do mesmo serviço. Consumir documentação e automação do mesmo artefato compilado.

Adoção inicial com wrapper sobre ToolEntry. O CI compara as 84 projeções e 185 rotas nominais, incluindo aliases, antes da troca por domínio. Extrair primeiro as decisões hoje distribuídas entre thread-mcp.ts, tool-registry.ts, o array de retries do bridge, shared/oxespace-mcp-tools.ts e tool-result-cache.ts. Centralizar metadados estáveis, não o algoritmo de negócio de cada serviço.
