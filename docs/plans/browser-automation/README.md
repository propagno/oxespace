# Browser do OXESpace · Arquitetura de automação

**Em desenvolvimento sobre a versão 1.6.26** · [Implementação e validação local](validacao-1.6.26.md) · [Plano original](plano-1.6.26.md) · [32 tarefas e critérios de aceite](tarefas-1.6.26.csv)

Base do piloto para desktop em 18/12/2026, tag `v1.6.24-beta.3`, commit `b3bc3a816`. Consulte a [implementação e os limites da validação no Windows](ondas-vscode.md) para distinguir as entregas dos critérios de promoção.

[Comparativo T3 e VS Code](comparativo.md) · [Piloto e evidências](resultado.md) · [Plano de implementação](implementacao.md) · [Matriz de validação](validacao.md) · [Histórico do Web Preview](../web-preview-browser-mcp.md)

## Decisão

**O agente opera a aba do Browser que a pessoa consegue acompanhar.** O processo principal do Electron identifica o contexto, autoriza uma operação específica e verifica o resultado observado. O piloto usa `playwright-core` em um processo utilitário para aguardar elementos pelo papel e pelo nome acessível. O ensaio de referência inicia um navegador independente.

O Browser inicia em modo Autônomo com as 27 ações disponíveis por padrão. É possível selecionar o modo Assistido, pausar ou encerrar o acesso. Consulte as [opções de configuração](ondas-vscode.md).

O primeiro fluxo será revisar uma montagem local. A pessoa abre o vídeo no Browser, pede a revisão e acompanha o agente verificar reprodução, pausar, buscar três trechos e capturar os quadros permitidos. A resposta indica o trecho, a evidência e o que ficou inconclusivo. Para esse fluxo local autorizado, a meta é **zero pedidos redundantes e zero chamadas a `browser_run_code_unsafe`**.

### Dois tipos de autorização

1. **Cliente de IA → servidor MCP.** O Codex pode pedir aprovação antes de invocar uma ferramenta. O pedido do print pertence ao servidor externo `playwright`. A sessão de um site no Browser não responde a esse pedido. Mantenha as preferências externas da pessoa. O produto deve informar de onde veio a espera e permitir trocar de estratégia de forma explícita.
2. **Servidor MCP integrado → Browser.** O OXESpace autentica a execução, verifica políticas e decide se o agente pode agir naquela página. Em acesso total, operações locais rotineiras já podem prosseguir sem perguntar. Uma regra de bloqueio, revogação ou limite mais restritivo continua valendo. Os pedidos únicos já incluem upload, clique de efeito incerto e as teclas `Enter`, `Space` e `Backspace`.

O roteamento proposto anuncia as capacidades nativas aos provedores. Se faltar uma operação, o resultado explica a limitação e oferece uma etapa manual ou um teste separado. Um agente que dispõe de outros servidores ainda pode escolhê-los. Para garantir o ensaio nativo, o perfil de teste A expõe apenas as ferramentas do Browser.

### O que muda para o agente

| Objetivo | Disponível hoje em `oxespace_preview_interact` | Próxima entrega |
|---|---|---|
| Encontrar a página | `status`, `tabs`, `newTab`, `selectTab`, `closeTab` e `navigate` | Anunciar a versão e as operações permitidas para o alvo. Revalidar antes de escolher ou fechar uma aba. |
| Ler e diagnosticar | `inspect`, `console`, `network` e `downloads` | Correlacionar ação e evidência. Preservar os limites de saída e omitir os dados privados. |
| Interagir | `click`, `hover`, `fill`, `pressKey`, `scroll`, `wait` e `uploadFile` | Acrescentar espera por estado, localizadores acessíveis e interação estruturada com formulários. |
| Rever mídia | A captura já é uma ferramenta separada. As 17 ações não incluem controle direto do player | Oferecer `mediaState`, `mediaPlay`, `mediaPause` e `mediaSeek` quando disponíveis. Verificar o quadro e reutilizar a captura. |

**Quando a página ainda não está disponível** — Usar `oxespace_open_web_preview` para o endereço solicitado. A resposta de abertura pode indicar apenas que o pedido entrou na fila. Só iniciar a tarefa após confirmar o alvo com `status` e `inspect`. Se o painel estiver fechado ou o acesso do agente estiver desligado, apresentar uma ação para abrir o Browser ou revisar o acesso. Não ativar acesso externo nem repetir a solicitação em ciclo.

