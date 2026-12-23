import type { ReactElement } from 'react'
import type { SignatureThemeId } from '../../design/themeIdentity'
import { cx } from '../../ui'
import styles from './SergipeHorizonBackdrop.module.css'

/**
 * Full-width bespoke architectural hairline SVG landscape anchored along the bottom
 * horizon of opening stages — each of the 5 Sergipe themes draws its own iconic
 * landmarks and subtle Easter Egg actors (`[data-egg-actor]`) that come alive when
 * the person triggers the status-bar theme celebration.
 */
export function SergipeHorizonBackdrop({
  scheme,
  className
}: {
  scheme: SignatureThemeId
  className?: string
}): ReactElement {
  return (
    <div className={cx(styles.backdrop, className)} data-ui="sergipe-horizon" data-horizon-scheme={scheme} aria-hidden="true">
      <svg
        className={styles.svg}
        viewBox="0 0 1200 220"
        preserveAspectRatio="xMidYMax slice"
        fill="none"
        focusable="false"
      >
        {scheme === 'mandacaru' && (
          <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            {/* Layered Caatinga hills */}
            <path d="M0 190 Q180 148 390 174 T820 156 T1200 178" strokeWidth="1.2" opacity="0.55" />
            <path d="M0 206 Q260 172 520 192 T960 174 T1200 194" strokeWidth="1" opacity="0.38" />
            <path d="M0 216 Q310 194 640 208 T1200 204" strokeWidth="0.9" opacity="0.26" />
            {/* Minimalist geometric Mandacaru horizon spires on the right ridge */}
            <g opacity="0.74" strokeWidth="1.5">
              <path d="M1030 164 V112 M1030 142 H1014 V126 M1030 132 H1046 V118" />
              <path d="M1082 170 V132 M1082 154 H1071 V143 M1082 146 H1093 V137" opacity="0.65" />
              <path d="M978 168 V142 M978 156 H969 V148" opacity="0.48" />
            </g>
            {/* Easter Egg: Night-blooming Mandacaru flower at the crown of the main spire */}
            <g className={styles.mandacaruBloom} data-egg-actor="mandacaru-bloom" transform="translate(1030 107)">
              <path d="M0 -8 V8 M-8 0 H8 M-5.5 -5.5 L5.5 5.5 M5.5 -5.5 L-5.5 5.5" strokeWidth="1.3" />
              <circle cx="0" cy="0" r="2.2" fill="currentColor" stroke="none" />
            </g>
            {/* Easter Egg: Barco de Fogo de Estância spark arc across the left sertão sky */}
            <g className={styles.barcoDeFogo} data-egg-actor="barco-de-fogo">
              <path d="M96 138 Q186 98 286 124" strokeWidth="1" strokeDasharray="3 5" />
              <path d="M276 118 L294 124 L278 130" strokeWidth="1.2" />
              <circle cx="294" cy="124" r="2.2" fill="currentColor" stroke="none" />
            </g>
            {/* Quiet desert night stars */}
            <circle cx="962" cy="78" r="1.4" fill="currentColor" opacity="0.55" />
            <circle cx="1058" cy="64" r="1.8" fill="currentColor" opacity="0.72" />
            <circle cx="1126" cy="92" r="1.2" fill="currentColor" opacity="0.45" />
            <circle cx="192" cy="96" r="1.3" fill="currentColor" opacity="0.42" />
          </g>
        )}

        {scheme === 'xingo' && (
          <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            {/* Left & right terraced Xingó canyon walls framing the São Francisco river & Gruta do Talhado */}
            <path d="M0 108 H170 L215 142 H310 L355 178 H450" strokeWidth="1.4" opacity="0.68" />
            <path d="M0 138 H140 L185 168 H290 L330 196 H430" strokeWidth="1.1" opacity="0.48" />
            {/* Gruta do Talhado carved canyon arch */}
            <path d="M250 168 V152 A16 14 0 0 1 282 152 V168" strokeWidth="1.2" opacity="0.58" />
            <path d="M1200 96 H1010 L960 136 H865 L815 176 H735" strokeWidth="1.4" opacity="0.68" />
            <path d="M1200 130 H1035 L985 164 H880 L840 194 H755" strokeWidth="1.1" opacity="0.48" />
            {/* Easter Egg: Wooden São Francisco canoe with tiny prow Carranca gliding through the canyon */}
            <g className={styles.xingoCanoe} data-egg-actor="xingo-canoe" strokeWidth="1.4">
              <path d="M518 182 Q552 192 590 182 L582 186 H526 Z" />
              {/* Tiny Carranca figurehead on the prow */}
              <path d="M590 182 L595 175 L598 179" strokeWidth="1.3" />
              {/* Oar & calm water ripple */}
              <line x1="554" y1="176" x2="546" y2="188" strokeWidth="1.1" />
              <line x1="502" y1="189" x2="520" y2="189" strokeWidth="0.9" opacity="0.55" />
            </g>
            {/* Calm river strata reflections through the canyon gap */}
            <line x1="410" y1="186" x2="790" y2="186" strokeWidth="1.2" opacity="0.58" />
            <line x1="465" y1="198" x2="735" y2="198" strokeWidth="1" opacity="0.44" />
            <line x1="520" y1="210" x2="680" y2="210" strokeWidth="0.9" opacity="0.32" />
          </g>
        )}

        {scheme === 'terracota' && (
          <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            {/* Concentric hand-thrown pottery wheel arcs rising gently from the base */}
            <path d="M160 220 A440 220 0 0 1 1040 220" strokeWidth="1.3" opacity="0.52" />
            <path d="M250 220 A350 175 0 0 1 950 220" strokeWidth="1.1" opacity="0.42" />
            <path d="M340 220 A260 130 0 0 1 860 220" strokeWidth="1" opacity="0.34" />
            <path d="M430 220 A170 85 0 0 1 770 220" strokeWidth="0.9" opacity="0.28" />
            {/* Easter Egg: Authentic Santana do São Francisco (Carrapicho) moringas & clay pots */}
            <g className={styles.carrapichoPottery} data-egg-actor="carrapicho-pottery" strokeWidth="1.45">
              {/* Classic moringa bojudinha */}
              <path d="M982 194 C972 184 972 164 985 156 V142 H997 V156 C1010 164 1010 184 1000 194 Z" />
              <line x1="981" y1="142" x2="1001" y2="142" />
              {/* Artisan handled clay pitcher */}
              <path d="M1032 194 C1023 185 1024 170 1034 163 V153 H1044 V163 C1054 170 1055 185 1046 194 Z" opacity="0.82" />
              <path d="M1046 164 C1058 164 1058 180 1049 184" opacity="0.72" />
              {/* Wide ceramic pan */}
              <path d="M1076 194 C1068 188 1068 178 1076 174 H1108 C1116 178 1116 188 1108 194 Z" opacity="0.68" />
            </g>
            {/* Artisan ceramic comb wave motif */}
            <path d="M0 198 Q75 182 150 198 T300 198 T450 198 T600 198 T750 198 T900 198 T1050 198 T1200 198" strokeWidth="1.1" opacity="0.42" />
          </g>
        )}

        {scheme === 'atalaia' && (
          <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
            {/* Farol de Santa Luzia (Aracaju coastal lighthouse) on the left horizon */}
            <g opacity="0.64" strokeWidth="1.35">
              <path d="M142 184 L148 122 H160 L166 184" />
              <rect x="146" y="114" width="16" height="8" rx="1.5" />
              <path d="M148 114 L154 106 L160 114" />
              <line x1="145" y1="144" x2="163" y2="144" strokeWidth="1" opacity="0.6" />
              <line x1="143" y1="164" x2="165" y2="164" strokeWidth="1" opacity="0.6" />
            </g>
            {/* Lighthouse sweeping beacon rays (glow on Easter Egg) */}
            <g className={styles.atalaiaBeacon} data-egg-actor="atalaia-beacon" strokeWidth="1.1">
              <line x1="166" y1="118" x2="214" y2="106" />
              <line x1="166" y1="120" x2="220" y2="120" />
              <line x1="142" y1="118" x2="96" y2="108" />
            </g>
            {/* Iconic Arcos da Orla de Atalaia (Aracaju) with subtle blue-tile rib arches */}
            <g strokeWidth="1.6" opacity="0.72">
              <path d="M760 184 V134 A32 32 0 0 1 824 134 V184" />
              <path d="M768 184 V136 A24 24 0 0 1 816 136 V184" strokeWidth="0.9" opacity="0.48" />
              <path d="M846 184 V134 A32 32 0 0 1 910 134 V184" />
              <path d="M854 184 V136 A24 24 0 0 1 902 136 V184" strokeWidth="0.9" opacity="0.48" />
              <path d="M932 184 V134 A32 32 0 0 1 996 134 V184" />
              <path d="M940 184 V136 A24 24 0 0 1 988 136 V184" strokeWidth="0.9" opacity="0.48" />
              <path d="M1018 184 V134 A32 32 0 0 1 1082 134 V184" />
              <path d="M1026 184 V136 A24 24 0 0 1 1074 136 V184" strokeWidth="0.9" opacity="0.48" />
            </g>
            {/* Easter Egg: Passarela do Caranguejo minimalist crab scuttling along the Orla boardwalk */}
            <g className={styles.atalaiaCrab} data-egg-actor="atalaia-crab" strokeWidth="1.35">
              <ellipse cx="676" cy="176" rx="9" ry="5.5" />
              <path d="M669 172 C664 166 666 162 670 164" />
              <path d="M683 172 C688 166 686 162 682 164" />
              <path d="M667 177 L661 182 M669 180 L665 184 M685 177 L691 182 M683 180 L687 184" strokeWidth="1.15" />
              <circle cx="673" cy="174.5" r="0.9" fill="currentColor" stroke="none" />
              <circle cx="679" cy="174.5" r="0.9" fill="currentColor" stroke="none" />
            </g>
            {/* Atlantic sea-breeze horizon waves & Projeto Tamar sea-turtle wave contour */}
            <path d="M0 184 H1200" strokeWidth="1" opacity="0.4" />
            <path d="M0 198 Q120 186 240 198 T480 198 T720 198 T960 198 T1200 198" strokeWidth="1.1" opacity="0.48" />
            <path d="M0 212 Q150 202 300 212 T600 212 T900 212 T1200 212" strokeWidth="0.9" opacity="0.32" />
          </g>
        )}

        {scheme === 'xilogravura' && (
          <g stroke="currentColor" strokeLinecap="square">
            {/* Woodcut cordel horizon frame & carved sun rays */}
            <line x1="24" y1="184" x2="1176" y2="184" strokeWidth="1.6" opacity="0.65" />
            <line x1="24" y1="192" x2="1176" y2="192" strokeWidth="1" opacity="0.42" strokeDasharray="10 6" />
            {/* Easter Egg: Varal de Cordel with 3 miniature folhetos hanging on twine */}
            <g className={styles.cordelVaral} data-egg-actor="cordel-varal">
              <line x1="88" y1="184" x2="88" y2="118" strokeWidth="1.4" opacity="0.62" />
              <line x1="286" y1="184" x2="286" y2="118" strokeWidth="1.4" opacity="0.62" />
              <path d="M88 124 Q187 140 286 124" strokeWidth="1.1" opacity="0.65" />
              {/* 3 hanging cordel chapbooks */}
              <g className={styles.cordelFolhetos} strokeWidth="1.25">
                <rect x="118" y="131" width="26" height="34" />
                <line x1="123" y1="140" x2="139" y2="140" strokeWidth="0.9" />
                <line x1="123" y1="146" x2="136" y2="146" strokeWidth="0.9" />
                <rect x="174" y="135" width="26" height="34" />
                <line x1="179" y1="144" x2="195" y2="144" strokeWidth="0.9" />
                <line x1="179" y1="150" x2="192" y2="150" strokeWidth="0.9" />
                <rect x="230" y="131" width="26" height="34" />
                <line x1="235" y1="140" x2="251" y2="140" strokeWidth="0.9" />
                <line x1="235" y1="146" x2="248" y2="146" strokeWidth="0.9" />
              </g>
            </g>
            {/* Carved rising cordel sun */}
            <path d="M960 184 A72 72 0 0 1 1104 184" strokeWidth="1.6" opacity="0.68" />
            <path d="M982 184 A50 50 0 0 1 1082 184" strokeWidth="1.1" opacity="0.45" />
            <g strokeWidth="1.2" opacity="0.56">
              <line x1="1032" y1="98" x2="1032" y2="74" />
              <line x1="974" y1="118" x2="956" y2="100" />
              <line x1="1090" y1="118" x2="1108" y2="100" />
              <line x1="946" y1="154" x2="922" y2="146" />
              <line x1="1118" y1="154" x2="1142" y2="146" />
            </g>
          </g>
        )}
      </svg>
    </div>
  )
}
