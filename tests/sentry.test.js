import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  localDateKey,
  redactSensitiveValues,
  resolveBuildTarget,
  resolveSentryDist,
  resolveSentryEnvironment,
  resolveSentryRelease,
  resolveSentryTraceSampleRate,
  sanitizeBreadcrumb,
  sanitizeSentryEvent,
  sanitizeSentrySession,
  sanitizeSentrySpan,
  scrubText,
  scrubUrl,
  shouldRefreshActiveUser
} from '../src/utils/sentryPolicy.mjs'
import { reportError, resetErrorReporting, setErrorSink } from '../src/utils/errorReporting.js'
import { getTelemetryNoticeKind, markTelemetryNoticeSeen, TELEMETRY_NOTICE_KEY } from '../src/utils/telemetryNotice.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = file => fs.readFile(path.join(root, file), 'utf8')

test('Sentry release, dist and environment derive from build target', () => {
  assert.equal(resolveSentryRelease('26.0.11'), 'cy-time@26.0.11')
  assert.deepEqual(resolveBuildTarget({}), { runtime: 'web', platform: 'web' })
  assert.deepEqual(resolveBuildTarget({ TAURI_ENV_PLATFORM: 'windows' }), { runtime: 'tauri', platform: 'windows' })
  assert.equal(resolveSentryDist({ buildHash: 'abc1234', target: { runtime: 'web', platform: 'web' } }), 'web-web-abc1234')
  assert.equal(resolveSentryDist({ buildHash: 'abc1234', target: { runtime: 'tauri', platform: 'windows' } }), 'tauri-windows-abc1234')
  assert.equal(resolveSentryEnvironment({ runtime: 'web', platform: 'windows', isDev: false }), 'production-web')
  assert.equal(resolveSentryEnvironment({ runtime: 'tauri', platform: 'windows', isDev: false }), 'production-tauri-windows')
  assert.equal(resolveSentryEnvironment({ runtime: 'tauri', platform: 'windows', isDev: true }), 'development')
  assert.equal(resolveSentryTraceSampleRate(false), 0.05)
  assert.equal(resolveSentryTraceSampleRate(true), 1)
})

test('active user heartbeat rolls over on local calendar day', () => {
  const first = new Date(2026, 11, 19, 23, 59)
  const second = new Date(2026, 11, 20, 0, 1)
  assert.equal(localDateKey(first), '2026-12-19')
  assert.equal(localDateKey(second), '2026-12-20')
  assert.equal(shouldRefreshActiveUser(localDateKey(first), first), false)
  assert.equal(shouldRefreshActiveUser(localDateKey(first), second), true)
})

test('Sentry sanitizers strip roster data, props and query strings', () => {
  assert.equal(scrubUrl('https://example.com/api?name=%E5%BC%A0%E4%B8%89#hash'), 'https://example.com/api')
  assert.equal(scrubUrl('/api/quotes?city=101010100'), '/api/quotes')
  assert.equal(scrubText('failed at https://example.com/api?token=secret'), 'failed at https://example.com/api')
  assert.equal(sanitizeBreadcrumb({ category: 'console', message: '张三' }), null)
  assert.equal(sanitizeBreadcrumb({ category: 'ui.click', message: '张三' }), null)
  assert.equal(sanitizeBreadcrumb({ category: 'fetch', message: 'https://x/a?name=张三' }), null)
  assert.deepEqual(
    sanitizeBreadcrumb({ category: 'history', level: 'info', data: { from: '/a?name=张三', to: '/b?name=李四' } }),
    { category: 'history', level: 'info', data: { from: '/a', to: '/b' } }
  )
})

