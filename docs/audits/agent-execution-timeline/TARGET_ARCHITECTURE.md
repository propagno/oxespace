# Arquitetura alvo · evolução incremental

A decisão proposta é preservar processos de conversa, IPC tipado, núcleo redutor, SQLite e React. Não há evidência para distribuir serviços ou substituir o transporte. O [AS-IS](CURRENT_ARCHITECTURE.md) já separa adapters e efeitos. A divergência aparece quando o mesmo item representa fato, posição de histórico e estado visual.

|Alternativa|Benefício|Limite e decisão|
|---|---|---|
|Apenas padronizar JSX|Entrega visual rápida|Não recupera campos eliminados, não corrige conclusão ou replay. Usar isoladamente só para tokens.|
|Guardar todo tráfego bruto|Depuração do protocolo|Retém informações proibidas, custa caro e acopla replay à CLI. Rejeitar.|
|Projeção materializada + journal local sanitizado|Recupera causalidade aceita com leitura rápida|Exige migração e expurgo coordenados. Recomendada com verificação em paralelo e escritor único.|
|Broker externo e event sourcing integral|Distribuição entre processos independentes|Sem requisito medido de distribuição. Aumenta custo operacional e risco de duplicar efeitos. Adiar.|

```mermaid
flowchart LR
  CLI --> Adapter --> Validate --> Normalize --> Redact
  Registry --> Adapter
  Registry --> Normalize
  Redact --> Gate[Validar v3 e conferir dono]
  Gate --> Writer[Deduplicar e serializar]
  Writer --> Journal[(SQLite journal)]
  Writer --> Reduce[Lifecycle reducer]
  Reduce --> Snap[(Snapshot e outbox)]
  Journal -. replay sem efeitos .-> Reduce
  Snap --> IPC[IPC por assinatura e cursor]
  IPC --> Project[Identidade e ordem]
  Project --> Policy[Visibilidade e barreiras]
  Policy --> Group --> VM[Thread View Model]
  VM --> Renderer
  IPC --> Inspector
  Renderer --> Intent[Decisão com escopo]
  Intent --> Main[Autorizar no main]
  Main --> Writer
  Snap --> Dispatch[Despachar efeito autorizado]
  Dispatch --> Adapter
```

## Módulos lógicos, sem serviço novo por caixa

|Fronteira e residência inicial|Entrada → saída, responsabilidade e restrição|GAP-TL|
|---|---|---|
|Provider Adapter + Capability Registry no main, junto aos adapters e ThreadCapabilityManifest de shared/types/thread.ts:91–115|Handshake, versão, política, sessão → disponibilidade supported, experimental, unavailable, origem e razão por operação. Desconhecida fica indisponível até negociação. Reavaliar no resume. Distinguir início local, ACK nativo, input, canais, stop, steering, background, plano, revisão e replay.|005,009–012,020,026|
|Validator, Normalizer e Sensitive Data Redactor na fronteira de process-transport e antes de qualquer sink|Frame limitado → fato seguro [v3](CANONICAL_EVENT_SCHEMA.md). Validar também intenções IPC. Resolver IDs, origem, truncamento e offsets. Aplicar allowlist e filtrar extensões. Preservar fluxo privado necessário ao protocolo fora da projeção.|001–003,007,008,012,013|
|Event Store e Deduplicator dentro de ThreadHistory|Fato candidato → cursor, revisão e chave única. Um escritor por thread. Journal, projeção, recibo e efeito pendente na mesma transação. Nenhum segundo escritor no renderer.|001,004,006,014,015|
|Lifecycle Reducer no kernel|Estado + fato + relógio explícito → novo estado e intenções de efeito. Manter nextToolState e ampliar conforme [LC](LIFECYCLE_SPECIFICATION.md). Despachar só após commit, com chave de idempotência. Se destino não suporta dedupe e ACK sumiu, reconciliar ou perguntar antes de repetir.|005–010,015,017,026|
|Thread Projection Engine no modelo atual|Snapshot e cauda autorizados → índice incremental de entidades por sessão, turno, ramo e item. Separar agrupamento de atualização de entidade. Preferências ficam fora do estado causal.|009,018–023,028|
|Visibility Policy + Semantic Grouping + Presentation Policy Registry como funções e tabela única|Entidade + impacto + modo → classe, prioridade, barreiras, grupos e expansão. Conservar barreiras anteriores ao filtro. Sem regex de apresentação por provider. Não abrir plugin de regras dinâmicas.|016–020,027,028|
|View Model + Component Registry + Thread Renderer|União exaustiva de linhas com key, estado, label, badges, referências, comandos habilitados e versão → componentes puros. Usar switch tipado com checagem never e janela também para filhos. Reutilizar cartões documentados no [inventário visual](VISUAL_COMPONENT_AUDIT.md).|016–025,027,028|
|Technical Inspector sobre consultas paginadas|ID + permissão → proveniência, cursor, duração, motivo de descarte e recorte permitido. Nunca assinar dados indiscriminadamente. Disponibilidade não muda a coleta.|002–004,014,028|