**Quando o provedor pede confirmação** — Expor no cartão o nome real do servidor e da ferramenta. O evento de confirmação do cliente pode ocorrer antes de qualquer chamada ao OXESpace. A linha de tempo separa espera por permissão e tempo em execução quando há sinal confiável do cliente. Sem esse sinal, informar que o estado externo é desconhecido. Para a revisão local, instruir o agente a preferir as ações nativas anunciadas e a explicar qualquer limitação antes de sugerir outra ferramenta.

## Desenho dos componentes

```mermaid
flowchart TD
  P["Agente em Code ou Chat"] --> M["MCP integrado"]
  M --> I["Validar pedido e execução"]
  I --> T["Resolver alvo e proprietário"]
  T --> G{"Política e consentimento"}
  G -->|permitir| Q["Reservar aba e revalidar alvo"]
  G -->|perguntar| A["Central de aprovações"]
  A -->|resposta vinculada| T
  G -->|negar| F["Encerrar com motivo"]
  Q --> X["DOM isolado, entrada e CDP"]
  Q --> W["Espera por papel em processo utilitário"]
  W -->|CDP restrito à aba| V
  X --> V["WebContentsView da aba autorizada"]
  V --> O["Verificar efeito e filtrar dados"]
  O --> R["Resultado MCP e atividade do Browser"]
  F --> R
  R --> P
  U["Pessoa · painel, pausa e revogação"] -->|IPC validado| G
  U -->|interromper| Q
  R -->|eventos| U
  B["Playwright de referência"] --> S["Perfil separado e mesma página de teste"]
  S --> C["Auditor independente"]
  O -.->|somente ensaio| C
```

### Onde integrar

| Responsabilidade | Implementação da beta.3 | Mudança proposta |
|---|---|---|
| Entrada MCP | [Registro](../../../electron/main/mcp-internal/tool-registry.ts), [handlers](../../../electron/main/mcp-internal/tool-handlers.ts), [escopo](../../../electron/main/mcp-internal/preview-scope.ts) | Gerar a lista de ações e a validação a partir do mesmo catálogo. Hoje há enumeração duplicada. Manter os três nomes públicos. |
| Identidade | [ExecutionRegistry](../../../electron/main/services/execution-registry.ts), [BrowserPreviewService](../../../electron/main/services/browser-preview.service.ts) | Reutilizar a execução autenticada, a sessão em memória e a aba nativa. Acrescentar geração do documento e vínculo explícito de frame. |
| Política | [PreviewGrants](../../../electron/main/services/browser-preview/preview-grants.ts), [permissões da conversa](../../../electron/main/services/conversation/kernel/permission-policy.ts) | Classificar a operação no processo principal. Separar elegibilidade do provedor, política do site e concessão temporária. |
| Execução | [PreviewAutomation](../../../electron/main/services/browser-preview/preview-automation.ts), [DebuggerBroker](../../../electron/main/services/browser-preview/debugger-broker.ts) | Extrair módulos pequenos para alvos, coordenação e evidências. Aproveitar a exclusão existente por guest e incluir mudanças de aba. Usar CDP só para operações internas específicas. |
| Painel | [NativePreviewHost](../../../src/components/WebPreview/NativePreviewHost.tsx), [AgentBrowserChrome](../../../src/components/WebPreview/AgentBrowserChrome.tsx), [PreviewApprovalInline](../../../src/components/WebPreview/PreviewApprovalInline.tsx) | Informar agente, origem, ação atual, motivo da espera e controles. Ocultar a superfície nativa antes que outro contexto ou modal aceite interação. |
| IPC e evidências | [Tipos](../../../shared/types/browser-preview.ts), [IPC](../../../electron/main/ipc/browser-preview.ipc.ts), [armazenamento](../../../electron/main/services/browser-preview/preview-capture-store.ts) | Validar entradas e emissor no main. Passar só eventos e identificadores opacos ao painel. Reutilizar a captura com ocultação de dados. |

A aba usa a partição do proprietário. Em Code o escopo do Browser é o workspace, e a autoridade da execução depende do painel vivo. Em Chat o escopo é a conversa. Dois painéis do mesmo workspace podem compartilhar a sessão visual. A autorização de um agente não deve ser transferida a outro por essa razão.

