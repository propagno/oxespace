# OXESpace · Base do redesign e contratos da W0

A W0 registrou a interface existente e adicionou um teste de navegação. Não houve alteração do produto. A avaliação anterior de 8,0/10 é uma estimativa. A nova nota continua em aberto até a medição com pessoas e a validação das condições de aceite.

## Situação por etapa

| Etapa | Situação | Entrega e limite |
| --- | --- | --- |
| 1 · Base | Concluída no recorte | 713 arquivos de produto e 28 de apoio com família, roteiro, prioridade de investigação e hash. Os 711 originais continuam presentes. Entraram os dois arquivos da Central de sessões e três arquivos de apoio. |
| 2 · Medição | Parcial | Roteiros preparados. Ensaios automatizados cobrem partes de T1 a T4. Não há observações de participantes, medição de tempo humano, PR real nem ensaio de aparelho físico. |
| 3 · Estados | Contrato visual definido | A identidade do destino e os estados de falha e retorno seguem os limites abaixo. Não há extensão de IPC, autorização ou provedor. |
| 4 · Composição | Direção documentada | O catálogo e as capturas do aplicativo são a referência antes da W1. As propostas visuais abaixo ainda precisam de implementação e comparação. |
| 19 · Android | Triagem concluída | 348 pares únicos em 12 lotes, com fila de revisão por família. A aprovação visual dos pares é a etapa 22. |

Base 1.6.31 em `ui/redesign-next`, commit `ba8094bb85d6a73727eca2fc32706ede5e1c82ed`, com o trabalho local do pacote Studio. A reversibilidade do patch anterior foi conferida sem aplicá-lo. O inventário reúne o recorte anterior, os arquivos do patch, o novo teste, componentes TSX, CSS do renderer e Kotlin com Compose no aplicativo. É uma lista de inspeção. Um hash não prova funcionamento.

## Roteiros e evidências

| Tarefa | Evidência desta rodada | O que falta medir |
| --- | --- | --- |
| T1 · Encontrar a decisão | O novo teste de seis sessões abre a única conversa pendente, verifica comando, repositório, branch e risco, fecha a fila com Escape e volta ao texto inicial. Quando a fonte remove o pedido, a Central deixa de exibi-lo. Não houve nova mensagem nem resposta aos dois canais de decisão instrumentados. | Medir os 15 segundos com usuários. Simular expiração explícita, geração nova, resposta concorrente, resolução e notificação tardia. Remoção da pendência na fonte não distingue a causa. |
| T2 · Comparar | Histórico, troca de lados, alinhamento, exclusão de respostas incompletas e preservação do rascunho foram exercitados. | Testar nova resposta durante a leitura, seleção de texto, mídia e retorno pelo leitor de tela. |
| T3 · Revisar | PR simulada com troca de painel, verificações, arquivo e rascunho. | Revisão autorizada em leitura em provedor real e mudança de revisão durante seleção multilinha. |
| T4 · Alternar modos | Desktop, catálogo, abertura, CSV, recursos, Query, Browser e testes de escolha e roteamento do terminal. | Dez alternâncias contínuas com o mesmo trabalho em curso e terminal isolado. Conferir uma segunda janela e dois projetos. |
| T5 · Retomar | Inspeção de referências Android existentes. Nenhum aparelho físico foi usado. | Pareamento de teste autorizado, teclado, TalkBack, perda de conexão, decisão atendida no outro dispositivo e recuperação. |

Para medir a base, preservar a revisão de partida. Usar cinco participantes e registrar 25 execuções independentes por versão, alternando a ordem das versões. Iniciar o tempo quando o enunciado estiver disponível. Encerrar ao comprovar o resultado e a preservação do contexto. Registrar ajuda, erros e o destino que a pessoa acredita ter escolhido. O tempo de Playwright inclui inicialização e encerramento do Electron e não mede a descoberta da ação. Repetir com a candidata. Não misturar dados de diferentes versões no mesmo placar.

## Contrato de interação

