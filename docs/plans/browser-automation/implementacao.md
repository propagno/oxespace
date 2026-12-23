# Plano de implementação do Browser

[Arquitetura](README.md) · [Validação e métricas](validacao.md)

**Primeira entrega utilizável** — Abrir uma montagem local na aba certa, revisar três trechos com evidências, pausar ou interromper a revisão e retomar o trabalho no Chat. A meta é eliminar pedidos repetidos nesse fluxo, manter confirmações sensíveis e evitar que a página cubra outra conversa. A entrega inclui os blocos A a D. O vídeo é o primeiro teste de ponta a ponta porque reúne a operação que levou ao uso de Playwright, o controle de acesso e a validação visual.

## Ordem de execução

```mermaid
flowchart LR
  A["A · Contrato e ensaio"] --> B["B · Alvo e autorização"]
  A --> C["C · Superfície e controle"]
  B --> D["D · Revisão de vídeo"]
  C --> D
  D --> E["E · Interação avançada"]
  D --> F["F · Diagnóstico e escala"]
  E --> G["G · Qualificação"]
  F --> G
```

As setas indicam pré-requisitos de entrega. As tabelas permitem adiantar tarefas independentes. **Prontas para iniciar** — A1, A2 e C1. As demais aguardam os IDs da coluna de dependências. Cada ID representa uma mudança verificável e revisável. Os responsáveis são áreas sugeridas. Nenhuma tarefa foi atribuída ou publicada.

| Bloco | Prioridade | Área responsável | Esforço em dias de engenharia |
|---|---|---|---|
| A · Contrato e ensaio | P0 | MCP e qualidade | 2–3 |
| B · Alvo e autorização | P0 | Electron e permissões | 4–6 |
| C · Superfície e controle | P0 | Desktop e interface | 3–5 |
| D · Revisão de vídeo | P0 | Browser e agentes | 3–5 |
| E · Interação avançada | P1 | Browser | 5–8 |
| F · Diagnóstico e escala | P1 | Plataforma e qualidade | 3–5 |
| G · Qualificação | P1 | Qualidade e release | 3–5 |

Estimativa inicial para uma pessoa familiarizada com o projeto, incluindo testes por tarefa e revisão técnica. **12–19 dias de engenharia até o primeiro piloto e 23–37 no conjunto.** São faixas de esforço, sem compromisso de calendário. Acesso aos três sistemas, filas de CI, revisão do mantenedor e defeitos novos podem ampliar o prazo. Reestimar após A e após a primeira reprodução na máquina alvo. A → B → D é o caminho provável do piloto. C pode avançar em paralelo e precisa chegar a D.

## A · Tornar o comportamento mensurável

| ID | Entrega | Depende de | Critério de aceite |
|---|---|---|---|
| A1 | Inventariar as 17 ações, três ferramentas e decisões atuais em Code e Chat. Mapear clientes por provedor | — | Um teste fixa nomes, parâmetros exigidos, escopo, orçamento e resposta de negação de cada ação existente. |
| A2 | Criar página local com vídeo de tempo marcado, controles acessíveis, iframe de outra origem e coletor de eventos de teste | — | Duas execuções com a mesma semente produzem o mesmo roteiro e um registro de efeitos fora do alcance do agente. Falha induzida aparece no relatório. |
| A3 | Unificar descritor, schema estrito e validação do handler. Estender `status` por negociação de versão | A1 | Sem a opção experimental, cliente antigo recebe o comportamento preservado. Campos extras ou desconhecidos são recusados. Contratos e metadados concordam. |
| A4 | Instrumentar etapas e medir a beta de referência com o roteiro local | A1, A2 | Distinguir espera no provedor, decisão do Browser, fila, despacho e verificação. Espera invisível ao produto é marcada como desconhecida. Reproduzir a comparação sem credencial. |

Atualizar em conjunto [registro](../../../electron/main/mcp-internal/tool-registry.ts), [handlers](../../../electron/main/mcp-internal/tool-handlers.ts), [metadados](../../../shared/oxespace-mcp-tools.ts), [cobertura](../../../shared/mcp-coverage.ts) e o caminho de [exposição ao Chat](../../../electron/main/services/conversation/thread-mcp.ts). Evitar um segundo protocolo.

## B · Garantir a aba certa e reduzir interrupções

