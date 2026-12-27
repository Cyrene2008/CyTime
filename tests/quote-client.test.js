import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPinia } from 'pinia'
import { nextTick } from 'vue'
import { fetchCloudQuote, fetchQuoteCatalog } from '../src/services/quotes.js'
import { prepareBackupRestore } from '../src/services/backup.js'
import { useSettingsStore } from '../src/stores/settings.js'

test('the three providers fall back in order on invalid data or HTTP failure', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input)
    calls.push([url, options])
    // 临时域名指向同一个上游，行为和主域名一致
    const host = url.hostname.replace('.xn--8hvv1o.cn', '.cyrene.hk')
    if (host === 'api.cyrene.hk') return Response.json({ value: ' ' })
    if (host === 'quote.cyrene.hk') return new Response(null, { status: 503 })
    return Response.json({ value: ' 懂得休息，才有余力前行。 ', author: ' 作者 ', from: '', category: ['崩铁', '幽默解压'] })
  })

  const quote = await fetchCloudQuote(undefined, ['崩铁', '幽默解压', '崩铁'])
  assert.deepEqual(quote, { text: '懂得休息，才有余力前行。', author: '作者', work: '', source: 'xishi', sourceName: '昔时' })
  assert.deepEqual(calls.map(([url]) => url.hostname), ['api.cyrene.hk', 'quote.cyrene.hk', 'quote.xn--8hvv1o.cn', 'time.cyrene.hk'])
  assert.deepEqual(calls.map(([url]) => url.pathname), ['/v1/quote', '/api/v1/quote', '/api/v1/quote', '/api/v1/quote'])
  assert.deepEqual(calls[0][0].searchParams.getAll('category'), ['崩铁'])
  assert.equal(calls[1][0].searchParams.get('category'), '崩铁,幽默解压')
  assert.equal(calls[1][0].searchParams.get('format'), 'json')
  assert.equal(calls[0][1].headers, undefined)
  assert.equal(calls[1][1].headers, undefined)
  assert.equal(calls[2][1].headers, undefined)
  assert.equal(new Headers(calls[3][1].headers).get('X-CyTime-Client'), 'cytime-v1')
})

test('a failed primary request falls back to its temporary 昔涟.cn host', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    if (url.hostname === 'api.cyrene.hk') throw new TypeError('Failed to fetch')
    return Response.json({ value: '来自临时域名', category: ['崩铁'] })
  })

  const quote = await fetchCloudQuote(undefined, ['崩铁'])
  assert.equal(quote.source, 'xishu')
  assert.equal(quote.text, '来自临时域名')
  assert.deepEqual(calls.map(url => url.hostname), ['api.cyrene.hk', 'api.xn--8hvv1o.cn'])
  assert.deepEqual(calls.map(url => url.pathname), ['/v1/quote', '/v1/quote'])
})

test('xishu only receives the categories it actually supports', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    return Response.json({ value: '来自昔枢', category: ['崩铁'] })
  })

  const quote = await fetchCloudQuote(undefined, ['崩铁', '幽默解压'])
  assert.equal(quote.source, 'xishu')
  assert.deepEqual(calls.map(url => url.hostname), ['api.cyrene.hk'])
  assert.deepEqual(calls[0].searchParams.getAll('category'), ['崩铁'])
})

test('a category missing from xishu falls through without calling it', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    return Response.json({ value: '笑话', category: ['幽默解压'] })
  })

  const quote = await fetchCloudQuote(undefined, ['幽默解压'])
  assert.equal(quote.source, 'xiyan')
  assert.deepEqual(calls.map(url => url.hostname), ['quote.cyrene.hk'])
  assert.equal(calls[0].searchParams.get('category'), '幽默解压')
})

test('fallback providers only receive the categories they support', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    if (url.hostname === 'api.cyrene.hk' || url.hostname === 'api.xn--8hvv1o.cn') return new Response(null, { status: 503 })
    return Response.json({ value: '中文', category: ['崩铁'] })
  })

  const quote = await fetchCloudQuote(undefined, ['崩铁', '英语'])
  assert.equal(quote.source, 'xiyan')
  assert.equal(calls[2].searchParams.get('category'), '崩铁')
})

test('a quote outside the selected categories is rejected', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    return Response.json({ value: '中文', category: ['崩铁'] })
  })

  await assert.rejects(fetchCloudQuote(undefined, ['英语']), /分类不匹配/)
  assert.deepEqual(calls.map(url => url.hostname), ['api.cyrene.hk'])
})

