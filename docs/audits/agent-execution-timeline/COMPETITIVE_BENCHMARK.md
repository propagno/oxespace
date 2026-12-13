# Referências e limites da comparação

Consulta em 12/12/2026. D representa comportamento documentado no produto ou guia. C representa contrato público, sem inferir interface. ? significa não verificável nas fontes consultadas, inclusive quando um recurso pode existir. – significa não aplicável à camada. Nenhum produto externo foi operado. Referências vivas, sem garantia de equivalência à versão da CLI instalada. Os juízos da última coluna comparam a capacidade indicada, sem ranking de produto.

## Fontes por coluna

- A · Google Antigravity. [Políticas do agente](https://antigravity.google/docs/settings/) e [revisão de artefatos](https://antigravity.google/docs/artifact-review/) distinguem revisão de plano, diff e política de execução no terminal. Não transferir essas garantias para o ACP.
- D · Claude Desktop. [Cowork](https://support.claude.com/en/articles/14128542-let-claude-use-your-computer-in-cowork) pede consentimento para uso da tela por sessão. [Artefatos no Claude](https://support.claude.com/en/articles/17153992-what-are-artifacts-and-how-do-i-use-them) são uma superfície de conteúdo. Não equivale a conceder Bash.
- L · Claude Code. [Uso programático](https://code.claude.com/docs/en/headless) distingue resultado, streaming JSON, mensagens de filhos, custo e trabalho em segundo plano. A CLI permite retomar sessão e controlar ferramentas.
- X · Codex. [App Server](https://developers.openai.com/codex/app-server/) e [contrato no repositório](https://github.com/openai/codex/blob/main/codex-rs/app-server/README.md) separam thread, turn, item, aprovação e recuperação de itens em aberto. Não concluir a execução só pela última fala.
- O · OpenCode. [API pública](https://opencode.ai/docs/build/api) separa enfileiramento de mensagem, espera e sessão, expõe início e fim do shell com saída combinada. Não inventar canais separados.
- R · Cursor. [Guia da equipe do Cursor](https://cursor.com/blog/agent-best-practices) documenta pergunta, plano revisável, busca, edição e terminal. As rotas antigas de documentação de Agent redirecionaram para outro produto nesta consulta e foram excluídas. A [versão 2.4](https://cursor.com/changelog/2-4) também registra subagentes, permissões e painel de diff.
- V · Vercel [AI SDK UI](https://ai-sdk.dev/docs/ai-sdk-ui/stream-protocol) especifica partes de texto, entrada incremental, aprovação por ID, saída, erros, fim de step e mensagem. É referência de protocolo, sem impor sua persistência.

| Capacidade | A | D | L | X | O | R | V | OxeSpace e motivo |
|---|---|---|---|---|---|---|---|---|
| Thread | ? | ? | C | C | C | D | C | Equivalente na organização conversacional |
| Solicitação | ? | ? | C | C | C | D | C | Equivalente para texto |
| Processamento | ? | ? | D | C | C | ? | C | Parcial, sinais locais e nativos |
| Intermediárias | ? | ? | C | C | ? | ? | C | Parcial, fase perdida |
| Agrupamento | ? | ? | ? | ? | ? | ? | – | Não verificável entre produtos |
| Ferramentas | D | ? | C | C | C | D | C | Inconsistente, cancelamento e detalhe |
| Terminal | D | ? | D | C | C | D | – | Parcial, sem contrato geral de stdin |
| Diff | D | ? | ? | C | ? | D | – | Parcial, verificar autoria |
| Plano | D | ? | ? | C | ? | D | – | Parcial, estados restritos |
| Subagente | ? | ? | C | C | ? | D | – | Parcial, depende do vínculo |
| Aprovação | D | D | D | C | C | D | C | Parcial, alcance ao rolar |
| Artefato revisável | D | D | ? | ? | ? | ? | – | Ausente como ciclo independente na união |
| Erro | ? | ? | C | C | C | ? | C | Parcial, falha e cancelamento |
| Streaming | ? | ? | C | C | ? | ? | C | Parcial, argumentos e limites |
| Scroll | ? | ? | ? | ? | ? | ? | – | Não verificável entre produtos |
| Histórico | ? | ? | D | C | C | ? | – | Equivalente para consultar conversas |
| Persistência integral de transições | ? | ? | ? | ? | ? | ? | – | Não verificável externamente, local parcial |
| Cancelamento | ? | D | ? | C | ? | D | ? | Inconsistente por entidade |
| Retomada | ? | ? | D | C | C | ? | – | Parcial, depende da sessão |
| Resultado final | D | D | C | C | C | D | C | Parcial, terminal antecipável |

Evidência local em [adapters](PROVIDER_COMPATIBILITY_MATRIX.md), [componentes](VISUAL_COMPONENT_AUDIT.md) e [gaps](GAP_ANALYSIS.md). Equivalente indica apenas presença funcional no recorte, sem inferir fidelidade visual. Nenhuma superioridade demonstrada. Recomendações derivadas são separar ACK de resultado, conservar a identidade da chamada, representar revisão como pedido vinculado e manter o resumo navegável mesmo sem stream detalhado.
