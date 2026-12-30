# OXESpace · Plano de execução dos agentes e revisão

**Base** [v1.6.30 · a40bc0c91](https://github.com/propagno/oxespace/tree/a40bc0c917e5fecec908166247719e107fdf2573) · 28/12/2026 · Planejamento pós-1.6.30. O identificador 1631 organiza esta frente, sem fixar número de lançamento.

[45 tarefas com dependências e aceite](tarefas.csv) · [Contratos das equipes](CONTRATOS.md) · [Roteiro de homologação](ACEITE.md)

[Progresso da implementação](IMPLEMENTACAO.md) · [Fluxos de entrega](DESTINOS.md)

## Resultado esperado

Quando o usuário pedir que um agente implemente e outro revise, a revisão aguardará a entrega correta, mostrará o motivo da espera e usará a versão certa do código. Em caso de interrupção, o usuário saberá o que foi executado, entregue ou ficou sem confirmação. Ao anotar um trecho ou uma página, poderá verificar o destinatário e acompanhar a resolução.

A prioridade é corrigir a execução antecipada. As demais melhorias se apoiam nos serviços atuais de sessão, delegação, journal, worktrees, revisão e Browser. Preservar perfis, terminais independentes, ícones e a configuração de segurança. Fora deste plano ficam uma reescrita geral, troca de SDK sem benefício demonstrado e publicação de versão.

## Evidência que define a prioridade

A auditoria da 1.6.30 registrou 72 testes existentes aprovados e duas falhas adicionais. Em um repositório temporário com lançamentos simulados, B declarou dependência de A e iniciou com A em partida e depois em outro cenário com A bloqueada. O controle sem dependência iniciou corretamente. A evidência cobre o fluxo de delegação por terminal. Repetir no Chat e no MCP.

A [entrada MCP](../../../electron/main/mcp-internal/delegation-tools.ts) expõe dependsOn. O [repositório](../../../electron/main/services/delegation/delegation.repository.ts) lê os estados. O [serviço](../../../electron/main/services/delegation/delegation-application.service.ts) agenda por projeto e branch. O [diálogo](../../../src/components/Delegation/DelegatedWorkDialog.tsx) já apresenta espera inferida. Ajustar a redação é independente da correção do agendador. A aprovação explícita foi escolhida como condição proposta porque a transição de review para approved já existe e a interface distingue as duas.

## Entregas e sequência

| Onda | Prioridade | IDs | Responsável principal | Saída verificável |
|---|---|---|---|---|
| A · Ordem das delegações | P0 | A01–A08 | Backend e frontend | B só inicia uma vez após aprovação de todos os pré-requisitos e validação da base |
| B · Continuidade | P0 | B01–B05 | Backend | Tentativas obsoletas, reinício e falta de capacidade não duplicam trabalho |
| C · Chat e timeline | P0 | C01–C05 | Backend e frontend | Histórico consistente, envio estável e troca de conversa medida |
| D · Destino e recibos | P1 | D01–D06 | Backend e frontend | Anotação ou revisão chega ao destino escolhido com evidência adequada |
| E · Revisão de código e página | P1 | E01–E05 | Frontend | Intervalos, notas persistentes e resolução explícita |
| F · Git | P1 | F01–F04 | Backend | Menos trabalho redundante sem ocultar mudanças |
| G · Plataformas Git | P2 | G01–G05 | Backend | Contrato de capacidades e piloto de leitura |
| H · Execução remota | P2 | H01–H04 | Backend | Decisão de produto e protótipo isolado, se justificado |
| Q · Integração e entrega | P0/P1 | Q01–Q03 | Qualidade com as duas frentes | Evidências por revisão integrada e decisão de promoção |

### Primeiro ciclo

1. Backend começa por A01, reproduzindo em testes permanentes o defeito e o controle. Em paralelo, as duas frentes avaliam A02. Frontend pode preparar A03 usando o formato legado. Somente A07 pode anunciar a espera garantida.
2. C01 e F01 podem começar sem aguardar A. Reservar horários distintos para medições na mesma máquina. A04 e A05 ficam em sequência com um proprietário único do serviço. B01 e A06 exigem coordenação ao tocar o mesmo módulo.
3. Na primeira demonstração, deixar A em revisão e B aguardando. Abrir outra tarefa independente e confirmar início imediato. Aprovar A duas vezes em paralelo e demonstrar apenas uma partida de B. Reiniciar e conferir a mesma identidade. Repetir com base Git incompatível.
4. Q01 reúne A–C. D e E podem evoluir em paralelo após D01. A integração Q02 exige Q01, D06, E05 e F04. Q03 consolida a decisão, sem publicar. G e H ficam fora do caminho crítico e não bloqueiam correções locais.

### Divisão de trabalho

- **Backend (BE)** é dono de main, db, preload, contratos compartilhados, IPC, MCP, supervisão de processos e migrações. Publica amostras compatíveis antes de mudar os consumidores. Reaproveita os [contratos de execução da 1.6.30](../runtime-1630/CONTRATOS.md), inclusive a consulta de recibo sem reenvio.
- **Frontend (FE)** é a conversa existente **Frontend · Refinamento visual**. Entrega UI e testes de A03, A07, B04, C04, D03, D05, E02, E03, F03, G04 e H03. Participa dos contratos e da revisão conjunta. Preserva o polimento em andamento e a correção de envio em fix/chat-sending-1631. A primeira entrega solicitada é a compatibilidade visual sem dependência de API nova.
- **Qualidade (QA)** é uma responsabilidade compartilhada, coordenada pelo backend. Nenhum terceiro agente é presumido. Cada entrega retorna SHA ou patch, arquivos, checks realmente executados, evidência antes/depois, limitações e rollback. O outro responsável revisa antes da integração.
- Cada frente trabalha em árvore própria. Reservar um escritor por arquivo compartilhado. Em particular, coordenar mudanças de ThreadView, ChangesPanel, de traduções e da camada de delegação. Integrar em cópia limpa, comparar com a main atual e testar o conjunto. Não sobrescrever trabalho local nem incorporar alterações por mera proximidade de arquivo.

### Como ler o controle

Cada linha de [tarefas.csv](tarefas.csv) define um resultado, alvos existentes, esforço, predecessores e verificação. Um traço significa que o trabalho pode começar. O grafo representa dependências técnicas, não a agenda de uma máquina. P corresponde a até meio dia de trabalho focado, M a meio a dois dias, G a dois a quatro dias. As faixas são estimativas para dimensionamento. Dividir tarefas G antes da execução se excederem a estimativa. As ondas G e H incluem decisão ou piloto e não representam suporte completo a todos os serviços.

## Riscos e decisões

| Risco | Prevenção e resposta |
|---|---|
| Bloqueio permanente por dependência inválida | Validar lote, escopo, ciclos e autorização. Explicar impedimento e permitir cancelamento autorizado. |
| Duas partidas após queda ou confirmação atrasada | Persistir reserva e geração, reconciliar o host e suspender repetição incerta. |
| Aprovação sem código integrado | Verificar SHA e ancestralidade na raiz certa. Exigir integração explícita quando faltar código. |
| Mensagens ou notas no destino errado | Vincular prévia ao destinatário e revalidar no main. Nunca escolher outro terminal silenciosamente. |
| UI promete um estado inexistente | Separar dependência observada e decisão do agendador. Oferecer compatibilidade legada. |
| Regressão de desempenho ou medição enviesada | Mesma massa e ambiente, séries pareadas, critérios existentes preservados, falhas e repetições registradas. |
| Mudanças de grande alcance contaminam a estabilização | Pilotos isolados e opcionais. Reversão por lote com preservação de dados e reconciliação de execuções. |

A validação do planejamento cobre caminhos, IDs, dependências, marcos e critérios de aceite. A aprovação funcional depende das execuções descritas no [roteiro](ACEITE.md).