test('an old or offline xishu catalog falls back to its own built-in categories', async t => {
  const calls = []
  let offline = false
  t.mock.method(globalThis, 'fetch', async input => {
    calls.push(new URL(input))
    if (offline) throw new TypeError('Offline')
    return new Response(null, { status: 404 })
  })

  const fallback = { categories: ['人民日报', '名人名言', '崩铁', '英语'], counts: {}, total: null }
  assert.deepEqual(await fetchQuoteCatalog(), fallback)
  offline = true
  assert.deepEqual(await fetchQuoteCatalog(undefined, 'xishu'), fallback)
  assert.deepEqual(calls.map(url => url.hostname), [
    'api.cyrene.hk', 'api.xn--8hvv1o.cn', 'api.cyrene.hk', 'api.xn--8hvv1o.cn',
    'api.cyrene.hk', 'api.xn--8hvv1o.cn', 'api.cyrene.hk', 'api.xn--8hvv1o.cn'
  ])
  assert.deepEqual(calls.map(url => url.pathname), ['/v1/quote/categories', '/v1/quote/categories', '/v1/quote/count', '/v1/quote/count', '/v1/quote/categories', '/v1/quote/categories', '/v1/quote/count', '/v1/quote/count'])
})

test('xishu uses the published category list and counts in one request', async t => {
  const calls = []
  const counts = { 崩铁: 210, 英语: 7, 幽默解压: 3 }
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    if (url.pathname.endsWith('/categories')) return Response.json({ categories: ['崩铁', '英语', '幽默解压'], counts, total: 220 })
    return Response.json({ value: '笑话', category: ['幽默解压'] })
  })

  assert.deepEqual(await fetchQuoteCatalog(), { categories: ['崩铁', '英语', '幽默解压'], counts, total: 220 })
  assert.deepEqual(calls.map(url => url.href), ['https://api.cyrene.hk/v1/quote/categories'])
  assert.equal((await fetchCloudQuote(undefined, ['幽默解压'])).source, 'xishu')
  assert.deepEqual(calls[1].searchParams.getAll('category'), ['幽默解压'])
})

test('xishu can read a split catalog or its count document by itself', async t => {
  const calls = []
  let listAvailable = true
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    if (url.pathname.endsWith('/categories')) return listAvailable ? Response.json({ categories: ['英语'] }) : new Response(null, { status: 404 })
    return Response.json({ total: 6, categories: { 英语: 6 } })
  })

  const catalog = { categories: ['英语'], counts: { 英语: 6 }, total: 6 }
  assert.deepEqual(await fetchQuoteCatalog(), catalog)
  listAvailable = false
  assert.deepEqual(await fetchQuoteCatalog(), catalog)
  assert.deepEqual(calls.map(url => url.hostname), ['api.cyrene.hk', 'api.cyrene.hk', 'api.cyrene.hk', 'api.xn--8hvv1o.cn', 'api.cyrene.hk'])
})

test('an alternate preference can try a newly added category on cold start', async t => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async input => {
    calls.push(new URL(input))
    return Response.json({ value: '读书语录', category: ['读书'] })
  })
  assert.equal((await fetchCloudQuote(undefined, ['读书'], 'xiyan')).source, 'xiyan')
  assert.deepEqual(calls.map(url => url.hostname), ['quote.cyrene.hk'])
  assert.equal(calls[0].searchParams.get('category'), '读书')
})

test('alternate catalog endpoints still independently provide categories and counts', async t => {
  const calls = []
  let matching = true
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input)
    calls.push(url)
    if (url.pathname.endsWith('/categories')) return Response.json({ categories: ['崩铁'] })
    return Response.json({ total: 2, categories: matching ? { 崩铁: 2 } : { 英语: 2 } })
  })

  assert.deepEqual(await fetchQuoteCatalog(undefined, 'xiyan'), { categories: ['崩铁'], counts: { 崩铁: 2 }, total: 2 })
  assert.deepEqual(calls.map(url => url.hostname), ['quote.cyrene.hk', 'quote.cyrene.hk'])
  assert.deepEqual(calls.map(url => url.pathname), ['/api/v1/quote/categories', '/api/v1/quote/count'])
  matching = false
  assert.deepEqual(await fetchQuoteCatalog(undefined, 'xiyan'), { categories: ['崩铁'], counts: {}, total: null })
})

