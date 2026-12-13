import { review, type Verdict } from '@/engine/deepseek'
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

  // 仅当前页面内存持有密钥，不进入 Pinia 状态、数据库或备份。
  let key = ''
  const linked = ref(false)
  const logs = ref<string[]>([])
  let cached: { id: string; time: number; verdict?: Verdict; failure?: string } | undefined
  function connect(value: string) {
    key = value.trim()
    linked.value = !!key
    cached = undefined
  }
  function log(message: string) {
    logs.value = [new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' · ' + message, ...logs.value].slice(0, 30)
  }

  function mount() {
    let generation = 0
    let timer: number | undefined

    function reschedule() {
      clearTimeout(timer)
      const token = ++generation
      const { runId, symbol } = settings.value
      if (!runId) return
      if (document.hidden) { log('进入后台，暂停检查'); return }
      log(symbol + ' · 开始前台检查')
      result.value = undefined
      checkedAt.value = ''
      error.value = ''
      const active = () => generation === token && !document.hidden
      async function tick(id: string) {
        if (!active()) return
        try {
          const quote = await getAutoQuote(symbol)
          if (!active()) return
          let check = await runStrategy(id, quote, active)
          if (active() && check?.needsReview && check.cross) {
            const time = check.cross.time
            if (!key) throw new Error('未连接 DeepSeek，请在本页输入密钥。已禁止开仓')
            if (!cached || cached.id !== id || cached.time !== time) {
              result.value = check
              const entry: NonNullable<typeof cached> = { id, time }
              cached = entry
              try { entry.verdict = await review(key, quote) }
              catch (e) { entry.failure = e instanceof Error ? e.message : '评审失败' }
              if (!active() || cached !== entry) return
            }
            if (!cached.verdict) throw new Error((cached.failure || '评审中断') + '，本分钟不开仓')
            // 重新获取现价，并在原事务中复核开关、仓位、资金和风险限额。
            const entry = cached
            const fresh = await getAutoQuote(symbol)
            if (!active() || cached !== entry) return
            check = await runStrategy(id, fresh, active, entry.verdict)
            if (check?.needsReview) check.message = '评审已跨分钟，等待下一轮'
            if (check?.filled && check.message.startsWith('AI')) check.message += ' · ' + entry.verdict!.reason
          }
          if (!active() || !check) return
          result.value = check
          log(check.message)
          error.value = ''
        } catch (e) {
          if (!active()) return
          result.value = undefined
          error.value = e instanceof Error && /[\u4e00-\u9fa5]/.test(e.message)
            ? e.message : '无法完成检查，请确认网络和 OKX 行情'
        } finally {
          if (active()) {
            if (error.value) log(error.value)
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
  return { connect, linked, logs, settings, ready, running, result, checkedAt, error, mount }
})
