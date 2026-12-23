# Ajuda contextual e expansão

## Quatro caminhos no renderer

Leitura estática. As verificações de uso abaixo são critérios propostos. Não inferir suporte assistivo a partir do nome do componente.

|Mecanismo|Evidência e função|Decisão|
|---|---|---|
|TitleTooltips|src/ui/TitleTooltips.tsx:5–10,113–146,181. Título nativo retirado temporariamente. Espera 400 ms, ignora toque direto, sai no pointerout ou tecla diferente de Tab. Calcula lado e limita posição. Exclui xterm, iframe e webview.|Manter como compatibilidade para truncamento. O título isolado pode deixar de nomear o controle durante o foco. Não depender dele. Permitir atravessar até a dica sem perdê-la.|
|Tooltip|src/ui/Overlay.tsx:427–469. Provider 400 ms e intervalo 300 ms. No diálogo o foco chama preventDefault.|Preferir para atalhos complementares. Testar em diálogo com Tab, pois o comportamento difere. A dica não substitui o nome.|
|InfoHint|src/ui/InfoHint.tsx:38–68. CircleAlert, 290 px, abre em 110 ms e fecha em 80 ms. Descrição oculta vinculada. src/components/Media/FloatingHoverCard.tsx:128–183 reposiciona em scroll e resize, aceita entrada do mouse no portal e foco no gatilho.|Corrigir nome genérico em inglês. O clique só impede propagação. Não há toggle por toque nem Escape explícitos nesse par. Para explicação persistente reutilizar Popover, conservando a descrição curta e evitando controles duplicados dentro do span oculto.|
|Popover|src/ui/Overlay.tsx:199–221. Âncora com lado, alinhamento e distância.|Preferir para exemplo, link, interação ou toque explícito. Nome contextual, Escape fecha só o nível mais interno e devolve foco. Em largura insuficiente, diálogo rolável.|
|ViewportTooltip|src/components/common/ViewportTooltip.tsx e tests/integration/ViewportTooltip.test.tsx|Manter especializado até comparar colisão, foco e portais. Não abrir nova implementação sem demonstrar necessidade.|

## Política de escolha

1. O usuário pode perder trabalho, conceder acesso, incorrer em custo ou escolher escopo errado? Mostrar consequência e alvo na própria decisão. Aprovação de agente deve exibir operação e recurso antes de permitir.
2. Sem o texto o preenchimento falha? Usar instrução inline ligada por aria-describedby. Erro persistente junto ao campo com correção. Preservar valor.
3. É opcional e cabe numa frase sem link? Dica em hover e foco. Em toque, acesso explícito por botão de ajuda quando houver informação adicional. Não interceptar a primeira ativação da ação original.
4. Exemplos, dependências ou conteúdo interativo pedem popover. Registros, schemas e diagnóstico pedem expansão no fluxo com aria-expanded. Guias extensos ficam em documentação com link específico.
5. No primeiro uso oferecer orientação dispensável e recuperável. Não esconder comandos frequentes a cada visita. Persistir preferência por escopo sem reabrir grupos recolhidos durante uma busca.

## Verificação

Testar quatro cantos, ponteiro lento, Tab e Shift+Tab, Escape, zoom de 200%, toque e leitor. Abertura por foco deve ser previsível mesmo em modal. Usar 400 ms como ponto de partida comum para ponteiro, abertura imediata por acionamento. Cancelar timer ao desmontar. Enquanto ponteiro ou foco estiver no conjunto, manter visível e dispensável. Reposicionar após tradução, rolagem, resize ou teclado. Nenhum link em role tooltip. O nome permanece idêntico antes, durante e depois. Confirmar com [matriz](COMPONENT_STATE_MATRIX.md).
