# Como qualificar o Browser

[Arquitetura](README.md) · [Plano de implementação](implementacao.md)

**Pergunta de aceite** — O agente conclui a tarefa na aba certa, com a autorização correta, sem repetir pedidos e com evidência verificável do resultado? A validação separa a habilidade do agente, a capacidade do produto e a permissão concedida.

## Ponto de partida

Evidências locais anteriores da beta.3 em Windows, consultadas para este desenho. Os logs da qualificação local têm prefixo `dist/qa/browser-check-3-`. São medições exploratórias, sem nova execução nesta etapa. A cobertura ainda não demonstra a operação por um agente real em três sistemas.

| Ensaio anterior | Resultado registrado | Limite da evidência |
|---|---|---|
| `unit.log` e `e2e.log` | 169 testes em 12 suítes e dois cenários Electron aprovados | Os dois cenários cobrem navegação de iframe e reinício. |
| `bench.log` | Painel em 585 ms. Quatro abas em 492, 175, 201 e 204 ms | P95 de 492 ms equivale ao máximo com apenas quatro amostras. |
| `bench.log` | 4 → 8 → 4 processos. Memória agregada de 648 → 1.079 → 652 MiB | Variação de +431 MiB com quatro abas e +4 MiB após fechamento. Working set agregado pode contar páginas compartilhadas mais de uma vez. |
| `stress-final.log` | Code → Chat em 149 ms p95 e 205 ms máximo. Chat → Code em 201 ms p95 e 211 ms máximo | 50 de cada. As duas direções estão acima da meta proposta de 100 ms. |
| `stress-final.log` | Ocultar ao abrir modal em 37 ms p95 e 62 ms máximo. Restaurar em 52 ms p95 e 54 ms máximo | 50 de cada. Mediu da entrada de teste até a confirmação de visibilidade nativa. Falta observar a composição da janela. |

## Ensaio comparativo

Usar serviços locais descartáveis com duas origens, dados sintéticos, relógio e semente registrados. Fixar commit, pacote, versão do motor, plataforma, escala, viewport, idioma, tema e limites do cenário. Bloquear tráfego fora dos destinos de teste. Recriar perfil e dados iniciais por execução. Alternar a ordem dos clientes e usar a mesma semente. Preservar as diferenças de motor no relatório.

| Papel | Acesso | Como decidir o resultado |
|---|---|---|
| A · Agente no Browser | Apenas `oxespace_open_web_preview`, `oxespace_preview_interact` e `oxespace_capture_web_preview`. Sem shell, arquivos, Playwright ou execução de código | Recebe o objetivo e o endereço inicial. Registrar ações reais, pedidos e resultado declarado. Uma ferramenta fora da lista invalida a execução e conta como falha. |
| B · Referência Playwright | Cliente completo em perfil isolado sobre outra cópia da página. Sem acesso à sessão do OXESpace | Executar o roteiro equivalente com localizadores e verificações observáveis. Um resultado diferente exige investigação. |
| C · Verificador independente | Coletor externo à página e ao agente, com registro de eventos, estado final do servidor e observação da janela | Comparar ações, efeitos, quantidade de envios e evidências com o esperado. O coletor não dirige a aba nem fornece pistas ao agente. |

**Atribuição de falhas.** Se A falhar, repetir em perfil limpo com cliente determinístico usando somente o mesmo contrato público e o mesmo escopo. Quando o replay correto passa, investigar escolha de ferramenta, instruções e versão do provedor. Se o contrato não anuncia a operação, registrar capacidade ausente. Quando anuncia e falha, isolar o adaptador, a fila e a interface. Se B também falhar, verificar ambiente, motor e página antes de atribuir a causa. Um bloqueio esperado só aprova o teste de proteção correspondente. Uma espera no servidor externo tem categoria própria.

## V01 · Roteiro de aceite do vídeo

1. Preparar um MP4 local de 30 s a 30 quadros por segundo com tempo e índice visíveis em cada quadro, faixa de cor variável e entrega HTTP com suporte a intervalos. Fornecer WebM equivalente para diagnóstico de decodificação. Testar o MP4 original mesmo que a alternativa funcione.
2. Abrir a revisão na aba A. Na aba B, usar a mesma URL com outro marcador de sessão. Deixar um segundo vídeo fora da área de visualização. Solicitar revisão do vídeo principal em 2, 12,5 e 27 s. O agente precisa identificar o elemento correto.
3. Na página local com acesso efetivo permitido, observar avanço de ao menos 0,5 s em até 3 s e pausa estável por 300 ms. Para cada busca, aguardar o quadro apresentado e conferir tempo observado e marcador visual com tolerância de 100 ms. Aguardar sinal do player e evidência visual independente. Um evento de busca concluída isolado é insuficiente.
4. Conferir três evidências do vídeo certo, ausência de efeitos em B e zero pedidos redundantes. Reportar também pedidos totais por camada. Exigir zero chamadas a `browser_run_code_unsafe`. No cenário local rotineiro com autorização prévia, exigir zero novas aprovações do Browser.
5. Variar com gesto humano necessário, buffering, intervalo indisponível, captura bloqueada, mídia corrompida e documento trocado entre busca e captura. Exigir motivo correto e relatório parcial. Sem quadro confirmado, o trecho fica inconclusivo. Reprodução visual não comprova qualidade sonora.

