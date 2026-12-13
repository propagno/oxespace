# Linguagem de produto

[Corpus localizado](data/copy.tsv) e [conteúdo JSX e Compose](data/inline-copy.tsv) têm uma classificação preliminar por chave, atributo e léxico, disponível em [inventory.cjs](data/inventory.cjs). Cada linha é uma unidade para revisão. A coluna de tratamento não autoriza remoções automáticas. A mesma string pode cumprir funções distintas. Expressões de runtime, mensagens livres de agentes, respostas externas e textos compostos exigem a instância renderizada. Contagem de chaves não equivale à de textos simultaneamente visíveis.

O inventário contém 9.769 posições de chave nos oito domínios JSON e 384 posições de strings simples no XML Android gerado, total de 10.153 linhas. A fonte de edição para Android é shared/locales/{idioma}/mobile.json, conforme cabeçalho de mobile/android/app/src/main/res/values/strings.xml:2–3. Não somar o derivado como texto exclusivo. Há ainda 3.391 indícios de texto ou expressão inline. Sete posições sem valor pt-BR e 308 sem valor en exigem comparação por família de plural antes de concluir omissão. Por exemplo, code.panels.changesCount_many não precisa ter a mesma chave literal em inglês.

## Revisão editorial dirigida

|Origem em shared/locales/pt-BR/settings.json|Diagnóstico|Proposta a validar|
|---|---|---|
|4–5, “Buscar nas configurações” e “Encontrar uma configuração”|Nome acessível e placeholder coexistem. Não é duplicação visual comprovada.|Manter nome. Placeholder pode dar exemplo pesquisável como “Tema, terminal, atalhos”.|
|27, “Celular e dispositivos” e “Celulares e dispositivos pareados”|O segundo pouco acrescenta se já houver indicação de pareamento.|Se exibidos juntos, manter “Dispositivos” e usar “Parear celular” como ação. Preservar sinônimos no índice.|
|39–44, “Se salvar falhar, fique aqui para ver o erro e tentar de novo.”|Explica falha hipotética durante escolha de saída.|“Descartar elimina as alterações não salvas deste workspace.” Manter Ficar, Descartar e Salvar e continuar. Na falha, “Não foi possível salvar. Tente novamente.” Acrescentar causa conhecida.|
|73 e 113, “Versão, downloads e instalação”|Igualdade no catálogo não comprova repetição na mesma tela.|Conferir rotas ativas antes de unificar. Diferenciar “Sobre” e “Atualizações” pelo destino.|
|152, descrição de aparência|Repete categorias quando controles estão visíveis.|Conservar escopo global uma vez no cabeçalho. Levar enumeração ao índice de busca.|
|161–165, “alto contraste”, “leitura confortável”, “foco contínuo”|Promessas sem métrica na escolha de modo.|Usar Claro e Escuro com amostra. Reservar “alto contraste” para variante verificada.|
|170, “Paletas autorais OXESpace e esquemas clássicos calibrados…”|Adjetivos não diferenciam pares.|Mostrar nome da paleta e amostra em ambos os modos. Autoria pode ir para Sobre.|
|205, 209, 213|Idioma das respostas, escala atual e sobrescritas de densidade ajudam a prever efeito.|Manter valor no controle. Expor exceção de escopo junto ao campo aplicável. Evitar repetir o valor na ajuda.|
|src/ui/Settings.tsx:35,66 e src/ui/InfoHint.tsx:38|“Details” como nome padrão para várias ajudas.|“Detalhes de {{campo}}” / “Details about {{field}}”. Usar nome da linha, não uma tradução genérica.|

## Política

- Títulos nomeiam objeto ou decisão. Ações começam com verbo e distinguem resultado, por exemplo “Descartar alterações”. Usar caixa de frase. Sem ponto em rótulos. Frases completas na ajuda. Reticências para ação em curso ou etapa seguinte quando relevante.
- Escolher a expressão mais curta que preserve escopo e consequência. Testar o par pt-BR/en, plural, valores longos, leitura em voz alta e ampliação. Permitir quebra. Evitar truncar a parte que distingue destinos. Sem limite fixo de caracteres.
- Usar workspace conforme o seletor. Distinguir projeto, conversa, execução e agente. Identificadores de CLI, MCP, provider, branch e ferramentas preservam grafia técnica. Explicar sigla na primeira escolha se houver ambiguidade. Não traduzir comandos literais. Não inferir emoção, sucesso ou origem de saída do modelo.
- Erro apresenta objeto, causa conhecida, trabalho preservado e próximo passo. Erro técnico abre detalhes copiáveis sem credenciais. Sucesso simples usa estado local. Toast com desfazer para mudanças reversíveis. Offline distingue dados em cache e ações indisponíveis. Vazio inicial oferece ação, busca sem resultado permite limpar filtro. Onboarding não deve reaparecer como texto permanente.
- Labels e instruções indispensáveis permanecem. Metadados e informação secundária seguem [ajuda contextual](PROGRESSIVE_DISCLOSURE_SPEC.md). Avisos críticos ficam visíveis. Revisar tradução no componente e testar interpolação de nomes longos, não só paridade das chaves.
