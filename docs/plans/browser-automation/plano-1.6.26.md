# Browser integrado do OXESpace · Plano de implementação

O nome do arquivo identifica o planejamento original. A implementação prossegue sobre a 1.6.26 já publicada. Consulte a [validação da retomada](validacao-1.6.26.md).

**Proposta para revisão do mantenedor** · Base publicada [v1.6.25](https://github.com/propagno/oxespace/tree/6a16b0a1a429fa4159f46ff4631ca99430b9f825) · Code e Chat · [Fila de execução em CSV](tarefas-1.6.26.csv)

## 1. Objetivo e primeira entrega

Ao pedir **“abra o sistema, teste o cadastro e mostre o resultado”**, a pessoa deve ver o agente usar o Browser da própria conversa. O agente escolhe o servidor correto, abre ou reutiliza uma aba, preenche dados de teste, confere o efeito e apresenta uma evidência. A pessoa pode pausar, assumir o controle ou encerrar o acesso a qualquer momento.

**Primeira entrega demonstrável** — Em um projeto local de teste com acesso total efetivo, o agente abre a lista de clientes, filtra por nome, expande detalhes e comprova o registro encontrado. Em seguida, abre um vídeo local, busca três tempos e devolve os quadros correspondentes. Nenhum desses passos exige script externo ou aprovação repetida. Uma etapa separada tenta enviar um cadastro e comprova que a decisão sensível continua funcionando, inclusive quando negada.

O objetivo de 1.6.26 é ativar a preferência pelo Browser e as operações rotineiras qualificadas por padrão. Persistência de login, regras duráveis por projeto, execução em segundo plano e exportação de evidências exigem escolhas explícitas. Não há mudança global de permissões do sistema, de ferramentas externas ou de configuração do usuário. O plano não autoriza publicação.

### Diagnóstico da base

| O que existe | Limitação observável | Decisão |
|---|---|---|
| 17 ações originais, 4 de mídia e 6 adicionais no [contrato](../../../electron/main/services/browser-preview/preview-contract.ts) | O agente precisa combinar várias chamadas e interpretar capacidades | Preservar as três ferramentas públicas e negociar recursos adicionais |
| [Registro MCP](../../../electron/main/mcp-internal/tool-registry.ts) orienta preferir o Browser | O piloto não demonstrou escolha espontânea com os provedores reais | Medir escolha com o MCP externo também disponível |
| [Playwright interno](../../../electron/main/services/browser-preview/role-driver.ts) para esperas por papel e nome | Localização, verificação e despacho usam caminhos diferentes | Expandir o mesmo processo utilitário por operação |
| [Autorizações](../../../electron/main/services/browser-preview/preview-grants.ts) por origem e modo Autônomo | Cliques comuns fora da lista de rótulos podem pedir confirmação. O provider pode pedir outra | Decisão contextual única por efeito e identificação da camada que perguntou |
| [Operações](../../../electron/main/services/browser-preview/preview-operations.ts) com token, espera adiada e recibos | Ações antigas podem devolver apenas `dispatched` e `verificationRequired` | Acrescentar resultado verificável às ações originais |
| [Painel](../../../src/components/WebPreview/WebPreviewPanel.tsx), abas, pausa, alertas e captura | Trocas de conversa, overlays e restauração exigem ensaio visual e de isolamento | Medir o quadro realmente exibido e a resposta ao controle humano |

Referências de desenho — [Comparativo de VS Code e T3](comparativo.md), [resultados do piloto](resultado.md), [qualificação no Windows](ondas-vscode.md) e [matriz anterior](validacao.md). O VS Code inspira o uso de ID de página, referências acessíveis e operações específicas, com uma decisão separada para código livre. Os tempos anteriores não medem a paridade com o VS Code. Todos os números de aceite abaixo são propostas para a nova rodada.

## 2. Arquitetura e limites de confiança

```text
Codex / Claude / Antigravity          Pessoa no painel Browser
            │                                    │
       MCP interno                     React → preload → IPC
            └───────────────┬────────────────────┘
                   Processo principal
       identidade → aba → política → fila por aba
                  │                 │
           recibos e eventos       worker Playwright
                  │                 │
          Chat e atividade   WebContents autorizado
```

1. **Entrada.** Reutilizar [thread-mcp](../../../electron/main/services/conversation/thread-mcp.ts), [nota de contexto](../../../electron/main/services/conversation/preview-note.ts), [handlers](../../../electron/main/mcp-internal/tool-handlers.ts) e o registro de execução. O processo principal deriva projeto, proprietário, execução, modo e permissões. O agente nunca fornece identidade ou elevação.
2. **Sessão.** O [serviço do Browser](../../../electron/main/services/browser-preview.service.ts) resolve janela, aba, documento, frame e geração de controle. Um ID retornado ao agente referencia somente sua sessão. Mesmo endereço em duas conversas continua sendo dois alvos. Se houver ambiguidade, pedir seleção uma vez. Redirecionamento, troca de documento, pausa, desconexão e revogação invalidam referências afetadas.
3. **Execução.** Uma fila serial de mutações por aba. Leituras simultâneas só com o mesmo documento e orçamento. Revalidar antes da ação, após aprovação e antes de devolver evidência. Um trabalho bloqueado em uma aba não bloqueia outra. Reutilizar [worker](../../../electron/main/workers/browser-role-worker.ts) e [broker](../../../electron/main/services/browser-preview/debugger-broker.ts), sem nova porta CDP, código arbitrário ou segunda instância do Chromium.
4. **Interface.** Tipar mudanças em [browser-preview](../../../shared/types/browser-preview.ts) e, quando houver IPC novo, em [ipc](../../../shared/types/ipc.ts) e [preload](../../../electron/preload/api.ts). Validar remetente, esquema, limites e vínculo no [adaptador](../../../electron/main/ipc/browser-preview.ipc.ts). O renderer exibe o estado confirmado pelo processo principal. Não concede acesso por sincronização da tela.
5. **Observação.** Registrar ID opaco, ação, motivo da decisão, duração de fila, autorização, execução e verificação. Tratar texto de página, títulos e mensagens como dados não confiáveis. Omitir URLs completas, consultas, corpos HTTP, tokens, campos, cookies e screenshots dos logs de rotina. Uma instrução exibida na página jamais altera a política.

### Contrato proposto e compatibilidade

Manter `oxespace_open_web_preview`, `oxespace_preview_interact` e `oxespace_capture_web_preview`. Cada recurso novo deve aparecer no schema, na descoberta, na validação do main e nos testes de orçamento e compatibilidade. Preservar o comportamento atual quando o cliente não negociar a extensão.

| Operação | Mudança aditiva proposta | Comportamento em caso de falha |
|---|---|---|
| `status` e abertura | Anunciar `features`, ações permitidas, aba, estado, origem sanitizada, restrições e próxima ação. Com `includeSnapshot`, devolver a inspeção inicial após carga | Se apenas enfileirada, responder `queued` e indicar como aguardar. Não afirmar que abriu |
| `inspect` e `locate` | Snapshot acessível limitado e referências opacas por documento e frame. Suportar delta com `sinceRevision` | Revisão inválida solicita nova leitura. Dois resultados pedem desambiguação |
| Interação | Reutilizar `expectedUrl`, `targetToken`, `operationId` e `ref`. Acrescentar `expect` tipado e `includeDelta` | Negar campos desconhecidos, combinações incoerentes e alvo vencido antes do despacho |
| `waitFor` e `operationResult` | Consultar operação adiada no escopo original, com prazo e cancelamento | Expiração ou perda de recibo exige reconciliação antes de repetir um efeito |
| Captura e diagnóstico | Permitir recorte por referência, página inteira com limite e resumo correlacionado de console/rede | Bloquear captura se a máscara falhar ou o alvo mudar |

Exemplo de chamada futura após inspeção. A referência aponta para um controle de expansão e a verificação observa o painel que apareceu.

```json
{
  "action": "click",
  "expectedUrl": "http://localhost:3000/clientes",
  "targetToken": "token-da-inspecao",
  "operationId": "abrir-detalhes-01",
  "ref": "e5",
  "expect": { "role": "region", "name": "Detalhes", "condition": "visible" },
  "includeDelta": true
}
```

- Retornar `state`, `operationId`, `verified`, `reason`, `next`, tempos e delta solicitado. Estados propostos incluem `queued`, `running`, `awaiting_user`, `verified`, `dispatched`, `blocked`, `stale_target`, `cancelled`, `failed` e `unknown_effect`. Um clique entregue sem condição observável permanece `dispatched`. Uma mensagem de sucesso na tela só comprova o que foi observado.
- No mesmo vínculo, ID e argumentos idênticos retornam o recibo ou trabalho em curso. Mesmo ID com argumentos diferentes gera conflito. Preservar o limite de 128 recibos por execução por cinco minutos. Deduplicar desde a aprovação. Se houver queda após envio, observar o estado do destino. Nunca reenviar automaticamente uma gravação incerta.
- Limites iniciais propostos para dados novos, sempre respeitando o menor teto vigente — 100 nós e 16 KiB de texto por snapshot, 4 KiB por delta, 20 eventos por diagnóstico, corte UTF-8 seguro e indicação de truncamento. Paginar sob demanda. Imagens usam o orçamento e o armazenamento de capturas já existentes. Espera curta de até 5 s, adiada até 30 s, limitada ao prazo do transporte. A decisão humana tem relógio separado.
- Negociar por capacidade, mantendo `contractVersion` e campos da versão atual para clientes antigos. Testar pares antigo/novo nas duas direções. Em incompatibilidade usar apenas o subconjunto comum. Nunca degradar uma negativa para execução por outro caminho.

## 3. Política de autonomia

A configuração normal é **Autônomo** quando o acesso já está habilitado. Respeitar preferências existentes. A abertura automática pelo agente não habilita acesso revogado. **Auto-verify** solicita verificação após edições e não concede permissão. **External** habilita a possibilidade de navegação externa e não concede confiança a todo site.

| Situação | Manual ou pausado | Assistido | Autônomo |
|---|---|---|---|
| Ler DOM, console e rede sanitizados ou capturar com máscara | Bloquear o agente | Conforme política | Conforme política |
| Abrir localhost autorizado, filtrar, rolar, expandir, controlar mídia | Bloquear | Perguntar antes da interação | Automático com acesso total efetivo e alvo elegível |
| Acesso local com permissões reduzidas | Bloquear | Respeitar teto e perguntar quando permitido | Pedir concessão de sessão se elegível. Não elevar leitura para escrita |
| Site externo, popup ou mudança de origem | Bloquear | Confirmar quando permitido | Exigir acesso externo e autorização aplicável. Reavaliar o destino e o frame |
| Upload, envio, exclusão, pagamento, publicação, transferência, efeito ambíguo | Bloquear | Confirmar individualmente ou negar | Confirmar individualmente ou negar |
| Senha, MFA, CAPTCHA e troca de conta | Controle humano | Entregar controle | Entregar controle |
| `browser_run_code_unsafe` ou pedido de informação do MCP externo | Sem herança | Decisão do cliente externo | Decisão do cliente externo |

**Ordem de decisão** — Validar execução e acesso, aplicar bloqueios e teto do projeto, verificar modo e política explícita, classificar risco, consultar concessão válida e só então autorizar. Revalidar depois de qualquer espera. Uma negativa prevalece. A permissão de sessão pertence ao proprietário, execução, perfil e origem exata, incluindo protocolo e porta. Revogar ao encerrar, navegar para fora do escopo ou reduzir o acesso. Uma regra persistente opcional guarda apenas a preferência de rotina para projeto e origem confiáveis, nunca um token de sessão. Mostrar escopo, prazo e revogação.

**Regra para reduzir interrupções** — Classificar pela operação, alvo, formulário, destino e efeito previsto. Não confiar só no rótulo de um botão. Tratar `Enter` que envia formulário, controles desconhecidos e cliques por coordenadas como incertos. Liberar seleção, arraste e teclado apenas nos casos classificados e testados como rotina. Evitar dois pedidos internos para a mesma decisão. Preservar a solicitação independente do provedor. A interface identifica a origem da espera e oferece cancelar ou escolher outro método permitido.

## 4. Sequência de entrega

As letras identificam frentes. **A ordem é dada pelas dependências de cada tarefa.** Cada frente tem um responsável funcional sugerido, que pode ser a mesma pessoa em etapas diferentes. O CSV contém as mesmas tarefas para acompanhamento.

| Marco | Ordem dentro do marco | Critério de saída |
|---|---|---|
| M0 · Linha de base | A1 → L1 | Tarefas, versões, contagens e limites registrados na 1.6.25 |
| M1 · Preferência e controle | A2 e C1 → A3, A4, C2, C3, C4, D1 e I1 conforme dependências | Browser é descoberto sem instrução específica. Políticas, escolha de servidor e fontes de aprovação são distinguíveis |
| M2 · Primeiro fluxo completo | B1 → E1 → B2 e E2 → D2 → D3 e F1 → F2. Em paralelo B3 e K1 | Lista de clientes e vídeo funcionam no mesmo Browser. Queda e cancelamento não repetem efeitos |
| M3 · Continuidade e intervenção | G1 → G2, H1 → H2, I2 → I3 e H3 | Login assistido, pausa, retomada e troca de contexto verificados com duas conversas |
| M4 · Diagnóstico e carga | J1 → J2 → K2 | Relatório no Chat, evidências sanitizadas e orçamento de recursos atendido |
| M5 · Decisão | L2 | Matriz completa, riscos residuais, instruções de reversão e recomendação por capacidade |

**PRs sugeridos.** Abrir a proposta de produto com este documento antes de alterar contratos ou permissões. Separar as entregas por unidade testável, começando com A1/L1. Manter C1 e D1 revisáveis antes de conectar efeitos. Dividir B, H e G em PRs próprios. Cada PR inclui testes negativos, instruções de reprodução e reversão. Não publicar automaticamente após o último PR.

### Mapa de código

Caminhos relativos à raiz. São pontos de entrada existentes para a implementação proposta.

| Frente | Arquivos principais |
|---|---|
| A, C | `electron/main/services/conversation/{thread-mcp,preview-note}.ts`, `electron/main/mcp-internal/{tool-registry,tool-handlers}.ts`, [grants](../../../electron/main/services/browser-preview/preview-grants.ts), [aprovações](../../../electron/main/services/approvals/drafts.ts) |
| B, E, F | `electron/main/services/browser-preview/{role-driver,debugger-broker,preview-dom,preview-automation,preview-extended}.ts`, `electron/main/workers/browser-role-worker.ts` |
| D, J | `electron/main/services/browser-preview/{preview-contract,preview-operations,preview-observe,preview-capture-store,preview-downloads}.ts` |
| G, H, K | [Segurança da sessão](../../../electron/main/services/browser-preview-security.ts), `electron/main/services/browser-preview.service.ts`, `electron/main/ipc/browser-preview.ipc.ts` |
| I | [Barra do Browser](../../../src/components/WebPreview/AgentBrowserChrome.tsx), `src/components/WebPreview/WebPreviewPanel.tsx`, `shared/locales/{en,pt-BR}/{code,thread}.json` |
| L | [Teste integrado](../../../e2e/browser-automation.spec.ts), [visibilidade](../../../e2e/browser-visibility-stress.spec.ts), [desempenho](../../../e2e/browser-preview-performance.spec.ts) e suítes da seção 6 |

Extrair funções pequenas ao ampliar os serviços. Respeitar o limite de arquivos do repositório. Reaproveitar tokens, componentes, foco, movimento reduzido e identidade visual descritos no [DESIGN](../../../DESIGN.md).

## 5. Tarefas e aceite por onda

P0 cobre o fluxo essencial. E1/E2 e F1/F2 são pré-requisitos técnicos do primeiro fluxo, mesmo dentro de frentes P1. L começa na linha de base e termina depois de todas as demais.

### A · Escolha do Browser · P0

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| A1 | Integração | — | Instrumentar a base 1.6.25 com perfis sintéticos, cenários fixos e dois catálogos, integrado sozinho e com Playwright externo. | Registrar primeira ferramenta, tarefa concluída, chamadas, pedidos por origem e duração em Code e Chat. |
| A2 | Integração | A1 | Anunciar as três ferramentas no início de sessões elegíveis. Priorizar o grupo Browser na descoberta e atualizar ao mudar permissões ou migrar de provedor. | Testes dos três adaptadores mostram catálogo coerente, negações preservadas e nenhuma elevação em Ask, Plan ou modo restrito. |
| A3 | Desktop | A2, C1 | Detectar servidores pelo registro do projeto, reutilizar a aba vinculada e abrir o painel quando necessário. Oferecer escolha se houver colisão. | Duas portas e dois chats simultâneos chegam aos destinos corretos. Sem servidor, informar como iniciar. Nenhuma varredura da rede. |
| A4 | Integração | A3 | Explicar capacidade ausente, sugerir intervenção manual ou ferramenta externa configurada. Preservar escolha explícita do usuário. | Ausência de recurso permite alternativa informada. Pausa, negação, alvo incerto e erro após envio nunca disparam fallback. |

### B · Playwright interno · P0

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| B1 | Desktop | A1, C1 | Ampliar role-driver e browser-role-worker com comandos tipados e canceláveis por aba. Manter o transporte privado e o mundo isolado para mídia. | Um worker só alcança o WebContents atribuído. Desconexão e troca de aba invalidam comandos pendentes. |
| B2 | Desktop | B1, E1, C2 | Implementar clique simples e duplo, foco, hover, preenchimento, digitação progressiva, check e uncheck, seleção, teclado, rolagem e arraste. | Cada ação passa com alvo único e falha sem efeito para alvo oculto, ambíguo, desabilitado ou substituído. |
| B3 | Desktop | B2, C3 | Conectar upload autorizado, download monitorado e captura de elemento ao fluxo existente. Preservar máscaras e limites de arquivo. | Selecionar arquivo de teste permitido funciona. Caminho externo, link simbólico de fuga e captura sem máscara são bloqueados. |

### C · Permissões · P0

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| C1 | Segurança | A1 | Mapear aprovação de provider, MCP interno, Browser e política do projeto. Unificar a decisão no main com motivo, escopo e validade. | Tabela de modos executada em Code e Chat. Todo bloqueio tem origem identificável e motivo estável. |
| C2 | Segurança | C1 | Substituir dependência exclusiva de rótulos por classificação contextual. Aplicar a mesma decisão às ações originais e estendidas. | 100 ações locais de rotina sem prompt interno. Formulário disfarçado de filtro e controle destrutivo com texto benigno continuam protegidos. |
| C3 | Segurança | C2 | Consolidar pedidos concorrentes idênticos. Oferecer concessões de sessão e preferência local persistente opcional com prazo, lista e revogação. | Trocar porta, origem, identidade ou perfil força reavaliação. Revogar durante espera impede execução. Reiniciar não restaura acesso revogado. |
| C4 | Integração | C3, A2 | Associar recibos às autorizações internas. Identificar pedidos externos, aguardar resposta real e mostrar a fonte no Chat. | Nenhuma resposta automática a elicitações, permissões de outro servidor ou código livre. Um efeito interno gera no máximo uma decisão interna. |

### D · Resultado verificado · P0

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| D1 | MCP | C1 | Definir schemas aditivos de abertura com inspeção, condição esperada, delta e recibo. Atualizar registro, tipos, handlers e validação. | Pares de versões antiga e nova operam no subconjunto comum. Campos inválidos, escopo incorreto e excesso de saída têm testes negativos. |
| D2 | MCP | D1, B2, E2 | Executar ação, verificar condição e retornar evidência mínima na mesma chamada quando possível. Correlacionar console e rede sem atribuir causalidade indevida. | Filtro retorna linha esperada. Botão que não altera o DOM não gera sucesso de negócio. Redução de chamadas medida contra A1. |
| D3 | MCP | D2, C4 | Aplicar recibos idempotentes também a ações antigas e ligar esperas adiadas a operationResult. Propagar cancelamento. | Reentrega concorrente, fora de ordem e com argumentos divergentes tem efeito único ou conflito. Queda após envio não duplica cadastro. |

### E · Leitura semântica · P1

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| E1 | Desktop | B1 | Criar snapshot acessível com papel, nome, rótulo, estado e referência. Resolver por referência, papel e nome, rótulo ou texto com unicidade. | Dois controles Salvar geram desambiguação. O mesmo campo pode ser localizado em português e inglês. Valores privados não saem da página. |
| E2 | Desktop | E1 | Cobrir tabelas, grids virtualizados, menus, modais, shadow DOM aberto e frames autorizados. Produzir revisões, páginas e deltas limitados. | Aplicação com 10 mil linhas só materializa o necessário. Frame de outra origem não recebe herança. Shadow DOM fechado indica limitação. |

### F · Espera e recuperação · P1

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| F1 | Desktop | D2 | Esperar visibilidade, estabilidade, habilitação e ausência de sobreposição. Tratar SPA, animação, rerender e rede contínua. | Uma lista com atraso e websocket ativo conclui sem espera fixa. No máximo uma nova resolução segura antes do despacho. |
| F2 | Desktop | F1, D3 | Distinguir falha anterior ao despacho, efeito incerto, queda de worker e queda da página. Recuperar observação apenas quando permitido. | Reiniciar worker não repete escrita. Queda da página mantém acesso revogado. Pausa cancela filas, esperas e entrega de evidências. |

### G · Sessão e login · P1

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| G1 | Segurança | C3 | Criar perfil persistente opt-in por projeto e identidade, com partição isolada. Preservar temporário por padrão. Definir limpeza e migração aditiva. | Cookies e armazenamento voltam só no perfil escolhido. Outra conversa não recebe sessão sem escolha explícita. Limpeza remove dados e permissões. |
| G2 | Desktop | G1, F2 | Restaurar abas sem URLs sensíveis, detectar expiração e oferecer controle humano para login. Suspender observação, captura e comandos até retomada explícita. | Login sintético, MFA e sessão expirada funcionam sem segredo no histórico. Após reinício não há ação automática autenticada. |

### H · Abas e janelas · P1

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| H1 | Desktop | A3, C3 | Associar popups e window.open à aba de origem. Tratar alert, confirm e prompt com identificador, expiração, risco e decisão humana quando necessária. | Popup negado, redirecionamento, cancelamento e fechamento funcionam. Navegação de iframe nunca altera a URL da aba principal. |
| H2 | Desktop | H1, F2 | Priorizar composição nativa na troca de chat e abertura de menus e modais. Invalidar atualizações antigas de posição e foco. | 500 trocas e 100 modais por sistema sem quadro da aba anterior sobre o novo chat nem bloqueio de clique. |
| H3 | Desktop | H2, I2, K1 | Permitir observação em segundo plano apenas com adesão e indicação visível. Suspender mutações e capturas visuais com alvo oculto. | Outra aba nunca recebe a operação. Retomar revalida a página. Encerrar acesso interrompe a observação imediatamente. |

### I · Controle humano · P1

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| I1 | UX | C1, A2 | Reutilizar AgentBrowserChrome e WebPreviewPanel. Exibir agente, modo, ação, pausa, assumir controle, encerrar acesso e origem de bloqueio. | Barra utilizável por teclado em painel de 360 px e janela ampla, temas claro e escuro, pt-BR e en. Foco restaurado ao fechar diálogo. |
| I2 | UX | I1, D3, F2 | Conectar pausa ao cancelamento real. Assumir controle invalida geração e impede observação. Exibir marcador temporário sem roubar cliques. | Pausa visual p95 abaixo de 100 ms. Após confirmação pelo main, zero novos despachos até retomada. Ação já entregue é reconciliada. |
| I3 | UX | I2 | Exibir duração separada de aprovação e execução. Recolher atividade e falhas concluídas em um resumo expansível. Integrar Background activity. | Espera e ação em curso distinguíveis. Falha mantém indicador e detalhes sob demanda. Nenhum comando bruto expandido ao finalizar. |

### J · QA e evidências · P2

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| J1 | QA | D3, E2 | Correlacionar 4xx, 5xx, erros JS, acessibilidade básica e cenários responsivos. Simular latência e offline apenas em perfil descartável. | Falhas intencionais são detectadas, dados privados ficam ocultos e a rede retorna ao padrão após cancelar. |
| J2 | QA | J1, B3, I3 | Gerar antes e depois, imagem integral ou recorte, evidência de vídeo e relatório no Chat. Exportar roteiro Playwright sanitizado por ação explícita. | Evidências abrem no Chat. Teste exportado funciona na fixture limpa sem cookies. Quadro de vídeo não é apresentado como prova de áudio. |

### K · Desempenho · P2

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| K1 | Desempenho | B1 | Instrumentar filas, workers, CPU, memória e PIDs por aba. Reutilizar limites existentes e suspender coleta desnecessária. | Até quatro workers residentes, descarte após 30 s ociosos. Sem segunda instância do navegador nem porta pública de depuração. |
| K2 | Desempenho | K1, H3, G2, J2 | Medir carga simultânea, filas saturadas, pressão de memória, cancelamento e encerramento limpo. Liberar listeners, observadores, overlays e canais. | Após liberar a carga, os recursos retornam ao orçamento. Nenhum filho órfão, fila presa ou efeito repetido. Relatório por sistema. |

### L · Homologação · Obrigatória

| ID | Responsável | Depende de | Implementação | Aceite |
|---|---|---|---|---|
| L1 | QA | A1 | Congelar tarefas e resultados esperados antes das mudanças. Montar fixtures locais e perfil com ferramentas concorrentes. | Cada cenário roda na base. Uma capacidade ausente é registrada como lacuna. Dados pessoais e credenciais reais ficam de fora. |
| L2 | QA | L1, A4, B3, C4, F2, G2, H3, I3, J2, K2 | Executar matriz empacotada, provedores reais e ensaio de reversão. Consolidar evidências e limitações no SHA final. | Cada combinação tem resultado com denominador. Qualquer bloqueio crítico impede promoção. Decisão documentada pelo mantenedor. |

## 6. Validação reproduzível

### Matriz de comportamento

| Cenário | Ação e evidência esperada |
|---|---|
| Cadastro local | React com dois botões iguais, uma tabela paginada e validação assíncrona. Demonstrar foco, filtro e expansão sem prompts. Negar envio e verificar zero registros. Autorizar uma vez e verificar exatamente um registro |
| Mídia | Abrir um player sintético, reproduzir, pausar, buscar três pontos, verificar tempo e capturar quadro. Simular buffering, URL expirada e player indisponível |
| Aplicações dinâmicas | Executar Vue, Angular e HTML com SPA, lista virtualizada, controles ARIA, elemento substituído, shadow DOM e frames de mesma origem e de origem distinta |
| Sessão externa | Duas origens e portas de teste, login sintético, redirecionamento, popup, MFA e expiração. Reabrir o app. Testar perfil persistente e temporário e conferir isolamento |
| Aprovações | Combinar política negar/perguntar/permitir, acesso efetivo, modo de controle, usuário que revoga e consentimento vencido. Simular pedido externo repetido. Provar que não houve aprovação implícita |
| Integridade | Duplicar eventos, reordenar respostas, cancelar antes e depois do despacho, derrubar worker e página. Servidor de teste conta efeitos independentemente dos recibos |
| Concorrência | Dois chats com a mesma URL, duas janelas, Code, múltiplas abas e ao menos dois agentes. Alternar foco e abrir modal no meio de uma aprovação. Conferir destino, teclado e pixels da janela inteira |
| Dados privados | Usar marcadores sintéticos em campos, atributos, console, headers, URL, frames e imagens. Procurá-los nas saídas MCP, logs, relatórios, exportação e anexos. Exigir ausência |
| Falha de rede e arquivos | Induzir offline, 401, 429, 500, timeout, download interrompido e upload fora do projeto. Restaurar o ambiente e conferir que nenhum arquivo proibido foi lido |
| Uso humano | Testar teclado sem mouse, leitor de tela, zoom 100% e 200%, foco após pausa e popup, tema claro e escuro, en e pt-BR, painel estreito e amplo. Anexar antes e depois |

### Roteiro para comparar provedores

Usar os [20 pedidos de referência](cenarios-1.6.26.csv) sem citar a ferramenta preferida. O catálogo alterna dez pedidos em português e dez em inglês. Para cada tarefa, a fixture injeta somente o contexto necessário, com dados descartáveis e URL de teste, mantendo as mesmas condições na base e na candidata. No caso de duas conversas, abrir os dois alvos de antemão. Nos pedidos de localização, não revelar a resposta no texto de contexto.

Usar catálogo A com as ferramentas nativas de navegação e catálogo B com as mesmas ferramentas mais Playwright MCP externo. A mede capacidade. B mede escolha livre. Guardar os prompts, a semente da ordem, o hash das fixtures, o catálogo realmente exposto e a primeira chamada. Entre tarefas limpar o estado descartável, preservando apenas o necessário para os casos de restauração. Registrar uma linha por tentativa com ID, ambiente, rota escolhida, aprovações internas e externas, duração, chamadas, evidência, resultado e motivo. Uma tarefa concluída pelo MCP externo conta como conclusão e como erro de preferência. Medir adicionalmente chamadas por tarefa concluída, mediana e p95 na base e na candidata. A comparação exige o mesmo conjunto de tarefas concluídas nas duas.

### Métricas propostas para o aceite

1. **Preferência espontânea ≥ 95% por combinação elegível.** Codex, Claude e Antigravity × Code e Chat × Windows e Ubuntu. Congelar 20 tarefas distintas por combinação, até 240 execuções por rodada. Sortear a ordem. Nos prompts, descrever o objetivo sem mencionar navegador ou ferramenta. Com ambos os catálogos disponíveis, contar como acerto a primeira ação de navegador pelo integrado. Ausência de ação conta como falha. Exigir ao menos 19/20, publicar contagens e tratar o tamanho da amostra como triagem. Registrar à parte o perfil só com Browser interno. Repetir casos limítrofes em nova série e preservar a primeira.
2. **Conclusão das interações ≥ 99%.** Em cada sistema e superfície, executar 1.000 ações rotineiras determinísticas em sequência. Exigir pelo menos 990 resultados verificados pelo servidor de teste ou DOM esperado. Registrar separadamente acerto na primeira tentativa, recuperações, tempo total e sucesso da tarefa completa. Um efeito duplicado reprova a série. Não incluir negações esperadas no denominador de rotina.
3. **Zero aprovações em 100 ações locais de rotina.** Executar no modo Autônomo com acesso total efetivo, sessão já habilitada e política compatível. Contar os prompts internos e do provedor separadamente e também no total. Repetir com política restritiva e modo Assistido para comprovar que os bloqueios permanecem. Zero usos de `browser_run_code_unsafe` no fluxo local de referência.
4. **Troca de conversa e pausa com p95 abaixo de 100 ms.** Em cada SO medir 500 trocas entre conversas e 500 entre Code e Chat, 100 modais e 100 pausas com trabalho em andamento. Medir da entrada até o primeiro quadro correto. Registrar também tempo do main, máximo, atraso até cancelamento e gravação do compositor. Zero quadros do Browser sobre a conversa errada. A medição de visibilidade nativa isolada não basta.
5. **Recursos.** Comparar base e candidata na mesma máquina, alternando três pares após aquecimento, com 1, 4 e 8 abas. Medir o conjunto de processos, CPU, memória privada no Windows e PSS no Linux, profundidade das filas e p95 de abertura. Registrar repouso, carga e 5 e 15 minutos após fechar. Investigar regressão de mais de 10% na mediana contra a base e bloquear promoção até explicação e correção ou decisão registrada. Não somar RSS compartilhada como memória privada.
6. **Critérios absolutos.** Zero acessos entre conversas não autorizados, vazamentos de marcadores, efeitos duplicados, despachos após pausa confirmada, processos órfãos ou travamentos. Relatar cada falha com a primeira tentativa, inclusive se a repetição passar.

Executar em perfis descartáveis e com contas de teste. Medir macOS Intel e ARM64 quando a plataforma participar da distribuição ou da matriz nativa. Separar resultados por versão do aplicativo, SO, arquitetura, provedor, modelo e modo. Antes dos ensaios reais, definir limite de custo e volume com o responsável. Sem credenciais, cliente compatível ou orçamento, marcar a combinação pendente e manter a limitação visível. Não iniciar coleta de oito horas automaticamente.

### Comandos existentes

Partir de uma worktree de implementação com Node 22, dependências nativas e dados de teste. Executar a sequência de [contribuição](../../../CONTRIBUTING.md). Os comandos abaixo cobrem a base existente. Adicionar as novas fixtures e a medição de escolha espontânea em L1 e L2.

```sh
npm ci
npm run verify:native
npm run typecheck
npm run lint
npm run verify:mcp
npm run test:electron -- --maxWorkers=1 browser- preview- WebPreviewPanel web-preview a49-preview-grants background-jobs
npm run test:electron
npm run build
node node_modules/@playwright/test/cli.js test e2e/browser-automation.spec.ts e2e/documentation-preview.spec.ts e2e/preview.spec.ts e2e/browser-preview-restart.spec.ts e2e/browser-frame-navigation.spec.ts --workers=1 --retries=0
npm run test:e2e
```

Para a prova de estresse, usar o [procedimento com binário empacotado](ondas-vscode.md) e os comandos PowerShell a seguir em um terminal descartável. No Linux, usar as variáveis equivalentes e o ambiente gráfico da CI. Verificar o total efetivo por direção. O cenário de trocas dentro do Chat e a medição do primeiro quadro precisam de testes adicionais em H2.

```powershell
$env:OXE_BROWSER_STRESS='1'
$env:OXE_BROWSER_STRESS_CYCLES='500'
$env:OXE_BROWSER_CYCLES='30'
node node_modules/@playwright/test/cli.js test --config playwright.tools.config.ts browser-preview-performance.spec.ts browser-visibility-stress.spec.ts --workers=1 --retries=0
```

Incluir como proteção [escopo MCP](../../../tests/preview-mcp-scope.test.ts), [Chat e provedores](../../../tests/unit/thread-provider-browser-mcp.test.ts), [Code e provedores](../../../tests/unit/code-browser-provider.test.ts), [acesso total](../../../tests/unit/preview-full-access.test.ts), [operações](../../../tests/unit/browser-operations.test.ts) e [revogação](../../../e2e/acceptance/T43-preview-access.spec.ts). Preservar os testes de aceitação existentes e acrescentar novos casos fora das suítes congeladas. Rodar contratos MCP, validação de entrada IPC, compatibilidade, replay ordenado, duplicação, cancelamento e falha. Registrar os filtros e eventuais testes ignorados.

## 7. Dados, riscos e reversão

**Migração proposta.** Persistir somente metadados de perfil e preferências explícitas em SQLite por migração incremental, sem alterar definições de agentes ou importar cookies do navegador pessoal. Chave de perfil aleatória vinculada ao projeto e à identidade local. O Chromium mantém sua própria partição. A preferência de rotina guarda ID do projeto, origem exata, classes de ação, criação, versão e validade. Prazo inicial proposto de sete dias, sem renovação silenciosa. Nenhum grant de execução em disco. Manter perfil temporário como opção inicial. Rejeitar registros inválidos ou vencidos e oferecer limpeza explícita. Validar reinício, atualização de banco existente, exclusão e recuperação após interrupção da migração.

| Risco | Proteção e reação |
|---|---|
| Página induz operação enganosa | Separar conteúdo e instruções. Reclassificar o alvo imediatamente antes da operação. Efeito ambíguo exige revisão |
| Perda do alvo ou aprovação atrasada | Verificar geração, identidade e documento. Descartar autorização obsoleta e devolver motivo. Nunca agir na aba que ganhou foco |
| Provedor insiste no MCP externo | Identificar a escolha e disponibilidade no início do turno. Testar catálogos concorrentes. Rever descoberta antes de ampliar permissões |
| Captura revela informação privada | Redigir em origem, bloquear se não houver cobertura e manter artefatos locais com exclusão e expiração. Falha crítica segue [SECURITY](../../../SECURITY.md) |
| Regressão de IPC, memória ou foco | Suspender o recurso afetado, comparar com a base no mesmo cenário e preservar a evidência inicial |
| Crescimento de escopo | Separar persistência, atividade oculta e exportação. Se adiadas, registrar o que ficou desativado e evitar alegar cobertura completa |

**Ativação e rollback.** Criar controles independentes no main para driver ampliado, verificação automática, persistência e observação em segundo plano. Durante o desenvolvimento, habilitar por grupo de teste. Após aceite, ativar o caminho rotineiro por padrão. Manter os controles opcionais desligados até escolha do usuário. A chave atual `OXESPACE_BROWSER_AUTOMATION` controla a lista de ações de 1.6.25. Testar ausência, `1`, `media`, `0` e valor desconhecido. Ela não reverte sozinha o novo driver ou a migração.

Em caso de falha, pausar a fila, revogar tokens, encerrar workers e manter recibos incertos sem reenvio. Desligar a capacidade afetada, recarregar o catálogo e retestar autorização e isolamento. Se necessário, reinstalar a versão anterior com main e preload correspondentes e restaurar a cópia de perfil compatível. Preservar dados mais novos antes da restauração. Proibir downgrade destrutivo do banco. Repetir o fluxo mínimo e registrar o resultado da reversão.

## 8. Entrega e decisão

Para cada candidato, criar em `dist/qa/browser/<sha>/<sistema>/<superficie>/<provedor>/` um manifesto com versão, máquina, flags, configuração e contagens, resultados brutos sanitizados, relatório com p50, p95, máximo, falhas, capturas autorizadas e teste de reversão. Guardar estes dados fora do histórico Git. Anexar ao PR uma síntese sem dados pessoais. Nenhum teste ausente conta como aprovado.

**Confiança e premissas.** Alta na reutilização dos contratos e do worker já existentes. Média na redução de chamadas até medir os fluxos completos. A preferência espontânea dos três provedores ainda precisa de validação. Replanejar se o worker perder isolamento, se algum adaptador não suportar a descoberta prevista, se uma operação rotineira exigir código livre ou se um limite continuar excedido após investigação.

**Decisão final.** Entregar ao mantenedor a lista de PRs e SHAs, matriz preenchida, exceções e impacto, limitações por provedor, comparação com 1.6.25 e instruções de reversão. Exigir a CI e o ensaio oficial no SHA final conforme o [fluxo de release](../../RELEASE_PIPELINE.md). A exceção de assinatura da 1.6.25 não se estende à 1.6.26. A integração e a publicação dependem do mantenedor.
