import { cpSync, existsSync, readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'

/**
 * Folder under resources/whisper holding this host's whisper.cpp build. The
 * directories are named the electron-builder way (win-x64), not the Node way
 * (win32-x64) — voice.service.ts resolves the same name.
 */
function whisperDirName(): string {
  const os = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : process.platform
  return `${os}-${process.arch}`
}

/** package.json, read once: the renderer's __APP_VERSION__ is its "version" (OXE-213). */
const PACKAGE = JSON.parse(readFileSync(resolve(__dirname, 'package.json'), 'utf8')) as { version: string }

/** True under `electron-vite dev`; `build` and `preview` set it to 'production'. */
const DEV_SERVER = process.env.NODE_ENV_ELECTRON_VITE === 'development'

/** decode-named-character-reference's pure-JS entry: its `browser` one runs `document.createElement` on import. */
const DOM_FREE_CHARACTER_REFERENCE = resolve(__dirname, 'node_modules/decode-named-character-reference/index.js')

/** node_modules path fragments belonging to the react-markdown pipeline (#10). */
const TRANS_CHUNK_PARTS = [
  'react-i18next/dist/es/Trans.js',
  'react-i18next/dist/es/TransWithoutContext.js',
  'html-parse-stringify',
  'void-elements'
]
/**
 * Formulas and diagrams in answers (Threads/ThreadMath.tsx, ThreadMermaid.tsx): KaTeX, Mermaid and what only they
 * bring. Reached only by an answer that has a formula or a diagram, so none of it may land in the boot `vendor`
 * chunk. They are left to Rollup, which follows Mermaid's own lazy imports: one chunk per kind of diagram.
 * The d3 packages xyflow already used (color, dispatch, drag, ease, interpolate, selection, timer, transition, zoom)
 * are not here: they stay in `vendor`, where the diagram chunks find them.
 */
const ANSWER_DRAWING_PACKAGES = [
  'katex', 'dompurify', 'mermaid', '@mermaid-js/parser', 'chevrotain', '@chevrotain/cst-dts-gen', '@chevrotain/gast', '@chevrotain/regexp-to-ast', '@chevrotain/types', '@chevrotain/utils',
  'cytoscape', 'cytoscape-cose-bilkent', 'cytoscape-fcose', 'cose-base', 'layout-base', 'dagre-d3-es', 'elkjs', 'khroma', 'lodash-es', 'es-toolkit', 'stylis', 'ts-dedent', 'roughjs',
  'hachure-fill', 'path-data-parser', 'points-on-curve', 'points-on-path', 'dayjs', '@braintree/sanitize-url', '@iconify/utils', '@upsetjs/venn.js', 'delaunator', 'internmap', 'robust-predicates',
  'd3', 'd3-array', 'd3-axis', 'd3-brush', 'd3-chord', 'd3-contour', 'd3-delaunay', 'd3-dsv', 'd3-fetch', 'd3-force', 'd3-format', 'd3-geo', 'd3-hierarchy', 'd3-path', 'd3-polygon', 'd3-quadtree',
  'd3-random', 'd3-sankey', 'd3-scale', 'd3-scale-chromatic', 'd3-shape', 'd3-time', 'd3-time-format'
].map(name => `/node_modules/${name}/`)
/**
 * OXE-546 · OxeCode's sidebar (src/app/codeSidebar.tsx) and the app modules that left the entry with it, as ONE chunk.
 * A window that opens on OxeCode loads it before its first render: split by Rollup into a dozen small chunks, their
 * module tasks pushed the boot's first paint back on Linux. None of these is used by the entry, so the entry never
 * imports this chunk statically (the boot path stays index + vendor).
 */
const CODE_SIDEBAR_MODULES = [
  'src/components/Sidebar/Sidebar.tsx', 'src/components/Sidebar/WorkspaceGroup.tsx', 'src/components/Sidebar/PaneSessionRow.tsx',
  'src/components/Sidebar/ProviderMarks.tsx', 'src/components/Sidebar/AgentProviderIcon.tsx', 'src/components/Sidebar/RemoteHostsSection.tsx',
  'src/components/Sidebar/RemoteHostDialog.tsx', 'src/components/Sidebar/SidebarIntegrationRow.tsx', 'src/components/Sidebar/CodeRail.tsx',
  'src/components/Sidebar/SidebarCollapseButton.tsx', 'src/components/Navigation/NavigationChrome.tsx', 'src/components/Navigation/useNavigationSearch.ts',
  'src/hooks/useListKeyboard.ts', 'src/hooks/useWorkspaceActivity.ts', 'src/utils/formatTime.ts', 'src/design/useColorMode.ts', 'src/i18n/RichText.tsx',
  'src/ui/Splitter.tsx', 'src/ui/ConfirmDialog.tsx', 'src/ui/clipboard.ts', 'shared/workspace-color.ts'
].map(path => `/${path}`)
const MARKDOWN_CHUNK_PARTS = [
  'react-markdown',
  'remark-',
  'micromark',
  'mdast-util',
  'hast-util',
  'unist-util',
  'unified',
  'vfile',
  'property-information',
  'character-entities',
  'decode-named-character-reference',
  'space-separated-tokens',
  'comma-separated-tokens',
  'html-url-attributes',
  'markdown-table',
  'longest-streak',
  'stringify-entities',
  'trim-lines',
  'style-to-js',
  'style-to-object',
  'inline-style-parser',
  'zwitch',
  'devlop',
  'ccount',
  'trough',
  'bail'
]

export default defineConfig({
  main: {
    plugins: [
      // The database drivers are bundled into the OxeQuery worker, not shipped as node_modules.
      externalizeDepsPlugin({ exclude: ['pg', 'pg-cursor', 'mongodb', 'bson'] }),
      {
        name: 'copy-db-migrations',
        closeBundle() {
          cpSync(
            resolve(__dirname, 'electron/main/db/migrations'),
            resolve(__dirname, 'out/main/migrations'),
            { recursive: true }
          )
        }
      },
      {
        // The main process reads its translations (native dialogs, notifications) from files next to the bundle,
        // so new strings never grow the main entry. electron/main/i18n.ts falls back to shared/locales in tests.
        name: 'copy-main-locales',
        closeBundle() {
          for (const language of readdirSync(resolve(__dirname, 'shared/locales'))) {
            cpSync(resolve(__dirname, 'shared/locales', language, 'main.json'), resolve(__dirname, 'out/main/locales', language, 'main.json'))
          }
        }
      },
      {
        // Mirror resources/mcp-bridge into out/main/mcp-bridge so the
        // bootstrap (`__dirname/mcp-bridge/oxespace-mcp.js`) finds the
        // bridge script in dev. The packaged build picks it up via the
        // electron-builder extraResources entry, not this plugin.
        name: 'copy-mcp-bridge',
        closeBundle() {
          cpSync(
            resolve(__dirname, 'resources/mcp-bridge'),
            resolve(__dirname, 'out/main/mcp-bridge'),
            { recursive: true }
          )
        }
      },
      {
        // Mirror the bundled whisper.cpp binary into out/main/whisper so the
        // voice service (`__dirname/whisper/whisper-cli.exe`) resolves it in
        // dev. The packaged build picks it up via the electron-builder
        // extraResources entry. No-op until the binary is present — only a
        // win-x64 build is bundled today, so on other hosts the voice service
        // reports the engine unavailable and the feature hides itself.
        name: 'copy-whisper',
        closeBundle() {
          const src = resolve(__dirname, `resources/whisper/${whisperDirName()}`)
          if (existsSync(src)) {
            cpSync(src, resolve(__dirname, 'out/main/whisper'), { recursive: true })
          }
        }
      },
      {
        // Shell parsing (services/conversation/shell-parse.ts) reads web-tree-sitter's runtime from out/main and the
        // bash grammar from out/main/wasm. Only those two files: no other grammar is used.
        name: 'copy-shell-parse-assets',
        closeBundle() {
          const bashGrammar = resolve(__dirname, 'node_modules/tree-sitter-wasms/out/tree-sitter-bash.wasm')
          if (existsSync(bashGrammar)) cpSync(bashGrammar, resolve(__dirname, 'out/main/wasm/tree-sitter-bash.wasm'))
          // The runtime's filename differs by major: 0.25.x ships `tree-sitter.wasm`, 0.26.x `web-tree-sitter.wasm`.
          for (const name of ['tree-sitter.wasm', 'web-tree-sitter.wasm']) {
            const coreWasm = resolve(__dirname, 'node_modules/web-tree-sitter', name)
            if (existsSync(coreWasm)) cpSync(coreWasm, resolve(__dirname, 'out/main', name))
          }
        }
      }
    ],
    resolve: {
      // pg requires pg-cloudflare only on Cloudflare Workers; the bundle made it a static import of a
      // package the installer does not ship (OxeQuery could not connect on installed 1.0.0 builds).
      alias: { 'pg-cloudflare': resolve(__dirname, 'electron/main/workers/pg-cloudflare-stub.ts') }
    },
    // Read by Vite only when it minifies the chunks (its per-file TypeScript transform forces keepNames off).
    // Classes and functions keep their real `name`: error names, `constructor.name` in the bundled drivers and
    // stack traces all stay as written.
    esbuild: { keepNames: true },
    build: {
      // The main process ships minified. 'hidden' writes a .map next to each chunk without a sourceMappingURL
      // comment, so nothing in the app loads it; electron-builder leaves *.map out of the package and CI keeps
      // them as an artifact. scripts/symbolicate-stack.mjs turns a problem report's stack back into source lines.
      // `electron-vite dev` keeps the main process readable, as before; it sets this flag before reading the config.
      minify: DEV_SERVER ? false : 'esbuild',
      sourcemap: DEV_SERVER ? false : 'hidden',
      rollupOptions: {
        // Optional driver add-ons are never installed; leave them as runtime requires.
        // ssh2 tries optional native add-ons (cpu-features, its crypto binding) and falls back to pure JS.
        external: ['better-sqlite3', 'node-pty', 'pg-native', '@aws-sdk/credential-providers', '@mongodb-js/zstd', 'gcp-metadata', 'kerberos', 'mongodb-client-encryption', 'snappy', 'socks', 'cpu-features', /\.node(\?.*)?$/],
        output: {
          // The OxeQuery worker bundles CommonJS libraries (ssh2, mongodb) that use
          // `require` and `__dirname`, which do not exist in an ES module chunk.
          banner: (chunk: { name: string }) => chunk.name === 'oxequery-worker'
            ? [
              "import { createRequire as __oxeCreateRequire } from 'node:module';",
              "import { fileURLToPath as __oxeFileURLToPath } from 'node:url';",
              "import { dirname as __oxeDirname } from 'node:path';",
              'const require = __oxeCreateRequire(import.meta.url);',
              'const __filename = __oxeFileURLToPath(import.meta.url);',
              'const __dirname = __oxeDirname(__filename);'
            ].join('\n')
            : ''
        },
        input: {
          index: resolve(__dirname, 'electron/main/index.ts'),
          'native-history-worker': resolve(__dirname, 'electron/main/workers/native-history-worker.ts'),
          'oxequery-worker': resolve(__dirname, 'electron/main/workers/oxequery-worker.ts'),
          // OXE-502 · the SQLite integrity check (quick_check) off the main thread.
          'integrity-worker': resolve(__dirname, 'electron/main/workers/integrity-worker.ts'),
          // OXE-400 · node-pty in a utility process, started only when OXESPACE_PTY_HOST=utility.
          'pty-host': resolve(__dirname, 'electron/main/workers/pty-host.ts'),
          // OXE-447 · Detached local-only PTY daemon for restart survival (OXESPACE_PTY_HOST=daemon).
          'pty-daemon': resolve(__dirname, 'electron/main/workers/pty-daemon.ts')
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      // The bridge is a long table of one-line forwarders; minifying it keeps the 40 kB budget meaningful.
      minify: 'esbuild',
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/preload/index.ts'),
          // Design Mode (#3): injected into the <webview> guest page so element
          // picking runs inside the previewed site, isolated from the renderer.
          'design-guest': resolve(__dirname, 'electron/preload/design-guest.ts')
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs'
        }
      }
    }
  },
  renderer: {
    // The installed version, for Settings › About (OXE-213); never a literal.
    define: { __APP_VERSION__: JSON.stringify(PACKAGE.version) },
    root: '.',
    worker: {
      format: 'es',
      plugins: () => [
        {
          // decode-named-character-reference defaults to its `browser` export (`index.dom.js`), which executes
          // `document.createElement('i')` at module top level and crashes Web Workers (`document is not defined`).
          // Force its pure-JS `index.js` entry inside worker bundles only, keeping the renderer entry untouched.
          name: 'worker-dom-free-resolve',
          enforce: 'pre',
          resolveId(source) {
            if (source === 'decode-named-character-reference') {
              return DOM_FREE_CHARACTER_REFERENCE
            }
            return null
          }
        }
      ]
    },
    plugins: [
      react(),
      {
        name: 'inject-prod-csp',
        apply: 'build',
        transformIndexHtml(html) {
          const csp = [
            "default-src 'self'",
            "script-src 'self'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob:",
            "font-src 'self' data:",
            "worker-src 'self' blob:",
            "connect-src 'self'",
            // The Web Preview pane is meant to embed arbitrary URLs (the user's
            // dev server AND external sites opened via oxespace_open_web_preview).
            // Restricting frame-src to localhost blocked external previews in the
            // packaged build. http:/https: scoping still bars data:/file: frames.
            // blob: is needed by the PDF preview (#10), which hands Chromium's
            // built-in viewer a same-origin object URL built in the renderer.
            "frame-src http: https: blob:",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'none'"
          ].join('; ')
          return html.replace(
            '<meta charset="UTF-8" />',
            `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${csp}">`
          )
        }
      }
    ],
    resolve: {
      // Mermaid brings a nested katex copy; dedupe forces a single shared katex chunk (~262 kB saved).
      dedupe: ['katex'],
      alias: {
        '@': resolve(__dirname, 'src'),
        '@renderer': resolve(__dirname, 'src'),
        '@shared': resolve(__dirname, 'shared'),
        // OXE-542: under `electron-vite dev` the thread render worker is not bundled: it imports the dev server's
        // pre-bundled markdown deps, built for the browser, so `worker.plugins` above never sees it and the worker died
        // on `document.createElement('i')` (index.dom.js), leaving every answer parsed on the main thread. In dev only,
        // the pre-bundle takes the DOM-free entry too; the packaged renderer keeps the small browser one.
        ...(DEV_SERVER ? { 'decode-named-character-reference': DOM_FREE_CHARACTER_REFERENCE } : {})
      }
    },
    build: {
      // electron-vite leaves the renderer JS readable unless asked: minify it, so the
      // budgets measure what ships. CSS is set on its own rather than tracking `minify`.
      minify: 'esbuild',
      cssMinify: 'esbuild',
      rollupOptions: {
        input: resolve(__dirname, 'index.html'),
        output: {
          // Split heavy vendors out of the entry chunk so first paint doesn't
          // parse/execute Monaco, xterm, etc. Combined with the React.lazy panel
          // splits, this shrinks the initial bundle (was a ~9MB monolith).
          manualChunks(id: string) {
            // Vite's preload helper is shared by every lazy import. Left alone it lands in
            // the first chunk that uses it (monaco), and the entry then preloads all of
            // Monaco at boot to reach it.
            if (id.includes('vite/preload-helper') || id.includes('commonjsHelpers')) return 'vendor'
            if (CODE_SIDEBAR_MODULES.some((path) => id.replace(/\\/g, '/').endsWith(path))) return 'code-sidebar'
            if (!id.includes('node_modules')) return undefined
            if (id.includes('monaco-editor')) return 'monaco'
            // The WebGL addon loads on first use (Terminal/TerminalView.tsx), so it stays out of the boot chunk.
            if (id.includes('@xterm/addon-webgl')) return 'xterm-webgl'
            if (id.includes('@xterm')) return 'xterm'
            // Brand marks for the MCP catalog, which loads on demand; the boot path must not carry them.
            if (id.includes('simple-icons')) return 'brand-icons'
            // The YAML parser is reached only by the OxePost OpenAPI import, which loads on demand.
            if (id.includes('js-yaml')) return 'yaml'
            // The markdown pipeline (#10) is only reached through the lazy
            // MarkdownPreview, so keep it out of the eagerly-loaded vendor chunk.
            // Before the markdown rule: Mermaid carries its own copy of a Markdown reader, which must stay with it.
            if (ANSWER_DRAWING_PACKAGES.some((part) => id.replace(/\\/g, '/').includes(part))) return undefined
            if (MARKDOWN_CHUNK_PARTS.some((part) => id.includes(part))) return 'markdown'
            // <Trans> (rich text inside a translation) is only used by lazy views such as OxeQuery;
            // boot needs useTranslation alone, so the parser behind <Trans> stays out of vendor.
            if (TRANS_CHUNK_PARTS.some((part) => id.includes(part))) return 'i18n-trans'
            // React + everything that consumes it (radix-ui, cmdk, xyflow,
            // @monaco-editor/react, lucide, …) MUST share one chunk. Splitting
            // React into its own chunk broke cross-chunk eval order once the
            // radix transitive deps (react-remove-scroll, use-sidecar, …) grew
            // → "Cannot read properties of undefined (reading 'useState')" at boot.
            return 'vendor'
          }
        }
      }
    }
  }
})