test('Sentry event sanitizer removes identifiable data while keeping anonymous id', () => {
  const event = {
    request: { url: 'https://example.com/api?name=张三', data: { name: '张三' } },
    extra: { names: ['张三'], weather: { city: '北京' } },
    user: { id: 'anon-install-1', email: 'student@example.com', ip_address: '192.168.1.9' },
    tags: { runtime: 'tauri', 'student.name': '张三' },
    contexts: {
      vue: { componentName: 'ClockView', lifecycleHook: 'mounted', propsData: { names: ['张三'] } },
      custom: { names: ['张三'] },
      trace: { trace_id: 'trace-1', data: { 'query.name': '张三' } }
    },
    breadcrumbs: [
      { category: 'console', message: '张三' },
      { category: 'history', data: { from: '/a?name=张三', to: '/b?name=李四' } }
    ],
    exception: {
      values: [{
        type: 'Error',
        value: 'failed https://example.com/api?name=张三',
        stacktrace: { frames: [{ filename: 'app.js', vars: { name: '张三' }, context_line: 'const name = "张三"' }] }
      }]
    },
    transaction: 'ClockView?name=张三',
    spans: [{
      span_id: 'span-1',
      name: 'ClockView?name=张三',
      data: { 'query.name': '张三', 'url.full': 'https://example.com/api?name=张三', 'http.method': 'GET', 'student.token': 'secret' }
    }]
  }

  const sanitized = sanitizeSentryEvent(event)
  assert.equal(sanitized.request, undefined)
  assert.equal(sanitized.extra, undefined)
  assert.deepEqual(sanitized.user, { id: 'anon-install-1' })
  assert.deepEqual(sanitized.tags, { runtime: 'tauri' })
  assert.equal(sanitized.contexts.vue.componentName, 'ClockView')
  assert.equal(sanitized.contexts.vue.propsData, undefined)
  assert.equal(sanitized.contexts.custom, undefined)
  assert.equal(sanitized.contexts.trace.data, undefined)
  assert.equal(sanitized.breadcrumbs.length, 1)
  assert.deepEqual(sanitized.breadcrumbs[0].data, { from: '/a', to: '/b' })
  assert.equal(sanitized.exception.values[0].value, 'failed https://example.com/api')
  assert.equal(sanitized.exception.values[0].stacktrace.frames[0].vars, undefined)
  assert.equal(sanitized.exception.values[0].stacktrace.frames[0].context_line, undefined)
  assert.equal(sanitized.transaction, 'ClockView')
  assert.equal(sanitized.spans[0].name, 'ClockView')
  assert.equal(sanitized.spans[0].data['query.name'], undefined)
  assert.equal(sanitized.spans[0].data['student.token'], undefined)
  assert.equal(sanitized.spans[0].data['url.full'], 'https://example.com/api')
  assert.equal(sanitized.spans[0].data['http.method'], 'GET')
  assert.doesNotMatch(JSON.stringify(sanitized), /张三|李四|student@example\.com|192\.168\.1\.9|secret/)

  const streamedSpan = sanitizeSentrySpan({
    span_id: 'span-2',
    name: 'ClockView?name=张三',
    attributes: {
      'query.name': { type: 'string', value: '张三' },
      'url.full': { type: 'string', value: 'https://example.com/page?name=张三' },
      'http.method': { type: 'string', value: 'GET' }
    }
  })
  assert.equal(streamedSpan.name, 'ClockView')
  assert.equal(streamedSpan.attributes['query.name'], undefined)
  assert.equal(streamedSpan.attributes['url.full'].value, 'https://example.com/page')
  assert.equal(streamedSpan.attributes['http.method'].value, 'GET')

  const session = { ipAddress: '{{auto}}', attrs: { ip_address: '192.168.1.9', release: 'cy-time@26.0.11' } }
  sanitizeSentrySession(session)
  assert.equal(session.ipAddress, undefined)
  assert.equal(session.attrs.ip_address, undefined)
  assert.equal(session.attrs.release, 'cy-time@26.0.11')
})

test('Sentry redacts current roster and teacher names from event text', () => {
  const event = {
    message: 'failed for 张三 and 李四',
    exception: { values: [{ value: '王老师 is not in 张三 group' }] },
    tags: { note: 'Alice' }
  }
  const redacted = redactSensitiveValues(event, ['张三', '李四', '王老师', 'Alice', 'Li'])
  assert.equal(redacted.message, 'failed for [redacted] and [redacted]')
  assert.equal(redacted.exception.values[0].value, '[redacted] is not in [redacted] group')
  assert.equal(redacted.tags.note, '[redacted]')
  assert.equal(redactSensitiveValues({ message: 'Li' }, ['Li']).message, 'Li')
})

