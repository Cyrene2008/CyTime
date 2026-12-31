import { fileURLToPath, URL } from 'node:url'
import { readFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { VitePWA } from 'vite-plugin-pwa'
import { sentryVitePlugin } from '@sentry/vite-plugin'
import { parseJsonc } from './api/data/jsonc.js'
import { resolveBuildTarget, resolveSentryDist, resolveSentryRelease } from './src/utils/sentryPolicy.mjs'

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'))
const buildId = (() => {
  try { return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() } catch { return '' }
})()
const sentryTarget = resolveBuildTarget(process.env)
const sentryRelease = resolveSentryRelease(pkg.version)
const sentryDist = resolveSentryDist({ buildHash: buildId || 'dev', target: sentryTarget })
const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN || ''
const sentryOrg = process.env.SENTRY_ORG || ''
const sentryProject = process.env.SENTRY_PROJECT || ''
const sentryUpload = Boolean(sentryAuthToken && sentryOrg && sentryProject)
if (sentryAuthToken && !sentryUpload) {
  console.warn('[sentry] SENTRY_AUTH_TOKEN 已设置，但缺少 SENTRY_ORG 或 SENTRY_PROJECT，跳过 Source Map 上传')
}
const sentryPlugins = sentryUpload
  ? [sentryVitePlugin({
      org: sentryOrg,
      project: sentryProject,
      authToken: sentryAuthToken,
      telemetry: false,
      sourcemaps: { upload: true, delete: true },
      release: {
        name: sentryRelease,
        dist: sentryDist,
        inject: false,
        create: true,
        finalize: true,
        setCommits: false,
        deploy: false
      },
      bundleSizeOptimizations: {
        excludeDebugStatements: true,
        excludeReplayCanvas: true,
        excludeReplayIframe: true,
        excludeReplayShadowDom: true,
        excludeReplayWorker: true
      }
    })]
  : []

function jsoncPlugin() {
  const suffix = '.jsonc'
  return {
    name: 'cytime-jsonc',
    async resolveId(source, importer) {
      if (!source.endsWith(suffix)) return null
      return this.resolve(source, importer, { skipSelf: true })
    },
    load(id) {
      if (!id.endsWith(suffix)) return null
      const raw = readFileSync(id.replace(/\?.*$/, ''), 'utf8')
      return `export default ${JSON.stringify(parseJsonc(raw))}`
    }
  }
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __BUILD_ID__: JSON.stringify(buildId),
    __SENTRY_RELEASE__: JSON.stringify(sentryRelease),
    __SENTRY_DIST__: JSON.stringify(sentryDist)
  },
  build: {
    sourcemap: sentryUpload ? 'hidden' : false
  },
  server: {
    proxy: {
      '/api/xiaomi-weather': {
        target: 'https://weatherapi.market.xiaomi.com',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/api\/xiaomi-weather/, '')
      }
    }
  },
  // Keep the lazily loaded roster worker self-contained for offline WebViews.
  worker: { rollupOptions: { output: { inlineDynamicImports: true } } },
  plugins: [
    jsoncPlugin(),
    vue(),
    ...sentryPlugins,
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: null,
      includeAssets: ['favicon.ico'],
      manifest: {
        name: 'CyTime 昔时时钟',
        short_name: 'CyTime',
        lang: 'zh-CN',
        dir: 'ltr',
        description: '昔光涟涟，时不我待。',
        theme_color: '#0f6cbd',
        background_color: '#f5f5f5',
        display: 'standalone',
        start_url: '/',
        icons: [
          { src: '/favicon.ico', sizes: '16x16 24x24 32x32 48x48 64x64 256x256', type: 'image/x-icon' },
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' }
        ],
      },
      workbox: {
        sourcemap: false,
        cacheId: `cytime-${pkg.version}-${buildId || 'dev'}`,
        cleanupOutdatedCaches: true,
        navigateFallbackDenylist: [/^\/api(?:[/?]|$)/],
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/weatherapi\.market\.xiaomi\.com\//,
            handler: 'NetworkFirst',
            options: { cacheName: 'cytime-weather', networkTimeoutSeconds: 8, expiration: { maxEntries: 12, maxAgeSeconds: 60 * 60 } }
          }
        ]
      }
    })
  ],
  resolve: {
    alias: [
      { find: '@', replacement: fileURLToPath(new URL('./src', import.meta.url)) }
    ]
  }
})
