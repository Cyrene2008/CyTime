// Percentage of the time needed to copy the text once.
export const homeworkCopyTimePercent = { fast: 56, standard: 80, slow: 100 }

export function normalizeHomeworkPageSpeed(value) {
  return typeof value === 'string' && Object.hasOwn(homeworkCopyTimePercent, value) ? value : 'standard'
}

export function homeworkPageMs(items, minimum = 10, speed = 30, pageSpeed = 'standard') {
  const floor = Math.min(60, Math.max(3, Number(minimum) || 10))
  const perMinute = Math.min(60, Math.max(10, Number(speed) || 30))
  const percent = homeworkCopyTimePercent[normalizeHomeworkPageSpeed(pageSpeed)]
  // Keep a common denominator so rounding only happens once, for the whole page.
  const unitsPerSecond = perMinute * 100
  let units = 0
  for (const item of items) {
    const chars = Array.from(`${item.subject || ''}${item.content || ''}`.replace(/\s/gu, '')).length
    units += Math.max(floor * unitsPerSecond, chars * percent * 60)
  }
  return Math.min(2147483647, Math.ceil(units / unitsPerSecond) * 1000)
}