test('a cancelled catalog never looks up secondary metadata', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(() => {}))
  const controller = new AbortController()
  const result = fetchQuoteCatalog(controller.signal, 'xishu')
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  await assert.rejects(fetchQuoteCatalog(controller.signal), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('cancelled requests never contact backup providers', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => new Promise(() => {}))
  const controller = new AbortController()
  const result = fetchCloudQuote(controller.signal)
  controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
  await assert.rejects(fetchCloudQuote(controller.signal), { name: 'AbortError' })
  assert.equal(fetch.mock.callCount(), 1)
})

test('choosing 昔时 on desktop sends the required marker through the WebView', async t => {
  const originalWindow = globalThis.window
  try {
    globalThis.window = { __TAURI_INTERNALS__: { invoke: () => assert.fail('昔时 requires WebView headers') } }
    const fetch = t.mock.method(globalThis, 'fetch', async (_url, { headers }) => {
      assert.equal(new Headers(headers).get('X-CyTime-Client'), 'cytime-v1')
      return Response.json({ value: '来自昔时' })
    })
    assert.equal((await fetchCloudQuote(undefined, [], 'xishi')).sourceName, '昔时')
    assert.equal(fetch.mock.callCount(), 1)
  } finally {
    if (originalWindow === undefined) delete globalThis.window
    else globalThis.window = originalWindow
  }
})

test('legacy settings migrate and sync once while a later explicit preference survives reload', async () => {
  const original = { window: globalThis.window, document: globalThis.document, localStorage: globalThis.localStorage }
  const writes = []
  const disk = new Map([['cytime.settings.v1', JSON.stringify({ quoteApiEndpoint: 'server', quoteSources: { hitokoto: { enabled: true } }, quoteCloudEnabled: false, dateFontSize: 18 })]])
  try {
    globalThis.window = {
      addEventListener() {},
      removeEventListener() {},
      __TAURI_INTERNALS__: { invoke: async (command, args) => { writes.push([command, args]) } }
    }
    globalThis.document = { documentElement: { classList: { toggle() {} }, style: { setProperty() {}, removeProperty() {} }, dataset: {} } }
    globalThis.localStorage = { getItem: key => disk.get(key), setItem: (key, value) => disk.set(key, value) }
    const installed = useSettingsStore(createPinia())
    await nextTick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(installed.settings.quoteApiEndpoint, 'xishu')
    assert.equal(installed.settings.quoteSources, undefined)
    assert.equal(installed.settings.quoteCloudEnabled, false)
    assert.equal(installed.settings.dateFontSize, 18)
    const diskSettings = JSON.parse(disk.get('cytime.settings.v2'))
    assert.equal(diskSettings.quoteApiEndpoint, 'xishu')
    assert.equal(writes[0][0], 'storage_write')
    assert.equal(writes[0][1].key, 'cytime.settings.v2')
    assert.equal(writes[0][1].value.quoteApiRevision, diskSettings.quoteApiRevision)
    installed.update({ quoteApiEndpoint: 'xiyan' })
    await nextTick()
    installed.$dispose()

    const reloaded = useSettingsStore(createPinia())
    assert.equal(reloaded.settings.quoteApiEndpoint, 'xiyan')
    reloaded.$dispose()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(writes.length, 2)
  } finally {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete globalThis[key]
      else globalThis[key] = value
    }
  }
})

test('restoring an old backup cannot reintroduce retired providers, but a new backup preserves a selection', () => {
  const current = { settings: { quoteApiEndpoint: 'xiyan', quoteApiRevision: 1, dateFontSize: 20 } }
  const restore = settings => prepareBackupRestore(current, { settings }, ['settings']).updates['cytime.settings.v2']
  assert.deepEqual(restore({ quoteApiEndpoint: 'cf', quoteCloudSource: 'hitokoto', quoteApiCategories: ['崩铁'] }), {
    quoteApiEndpoint: 'xishu', quoteApiRevision: 1, dateFontSize: 20, quoteApiCategories: ['崩铁']
  })
  assert.equal(restore({ quoteApiEndpoint: 'xishi', quoteApiRevision: 1 }).quoteApiEndpoint, 'xishi')
  assert.equal(restore({ dateFontSize: 24 }).quoteApiEndpoint, 'xiyan')
})