| Superfície e fonte | Identidade e apresentação | Ação, exceção e retorno |
| --- | --- | --- |
| Central · `ThreadWorkCenter.tsx` e `threadNavigationStatus.ts` | Identificar projeto e conversa. Agrupar pela atividade real e separar seleção de execução. A origem atual é a lista carregada. Trabalho em segundo plano mantém o estado em andamento. | Abrir a conversa ou o lado permitido. Não listar projeto oculto, órfão ou conversa arquivada. Se a origem sumir, atualizar a lista sem selecionar outra. Ao fechar a Central, devolver foco à origem. |
| Fila do Chat · `shared/types/thread.ts` | `ThreadPendingRequestSummary` fornece workspace, conversa, solicitação e geração. Confirmar workspace antes da navegação. Usar o comando e impacto somente quando informados. | Enviar a resposta somente por ação explícita com threadId, requestId e generation. Revalidar quando a fonte mudar. Não deduzir risco baixo de um campo ausente. |
| Aprovações globais · `shared/types/approvals.ts` e `approvals.store.ts` | A chave da resposta é id e geração. O solicitante identifica agente, MCP ou app. Um prefixo de conversa ou painel identifica a origem, não necessariamente o mesmo pedido da fila do Chat. | Manter atraso, confirmação crítica, negação e regras do main. Bloquear duplicação durante envio. Resposta tardia pertence à geração antiga. Se expirou ou foi resolvida em outro local, atualizar e explicar sem reaplicar a decisão. |
| Terminal · `src/lib/sendToAgent.ts` | Fixar workspace, painel e sessionId. Conferir assinatura do painel ao voltar do seletor. Rótulos idênticos exigem identificação adicional. | Cancelado preserva o texto. Destino alterado exige nova escolha. Colado significa inserção no terminal. Incerto exige conferir o terminal antes de tentar novamente. Nunca enviar Enter automaticamente. |
| Host · dados de execução | O resumo de pendência do Chat não contém identificador de host verificável. Nome do projeto, caminho e variável de ambiente não provam destino local ou SSH. | Não rotular como local por ausência de dados. Antes de agregar destinos remotos, exigir associação autorizada entre contexto, host e sessão no serviço de origem. Até lá, mostrar a origem disponível separadamente. |
| Revisão · `ReviewPullRequest.tsx` e `changesModel.ts` | Considerar repositório, branch, provedor, PR e revisão. Diferenciar provedor indisponível, acesso ausente, PR inexistente e verificação pendente. | Abrir e revisar apenas ações suportadas. Se o arquivo ou revisão mudar, invalidar a seleção obsoleta com aviso. Se a revisão continuar válida, restaurar seleção e foco. |
| Android · `RequestScreen.kt` | Preservar o par requestId e generation no contexto da conexão correta. O resumo IPC do Chat não é o protocolo móvel. | Ao reconectar, consultar a autoridade antes de permitir nova decisão. Preservar o rascunho. Não inferir aceitação por perda de conexão. |

**Dependências a resolver antes de ampliar a Central.** A ligação entre filas precisa de uma chave comum de solicitação documentada pela origem. Identidade do solicitante, tempo e título não bastam. Ações entre hosts precisam de identidade de destino verificável. Na ausência de um desses contratos, manter origens separadas e limitar a navegação ao escopo conhecido. Não criar nova via de resposta no renderer.

## Direção visual para a W1

| Família | Base observada | Mudança proposta e aceite |
| --- | --- | --- |
| Nova conversa | A linha inferior reúne modo, projeto, agente, isolamento, permissão, histórico, modelo e envio. | Priorizar campo, destino, permissão e envio. Agrupar opções de menor uso quando faltar largura, com acesso por foco e nome. Conferir 100%, 150% e 200% sem corte ou salto. |
| Sidebar e Central | A linha mostra título, provedor, projeto e data. No botão da Central, os números de atenção e execução aparecem próximos. | Manter título em uma linha na sidebar. Distinguir as duas contagens em repouso sem depender de cor. Não repetir a branch. Exibir ações laterais por foco e ponteiro. |
| Decisão | Em 960 px a confirmação aparece acima do compositor. O cartão mostra o comando, escopo, risco e as ações. | Conservar os fatos essenciais e a opção segura acessível. Separar decisões do envio de mensagem. Comandos extensos rolam localmente. Escape não resolve a solicitação. |
| Diálogos e dados | CSV e recursos passaram nos cenários estreitos e largos. | Reusar cabeçalhos, navegação e rolagem local testados. Manter rótulos completos, números tabulares e ações de teclado. Alterar o primitivo só quando o desvio for reproduzível em mais de uma superfície. |
| Catálogo | 13 esquemas em dois modos, duas superfícies e duas densidades. O ensaio verifica presença e diferença de cores de texto e fundo. | Medir contraste e foco explicitamente. Manter tokens semânticos, Ramo e ícones originais. Preservar o verde de ação e seleção, estados com texto, navegação imediata e preferência de movimento reduzido. |

