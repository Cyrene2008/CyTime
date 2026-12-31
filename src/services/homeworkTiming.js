// The old interval remains the minimum for each entry. The speed is a
// classroom preference, not a measured writing speed for individual pupils.
export function homeworkPageMs(items, minimum = 10, speed = 30) {
  const floor = Math.min(60, Math.max(3, Number(minimum) || 10))
  const perMinute = Math.min(60, Math.max(10, Number(speed) || 30))
  let seconds = 0
  for (const item of items) {
    const chars = Array.from(`${item.subject || ''}${item.content || ''}`.replace(/\s/gu, '')).length
    seconds += Math.max(floor, chars * 1.5 * 60 / perMinute)
  }
  return Math.min(2147483647, Math.ceil(seconds) * 1000)
}

// Keep the 26.0.11 estimate intact, including its per-entry floor and rounding.
// The multiplier applies exactly once, even after restoring an old backup.
export function pageSeconds(value, fallback = 15) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? Math.min(3600, Math.max(1, Math.round(n))) : fallback
}

export function homeworkDuration(items, settings = {}, page = 1) {
  if (!items.length || settings.homeworkTurnMode === 'manual') return 0
  if (settings.homeworkTurnMode === 'fixed') {
    const fallback = pageSeconds(settings.homeworkFixedSeconds)
    return pageSeconds(settings.homeworkPageTimes?.[page], fallback) * 1000
  }
  const estimate = homeworkPageMs(items, settings.homeworkPageInterval, settings.homeworkCopySpeed)
  return Math.round(estimate / 2)
}