## Integridade e orçamento

O journal é autoridade dos fatos aceitos após o corte v3. Snapshot versionado referencia cursor, hash, versão do redutor e configuração. Antes do corte, v2 é a base importada, com lacunas explícitas. Gerar snapshot ao fim de turno ou após 500 fatos como hipótese inicial. Reabrir último snapshot válido e cauda, conferir hash, retroceder ao anterior se corrompido. Se houver lacuna irrecuperável, mostrar estado parcial e desabilitar reenvio automático. Reduzir sem efeitos. Separar preferências por usuário, workspace, thread, chave e versão, descartando as de entidades expiradas. Troca de provider gera nova sessão e não reinterpreta pedidos anteriores.

Reservar fila prioritária para controle, terminais e decisões. Agrupar apenas deltas contíguos por entidade, descarregar antes de barreira, em até 50 ms ou 32 KiB como alvo inicial. Nenhum chunk visível como confirmado antes do commit. Backpressure deve pausar leitura quando seguro ou usar spool sanitizado limitado, sinalizar overflow e cancelar de forma controlada se perder integridade. Nunca bloquear o canal que recebe aprovações. Métricas sem conteúdo incluem lag, dedupe, órfãos, comprimento da fila, truncamentos, erros de commit, tempos de ACK e divergência de hashes. Medir com [carga B](TEST_STRATEGY.md).

Retenção por projeto e classe, explicitada na configuração e aplicada a journal, snapshots, caches, busca e artefatos órfãos. Preservar a política existente para decisões até revisão. Não reter pulsos, segredos ou payloads desconhecidos. Expurgo substitui conteúdo por marcador e invalida snapshots anteriores. Replay garantido somente desde a base retida.

## Limites de confiança

**SEC-01.** O main MUST autenticar origem, workspace e autorização de leitura em assinatura, consulta, preview, export e inspector, revogando no switch. Proibir repasse de ambiente, headers de autenticação, respostas secretas e raciocínio privado. Filtrar antes de IPC, disco e log inclusive tokens atravessando chunks, por campos permitidos e buffer de retenção para fronteiras. Para conteúdo incerto, omitir corpo e informar escopo seguro. Markdown sem HTML ativo, esquema e destino validados no main, sem execução de ANSI/OSC, sem busca remota implícita, links externos com confirmação conforme política. Texto de ferramenta não cria intenção autorizada. Ver [OWASP Logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html) e [prevenção de XSS](https://cheatsheetseries.owasp.org/cheatsheets/Cross_Site_Scripting_Prevention_Cheat_Sheet.html).

**SEC-02.** Decisão MUST vincular pedido, geração, ator, escopo, prazo, versão da política e digest da ação. Revalidar no main antes de executar, inclusive ações externas e permissões de sessão. Se alvo mudar, solicitar novamente. Gravar recibo de intenção antes do efeito e desfecho após ACK. Falha ao registrar operação crítica bloqueia concessão, preserva recusa segura e exibe recuperação. Nunca elevar privilégios por troca de modo ou conteúdo da conversa. Testar também duplicata entre janelas. [Autorização OWASP](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html).
