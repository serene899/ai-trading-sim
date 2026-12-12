import { liveQuery } from 'dexie'
import { defineStore } from 'pinia'
import { computed, ref, shallowRef } from 'vue'
import { defaults, readSettings, runStrategy, type AutoSettings, type CheckResult } from '@/engine/auto'
import { getAutoQuote } from '@/engine/market'

/** 由 App 挂载一次，页面切换不重启。跨标签页的开关和重置由 Dexie 同步。 */
export const useAutoStore = defineStore('auto', () => {
  const settings = shallowRef<AutoSettings>(defaults)
  const ready = ref(false)
  const running = computed(() => !!settings.value.runId)
  const result = shallowRef<CheckResult>()
  const checkedAt = ref('')
  const error = ref('')

  function mount() {
    let generation = 0
    let timer: number | undefined

    function reschedule() {
      clearTimeout(timer)
      const token = ++generation
      const { runId, symbol } = settings.value
      if (!runId || document.hidden) return
      result.value = undefined
      checkedAt.value = ''
      error.value = ''
      const active = () => generation === token && !document.hidden
      async function tick(id: string) {
        if (!active()) return
        try {
          const quote = await getAutoQuote(symbol)
          if (!active()) return
          const check = await runStrategy(id, quote, active)
          if (!active() || !check) return
          result.value = check
          error.value = ''
        } catch (e) {
          if (!active()) return
          result.value = undefined
          error.value = e instanceof Error && /[\u4e00-\u9fa5]/.test(e.message)
            ? e.message : '无法完成检查，请确认网络和 OKX 行情'
        } finally {
          if (active()) {
            checkedAt.value = new Date().toISOString()
            timer = window.setTimeout(() => tick(id), 15_000)
          }
        }
      }
      void tick(runId)
    }

    const sub = liveQuery(readSettings).subscribe({
      next(value) {
        settings.value = value
        ready.value = true
        error.value = ''
        checkedAt.value = ''
        result.value = undefined
        reschedule()
      },
      error() {
        settings.value = defaults
        ready.value = false
        error.value = '无法读取本机策略，请检查浏览器存储'
        reschedule()
      },
    })
    document.addEventListener('visibilitychange', reschedule)
    return () => {
      generation++
      clearTimeout(timer)
      sub.unsubscribe()
      document.removeEventListener('visibilitychange', reschedule)
    }
  }
  return { settings, ready, running, result, checkedAt, error, mount }
})
