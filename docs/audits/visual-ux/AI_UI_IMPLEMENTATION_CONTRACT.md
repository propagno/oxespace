# AI UI Implementation Contract

Contrato local para alterações de interface. A PR é o registro de decisão. O agente entrega o seguinte roteiro preenchido com caminhos, resultados e lacunas.

1. Identificar a superfície e o fluxo equivalente em DESIGN.md e no [mapa](VISUAL_SURFACE_INVENTORY.md).
2. Consultar exports em src/ui e [inventário](COMPONENT_INVENTORY.md).
3. Resolver papéis no tema ativo e inverso com o [mapa de tokens](DESIGN_TOKEN_AUDIT.md).
4. Localizar composição equivalente e comparar comportamento, inclusive atalhos.
5. Reutilizar o menor contrato suficiente.
6. Para criar componente, documentar incompatibilidade de props, consumidores, dono e retirada da alternativa antiga.
7. Classificar cada string, localizar PT/EN e testar expansão. Preservar decisão crítica.
8. Escolher ajuda pelo [contrato de divulgação](PROGRESSIVE_DISCLOSURE_SPEC.md).
9. Completar a [matriz de estados](COMPONENT_STATE_MATRIX.md) e testar falha e recuperação.
10. Conferir shell mínimo, amplo, teclado e touch. Indicar se há superfície homóloga Compose.
11. Registrar nomes, ordem, foco, contraste, leitor e exceções de automação.
12. Executar [gates](UI_QUALITY_GATES_SPEC.md) e anexar antes/depois por SO, cenário, esquema e escala.
13. Mapear R01–R22 aplicáveis e registrar desvios. Ausência de evidência fica pendente.

## Entrega enxuta

AGENTS.md, CLAUDE.md e o modelo de PR apontam para as regras. Para consultar o catálogo local, execute `npm run ui:catalog` e selecione um ID com `npm run ui:catalog -- InfoHint`, `npm run ui:catalog -- R11` ou `npm run ui:catalog -- S09`. O índice lê exports nomeados da UI, regras e cenários diretamente das respectivas fontes. Tokens são referências do módulo CSS, não uma garantia de uso em cada variante. Para ícones consulte src/ui/icons. Não embutir inventário nem screenshots em todos os prompts.

Para consulta local começar por busca exata de símbolo e caminho. O cliente em electron/main/services/mcp.service.ts:420–448 já lista e lê recursos, o que não comprova publicação pelo servidor próprio. Propor índice somente leitura por revisão, com URIs oxespace://design/index, /component/{id}, /rule/{id} e /scenario/{id}. Responder com assinatura, estados, tokens, exemplo testado e links relativos, limitando tamanho e aceitando só IDs da lista pública. Excluir logs, perfis e credenciais. Testar revisão obsoleta, ID inválido e indisponibilidade com fallback local. Só publicar após medir uso. Para catálogo de tools, a regra consultada não implica permissão de execução.
