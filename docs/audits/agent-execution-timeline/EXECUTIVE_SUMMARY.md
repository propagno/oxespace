# Agent Execution Timeline · auditoria do Thread Mode

**Decisão recomendada** — aprovar a Wave 0 para preservar o histórico e limitar exposição de dados. Condicionar a ativação do modelo v3 à comparação com o comportamento atual. Este documento registra a linha de base anterior às mudanças. A [entrega da Wave 0](IMPLEMENTATION_ROADMAP.md#entrega-da-wave-0) descreve a implementação posterior e seus limites.

OxeSpace desktop 1.6.14, 12/12/2026, HEAD destacado sem branch ativa, commit `585f88d7522266339249a00b0f0dd56cfaf09975`. A árvore inicial tinha 20 arquivos modificados e duas entradas não rastreadas. As referências incluem alterações locais, em especial Codex, orquestração, runtime, fila, IPC e contrato compartilhado. O commit isolado não reproduz todas as linhas. Outros diretórios de auditoria apareceram durante o trabalho e ficaram fora do escopo.

## Diagnóstico

**67,9/100** na [rubrica ponderada](MATURITY_SCORECARD.md). **28 gaps** distribuídos em **1 P0, 15 P1, 11 P2 e 1 P3**. A classificação inclui riscos condicionais identificados no registro. Não equivale a 28 falhas reproduzidas em produção.

O Thread Mode consome protocolos estruturados sobre processos CLI. A timeline principal não é uma transcrição de PTY. A perda de significado aparece quando o adapter converte detalhes em texto, o reducer combina entidades por ID insuficiente ou a apresentação classifica nomes e agrupa por posição. O histórico SQLite contém estado útil, mas substitui entradas. A sequência gravada não preserva todas as transições. Portanto, restaurar uma conversa e reproduzir causalmente uma execução têm garantias diferentes.

1. **Integridade primeiro.** Em electron/main/services/conversation/thread-history.ts:440–457, a gravação reduz a lista a 100 arquivos por evento sem registrar o total excluído. O P0 é perda de informação de revisão e histórico. Não há evidência de exclusão dos arquivos do workspace. Testar 101 caminhos antes de ampliar a função.
2. **Autoridade e identidade.** Na função de redução isolada, terminais repetidos geraram novos efeitos propostos e duas chamadas com mesmo ID em turnos distintos foram fundidas. A ocorrência em uso real depende das guardas e dos dados nativos. Aprovação deve permanecer acessível fora do grupo virtualizado, com decisão validada no main.
3. **Diferenças de origem.** Claude usa stream-json e mapeia blocos e resultados de ferramentas, sem delta de argumentos equivalente no contrato comum. Codex usa app-server e pode concluir localmente pela fase final antes do terminal nativo. Antigravity usa ACP, emite aceite com ID local e converte ferramenta cancelada em falha. Não prometer paridade para stdin, retomada, filhos, custos ou revisão sem evidência de capacidade.
4. **Apresentação.** unknown pode parecer concluído, o agrupamento pode esconder a falha de uma leitura, as variantes divergem na ordem e no foco. Há virtualização externa, mas grupos extensos e caches exigem medição. A união atual não modela um ciclo completo de artefato revisável nem toda a semântica de tarefas e canais.
5. **Segurança.** Fan-out do stream, serialização no inspector e exportação e gravação de decisões em melhor esforço exigem testes de escopo e minimização. Não foram comprovados vazamento, bypass de autorização ou XSS.

## Cobertura e limites

- 3/3 providers declarados para Thread desktop, 27/27 discriminantes de ThreadEvent e 43 grupos complementares de semânticas, canais ou ausências. As 70 chaves têm classificação nos quatro modos. Os grupos não são 43 eventos nativos adicionais.
- Rastreamento de código do envio ao reload, inspeção das superfícies visuais e nove máquinas propostas. Os 18 arquivos Vitest selecionados passaram com 228 testes. Quatro sondas locais adicionais caracterizam limites do reducer e do mapa ACP. Há 52 cenários propostos, incluindo os 35 obrigatórios. Eles não foram executados como campanha de aceitação.
- 16/18 dimensões com nota, 90/100 de peso avaliável. Desempenho sob carga e acessibilidade efetiva permanecem sem nota. Sem CLI autenticada, uso interativo de concorrentes, benchmark de 10 mil eventos, medição de contraste, leitor de tela, inspeção visual em dispositivo ou crash real do Electron. O comparativo distingue guias e contratos de observações. Não se certifica o aplicativo mobile ou todo o catálogo externo de CLIs.

## Proposta para aprovação

Preservar adapters, kernel, SQLite, IPC e React. Acrescentar validação e minimização na entrada, identidade composta, journal local sanitizado com cursor e snapshots, transições idempotentes e uma projeção comum aos modos Minimal, Standard, Detailed e Debug. Manter autorização fora da apresentação. A ordem é W0 segurança e baseline, W1 contrato e prova de persistência, W2 ciclo, W3 projeção, W4 design e W5 desempenho em paralelo, W6 corte de recuperação e W7 governança. Iniciar testes em W0. Detalhes e rollback no [roadmap](IMPLEMENTATION_ROADMAP.md).

## Índice dos outros 16 documentos

- [Fluxo real, persistência, segurança e recuperação](CURRENT_ARCHITECTURE.md)
- [Protocolos e diferenças dos adapters](PROVIDER_COMPATIBILITY_MATRIX.md)
- [Eventos, campos, consumo e perdas](EVENT_INVENTORY.md)
- [Visibilidade por modo](EVENT_VISIBILITY_MATRIX.md)
- [Transições e reconciliação](LIFECYCLE_SPECIFICATION.md)
- [Componentes, estilos, scroll e custo](VISUAL_COMPONENT_AUDIT.md)
- [Comparação e fontes públicas](COMPETITIVE_BENCHMARK.md)
- [Registro priorizado](GAP_ANALYSIS.md)
- [Alternativas e fronteiras](TARGET_ARCHITECTURE.md)
- [Proposta v3 e migração](CANONICAL_EVENT_SCHEMA.md)
- [Regras normativas](THREAD_PRESENTATION_SPECIFICATION.md)
- [Tokens e composição](THREAD_DESIGN_SYSTEM.md)
- [Execução, casos e carga](TEST_STRATEGY.md)
- [Waves, critérios e rollback](IMPLEMENTATION_ROADMAP.md)
- [Rubrica e pesos](MATURITY_SCORECARD.md)
- [Gap até aceite e teste](TRACEABILITY_MATRIX.md)
