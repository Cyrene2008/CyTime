import { nextTick, onScopeDispose, watch } from 'vue'

// Measure before and after Vue patches the text. offsetWidth excludes both levels of UI scaling.
export function useDockWidth(dock, sources) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)')
  let animation
  const cancel = () => {
    animation?.cancel()
    animation = null
  }
  watch(sources, async () => {
    const element = dock.value
    if (!element?.animate || reduced.matches) return
    const from = element.offsetWidth
    cancel()
    await nextTick()
    if (!from || element !== dock.value || reduced.matches) return
    const to = element.offsetWidth
    if (!to || from === to) return
    animation = element.animate(
      [{ width: `${from}px` }, { width: `${to}px` }],
      { duration: 300, easing: 'cubic-bezier(.2, .8, .2, 1)' }
    )
  })
  reduced.addEventListener('change', cancel)
  onScopeDispose(() => {
    cancel()
    reduced.removeEventListener('change', cancel)
  })
}