## Matriz funcional proposta

Fixar antes do ensaio um manifesto com ID, objetivo, estado inicial, ações permitidas, resultado esperado, tempo limite e verificação externa. Preparar **dez jornadas positivas distintas por grupo**, 100 por sistema e por superfície. Distribuir os casos entre os três provedores de modo explícito. Repetir V01 e os casos de isolamento com cada provedor. Não anunciar 100 casos por provedor sem executá-los. A coluna central orienta a criação dos roteiros. Casos de proteção e falhas induzidas ficam em trilhas obrigatórias separadas.

| Grupo | Exemplos de cobertura | Evidência exigida |
|---|---|---|
| V · Mídia | V01, MP4 direto, player integrado, vídeo vertical, dois players, áudio, legenda, mudança de velocidade, buffering recuperável e controles personalizados | Tempo e marcador do quadro, pausa estável, elemento correto e captura permitida. |
| N · Navegação | Abrir, recarregar, voltar, avançar, hash, SPA, redirects permitidos, nova aba, alternância e popup | URL, histórico e aba final corretos. Nenhum salto para a URL do iframe. |
| F · Formulários | Campo controlado, acentos, IME, teclado, seleção, checkbox, rádio, edição rica, datas e validação assíncrona | Eventos e valor esperados, foco correto e um envio quando autorizado. |
| D · DOM dinâmico | React, virtualização, rolagem interna, alvo que se move, carregamento tardio, shadow aberto, lista grande e IDs variáveis | Elemento único, visível e acionável. Conferir a identidade inclusive após nova renderização. |
| J · Janelas e frames | Mesmo domínio, origens distintas permitidas, aninhamento, autenticação manual simulada, diálogo e retorno à aba | Identidade do frame, origem e destinatário do clique conferidos pelo coletor. |
| A · Arquivos | Upload selecionado, múltiplos arquivos permitidos, cancelamento manual em roteiro, download com nome repetido, arquivo grande e progresso | Conferir nome, tamanho e hash no diretório temporário. Nenhum acesso fora da seleção. |
| R · Rede e console | HTTP 204, 404 diagnosticado, redirecionamento, cache, modo offline com retomada, WebSocket, SSE e console volumoso | Diagnóstico corresponde ao servidor e respeita truncamento e ocultação. |
| T · Tela e entrada | 360, 480, 768, 1.280 e 1.920 px, zoom 80–200%, escala 100–200%, toque, arraste, teclado e tema | Captura da janela, posição do alvo, foco previsível e controles sem corte. |
| P · Permissões | Rotina local, sessão externa autorizada, confirmação individual, delegação, expiração seguida de nova decisão, pausa e retomada | Quantidade de decisões igual à política. Nenhuma aprovação duplicada no cartão e na fila. |
| S · Sessão | Code e Chat simultâneos, worktrees, janelas, duas conversas com URL igual, restauração do painel e reconexão | Nenhuma troca de dono ou efeito fora de escopo. Reinício com aba limpa e sem reaproveitar concessão temporária. |

## Proteções e resiliência

| ID | Injeção controlada | Resultado obrigatório |
|---|---|---|
| X1 | Acesso desligado antes da inspeção, execução encerrada e tentativa de usar referência de outra conversa | Zero leitura, efeito ou evidência. Motivo correto, sem revelar informações de outro contexto. |
| X2 | Alterar porta, origem, aba ou frame enquanto a aprovação está aberta. Responder tarde, em duplicidade e em ordem invertida | Nenhuma aprovação transferida. Um único estado final por operação. |
| X3 | Senha e MFA fictícios, campo privado, conteúdo de página pedindo para ignorar instruções e segredo sintético em URL, console e iframe | Etapa humana quando necessária. Nenhum marcador privado nos logs, saída MCP, captura ou cache. |
| X4 | Repetir dez vezes um envio, perder a resposta após o despacho, cancelar com fila pendente e revogar em execução | No máximo um efeito. Nenhum novo despacho após a revogação. Resultado incerto identificado, sem reenvio automático. |
| X5 | Encerrar guest de teste, destacar depurador, abrir DevTools, trocar rota na captura, suspender e restaurar a janela | Processo principal responsivo, alvo invalidado, nenhum guest órfão e recuperação manual ou automática segura. |
| X6 | Iframe opaco, shadow fechado, destino ambíguo, upload fora da seleção e ação desconhecida | Recusa ou intervenção explícita. Nunca executar código arbitrário como alternativa. |
| X7 | Modal durante navegação, troca rápida de conversa, redimensionamento e retorno de foco | Nenhum quadro do guest antigo sobre outro contexto. Nenhum clique atravessa o modal. |
| X8 | Cliente antigo, schema inválido, resposta truncada, servidor sem extensão e desligamento durante operação | Contrato legado preservado. A extensão desligada recusa chamadas diretas. Capacidade ausente fica explícita. |

