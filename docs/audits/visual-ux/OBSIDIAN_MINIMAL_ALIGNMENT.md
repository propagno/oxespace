# Alinhamento com Obsidian Minimal

O [tema de kepano](https://minimal.guide/) privilegia escrita sem distrações e personalização. [Contraste do fundo](https://minimal.guide/features/contrast) combina-se com esquemas de cor. O [host Obsidian](https://help.obsidian.md/themes) separa escolha do tema da atividade no editor. Aqui o objeto principal é a sessão de trabalho, com código, conversa, mudanças e processo. A relação histórica é explícita em `src/design/tokens/palette.ts:2,31,57–59` e `docs/design/brand.md:3–6`. As decisões abaixo são uma leitura de adequação ao produto, sem alegar igualdade visual com versões externas.

|Princípio|Implementação local|Juízo e teste proposto|
|---|---|---|
|Neutralidade e profundidade discreta|`src/design/tokens/semantic.ts:64–102,185` diferencia planos, elevações, texto e acento.|Alinhado na base. Abrir menu sobre painel e confirmar que uma única borda legível delimita o plano sem acumular sombras internas.|
|Acento com parcimônia|`src/design/tokens/schemes.ts:440–464` compõe papéis por esquema. `src/styles/theme-atmosphere.css:97–115` inclui a barra e boas-vindas.|Evolução legítima. Conferir legibilidade com workspace colorido, seleção e erro simultâneos. O estado prioritário deve permanecer identificável sem cor.|
|Hierarquia textual|`src/design/tokens/scales.ts:25–31` e `src/styles/preview.css:30–42`.|Parcial. H1 e H2 compartilham tamanho e peso ali. Diferenciar níveis por respiro ou peso sem aumentar a barra da ferramenta.|
|Menus, tabs e sidebar compactos|Linhas 18–25 da escala definem alturas comuns. `src/design/density.ts:3–9` dá precedência à escolha local.|Preservar as duas densidades. Validar alinhamento entre barra do painel e abas, uma linha de lista por item simples e área acionável separada do tamanho do glifo.|
|Personalização por papéis|`src/design/tokens/css.ts:98–101`, `src/styles/tokens.generated.css:2301–2306`.|Conservar presets de superfície e densidade independentes. Rejeitar componentes que escolhem um hexadecimal pela string do tema.|
|Chrome silencioso|`src/components/Changes/HunkOpenMenu.tsx:29–50` implementa seu próprio menu e posicionamento.|Desvio de contrato. Reutilizar a navegação de menu comum, sem perder acesso por linha.|
|Linguagem local|`src/design/brand.ts:20–25`, `src/design/themeIdentity.ts:162–185`.|Diferenciação deliberada. Manter Ramo e a referência a Aracaju mesmo ao simplificar a composição.|

**Decisão.** Preservar a separação entre conteúdo e chrome, temas configuráveis e escala compacta. Terminal, revisão de diff e aprovação de agente justificam cores funcionais próprias e maior proeminência quando exigem decisão. Uma redução que esconda o comando a executar, escopo ou risco quebraria a hierarquia de uma ferramenta de desenvolvimento. Ver [especificação de identidade](OXESPACE_VISUAL_IDENTITY_SPEC.md).
