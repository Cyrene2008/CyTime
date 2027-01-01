import { fetchJson, isDesktop } from './desktop.js'

const weatherRoot = () => isDesktop() ? 'https://weatherapi.market.xiaomi.com/wtr-v3' : '/api/xiaomi-weather/wtr-v3'
const APP_KEY = 'weather20151024'
const SIGN = 'zUFJoAR2ZVrDy1vF3D07'

export async function fetchXiaomiWeather(cityNum = '101010100', signal) {
  const params = new URLSearchParams({
    latitude: '0',
    longitude: '0',
    locationKey: `weathercn:${cityNum}`,
    appKey: APP_KEY,
    sign: SIGN,
    isGlobal: 'false',
    locale: 'zh_cn',
    days: '5'
  })
  return fetchJson(`${weatherRoot()}/weather/all?${params}`, signal)
}

export async function searchXiaomiCities(query, signal) {
  const value = String(query || '').trim()
  if (!value) return []
  const params = new URLSearchParams({ name: value, appKey: APP_KEY, sign: SIGN, isGlobal: 'false', locale: 'zh_cn' })
  const data = await fetchJson(`${weatherRoot()}/location/city/search?${params}`, signal)
  const results = Array.isArray(data) ? data : Array.isArray(data?.data) ? data.data : Array.isArray(data?.cities) ? data.cities : []
  return results.map(item => ({
    name: item.name || '',
    affiliation: item.affiliation || '',
    locationKey: item.locationKey || item.key || ''
  })).filter(item => item.name && item.locationKey)
}

export function weatherNumber(value) {
  if (typeof value === 'string' && value.trim()) value = Number(value)
  return Number.isFinite(value) ? value : null
}

export function weatherLabel(code) {
  const labels = {
    0: '晴', 1: '多云', 2: '阴', 3: '阵雨', 4: '雷阵雨', 5: '雷阵雨伴冰雹',
    6: '雨夹雪', 7: '小雨', 8: '中雨', 9: '大雨', 10: '暴雨', 11: '大暴雨',
    12: '特大暴雨', 13: '阵雪', 14: '小雪', 15: '中雪', 16: '大雪', 17: '暴雪',
    18: '雾', 19: '冻雨', 20: '沙尘暴', 21: '小到中雨', 22: '中到大雨',
    23: '大到暴雨', 24: '暴雨到大暴雨', 25: '大暴雨到特大暴雨', 26: '小到中雪',
    27: '中到大雪', 28: '大到暴雪', 29: '浮尘', 30: '扬沙', 31: '强沙尘暴', 32: '霾'
  }
  return labels[weatherNumber(code)] || '天气未知'
}

const HOUR = 3600000
const DAY = 24 * HOUR
const zoneSuffix = /(?:Z|[+-]\d{2}:?\d{2})$/
const values = series => Array.isArray(series?.value) ? series.value : []

export function weatherForecast(data, now = new Date()) {
  const hours = data?.forecastHourly
  const days = data?.forecastDaily
  const wind = values(hours?.wind)
  const sun = values(days?.sunRiseSet)
  const firstHour = wind[0]?.datetime || hours?.temperature?.pubTime || hours?.weather?.pubTime
  const firstDay = sun[0]?.from || days?.pubTime
  // Work in the city's wall time throughout, including when a cached forecast crosses midnight.
  const zoned = [firstDay, firstHour, data?.current?.pubTime].find(stamp => typeof stamp === 'string' && zoneSuffix.test(stamp))
  const offset = zoned ? Date.parse(zoned.replace(zoneSuffix, 'Z')) - Date.parse(zoned) : 8 * HOUR
  function localTime(stamp) {
    if (typeof stamp !== 'string') return NaN
    if (zoneSuffix.test(stamp)) return Date.parse(stamp) + offset
    return Date.parse(stamp.length === 10 ? stamp : stamp + 'Z')
  }
  const localDay = stamp => Math.floor(localTime(stamp) / DAY) * DAY
  const current = now.getTime() + offset
  const today = Math.floor(current / DAY) * DAY

  const hourly = []
  const temperatures = values(hours?.temperature)
  const codes = values(hours?.weather)
  const start = localTime(firstHour)
  for (let i = 0; i < Math.max(temperatures.length, codes.length) && hourly.length < 12; i++) {
    const stamp = wind[i]?.datetime ? localTime(wind[i].datetime) : start + i * HOUR
    if (!(stamp >= current && stamp <= current + 12 * HOUR)) continue
    const temperature = weatherNumber(temperatures[i])
    const code = weatherNumber(codes[i])
    if (temperature === null && code === null) continue
    hourly.push({ time: new Date(stamp).toISOString().slice(11, 16), tomorrow: stamp >= today + DAY, temperature, condition: weatherLabel(code), code })
  }

  const daily = []
  const ranges = values(days?.temperature)
  const conditions = values(days?.weather)
  const dayStart = localDay(firstDay)
  for (let i = 0; i < Math.max(ranges.length, conditions.length) && daily.length < 5; i++) {
    const stamp = sun[i]?.from ? localDay(sun[i].from) : dayStart + i * DAY
    const index = (stamp - today) / DAY
    if (!(index >= 0 && index < 5)) continue
    let high = weatherNumber(ranges[i]?.from)
    let low = weatherNumber(ranges[i]?.to)
    if (low !== null && high !== null && low > high) [low, high] = [high, low]
    const night = weatherNumber(conditions[i]?.to)
    const code = weatherNumber(conditions[i]?.from) ?? night
    if (high === null && low === null && code === null) continue
    const condition = weatherLabel(code) + (night !== null && night !== code ? `转${weatherLabel(night)}` : '')
    const day = new Date(stamp)
    const label = ['今天', '明天'][index] || `周${'日一二三四五六'[day.getUTCDay()]}`
    daily.push({ date: day.toISOString().slice(0, 10), label, low, high, condition, code })
  }

  const wet = hourly.find(hour => /雨|雪/.test(hour.condition))
  const range = daily.find(day => day.label === '今天')
  let trend = ''
  if (wet) {
    const type = wet.code === 6 ? '雨夹雪' : wet.condition.includes('雪') ? '雪' : '雨'
    trend = `${wet.tomorrow ? '明天 ' : ''}${Number(wet.time.slice(0, 2))} 时有${type}`
  } else if (range && range.low !== null && range.high !== null) {
    trend = `${range.low}°–${range.high}°`
  }
  return { hourly, daily, trend }
}

