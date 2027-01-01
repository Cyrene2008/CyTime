import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { fetchJson } from '../src/services/desktop.js'
import { fetchXiaomiWeather, locateWeatherCity, weatherForecast, weatherLabel, weatherSlides } from '../src/services/weather.js'
import { fetchNetworkTime, parseUtcDateTime } from '../src/services/timeSync.js'
import { useWeatherStore } from '../src/stores/weather.js'

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const weather = temperature => ({ current: { weather: 0, temperature: { value: temperature } } })
class MemoryStorage {
  values = new Map()
  getItem(key) { return this.values.get(key) ?? null }
  setItem(key, value) { this.values.set(key, value) }
}
async function environment(run) {
  const original = { window: globalThis.window, fetch: globalThis.fetch, storage: globalThis.localStorage }
  delete globalThis.window
  globalThis.localStorage = new MemoryStorage()
  try { await run() }
  finally {
    if (original.window === undefined) delete globalThis.window
    else globalThis.window = original.window
    globalThis.fetch = original.fetch
    if (original.storage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = original.storage
  }
}

test('cancelled desktop requests reject promptly and late replies do not trigger browser fallback', () => environment(async () => {
  const request = deferred()
  let fallbacks = 0
  globalThis.window = { __TAURI_INTERNALS__: { invoke: () => request.promise } }
  globalThis.fetch = async () => { fallbacks++; return Response.json({}) }
  const controller = new AbortController()
  const response = fetchJson('https://time.cyrene.hk/api/v1/time', controller.signal)
  controller.abort()
  await assert.rejects(response, { name: 'AbortError' })
  request.resolve({ timestamp: 1 })
  await Promise.resolve()
  assert.equal(fallbacks, 0)
}))

test('failed native requests can use browser fallback and pre-cancelled requests are never sent', () => environment(async () => {
  let nativeCalls = 0
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async () => { nativeCalls++; throw new Error('unavailable') } } }
  globalThis.fetch = async () => Response.json({ value: 42 })
  assert.deepEqual(await fetchJson('https://time.cyrene.hk/api/v1/quote'), { value: 42 })
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(fetchJson('https://time.cyrene.hk/api/v1/time', controller.signal), { name: 'AbortError' })
  assert.equal(nativeCalls, 1)
}))

test('request timeout bounds a stalled fetch without waiting for a body response', () => environment(async () => {
  const original = globalThis.setTimeout
  globalThis.setTimeout = (callback, duration, ...args) => {
    if (duration === 12000) { queueMicrotask(callback); return 0 }
    return original(callback, duration, ...args)
  }
  globalThis.fetch = () => new Promise(() => {})
  try { await assert.rejects(fetchJson('https://time.cyrene.hk/api/v1/time'), { name: 'TimeoutError' }) }
  finally { globalThis.setTimeout = original }
}))

test('concurrent weather refreshes share a request and retain zero temperatures', () => environment(async () => {
  const request = deferred()
  let calls = 0
  globalThis.fetch = () => { calls++; return request.promise }
  const store = useWeatherStore(createPinia())
  try {
    const first = store.refresh('101')
    const second = store.refresh('101', true)
    request.resolve(Response.json(weather(0)))
    const results = await Promise.all([first, second])
    assert.deepEqual(results[0], results[1])
    await store.refresh('101')
    assert.equal(calls, 1)
    assert.equal(store.current.temperature.value, 0)
  } finally { store.$dispose() }
}))

test('switching weather cities ignores a late response from the previous city', () => environment(async () => {
  const first = deferred()
  const second = deferred()
  globalThis.fetch = url => new URL(url, 'https://example.test').searchParams.get('locationKey') === 'weathercn:101' ? first.promise : second.promise
  const store = useWeatherStore(createPinia())
  try {
    const old = store.refresh('101')
    const current = store.refresh('102')
    second.resolve(Response.json(weather(20)))
    await current
    first.resolve(Response.json(weather(99)))
    await old
    assert.equal(store.current.temperature.value, 20)
    assert.equal(store.loading, false)
  } finally { store.$dispose() }
}))