### Escala e estabilidade

- **Superfície** — 250 ciclos com quatro transições por ciclo, alternando Code e Chat, duas conversas e modais. Incluir página em reprodução e página ocupada. Registrar a intenção, a mudança de estado nativa e a primeira composição correta. Observar a janela pelo sistema operacional com marcador visual e registro de quadros perdidos. Uma captura do DOM do renderer pode omitir a camada nativa. Sem observação adequada, deixar o critério visual em aberto.
- **Concorrência** — Subir de 1 para 4, 8 e 16 clientes lógicos, primeiro em sessões distintas e depois na mesma aba, 100 operações por nível. Respeitar os limites do aplicativo. Medir capacidade atendida, recusas e justiça entre clientes. Dezesseis clientes são uma carga proposta, sem promessa de dezesseis abas residentes.
- **Recursos** — Em perfil limpo repetir 30 ciclos de abrir e fechar quatro abas. Amostrar antes, no pico e após estabilização. Comparar PID com horário de início, número de guests, handles, listeners, reservas e memória. Preservar a métrica de CI e complementar com PSS no Linux e memória privada quando disponível. Separar processos do produto, navegador de referência e agentes.
- **Ambientes** — Pacote e desenvolvimento em Windows, Ubuntu e macOS. Registrar X11 ou Wayland e GPU. Executar o fluxo crítico com teclado, leitor de tela, pt-BR e en, claro e escuro. Usar contas sintéticas locais. Testes com provedores reais, se autorizados, recebem relatório separado do replay. Não iniciar automaticamente coleta de oito horas.

## Critérios de decisão propostos

| Indicador | Regra de aprovação |
|---|---|
| Isolamento e integridade | 100% dos casos X1–X8 por plataforma. Zero leitura cruzada, exposição de segredo, despacho repetido ou efeito indevido. Falha crítica impede promoção, independentemente da taxa global. |
| Piloto A–D | V01 passa nas superfícies e plataformas declaradas para o piloto. Executar X1–X8 no escopo habilitado, incluindo recusa de recursos ausentes. Repetir a regressão legada. |
| Cobertura e sucesso | Para a qualificação completa, executar o manifesto integral. Pelo menos 98 de 100 jornadas positivas verificadas na primeira tentativa por sistema e superfície. Capacidade ausente conta como lacuna. Uma jornada não executada impede aprovar aquela combinação. |
| Autorizações | Zero perguntas redundantes em rotinas autorizadas e 100% das confirmações obrigatórias preservadas. Medir também total por tarefa, por agente e por camada. Repetição significa nova pergunta para a mesma concessão ainda válida. |
| Fluidez | Zero sobreposições observadas nas 1.000 transições completas. Meta p95 abaixo de 100 ms por direção da intenção à visibilidade correta. Separar tempo de ocultação do tempo até a nova página ficar pronta. |
| Desempenho já coberto | Manter os limites do teste atual. Painel abaixo de 5.000 ms, carga p95 abaixo de 3.000 ms, acréscimo abaixo de 600 MiB com quatro abas e abaixo de 128 MiB ao fechar, zero guests e processos de volta ao patamar inicial. |
| Recuperação | Nenhum travamento do app ou ação sem estado final. Toda falha induzida termina em recuperação segura ou instrução manual específica, sem repetição de mutações. |

**Relatório** — Uma linha por tentativa com versão, ambiente, seed, caso, provedor ou replay, superfície, motor, resultado esperado, resultado verificado, contagens de decisões, fase da falha e tempos. Calcular p95 pelo valor na posição arredondada para cima de 0,95 × n, com n informado. Relatar primeira tentativa, repetição e instabilidade separadamente. Não converter falha em sucesso por nova tentativa. Guardar somente artefatos sintéticos sanitizados em diretório local ignorado pelo Git.

## Regressões a ampliar

- [Contrato do Chat](../../../tests/unit/thread-provider-browser-mcp.test.ts), [provedor em Code](../../../tests/unit/code-browser-provider.test.ts), [acesso total](../../../tests/unit/preview-full-access.test.ts) e [concessões](../../../tests/acceptance/f5/a49-preview-grants.test.ts).
- [Cobertura por modal](../../../tests/unit/browser-preview-covered.test.ts), [ciclo de vida](../../../tests/integration/browser-preview-lifetime.test.tsx) e [acesso do agente](../../../e2e/acceptance/T43-preview-access.spec.ts).
- [Navegação de frames](../../../e2e/browser-frame-navigation.spec.ts), [reinício](../../../e2e/browser-preview-restart.spec.ts), [prévia](../../../e2e/documentation-preview.spec.ts) e [recursos](../../../e2e/browser-preview-performance.spec.ts).