### Alternativas consideradas

- **Adotada** — Adaptadores internos sobre a aba existente. Mantém a superfície visível, o isolamento e os controles. Exige implementar espera, seleção e validação por tipo de ação.
- **Playwright como motor em produção** — Exigiria governar outro canal de controle, versões e acesso aos contextos. O [Playwright documenta limitações da conexão via CDP](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp). Reservar o cliente completo para os testes.
- **Aprovar todo o servidor externo** — Permitiria executar código no processo do servidor. A [descrição da ferramenta no Playwright MCP](https://github.com/microsoft/playwright-mcp) explica o alcance dessa autorização. Não é necessária para revisar um vídeo.
- **Segundo Chromium automático** — Duplicaria consumo e poderia validar uma página diferente da que a pessoa vê. Não há troca silenciosa de motor.

## Contrato operacional

Manter `oxespace_open_web_preview`, `oxespace_preview_interact` e `oxespace_capture_web_preview`. Preservar as 17 ações atuais e seus campos, incluindo `expectedUrl` quando exigido. Ampliar `status` com `capabilities` e `contractVersion` opcionais. Clientes novos só enviam ações anunciadas. Clientes antigos seguem com o contrato atual. Um servidor antigo que não anuncia a extensão não recebe chamadas experimentais.

O exemplo abaixo ilustra uma chamada futura de `oxespace_preview_interact` em uma página sintética. `inspect` devolve referências opacas. Os valores de exemplo não conferem acesso.

```json
{
  "action": "mediaSeek",
  "expectedUrl": "http://127.0.0.1:4173/review",
  "ref": "video-1",
  "targetToken": "opaque-example",
  "operationId": "qa-seek-02",
  "seconds": 12.5
}
```

```json
{
  "operationId": "qa-seek-02",
  "state": "verified",
  "dispatched": true,
  "verificationRequired": false,
  "observed": { "currentTime": 12.51, "framePresented": true },
  "elapsedMs": 137
}
```

O contrato discrimina por `action`. O campo `state` informa o resultado, `dispatched` registra se houve envio e `verificationRequired` pede nova inspeção. Quando não há certeza sobre o envio, omitir `dispatched` e indicar `unknown_outcome`. Recusar campos extras, valores não finitos, tempos negativos e buscas fora do intervalo disponível. O cliente não fornece autoridade, identidade de janela, origem confiável, comandos CDP ou código. Um token de alvo é curto, opaco, não sai nos logs e só vale após autenticação da execução. O main mantém o vínculo com janela, proprietário, sessão, aba, guest, geração, frame e origem. A URL exibida não identifica sozinha o documento.

### Ordem de uma operação

1. Autenticar e validar o pedido. Resolver o alvo pelo proprietário. Zero ou múltiplos candidatos resultam em `target_unavailable`. Inspecionar a aba alheia em foco é proibido.
2. Consultar as políticas e o estado de acesso. Gerar uma única solicitação quando necessário. Nenhuma trava de execução permanece ocupada enquanto a pessoa decide. A resposta vale só para o pedido, alvo e operação originais.
3. Admitir uma mutação por aba e serializar mudanças da seleção por sessão. Adquirir sempre na ordem sessão → aba. Revalidar depois de esperar, antes de cada efeito e antes de entregar dados. Em disputa, retornar `busy` com espera sugerida. Nunca enfileirar cliques às cegas.
4. Executar pelo caminho mais estreito. Usar referências, entrada nativa e scripts fixos em mundo isolado. Reservar o broker para recursos específicos. Se o [depurador perder a conexão](https://www.electronjs.org/docs/latest/api/debugger#event-detach), liberar a reserva em `finally` e sinalizar `debugger_busy` ou resultado incerto. Não fechar DevTools da pessoa.
5. Verificar a pós-condição. `verified` confirma apenas o efeito declarado. `dispatched` indica envio sem verificação suficiente. `unknown_outcome` exige reinspeção. `denied`, `cancelled`, `stale_target` e `unsupported` indicam o motivo da parada. Uma navegação esperada pode terminar em outro documento, mas exige comprovar que foi a transição autorizada e invalidar as referências antigas.

**Repetição e interrupção.** Deduplicar por execução, sessão, `operationId` e resumo interno dos parâmetros. Pedidos idênticos em voo compartilham a mesma decisão. Uma chave com outro conteúdo é recusada. Após um possível efeito, nunca repetir automaticamente uma mutação. Manter em memória até 128 registros por sessão durante cinco minutos, sem corpos nem credenciais. Revalidar acesso até para consultar o resultado. Reinício ou expiração deixa o resultado anterior indeterminado. Se o cancelamento ocorrer após o envio, interromper etapas futuras e indicar o efeito possivelmente realizado. Um simples timeout não cancela trabalho em andamento. Isolar uma operação pendente até encerrar ou invalidar o alvo.

**Orçamentos iniciais propostos.** Restringir novas leituras a 100 itens e 32 KiB de JSON, com truncamento explícito. Até 5 s por leitura e 8 s por interação, sempre limitados ao tempo restante da chamada externa. Aprovações usam a expiração da central. Retornar o estado pendente pelo mecanismo de operações existente quando a espera ultrapassar o transporte. Preservar os limites menores do bridge e de captura. Medir antes de ampliar limites.

## Política e experiência

| Condição | Decisão | O que a pessoa vê |
|---|---|---|
| Acesso desativado, política nega, execução encerrada ou alvo ambíguo | Bloquear antes da leitura ou do efeito | Motivo e caminho para corrigir o contexto |
| Página local permitida, acesso total efetivo e ação rotineira | Executar sem nova pergunta | Ação e site atuais |
| Ação local elegível com acesso suficiente, mas sem autorização automática | Pedir uma vez por origem e sessão, quando permitido | Escopo, duração e forma de encerrar |
| Ação rotineira elegível em site externo | Perguntar por ação ou usar a concessão explícita daquela origem e sessão | Permitir uma vez, permitir nesta sessão ou negar |
| Abrir destino externo, upload, envio, ação destrutiva, fechar aba ou política exige confirmação | Confirmar individualmente se permitido | Efeito exato, origem e destino. Sem opção persistente |
| Senha, MFA, pagamento sensível ou campo privado | Pausar para interação humana | Retomar após a pessoa concluir. Não registrar a entrada |
| Ação externa do Playwright | Aplicar as regras do provedor e do servidor externo | Exibir o servidor responsável. Nunca responder por texto a solicitações MCP |

A política mais restritiva prevalece. O acesso total não altera bloqueios explícitos. A concessão proposta deve incluir janela, proprietário, sessão, identidade do agente, origem exata com esquema e porta, classe de ação e versão da política. Invalidar ao encerrar, revogar, mudar de origem ou política e ao reiniciar. Invalidar referências em troca de aba, frame, documento ou rota. Uma página local pode desencadear um efeito externo. Validar também destino, redirecionamento e frame. Operações incertas exigem confirmação ou intervenção manual. Respeitar as [recomendações do Electron para navegação](https://www.electronjs.org/docs/latest/tutorial/security).

**Visibilidade.** Distinguir aba visível, contexto em segundo plano, modal cobrindo a aba, página destruída e acesso revogado. Preservar o uso paralelo já permitido pelo produto. Para as novas mutações, exigir aba visível ou autorização explícita do proprietário para segundo plano. Durante um modal, suspender o envio e revalidar ao voltar. A troca de Chat nunca transfere foco nem autoridade. O botão Encerrar revoga a automação do Browser sem encerrar a conversa.

**Feedback.** Usar a barra atual para indicar “Revisando vídeo · 00:12”, “Aguardando você” ou “Interrompido”. No cartão, exibir quem pediu, efeito, site e escopo. Uma única decisão sincroniza cartão, fila e painel. Fechar fora do cartão não aprova. A pessoa reencontra o pedido em Solicitações até expirar. Exibir no Chat um resumo recolhido inclusive após falhas. Em Atividade em segundo plano mostrar trabalho longo, duração, último passo e cancelamento. Prever foco por teclado, retorno de foco, leitores de tela, temas claro e escuro, pt-BR e en.

**Dados.** Tratar o conteúdo da página como não confiável. Registrar somente identificador de correlação, categoria, contexto pseudonimizado, decisão, duração e estado terminal. Nunca gravar valores de formulário, tokens, cookies, query strings, corpos de rede ou conteúdo de conversas. Separar recibo da evidência visual. Captura explícita usa o caminho de ocultação existente. Se a ocultação de um frame ou campo não puder ser garantida, negar a captura. Sem novo banco de permissões ou perfil persistente.