| ID | Entrega | Depende de | Critério de aceite |
|---|---|---|---|
| B1 | Vincular referência ao proprietário, execução, sessão, aba, documento, frame e origem | A3 | Duas abas na mesma URL e dois agentes no mesmo projeto não trocam referências. Troca de rota, recarga e frame removido invalidam o alvo. |
| B2 | Centralizar classificação e ciclo da autorização temporária no main. Usar a central de aprovações existente | B1 | Uma decisão cobre só a classe de rotina permitida. Porta diferente, novo agente e sessão reiniciada não herdam acesso. Negativa explícita prevalece. |
| B3 | Coordenar operações, deduplicar chamadas e propagar cancelamento, inclusive na espera de aprovação | B1, A4 | Dez duplicatas da mesma operação geram até um despacho. Revogação impede o próximo efeito. Após envio incerto, o agente recebe instrução de reinspeção. |
| B4 | Integrar o verificador imediatamente antes do despacho e da saída, incluindo captura e cache | B2, B3 | Aprovar após troca de aba, desligar acesso durante a leitura e repetir chave com parâmetros alterados não produzem efeito indevido nem dados. |

O [cache de resultados](../../../electron/main/mcp-internal/tool-result-cache.ts) não fornece autoridade. Revisar a exclusão de resultados dependentes de estado ou de permissão e aplicar [tratamento de dados não confiáveis](../../../electron/main/mcp-internal/untrusted-output.ts) também a mensagens de erro e evidências. Dividir a automação em módulos por responsabilidade antes de adicionar adaptadores.

## C · Manter o controle com a pessoa

| ID | Entrega | Depende de | Critério de aceite |
|---|---|---|---|
| C1 | Reproduzir troca rápida de contexto e abertura de modal com a página marcada em cor e posição conhecidas | — | Medir a superfície nativa e a janela inteira. Um atraso artificial em perfil descartável é detectado pelo teste. |
| C2 | Ordenar ocultação e exibição com geração de layout por janela. Descartar atualizações atrasadas de posição | C1, A2 | Em 1.000 transições nenhum quadro mostra o guest antigo sobre o novo contexto. Cliques não atravessam o modal. Medir p95 de ocultação. |
| C3 | Sincronizar barra do Browser, cartão e fila. Mostrar o responsável pela espera e o escopo exato | A3, B2 | Clicar fora permite recuperar o pedido. Aceitar, negar, revogar ou expirar conclui uma vez. Aprovação MCP externa continua identificada separadamente. |
| C4 | Ligar Pausar, Retomar e Encerrar ao coordenador. Expor a atividade longa e resumir o histórico | B3, C2, C3 | Pausa bloqueia novas ações, retomada exige revalidação e encerramento revoga. Uma falha fica recolhida com motivo acessível. Teclado e foco funcionam em dois idiomas e temas. |

Em C2, remover a superfície antiga antes de permitir interação no novo contexto. Só restaurar um guest com proprietário, geração, visibilidade e limites atuais. Ao perder a confirmação de ocultação, priorizar manter a superfície oculta e registrar a falha de sincronização. Evitar atrasos fixos, espera síncrona no renderer e dependência exclusiva de CSS.

## D · Revisar vídeo sem executar código arbitrário

| ID | Entrega | Depende de | Critério de aceite |
|---|---|---|---|
| D1 | Adicionar `mediaState` para inspecionar elemento, duração, intervalo disponível, tempo, pausa, prontidão e erro | B4, A2 | Dois vídeos na mesma página exigem escolha inequívoca. Duração desconhecida e mídia indisponível têm resultados explícitos. |
| D2 | Adicionar `mediaPlay`, `mediaPause` e `mediaSeek` com pós-condições | D1 | Medir avanço real, estabilidade em pausa e apresentação do quadro buscado. Se houver bloqueio de reprodução, solicitar gesto humano. Nunca forçar autoplay. |
| D3 | Associar tempo observado e evidência à captura existente. Orientar o agente a usar as capacidades anunciadas | D2, C4 | Relatório por trecho com imagem autorizada ou motivo da ausência. Não declarar sincronismo de áudio a partir de uma imagem. Não recorrer a ferramentas externas em caso de erro. |
| D4 | Qualificar o piloto em Code e Chat, com perfil de teste exclusivo e configuração comum dos provedores | D3, A4 | Passar o roteiro V01 da matriz, os casos críticos B e C e a regressão existente. Medir escolhas de ferramenta e prompts por camada. Qualquer provedor sem ensaio real fica identificado. |

