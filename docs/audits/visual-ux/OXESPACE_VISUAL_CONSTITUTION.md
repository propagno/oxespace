# OxeSpace Visual Constitution

Proposta para aprovação. MUST e MUST NOT são obrigações e proibições. SHOULD e SHOULD NOT indicam preferência com desvio justificável. MAY permite escolha. O prefixo R identifica a regra em [rastreabilidade](UX_TRACEABILITY_MATRIX.md).

| ID | Norma | Justificativa | Exemplo | Validação |
| --- | --- | --- | --- | --- |
| R01 | Identidade MUST respeitar Ramo e esquemas documentados. MUST NOT atribuir simbolismo sem fonte. | Evita versões rivais da marca. | Mandacaru no perfil novo | Conferir DESIGN.md, modo e pixels do perfil limpo |
| R02 | Cores MUST vir do papel semântico disponível. Novos tons MUST NOT ser locais sem justificativa. | Temas invertem contraste. | erro com texto e ícone | Lint de diff e matriz claro/escuro por esquema |
| R03 | Texto MUST seguir escala do contexto e SHOULD distinguir níveis também por peso e ritmo. | Hierarquia sobrevive à ampliação. | H2 abaixo do H1 em preview | Fixture com níveis adjacentes e 200% |
| R04 | Espaço e raio SHOULD usar escala. Borda MUST separar grupos úteis, sombra SHOULD indicar elevação. | Conserva densidade. | linha simples em Settings | Comparar altura e camadas com par existente |
| R05 | Ícone funcional MUST ter nome localizado e específico. Marca MAY manter desenho proprietário. | Distingue controles repetidos. | Detalhes de fonte | Árvore acessível PT e EN |
| R06 | Variante existente MUST ter preferência. Primitivas MUST NOT depender circularmente de composições. | Limita divergência. | Tooltip independente de Dialog | Grafo de imports e testes de foco |
| R07 | Layout MUST preservar controles e caminho de retorno em resize e zoom. | Evita perda de ações. | overflow acessível de abas | Medir retângulos e alcançar último controle |
| R08 | Menu MUST implementar foco, setas, Escape, retorno, estado e colisão conforme papel. SHOULD separar destruição. | Evita becos sem saída. | lista de hunks rolável | 50 itens no canto com teclado |
| R09 | Settings MUST indicar escopo, persistência e consequências. SHOULD agrupar avançado. | Evita alterações acidentais. | descartar rascunho local | Editar, cancelar, falhar e reabrir |
| R10 | Texto redundante MUST NOT permanecer. Labels SHOULD usar termos da localidade e ações específicas. | Acelera leitura. | Descartar alterações | Inspeção PT/EN em menor largura |
| R11 | Ajuda por hover MUST admitir teclado e equivalente por toque. Tooltip MUST ser dispensável e persistir durante travessia quando aplicável. | Baixa visão e ponteiro impreciso. | Escape dispensa só a dica | Traversar, focar e sair sem mover o foco |
| R12 | Popover interativo MUST possuir gatilho acionável, saída e foco previsível. Informações críticas MUST ficar visíveis. | Permite decisão informada. | risco ao aprovar comando | Tab, toque e Escape na camada superior |
| R13 | Controles MUST refletir o estado efetivo e SHOULD preservar escolhas em filtros. | Mantém previsibilidade. | Recolher servidor filtrado | Comparar árvore, conteúdo e aria-expanded |
| R14 | Mobile MUST preservar ações com IME, insets e rotação. Alvos SHOULD oferecer 48 dp em Compose. | Reduz erros motores. | enviar acima do teclado | Dispositivo, TalkBack e medição da área acionável |
| R15 | UI MUST fornecer foco visível, sem obstrução total, nomes e contraste AA aplicável. MUST NOT usar só cor. | Permite execução sem visão de cor. | erro com motivo | axe mais inspeção de Tab e contraste composto |
| R16 | Motion SHOULD explicar transição e MUST respeitar redução. Estados MUST manter sinal estático. | Evita distração. | Ramo estático e status textual | Emular redução e comparar atividade |
| R17 | Feedback MUST distinguir progresso, falha, sucesso e pendência. SHOULD NOT deslocar a ação em curso. | Evita repetição ou aprovação errada. | erro recuperável no turno | Atrasar resposta e injetar falha |
| R18 | Cards MUST delimitar unidade de decisão ou inspeção. Detalhes secundários SHOULD abrir sob demanda. | Protege espaço de trabalho. | schema no detalhe da tool | Rever primeiro viewport e acesso ao JSON |
| R19 | Mudança visual MUST ter prova nos temas afetados e teste de interação. Baselines MUST NOT ser regravadas sem revisão. | Impede normalização de regressões. | diff por SO | Repetir captura duas vezes com dados fixos |
| R20 | Exceções MUST registrar regra, responsável, motivo e expiração. Agentes MUST consultar contrato por tarefa. | Reduz deriva. | exceção temporária para canvas | Revisar PR e vencimentos |
| R21 | Listas SHOULD limitar montagem conforme medição. Mudanças MUST preservar âncora e respeitar orçamento do projeto. | Evita travamentos. | timeline longa | Trace com carga fixa e comparação pareada |
| R22 | Documentação normativa MUST corresponder ao comportamento aprovado. Catálogo SHOULD derivar de fontes executáveis. | Evita recomendações obsoletas. | default exportado | Comparar catálogo e perfil novo em CI |