test('a fresh cache for one city cannot suppress the first request for another city', () => environment(async () => {
  localStorage.setItem('cytime.weather-cache.v1:101', JSON.stringify({ data: weather(10), updatedAt: Date.now() }))
  let calls = 0
  globalThis.fetch = async () => { calls++; return Response.json(weather(22)) }
  const store = useWeatherStore(createPinia())
  try {
    await store.refresh('101')
    assert.equal(calls, 0)
    await store.refresh('102')
    assert.equal(calls, 1)
    assert.equal(store.current.temperature.value, 22)
  } finally { store.$dispose() }
}))

test('weather endpoints follow runtime desktop detection rather than import-time detection', () => environment(async () => {
  let url = ''
  globalThis.window = { __TAURI_INTERNALS__: { invoke: async (_command, args) => { url = args.url; return weather(5) } } }
  await fetchXiaomiWeather('101')
  assert.ok(url.startsWith('https://weatherapi.market.xiaomi.com/wtr-v3/'))
}))

test('weather trends use city time, skip expired hours and prefer the next precipitation', () => {
  const now = new Date('2026-12-31T15:20:00Z')
  const data = {
    forecastHourly: {
      temperature: { pubTime: '2026-12-31T23:00:00+08:00', value: [-2, 0, '', -4] },
      weather: { value: [9, '0', 14, 7] },
      wind: { value: [{ datetime: '2026-12-31T23:00:00.000+08:00' }, { datetime: '2027-01-01T00:00:00.000+08:00' }] }
    },
    forecastDaily: {
      pubTime: '2026-12-31T22:00:00+08:00',
      sunRiseSet: { value: [{ from: '2026-12-31T07:36:00+08:00' }] },
      temperature: { value: [{ from: '0', to: '-12' }, { from: '3', to: '-9' }, { from: '5', to: '1' }] },
      weather: { value: [{ from: '0', to: '1' }, { from: '1', to: '1' }, { from: '2', to: '2' }] }
    }
  }
  const { hourly, daily, trend } = weatherForecast(data, now)
  assert.deepEqual(hourly, [
    { time: '00:00', tomorrow: true, temperature: 0, condition: '晴', code: 0 },
    { time: '01:00', tomorrow: true, temperature: null, condition: '小雪', code: 14 },
    { time: '02:00', tomorrow: true, temperature: -4, condition: '小雨', code: 7 }
  ])
  assert.equal(trend, '明天 1 时有雪')
  assert.deepEqual(daily[0], { date: '2026-12-31', label: '今天', low: -12, high: 0, condition: '晴转多云', code: 0 })
  assert.deepEqual(daily.map(day => day.label), ['今天', '明天', '周六'])
  const later = weatherForecast(data, new Date('2026-12-31T16:30:00Z'))
  assert.equal(later.trend, '1 时有雪')
  assert.equal(later.hourly[0].tomorrow, false)
  assert.equal(later.daily[0].date, '2027-01-01')
  assert.equal(later.daily[0].label, '今天')
  assert.equal(later.daily[0].condition, '多云')
})

test('forecast windows are bounded and a dry forecast shows today’s temperature range', () => {
  const pubTime = '2026-11-30T15:00:00-05:00'
  const data = {
    forecastHourly: { temperature: { pubTime, value: Array(24).fill(12) }, weather: { value: [...Array(12).fill(1), 8] } },
    forecastDaily: { pubTime, temperature: { value: Array(15).fill({ from: '12', to: '20' }) } }
  }
  const { hourly, daily, trend } = weatherForecast(data, new Date('2026-11-30T19:30:00Z'))
  assert.equal(hourly.length, 12)
  assert.equal(hourly[0].time, '15:00')
  assert.equal(hourly.at(-1).time, '02:00')
  assert.equal(daily.length, 5)
  assert.equal(daily.at(-1).date, '2026-12-04')
  assert.equal(trend, '12°–20°')
  assert.equal(weatherForecast(data, new Date('2026-11-30T21:30:00Z')).trend, '明天 3 时有雨')
  assert.deepEqual(weatherForecast(data, new Date('2027-01-01T00:00:00Z')), { hourly: [], daily: [], trend: '' })
})

