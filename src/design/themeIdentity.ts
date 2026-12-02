/**
 * Visual identity, regional storytelling, and Sergipe/Nordeste Easter Eggs
 * for the 5 OXESpace signature themes.
 *
 * Pure metadata module (zero React/DOM dependencies) so both UI components
 * and tests can read canonical theme identities cleanly.
 */

export type SignatureThemeId = 'mandacaru' | 'xingo' | 'terracota' | 'atalaia' | 'xilogravura'

export const SIGNATURE_THEME_IDS: readonly SignatureThemeId[] = [
  'mandacaru',
  'xingo',
  'terracota',
  'atalaia',
  'xilogravura'
] as const

export interface ThemeEasterEgg {
  readonly pt: string
  readonly en: string
}

export interface ThemeIdentity {
  readonly id: SignatureThemeId
  readonly symbolId: SignatureThemeId
  readonly title: string
  readonly subtitle: string
  readonly subtitleEn: string
  readonly badgeLabel: string
  readonly origin: string
  readonly easterEggs: readonly ThemeEasterEgg[]
}

export const SIGNATURE_THEME_IDENTITIES: Record<SignatureThemeId, ThemeIdentity> = {
  mandacaru: {
    id: 'mandacaru',
    symbolId: 'mandacaru',
    title: 'Mandacaru',
    subtitle: 'Cacto & floração do sertão',
    subtitleEn: 'Desert cactus & night bloom',
    badgeLabel: 'Sertão',
    origin: 'Caatinga · Sertão Sergipano',
    easterEggs: [
      {
        pt: 'Mandacaru quando fulora na seca é sinal que o build vai passar no sertão.',
        en: 'When the Mandacaru blooms in the dry season, it is a sign that the build will turn green across the sertão.'
      },
      {
        pt: 'Noite de sertão, foco afiado e código que resiste a qualquer seca.',
        en: 'Quiet sertão night, sharp focus, and code resilient enough to outlast any drought.'
      },
      {
        pt: 'Flor de mandacaru abre à noite — exatamente quando o melhor refactor acontece.',
        en: 'The Mandacaru flower opens at night — right when the cleanest refactor happens.'
      },
      {
        pt: 'Raiz funda, espinho sereno e arquitetura que não dobra no sol do meio-dia.',
        en: 'Deep roots, calm thorns, and architecture that never bends under the midday sun.'
      }
    ]
  },
  xingo: {
    id: 'xingo',
    symbolId: 'xingo',
    title: 'Xingó',
    subtitle: 'Cânions do Velho Chico',
    subtitleEn: 'São Francisco River canyons',
    badgeLabel: 'Xingó',
    origin: 'Canindé de São Francisco, SE',
    easterEggs: [
      {
        pt: 'Cânions de Xingó · Canindé de São Francisco, SE — onde o São Francisco esculpe pedra em esmeralda.',
        en: 'Xingó Canyons · Canindé de São Francisco, SE — where the São Francisco River carves stone into emerald.'
      },
      {
        pt: 'Camadas de pedra e correnteza calma: arquitetura feita pra durar.',
        en: 'Layered canyon stone and steady current: architecture built to endure.'
      },
      {
        pt: 'Do paredão dourado ao verde fundo do Velho Chico — cada diff limpo abre seu próprio leito.',
        en: 'From sunlit canyon walls to the deep emerald of the Velho Chico — every clean diff carves its own channel.'
      },
      {
        pt: 'Água serena entre rochas milenares: o melhor debug começa sem pressa.',
        en: 'Still water between ancient cliffs: the best debugging begins without rush.'
      }
    ]
  },
  terracota: {
    id: 'terracota',
    symbolId: 'terracota',
    title: 'Terracota',
    subtitle: 'Barro & cerâmica artesanal',
    subtitleEn: 'Hand-thrown clay & kiln craft',
    badgeLabel: 'Barro',
    origin: 'Santana do São Francisco, SE',
    easterEggs: [
      {
        pt: 'Barro de Santana do São Francisco · moldado no torno, queimado com paciência.',
        en: 'Clay from Santana do São Francisco · shaped on the wheel and fired with patience.'
      },
      {
        pt: 'Calor de forno e traço artesanal: software feito com cuidado de ceramista.',
        en: 'Kiln warmth and artisan linework: software crafted with a potter’s care.'
      },
      {
        pt: 'Na antiga Carrapicho sergipana, o barro ganha forma no compasso das mãos — como um bom commit.',
        en: 'In Sergipe’s pottery town, clay takes shape at the rhythm of steady hands — just like a thoughtful commit.'
      },
      {
        pt: 'Sem verniz exagerado: só terra quente, proporção honesta e peça feita pra uso diário.',
        en: 'No loud glaze: just warm earth, honest proportion, and craft made for daily work.'
      }
    ]
  },
  atalaia: {
    id: 'atalaia',
    symbolId: 'atalaia',
    title: 'Orla de Atalaia',
    subtitle: 'Arcos & brisa de Aracaju',
    subtitleEn: 'Aracaju arches & coastal breeze',
    badgeLabel: 'Orla',
    origin: 'Aracaju, SE',
    easterEggs: [
      {
        pt: 'Arcos da Orla de Atalaia · Aracaju, SE — brisa do Atlântico, água de coco e código leve.',
        en: 'Arches of Orla de Atalaia · Aracaju, SE — Atlantic breeze, coconut water, and light code.'
      },
      {
        pt: 'Horizonte limpo na Orla: zero ruído visual, só o que importa.',
        en: 'Clear horizon along the Orla: zero visual noise, only what matters.'
      },
      {
        pt: 'Dos Arcos ao pôr do sol na praia de Atalaia — deploy tranquilo com vento a favor.',
        en: 'From the Arches to sunset on Atalaia beach — a calm deploy with the sea breeze at your back.'
      },
      {
        pt: 'Maré mansa em Aracaju: cabeça fresca, tela clara e PR pronto pro merge.',
        en: 'Gentle tide in Aracaju: cool head, clear canvas, and a PR ready to merge.'
      }
    ]
  },
  xilogravura: {
    id: 'xilogravura',
    symbolId: 'xilogravura',
    title: 'Xilogravura',
    subtitle: 'Gravura & verso de cordel',
    subtitleEn: 'Woodcut print & cordel verse',
    badgeLabel: 'Cordel',
    origin: 'Imprensa de Cordel · Nordeste',
    easterEggs: [
      {
        pt: 'No entalhe firme da madeira\nO bug não acha guarida\nCada linha bem talhada\nDá força pra nossa lida\nSe o teste ficar verdinho\nTem café e paz na vida.',
        en: 'In the firm carve of the woodblock\nNo stray bug can find a bed\nEvery line cut clean and steady\nGuides the craft that lies ahead\nWhen the test suite turns to emerald\nPeace and coffee crown the day.'
      },
      {
        pt: 'Na prensa do OXESpace\nO código ganha feição\nPreto no branco bem claro\nSem ruído ou confusão\nUm commit de obra-prima\nOrgulhando o meu sertão.',
        en: 'On the woodcut press of OXESpace\nEvery module finds its grace\nInk on paper, crisp and honest\nNot a shadow out of place\nOne clean commit carved in timber\nLeaves a proud and lasting trace.'
      },
      {
        pt: 'Puxei branch, abri a obra\nVeio erro no terminal\nRespirei, li a mensagem\nFui direto ao ponto real\nCom um patch de três linhazinhas\nVoltou tudo ao normal.',
        en: 'Cut a branch, began the carving\nErrors rattled in the shell\nTook a breath, read every trace line\nFound the root and broke the spell\nWith a patch of three clean lines\nAll the builds rang like a bell.'
      },
      {
        pt: 'Folheto preso no barbante\nBalançando ao vento bom\nCada agente no seu verso\nSem perder jamais o tom\nDe Aracaju pro mundo inteiro\nFeito à mão com muito dom.',
        en: 'Chapbooks hanging on the cordel line\nSwaying gently in the air\nEvery agent keeps its measure\nNot a wasted line to spare\nFrom Aracaju across the world\nHand-carved software built with care.'
      }
    ]
  }
}

const SIGNATURE_THEME_SET = new Set<string>(SIGNATURE_THEME_IDS)

export function isSignatureTheme(scheme: string | null | undefined): scheme is SignatureThemeId {
  return typeof scheme === 'string' && SIGNATURE_THEME_SET.has(scheme)
}

export function getThemeIdentity(scheme: string | null | undefined): ThemeIdentity | null {
  return isSignatureTheme(scheme) ? SIGNATURE_THEME_IDENTITIES[scheme] : null
}

/** Returns the localized Easter Egg verse/phrase for the active UI language (defaults to pt-BR). */
export function formatThemeEasterEgg(egg: ThemeEasterEgg, language?: string): string {
  return language && language.toLowerCase().startsWith('en') ? egg.en : egg.pt
}
