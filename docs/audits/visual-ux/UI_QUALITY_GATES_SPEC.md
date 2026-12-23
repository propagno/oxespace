# Controle de qualidade por risco

O ponto de partida é concreto. [CI](../../../.github/workflows/ci.yml#L871) roda axe Windows/Linux condicionado por caminhos. A classificação na linha 147 exclui mobile desse gatilho. [Visual](../../../.github/workflows/visual.yml#L7) compara PRs em modo informativo e separa regeneração. [Configuração](../../../playwright.visual.config.ts) separa SO, congela animações e tolera 60 pixels absolutos. O comentário local sobre aguardar baselines não descreve sozinho o workflow remoto. Proteções efetivas de branch não consultadas.

|Destino proposto|Sinal e ação|Proteção contra falso positivo|
|---|---|---|
|Bloquear|Token gerado divergente, papel sem resolução, ciclo novo na base, estado ARIA contraditório, nome funcional ausente, falha reproduzível de teclado ou ação fora de alcance|Comparar base e PR, analisar JSX/AST e DOM renderizado. Excluir SVG decorativo e geometria calculada do lint de apresentação|
|Bloquear|axe grave/crítico confirmado em superfície própria, cenário crítico não atingido ou perda de conteúdo em Android com fonte ampliada|Separar erro de fixture e violação. Repetir em ambiente limpo e exigir evidência manual para widgets excluídos|
|Alertar|Cor ou espaçamento local, !important novo, potencial duplicação, texto longo, aumento de nós ou bytes|Agrupar por componente. Não aplicar limite cego a Monaco, marcas, alinhamento óptico, dimensões derivadas ou tradução|
|Aprovação|Novo papel, nova primitiva, mudança de logo, aumento de orçamento, regravação de golden ou exceção|Design e dono da superfície revisam diff por SO, motivo, expiração e reversão. Autor não aprova sozinho|
|Manual|Tom regional, clareza do risco, leitura real, IME, magnificação, gesto, equivalência funcional, diffs instáveis|QA registra SO, revisão, input, resultado e link. Nunca mascarar a região sob teste|

## Implantação mínima

1. Estender Vitest e ESLint existentes com contratos de interação e verificação de imports. Usar geração npm run tokens apenas em checkout descartável e comparar resultado. Complementar testes design-lint e design-tokens com exceções por propriedade. Considerar Stylelint se parse e manutenção atuais não cobrirem seletores ou cascata.
2. Executar npm run test:a11y, npm run test:visual e npm run verify:bundle após build. Comparar também tempo e bytes com a base no mesmo runner. Manter orçamento versionado, investigar variação acima do ruído entre repetições. Não inferir ganho por redução de CSS isolada.
3. Acrescentar testes Compose de semântica e layout ao CI Android. Rodar perfis extremos por PR e matriz completa noturna. Cobrir também mudanças em recursos compartilhados. Conferir TalkBack e teclado físico em release.
4. Tornar bloqueante primeiro o subconjunto determinístico de S05, S12, S19, S22 e S33 após dez pares de execuções sem divergência espúria, critério piloto proposto. Resto permanece informativo até estabilizar. Não elevar a tolerância global para resolver um caso.
5. Playwright já captura Electron e integra axe. Storybook só se o catálogo interno não permitir isolar estados. Chromatic e Percy exigiriam avaliar upload de imagens, custo e fidelidade do host nativo. Adiar os três. Priorizar fixtures locais revisáveis. [Cenários](VISUAL_TEST_STRATEGY.md) e [contrato](AI_UI_IMPLEMENTATION_CONTRACT.md).