**Caminho demonstrável do piloto** — `status` → `inspect` → `mediaState` → `mediaPlay` → observar avanço → `mediaPause` → `mediaSeek` → verificar quadro → `oxespace_capture_web_preview`. Repetir as últimas três etapas para os outros dois trechos. Se a página mudar, parar e pedir nova inspeção. Devolver uma linha por trecho, com tempo pedido, tempo observado e estado. Uma captura não autoriza baixar o arquivo.

## E · Ampliar as interações

| ID | Entrega | Depende de | Critério de aceite |
|---|---|---|---|
| E1 | Adicionar localizadores por papel e nome acessível, espera por condição e verificação de visibilidade | D4 | Elementos duplicados, cobertos e recriados não recebem cliques acidentais. Espera respeita o tempo limite e cancelamento. |
| E2 | Cobrir seleção, teclado, edição, arraste, rolagem interna e shadow DOM aberto | E1 | Comparar eventos e estado final com o roteiro de referência. Validar entrada em português. Campo sensível interrompe a automação. |
| E3 | Tratar frames, pop-ups, diálogos e login manual com retorno ao contexto correto | E1 | Navegação de subframe não substitui a URL principal. Origem diferente exige decisão própria. Uma janela de autenticação não transfere autorização. |
| E4 | Completar upload, download, navegação móvel e captura em layouts responsivos | E2, E3 | Respeitar escolha explícita de arquivo e destino. Confirmar ações sensíveis. Simulação móvel fica identificada e sem inferir suporte a aparelho físico. |

## F · Diagnóstico, recuperação e capacidade

| ID | Entrega | Depende de | Critério de aceite |
|---|---|---|---|
| F1 | Correlacionar falhas de console, rede, broker e operação com dados mínimos | D4 | Separar erro HTTP, timeout, ação recusada e falha de página. Evidência sanitizada respeita os limites de tamanho. |
| F2 | Exercitar encerramento de guest, perda do depurador, reinício e abandono de fila | F1 | Não duplicar envio. Reservas, listeners e guests voltam ao nível inicial. O painel reaberto descarta concessões temporárias. |
| F3 | Medir saturação gradual com múltiplos contextos, limitar pressão e documentar capacidade por sistema | F2 | Relatório de p50, p95, máximo, erros, espera e memória. Excesso devolve `busy` ou limite explícito, sem travar a interface nem misturar contextos. |

## G · Qualificar a candidata

| ID | Entrega | Depende de | Critério de aceite |
|---|---|---|---|
| G1 | Executar matriz íntegra, referência Playwright e verificador independente | E4, F3 | Publicar localmente os denominadores e lacunas por sistema. Nenhum caso crítico pendente para recomendar promoção. |
| G2 | Validar pacote, atualização da versão anterior e reversão em perfis descartáveis | G1 | Perfis sem migração obrigatória, controles legados funcionais e operações novas indisponíveis ao desativar a opção. |
| G3 | Produzir parecer com riscos, evidências antes e depois, limitações de cada provedor e destino do piloto | G2 | Mantenedor recebe decisão sugerida por plataforma. Uma publicação depende de autorização própria. |

## Verificação e reversão

Executar testes unitários, de contrato e de integração do bloco a cada mudança. Repetir a verificação completa sobre a árvore integrada e o aplicativo empacotado conforme o [guia de contribuição](../../../CONTRIBUTING.md). Usar instalação de dependências e ABI do Electron preparadas para o checkout. Estes são comandos previstos para a implementação.

```sh
npm run verify:native
npm run verify:mcp
npm run typecheck
npm run lint
npm run test:electron
npm run build
npm run test:e2e
npm run test:e2e:acceptance
npm run bench:web-preview
```

1. Separar correções de isolamento e sobreposição das capacidades novas. Preservar as proteções mesmo ao desligar a automação experimental.
2. Habilitar as dez ações adicionais por padrão. A chave `OXESPACE_BROWSER_AUTOMATION` no processo principal controla anúncio e execução. Usar `media` para restringir a extensão à mídia ou `0` para desligá-la. Nenhuma concessão nova sobrevive ao reinício.
3. Em vazamento, despacho duplicado, ação após revogação ou travamento, bloquear a promoção. Desativar o grupo afetado, cancelar esperas, invalidar referências e concessões, retirar as capacidades do anúncio e encerrar reservas com segurança. Registrar operações de resultado incerto.
4. Repetir contratos legados e teste de controle manual com as opções desligadas. Se a falha atingir a base comum, reverter o bloco de mudanças correspondente e repetir o ensaio de instalação. Preservar perfis e evidências sanitizadas.