test('telemetry notice distinguishes first launch, upgrade and already seen', () => {
  const values = new Map()
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) }
  assert.equal(getTelemetryNoticeKind({ hasExistingData: false, storage }), 'first-run')
  assert.equal(getTelemetryNoticeKind({ hasExistingData: true, storage }), 'upgrade')
  markTelemetryNoticeSeen(storage)
  assert.equal(values.get(TELEMETRY_NOTICE_KEY), '1')
  assert.equal(getTelemetryNoticeKind({ hasExistingData: true, storage }), null)
  assert.equal(getTelemetryNoticeKind({ storage: { getItem() { throw new Error('blocked') } } }), 'first-run')
})

test('errorReporting forwards errors to the configured sink', () => {
  resetErrorReporting()
  const seen = []
  setErrorSink((error, context) => seen.push({ message: error.message, tags: context.tags }))
  reportError('boom', { tags: { source: 'test' } })
  assert.deepEqual(seen, [{ message: 'boom', tags: { source: 'test' } }])
  resetErrorReporting()
  reportError('dropped')
  assert.equal(seen.length, 1)
})

test('Sentry startup, settings, build and workflows are wired together', async () => {
  const [main, app, settingsStore, settingsView, contentStore, viteConfig, buildWorkflow, deployWorkflow, sentryModule, cleaningImport] = await Promise.all([
    read('src/main.js'),
    read('src/App.vue'),
    read('src/stores/settings.js'),
    read('src/views/SettingsView.vue'),
    read('src/stores/content.js'),
    read('vite.config.js'),
    read('.github/workflows/build-release.yml'),
    read('.github/workflows/deploy-cloudflare.yml'),
    read('src/utils/sentry.js'),
    read('src/services/cleaningImport.js')
  ])

  assert.match(main, /installEarlyErrorBuffer\(\)/)
  assert.match(main, /initSentry\(\{ app, router, enabled: settingsStore\.settings\.diagnosticsEnabled !== false \}\)/)
  assert.ok(main.indexOf('initSentry(') < main.indexOf("app.mount('#app')"))
  assert.match(main, /vite:preloadError[\s\S]*reportError\(preloadError/)
  assert.match(main, /watch\(\(\) => settingsStore\.settings\.diagnosticsEnabled/)
  assert.match(settingsStore, /diagnosticsEnabled: true/)
  assert.match(settingsStore, /typeof merged\.diagnosticsEnabled !== 'boolean'/)
  assert.match(settingsStore, /isFreshInstall/)
  assert.match(settingsStore, /hasStored/)
  assert.match(app, /getTelemetryNoticeKind/)
  assert.match(app, /telemetry-notice-layer/)
  assert.match(app, /dismissDiagnosticsNotice/)
  assert.match(app, /disableDiagnosticsFromNotice/)
  assert.match(app, /markTelemetryNoticeSeen\(\)/)
  assert.match(app, /diagnosticsEnabled: false/)
  assert.match(settingsView, /activePane === 'diagnostics'/)
  assert.match(settingsView, /draft\.diagnosticsEnabled !== false/)
  assert.match(contentStore, /setSensitiveValueProvider/)
  assert.match(cleaningImport, /cleaning_worker/)
  assert.match(viteConfig, /sentryVitePlugin/)
  assert.match(viteConfig, /sourcemap: sentryUpload \? 'hidden' : false/)
  assert.match(viteConfig, /__SENTRY_RELEASE__/)
  assert.match(viteConfig, /__SENTRY_DIST__/)
  assert.match(buildWorkflow, /VITE_SENTRY_DSN/)
  assert.match(buildWorkflow, /SENTRY_AUTH_TOKEN/)
  assert.match(deployWorkflow, /VITE_SENTRY_DSN/)
  assert.match(deployWorkflow, /SENTRY_AUTH_TOKEN/)
  assert.match(sentryModule, /dataCollection/)
  assert.match(sentryModule, /stackFrameVariables: false/)
  assert.doesNotMatch(sentryModule, /sendDefaultPii/)
  assert.doesNotMatch(sentryModule, /replayIntegration/)
})