test('missing forecast values do not become clear skies or zero degrees', () => {
  for (const code of [null, '', '  ', undefined, false]) assert.equal(weatherLabel(code), '天气未知')
  assert.deepEqual(weatherForecast(null, new Date()), { hourly: [], daily: [], trend: '' })
  const pubTime = '2026-12-31T16:00:00+08:00'
  const data = {
    forecastHourly: { temperature: { pubTime, value: [null, '0', 'bad'] }, weather: { value: ['', null, '  '] } },
    forecastDaily: { pubTime, temperature: { value: [{ from: '', to: '0' }] } }
  }
  const { hourly, daily, trend } = weatherForecast(data, new Date(pubTime))
  assert.deepEqual(hourly, [{ time: '17:00', tomorrow: false, temperature: 0, condition: '天气未知', code: null }])
  assert.equal(daily[0].high, null)
  assert.equal(daily[0].low, 0)
  assert.equal(trend, '')
})

test('weather rotation brings back live readings between hourly and daily forecasts', () => {
  const live = { period: '现在', temperature: '1°', condition: '多云', code: 1 }
  const pubTime = '2027-01-01T23:00:00+08:00'
  const data = {
    forecastHourly: { temperature: { pubTime, value: [1, 0, -2, -3] }, weather: { value: [1, 2, 14, 15] } },
    forecastDaily: { pubTime, temperature: { value: [{ from: 2, to: -1 }, { from: 0, to: -4 }] }, weather: { value: [{ from: 1, to: 2 }, { from: 14, to: 2 }] } }
  }
  const slides = weatherSlides(live, weatherForecast(data, new Date('2027-01-01T23:50:00+08:00')))
  assert.deepEqual(slides.map(s => s.period), ['现在', '明天 00:00', '明天 01:00', '现在', '今天', '明天'])
  assert.equal(slides[1].temperature, '0°')
  assert.equal(slides[2].condition, '小雪')
  assert.equal(slides.at(-1).temperature, '-4°–0°')
  assert.equal(slides.at(-1).condition, '小雪转阴')
  const midnight = weatherSlides(live, weatherForecast(data, new Date('2027-01-02T00:30:00+08:00')))
  assert.deepEqual(midnight.map(s => s.period), ['现在', '01:00', '今天'])
  assert.deepEqual(weatherSlides(live, weatherForecast(null)), [live])
})

test('UTC date strings without offsets stay UTC in a non-UTC device timezone', () => {
  const original = process.env.TZ
  process.env.TZ = 'Asia/Shanghai'
  try {
    assert.equal(parseUtcDateTime('2026-10-28T08:00:00'), Date.parse('2026-10-28T08:00:00Z'))
    assert.equal(parseUtcDateTime('2026-10-28T08:00:00+08:00'), Date.parse('2026-10-28T00:00:00Z'))
    assert.ok(Number.isNaN(parseUtcDateTime('')))
  } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original }
})

test('cancelled time and location requests do not start additional providers or geolocation', () => environment(async () => {
  let calls = 0
  globalThis.fetch = () => { calls++; return new Promise(() => {}) }
  const first = new AbortController()
  const time = fetchNetworkTime('auto', first.signal)
  first.abort()
  await assert.rejects(time, { name: 'AbortError' })
  const second = new AbortController()
  const location = locateWeatherCity(second.signal)
  second.abort()
  await assert.rejects(location, { name: 'AbortError' })
  assert.equal(calls, 2)
}))
