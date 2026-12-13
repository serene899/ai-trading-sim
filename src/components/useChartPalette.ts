import { onUnmounted, shallowRef } from 'vue'

// Canvas 不会自动响应 CSS 变量变化，切换外观时重新读取颜色即可，无需重新请求行情。
export function useChartPalette() {
  const appearance = window.matchMedia('(prefers-color-scheme: dark)')
  const read = () => {
    const style = getComputedStyle(document.documentElement)
    const value = (name: string) => style.getPropertyValue(name).trim()
    return {
      up: value('--up'), down: value('--down'), text: value('--text'),
      label: value('--secondary'), grid: value('--line'), panel: value('--surface'),
    }
  }
  const palette = shallowRef(read())
  const update = () => { palette.value = read() }
  appearance.addEventListener('change', update)
  onUnmounted(() => appearance.removeEventListener('change', update))
  return palette
}
