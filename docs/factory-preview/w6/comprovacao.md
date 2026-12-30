# O que foi comprovado na W6

**A nota 9,5 continua sem comprovação.** A [rubrica](../../plans/factory-w6-ux-ui.md) exige dois revisores e oito sessões. Na W6, a [ficha de revisão](avaliacao.csv) tem 0 de 80 notas preenchidas e o [registro de sessões](sessoes.csv) tem 0 de 8 participantes com respostas. Sem essas observações, não há como afirmar que 7 de 8 pessoas reconheceram o bloqueio em cinco segundos ou que 46 de 48 tarefas foram concluídas sem ajuda.

## Repetição local

O [registro de verificação](verificacao.json) contém a saída dos comandos, versões, hashes SHA-256 e diferenças de pixels. A execução usou alterações locais sobre 5a8cd428b e cópias temporárias dos contratos canônicos. Os comandos de reprodução estão no [relatório da W6](README.md) e no campo `repeticao.tests` do registro.

| Verificação | Resultado | Alcance |
| --- | --- | --- |
| Electron | 600 de 600 em 124,86 s | Seleção de nove arquivos, incluindo regressões de áreas vizinhas |
| Matriz | 108 de 108 | Nove cenários, três larguras, dois idiomas e dois modos. Mede largura dos elementos inspecionados |
| Fluxo | Passou com 1, 4 e 12 verificações | Amostragem de conexões SVG e posições após troca de estado |
| Teclado e axe | Passaram nas quatro combinações do script de preview | Inclui foco e 20 ciclos de abrir e fechar por combinação. Leitor de tela continua pendente |
| Bundle | 283 kB de 299 kB | Verificação dos arquivos já compilados |

As capturas foram gravadas em diretório temporário. Das 20 reproduzidas, 19 tiveram o mesmo SHA-256. A [imagem original](ciPending-1280-en-dark.png) e a [repetição](ciPending-1280-en-dark-repeticao.png) de CI em inglês no modo escuro diferiram em 11 de 1.024.000 pixels RGBA, entre x 904–905 e y 506–656, com origem no canto superior esquerdo. A causa não foi determinada. As duas imagens comparativas [anterior](before.png) e [W6](after.png) pertencem ao benchmark anterior e ficaram fora dessas 20.

## Evidências anteriores

O teste de retorno ao Chat passou em 12,7 s na rodada anterior. O registro conserva esse resultado separado. Não houve nova execução do E2E, da compilação ou das suítes gerais nesta conferência.

O recálculo das [20 amostras por versão](timings.json) confirmou dois aumentos superiores a 10%. A mediana de fechamento foi de 34 para 50 ms (+47,1%) e o p95 da rajada foi de 95 para 112 ms (+17,9%). São tempos do renderer de teste com Playwright. O comparativo não mede a compreensão da interface por uma pessoa.
