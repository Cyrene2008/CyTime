import { createApp, watch } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHistory } from 'vue-router'
import { FluentIcon, FluentSelect, FluentCalendarDatePicker, FluentTimePicker, FluentColorPicker, FluentToast } from 'vue-fluent-widgets'
import { addCollection } from '@iconify/vue'
import fluentIcons from './data/fluent-icons.json'
import 'vue-fluent-widgets/style.css'
import { invoke } from '@tauri-apps/api/core'
import { useSettingsStore } from './stores/settings'
import App from './App.vue'
import ClockView from './views/ClockView.vue'
import './styles/app.css'
import './styles/display-layout.css'
import { installEarlyErrorBuffer, reportError } from './utils/errorReporting.js'
import { initSentry, setDiagnosticsEnabled } from './utils/sentry.js'

addCollection(fluentIcons)
installEarlyErrorBuffer()

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', event => {
    const preloadError = event?.payload instanceof Error
      ? event.payload
      : new Error(event?.payload?.message || 'Failed to preload a code chunk')
    reportError(preloadError, { tags: { source: 'vite_preload_error' } })
  })
}

const isTauriRuntime = () => typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__ || window.__TAURI_METADATA__ || window.location?.hostname === 'tauri.localhost' || window.location?.protocol === 'tauri:')
let desktopRuntime = isTauriRuntime()

async function detectDesktopRuntime() {
  if (desktopRuntime) return true
  try { desktopRuntime = (await invoke('application_platform')) === 'tauri' } catch {}
  return desktopRuntime
}

async function isHomeworkWindow() {
  if (!desktopRuntime) return false
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window')
    return getCurrentWindow().label === 'homework'
  } catch {
    return false
  }
}

async function hydrateDesktopStorage() {
  if (!desktopRuntime) return
  try {
    const values = await invoke('storage_read_all')
    const keys = ['cytime.settings.v2', 'cytime.settings.v1', 'cytime.content.v1', 'cytime.time-state.v1']
    const stored = values && typeof values === 'object' ? values : {}
    for (const key of keys) {
      if (stored[key] !== undefined) localStorage.setItem(key, JSON.stringify(stored[key]))
      else {
        const legacy = localStorage.getItem(key)
        if (legacy) {
          try { await invoke('storage_write', { key, value: JSON.parse(legacy) }) } catch {}
        }
      }
    }
  } catch (error) {
    reportError(error, { tags: { source: 'desktop_storage_hydrate' } })
  }
}

async function syncServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  if (desktopRuntime) {
    // 桌面端不使用 Service Worker：注销历史注册并清理缓存，避免 WebView 命中旧资源。
    try {
      const registrations = await navigator.serviceWorker.getRegistrations()
      await Promise.all(registrations.map(registration => registration.unregister()))
      if (window.caches) {
        const keys = await window.caches.keys()
        await Promise.all(keys.map(key => window.caches.delete(key)))
      }
    } catch {}
    return
  }
  const hadController = Boolean(navigator.serviceWorker.controller)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || window.__cytimeReloading) return
    window.__cytimeReloading = true
    window.location.reload()
  })
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' }).then(registration => {
      if (!registration) return
      const check = () => registration.update().catch(() => {})
      window.setTimeout(check, 5000)
      window.setInterval(check, 10 * 60 * 1000)
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
      window.addEventListener('online', check)
    }).catch(error => reportError(error, { tags: { source: 'service_worker_register' } }))
  }, { once: true })
}

async function bootstrap() {
  await detectDesktopRuntime()
  await hydrateDesktopStorage()
  await syncServiceWorker()
  const pinia = createPinia()
  const settingsStore = useSettingsStore(pinia)
  const homeworkWindow = await isHomeworkWindow()
  if (homeworkWindow) document.documentElement.classList.add('homework-window-root')
  const startupMode = (() => {
    const stored = settingsStore.settings.startupMode === 'clock' ? 'time' : settingsStore.settings.startupMode
    return ['time', 'countdown', 'timer'].includes(stored) ? stored : 'time'
  })()
  const startupPath = homeworkWindow ? '/homework-manage' : `/${startupMode}`

  const router = createRouter({
    history: createWebHistory(import.meta.env.BASE_URL),
    routes: [
      { path: '/homework-manage', component: () => import('./views/HomeworkManageView.vue') },
      { path: '/', redirect: startupPath },
      { path: '/time', component: ClockView, meta: { swarmSurface: 'time' } },
      { path: '/clock', redirect: '/time' },
      { path: '/countdown', component: () => import('./views/CountdownView.vue'), meta: { swarmSurface: 'countdown' } },
      { path: '/timer', component: () => import('./views/TimerView.vue'), meta: { swarmSurface: 'timer' } },
      { path: '/classroom', component: () => import('./views/ClassroomView.vue'), meta: { classroom: true, swarmSurface: 'classroom' } },
      { path: '/classroom-flow', component: () => import('./views/ClassroomFlowView.vue'), meta: { classroom: true, swarmSurface: 'classroom' } },
      { path: '/settings', redirect: '/time' },
      // SPA fallback for unknown paths (incl. deep-link boot)
      { path: '/:pathMatch(.*)*', redirect: () => startupPath }
    ]
  })

  const app = createApp(App, { desktopLaunch: desktopRuntime && !homeworkWindow }).use(pinia).use(router)
  for (const [name, component] of Object.entries({ FluentIcon, FluentSelect, FluentCalendarDatePicker, FluentTimePicker, FluentColorPicker, FluentToast })) app.component(name, component)
  initSentry({ app, router, enabled: settingsStore.settings.diagnosticsEnabled !== false })
  watch(() => settingsStore.settings.diagnosticsEnabled, value => setDiagnosticsEnabled(value !== false))
  await router.isReady()
  app.mount('#app')

  if (homeworkWindow && router.currentRoute.value.path !== '/homework-manage') {
    await router.replace('/homework-manage')
  }
}

bootstrap().catch(error => {
  reportError(error, { tags: { source: 'bootstrap' } })
  console.error(error)
})
