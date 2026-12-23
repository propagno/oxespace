# Como T3 Code e VS Code conectam a conversa ao navegador

[Arquitetura do OXESpace](README.md) · [Plano de implementação](implementacao.md) · [Matriz de validação](validacao.md)

A interação comum é curta porque o agente recebe uma aba identificável, um conjunto de operações limitado e o resultado da ação. Nos dois produtos, Playwright faz parte da implementação. O agente consegue pedir um clique ou observar a página sem gerar um programa novo a cada passo.

Esta análise compara código e documentação. As medições de tempo e os ensaios do piloto foram feitos no OXESpace. Não medimos o número de confirmações nas interfaces do T3 e do VS Code.

## T3 Code

Examinei o [código de referência em e7018384](https://github.com/pingdotgg/t3code/tree/e701838484eba213c7cea0aa31807426e9232a4a) e a [documentação do browser](https://t3.codes/docs/browser).

1. **Descoberta.** O acesso do agente é configurável por ambiente e por projeto. A mudança vale na próxima sessão. A família [`preview_*`](https://github.com/pingdotgg/t3code/blob/e701838484eba213c7cea0aa31807426e9232a4a/apps/server/src/mcp/toolkits/preview/tools.ts#L60-L212) começa por `preview_status`. O agente descobre as abas da conversa, controle humano e diálogos. Se não há aba, recebe orientação para usar `preview_open`.
2. **Afinidade.** O [broker](https://github.com/pingdotgg/t3code/blob/e701838484eba213c7cea0aa31807426e9232a4a/apps/server/src/mcp/PreviewAutomationBroker.ts#L528-L580) associa ambiente, sessão do provedor e conversa a uma instância. A aba pedida, a preferência do host, a visibilidade e o foco ajudam a encontrar o destino. Uma atribuição viva evita que uma chamada passe silenciosamente para outro perfil com cookies diferentes.
3. **Interação.** O [adaptador](https://github.com/pingdotgg/t3code/blob/e701838484eba213c7cea0aa31807426e9232a4a/apps/server/src/preview/ServerBrowserContexts.ts#L283-L323) conecta Playwright ao Chromium via Chrome DevTools Protocol (CDP). A [leitura de acessibilidade](https://github.com/pingdotgg/t3code/blob/e701838484eba213c7cea0aa31807426e9232a4a/apps/server/src/preview/ServerBrowserPage.ts#L802-L825) gera referências para localizar elementos, inclusive em frames. Navegar, repetir a leitura ou trocar o controle invalida as referências. Ações, espera, captura, diálogo e avaliação de código têm contratos separados.
4. **Controle humano.** A pessoa pode acompanhar a aba flutuante e escolher *Take control*. O [SessionControl](https://github.com/pingdotgg/t3code/blob/e701838484eba213c7cea0aa31807426e9232a4a/apps/server/src/preview/SessionControl.ts#L84-L136) reserva o controle, troca a geração e revalida autoria e prazo antes de executar trabalho enfileirado. O T3 permite algumas leituras durante a intervenção. No piloto do OXESpace, Pausar também interrompe a leitura de conteúdo.
5. **Permissões.** Os [handlers](https://github.com/pingdotgg/t3code/blob/e701838484eba213c7cea0aa31807426e9232a4a/apps/server/src/mcp/toolkits/preview/handlers.ts#L193-L278) diferenciam leituras de ações em nome do solicitante. `preview_evaluate` é uma ação. A autenticação HTTP permanece manual. A disponibilidade dessas ferramentas não garante que um provedor externo dispensará aprovação.

## VS Code

Examinei o código local da versão 1.152.0 fornecido pelo mantenedor. Os caminhos a seguir são relativos a `src/vs`. A [documentação do VS Code](https://code.visualstudio.com/docs/agents/run/browser-tools) descreve as diferenças entre Chat e a janela Agents.

| Etapa | Comportamento e referência no código |
|---|---|
| Habilitação | `workbench/contrib/browserView/electron-browser/tools/browserTools.contribution.ts`, linhas 114–181. Registra ferramentas internas com as restrições de rede da sessão. Não exige servidor Playwright MCP externo. |
| Abertura | `openBrowserTool.ts`, linhas 96–200, na mesma pasta. Valida a rede e permite confirmação automática conforme política. Identifica páginas compartilhadas compatíveis, oferece compartilhar uma existente ou abre uma página do agente. |
| Reuso | `platform/browserView/node/playwrightService.ts`, linhas 134–212. Reutiliza uma sessão, reúne inicializações simultâneas, cria um grupo de páginas e conecta Playwright por CDP. |
| Ação | `clickBrowserTool.ts`, linhas 72–117. Publica uma descrição legível da ação. Aceita `pageId` e referência de acessibilidade ou seletor. O clique usa `page.locator`. `runPlaywrightCodeTool.ts`, linhas 75–108, prepara uma confirmação própria para o código e permite recuperar um resultado pendente. |
| Retorno | `platform/browserView/node/playwrightTab.ts`, linhas 219–251 e 292–315. Verifica política, coleta título, URL, diálogos, seletor de arquivos, eventos recentes e estado da página. Pode indicar estado inalterado. A espera por navegação e rede tem limites. |
| Contexto | `workbench/contrib/browserView/electron-browser/features/browserEditorChatFeatures.ts`, a partir da linha 167. Permite anexar elementos e logs ao Chat. Compartilhar controle da aba é uma decisão separada. |

A aba criada pelo agente começa com armazenamento temporário isolado. A pessoa pode compartilhar uma aba já autenticada e revogar o acesso pela barra. Na janela Agents, a visibilidade das abas é limitada à sessão. A opção `workbench.browser.enableChatTools` habilita a família de ferramentas. Aprovações dependem também das políticas aplicáveis.

## Aplicação ao OXESpace

O pedido da captura de tela veio de `playwright/browser_run_code_unsafe`. Uma decisão de acesso do Browser integrado não responde a um servidor MCP externo. O fluxo de revisão de vídeo pode usar ações específicas no lugar de pedir ao agente para executar scripts.

| Prioridade | Decisão | Como verificar |
|---|---|---|
| P0 · piloto | `status` identifica Browser fechado, falta de acesso, pausa, cobertura, ambiguidade, segundo plano ou aba disponível. Estados sem acesso não retornam conteúdo. | Abrir a aba apenas quando necessária. Após Pausar ou Encerrar, verificar a ausência de título, URL, histórico e identificadores de página utilizáveis. |
| P0 · piloto | Usar `inspect`, controle de mídia, busca de quadro e captura com referências ligadas à execução. Preservar aprovações sensíveis. | Roteiro V01 em Code e Chat com verificação independente de cor do quadro e eventos do servidor local. |
| P0 · próximo | Ampliar a seleção de aba. Oferecer reuso apenas entre abas autorizadas do mesmo contexto. Apresentar ao agente o resultado resumido de cada ação legada. | Duas abas na mesma origem, dois chats e uma troca de controle com ação pendente. Sem navegação duplicada e sem expor outras abas. |
| P1 · avaliação | Comparar o adaptador atual a um adaptador Playwright interno em processo separado, com CDP privado limitado ao guest autorizado. | Medir acerto de alvo em frames e DOM dinâmico, pedidos por tarefa, tempo, memória, encerramento e recuperação. Exigir a mesma validação de escopo antes e depois do despacho. |

Os dois projetos justificam comparar um adaptador interno. A adoção como dependência de produção depende de resultados no pacote e aprovação arquitetural. O piloto mantém as operações estruturadas no Electron e usa Playwright como referência independente. Nenhuma configuração de aprovação de servidor externo foi modificada.
