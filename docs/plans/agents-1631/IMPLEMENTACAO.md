# Implementação pós-1.6.30 · Registro da integração local

Trabalho em `fix/agents-1631`, base `a40bc0c91`. Frontend e backend compartilham a mesma árvore nesta rodada. [Plano original](README.md) · [Escopo detalhado](tarefas.csv) · [Mapa de envio](DESTINOS.md).

## Comportamentos implementados

- **A01–A05, A07**. A ordem dos itens no lote não limita referências. Antes de criar tarefas, o MCP procura duplicatas, ciclos, autorreferência e referências externas inválidas. A saída segue a ordem original. A criação individual verifica o mesmo escopo. Um lote válido ainda pode ter execução parcial se o Git ou uma autorização falhar depois do planejamento. Repetir a mesma chave e intenção evita nova tarefa.
- **A06**. `dependsOn` exige aprovação de cada antecessor. Para exigir código, declarar também `codeDependencies`, subconjunto dos mesmos IDs ou chaves. A aprovação captura o SHA somente em uma worktree limpa, no projeto e na branch esperados. O provisionador verifica ancestralidade na base planejada e no checkout efetivo. A aprovação de um relatório sem commit continua possível. Quando o código não está disponível, B permanece retida por revisão. Cancelar B e criar outra tarefa com base já integrada e nova chave. Não há merge automático nem mudança implícita da base.
- **B02–B04, parciais**. O serviço persiste a espera no payload atual. O limite global de esperas é 12. Esperas não ocupam as quatro vagas de execução por projeto nem as 12 globais. A reserva usa transação imediata. O trabalho externo começa depois do commit. A fila é local ao serviço e reavalia mudanças, com temporizador apenas se faltar capacidade. A área de trabalho não recupera autorização automaticamente ao reiniciar. Reconectar explicitamente revalida a origem. O estado de tarefas antigas permanece factual. Não há migração destrutiva nem reinício de processos por leitura do painel.
- **C02–C04, parciais**. O renderer recusa eventos com a mesma revisão já aplicada e mantém atualizações puramente de metadados. A linha do usuário contém o estado de envio e preserva sua identidade, com teste no Chat.
- **D01–D03 e D05, via terminal**. A seleção e a colagem usam a identidade do PTY. O Code mantém as notas mesmo depois de colar. O caminho de aprovação da delegação não concede outras permissões.

### Exemplo de dependência de código

```json
{
  "key": "quality",
  "title": "Verificar integração",
  "tasks": [
    { "key": "test", "title": "Testar", "prompt": "Verificar a alteração aprovada", "dependsOn": ["change"], "codeDependencies": ["change"] },
    { "key": "change", "title": "Implementar", "prompt": "Preparar a alteração para revisão" }
  ]
}
```

Esse exemplo ilustra a retenção quando a base original ainda não inclui o resultado. Para executar a revisão de uma alteração nova, crie a tarefa de código com base explícita que contenha a entrega já aprovada. Uma dependência apenas lógica não transfere arquivos.

## Questões abertas de qualificação

1. **A08, B01–B05 e Q01.** A validação de serviço usa Git e SQLite reais com provedores simulados. Completar a matriz de falhas entre criação, recibo e cancelamento, esgotamento global, troca de PID, perda do dono e encerramento sob carga. Ainda não há um índice reverso por antecessor. A fila percorre no máximo 12 tickets. A implementação não publica tentativa ou recibo quando não há informação persistida que os comprove.
2. **C01, C05.** Repetir cenários pareados de histórico, galeria, alternância e painel de terminal com as mesmas massas. Os testes opcionais de inferência com sessões reais requerem a assinatura do provedor. Não inferir ganhos de desempenho dos testes funcionais.
3. **D04–F04 e Q02.** Unificar os recibos por lote, conferir a geração do agente e a privacidade dos dados, acrescentar intervalos de revisão, reancoragem e resolução. Depois medir a reutilização de leituras Git.
4. **G, H e Q03.** Validar capacidades de outros provedores e host remoto como pilotos independentes. A qualificação local não promove a versão.

## Reversão

As mudanças permanecem na worktree de desenvolvimento. Na avaliação com perfil temporário, cancelar esperas antes de trocar de binário. Preservar o banco e as worktrees existentes. Clientes anteriores não conhecem a nova projeção de espera e podem interpretar a preparação como interrompida. Em caso de falha, conferir a execução e a branch antes de qualquer reenvio manual.

## Evidências de 28/12/2026 no Windows

| Verificação | Resultado observado |
|---|---|
| Teste de delegação original | Duas falhas quando A iniciava ou estava bloqueada. O controle independente passou. Após a correção passaram os três cenários. |
| Reinício | Dependente sem execução após reabertura e aprovação. O serviço iniciou uma única vez após adoção explícita. |
| Código necessário | Passaram os três cenários de base correta, divergência e worktree suja. |
| Capacidade | Um teste integrado não encontrou a quinta espera por capacidade. A causa não foi isolada. Quatro repetições dirigidas e a regressão posterior passaram com os mesmos limites. Conservar a ocorrência na triagem. |
| Timeline | O teste de atualização com revisão repetida falhou antes da correção e passou depois. |
| Regressão integrada | 191 testes passaram, dois opcionais de retomada com Codex e Claude não foram executados. 20 arquivos selecionados, um deles inteiramente opcional. |
| Interface Electron | Quatro testes passaram em um worker, incluindo continuidade de delegação, digitação, conclusão e confirmação atrasada em dois temas e idiomas. |
| Dependências nativas | Módulos do Electron verificados para ABI 149. |
| Build e bundle | Build de produção aprovado. Inicialização do renderer em 1.132 kB de um limite de 1.600 kB. |
| Contrato MCP | Permanecem 86 ferramentas e 156 vínculos. Dois descritores ganharam o campo opcional de requisito de código. As 20 consultas de referência preservaram o primeiro resultado. |
| TypeScript | Verificações principal e E2E passaram novamente sobre a árvore integrada. |
| Análise estática | Lint completo passou com 328 avisos. Verificação posterior dos arquivos de código alterados passou com 18 avisos. Não somar as duas contagens. |

### Estabilidade visual do envio

| Condição | Quadros | Ausências | Deslocamento máximo observado | P95 do intervalo de quadros na digitação | Âncora de leitura |
|---|---:|---:|---:|---:|---:|
| Inglês, escuro, 1.280 px | 106 | 0 | 0,640625 px | 19 ms | 0 px |
| Português, claro, 1.040 px | 104 | 0 | 0,640625 px | 18 ms | 0 px |

No cenário separado de rolagem, o final da conversa permaneceu visível durante os 134 quadros de digitação e os 106 de conclusão. As medidas são locais e usam fixtures. Não equivalem a um ensaio de oito horas ou a uma comparação controlada de memória, CPU e velocidade entre versões.

### Reprodução

Na raiz da worktree, instalar dependências conforme CONTRIBUTING. Usar um perfil isolado e serializar os testes com o build. A lista exata de arquivos da regressão acompanha o log no pacote.

```powershell
npm run verify:native
npm run typecheck
npm run lint
npm run build
npm run test:e2e -- e2e/delegation-worktree-continuity.spec.ts e2e/thread-jitter.spec.ts --workers=1
```