O primeiro comparativo da W1 deve repetir a abertura, a Central e a aprovação a 960 e 1.440 px antes de ampliar o alcance. Os exemplos atuais estão na galeria da W0. Repetir as cenas nas condições de origem e anexar evidência das interações. A matriz completa de 192 registros continua pendente.

## Android

A inspeção de integridade conferiu os hashes, dimensões, totais de pixels alterados e linhas inicial e final de cada par contra o manifesto anterior. A captura de acessibilidade com fonte 2× inclui uma legenda gerada pelo Paparazzi na metade direita. A comparação dessa área identifica mudança de imagem e precisa de avaliação com leitor de tela.

- 348 pares, 59 estados normalizados e dez famílias. Há 192 pares de escala padrão e 156 ampliados. Dois testes sem variante explícita preservam a indicação de padrão do teste.
- A legenda mudou em 52 pares ampliados, dos quais 32 são de canais, 12 de agentes e oito de tarefas. Em canais, conferir o aviso de somente leitura ao rolar. Em agentes e tarefas, verificar se o título e o risco são associados ao item correto.
- Ordem 1 reúne 53 pares de decisão ou com variação próxima da borda inferior em famílias sensíveis com fonte ampliada. Ordem 2 reúne 211 pares e ordem 3 reúne 84. Avaliar também os 52 casos de legenda alterada. A ordem indica prioridade de inspeção e não gravidade de defeito.
- O indicador inferior considera os últimos 5% da altura. Em 129 pares há diferenças nessa faixa. Seis pares mudaram em todos os pixels. No par 300, o fundo mudou de tom sem deslocamento evidente dos controles. Uma porcentagem alta isolada não prova regressão.
- Cinco pares foram inspecionados individualmente e comentados na galeria. Todos os pares seguem pendentes de decisão formal. As referências originais permaneceram intactas. Os 44 casos divergentes da execução antiga são resultados de testes e não correspondem a 44 imagens individuais.

## Verificações desta rodada

- 21 cenários E2E distintos aprovados em três execuções finais com um worker. Oito cobriram aparências do desktop, um percorreu 104 combinações no catálogo, dois verificaram o leitor, dois a PR simulada, dois a navegação de seis sessões, dois a abertura, dois o CSV e dois o uso de recursos.
- A primeira versão do novo ensaio procurava o nome interno da aprovação. A segunda incluía a criação da conversa na contagem de novos envios. O ensaio final usa o nome visível em cada idioma, verifica a mensagem inicial e exige contagens idênticas ao retornar. Não houve alteração nas proteções do produto.
- 19 testes passaram em cinco arquivos de interface e roteamento. TypeScript de E2E, ESLint do novo teste e verificação de espaços pelo Git passaram.
- 22 capturas repetidas nas mesmas dimensões da galeria anterior. Dezesseis imagens idênticas e seis diferenças em abertura, PR, Query e Browser. Na abertura escura, 125.240 dos 133.085 pixels alterados variam um nível por canal no máximo. Investigar estabilização de estado e captura antes de aceitar novas referências. Nenhuma tolerância foi modificada.
- Os testes usaram o build local existente e dados sintéticos. Nesta etapa não houve nova compilação, suítes gerais completas, ensaio de provedor real, testes Android novos ou validação física. A W0 técnica não substitui o aceite das pessoas nem a autorização de integração.