export function weatherSlides(current, { hourly, daily }) {
  const upcoming = []
  const next = hourly[0]
  const wet = hourly.find(hour => /雨|雪/.test(hour.condition))
  for (const hour of new Set([next, wet])) {
    if (!hour) continue
    upcoming.push({
      period: hour.tomorrow ? `明天 ${hour.time}` : hour.time,
      temperature: hour.temperature === null ? '' : `${hour.temperature}°`,
      code: hour.code, condition: hour.condition
    })
  }
  for (const day of daily) {
    const range = day.low !== null && day.high !== null ? `${day.low}°–${day.high}°` : ''
    if (!range && day.code === null) continue
    upcoming.push({ period: day.label, temperature: range, code: day.code, condition: day.condition })
  }
  // Bring the current conditions back every two forecasts, even with a full five-day outlook.
  const slides = [current]
  upcoming.forEach((slide, index) => {
    if (index && index % 2 === 0) slides.push(current)
    slides.push(slide)
  })
  return slides
}

function browserCoordinates() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error('当前环境不支持定位'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      position => resolve({ latitude: position.coords.latitude, longitude: position.coords.longitude }),
      error => reject(error),
      { timeout: 8000, maximumAge: 10 * 60 * 1000 }
    )
  })
}

async function reverseGeocode(latitude, longitude, signal) {
  const params = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude), localityLanguage: 'zh' })
  const data = await fetchJson(`https://api.bigdatacloud.net/data/reverse-geocode-client?${params}`, signal)
  return String(data?.city || data?.locality || data?.principalSubdivision || '').trim()
}

async function locateByIp(signal) {
  let geo
  try { geo = await fetchJson('https://ipwho.is/', signal) } catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error }
  if (!geo || geo.success === false || (!geo.city && !Number.isFinite(Number(geo.latitude)))) {
    geo = await fetchJson('https://ipapi.co/json/', signal)
  }
  const latitude = Number(geo?.latitude)
  const longitude = Number(geo?.longitude)
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    try {
      const city = await reverseGeocode(latitude, longitude, signal)
      if (city) return { city, latitude, longitude }
    } catch (error) { if (signal?.aborted || error?.name === 'AbortError') throw error }
  }
  const fallbackCity = String(geo?.city || '').trim()
  if (fallbackCity) return { city: fallbackCity, latitude, longitude }
  throw new Error('无法根据网络定位城市')
}

export async function locateWeatherCity(signal) {
  let located = await locateByIp(signal).catch(error => { if (signal?.aborted || error?.name === 'AbortError') throw error; return null })
  if (!located) {
    const coordinates = await browserCoordinates()
    const city = await reverseGeocode(coordinates.latitude, coordinates.longitude, signal)
    if (!city) throw new Error('无法定位城市')
    located = { city, ...coordinates }
  }
  const results = await searchXiaomiCities(located.city, signal)
  if (!results.length) throw new Error(`未找到与「${located.city}」匹配的城市`)
  const match = results.find(item => item.name === located.city)
    || results.find(item => item.name.includes(located.city) || located.city.includes(item.name))
    || results[0]
  return { name: match.name, num: match.locationKey.replace(/^weathercn:/, ''), city: located.city }
}
