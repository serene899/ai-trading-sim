<script setup lang="ts">
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { liveQuery } from 'dexie'
import { ElMessage } from 'element-plus'
import { useAutoStore } from '@/store/auto'
import { dailyLoss, pauseStrategy, startStrategy, type Strategy } from '@/engine/auto'
import { db, type PositionRow, type TradeRow } from '@/engine/db'
import { getAccountState } from '@/engine/engine'
import { DEFAULT_SYMBOLS } from '@/engine/market'
import { formatDateTime, formatTimeOnly } from '@/utils/time'

const auto = useAutoStore()
const form = ref<Strategy>({ ...auto.settings })
watch(() => auto.settings, s => { form.value = { ...s } })
const busy = ref(false)
const secret = ref('')
function connect() {
  auto.connect(secret.value)
  secret.value = ''
}
const cash = ref(0)
const managed = shallowRef<PositionRow>()
const trades = shallowRef<TradeRow[]>([])
const loss = computed(() => dailyLoss(trades.value, Date.parse(auto.checkedAt) || Date.now()))
const sub = liveQuery(async () => ({
  cash: (await getAccountState()).cash,
  managed: await db.positions.filter(p => !!p.managed && p.quantity > 0).first(),
  trades: await db.trades.reverse().filter(t => !!t.auto).toArray(),
})).subscribe(data => {
  cash.value = data.cash
  managed.value = data.managed
  trades.value = data.trades
})
onUnmounted(() => sub.unsubscribe())

async function toggle() {
  busy.value = true
  try {
    if (auto.running) await pauseStrategy()
    else {
      if (form.value.ai && !auto.linked) throw new Error('请先在本页设置 DeepSeek 密钥')
      await startStrategy(form.value)
    }
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : '策略设置失败')
  } finally {
    busy.value = false
  }
}

function fmt(n?: number) {
  return n == null ? '—' : n.toLocaleString('en-US', { maximumSignificantDigits: 7 })
}
const fields = [
  { key: 'budget', label: '单次预算', unit: 'USDT' },
  { key: 'stopPct', label: '止损', unit: '%' },
  { key: 'takePct', label: '止盈', unit: '%' },
  { key: 'lossLimit', label: '每日亏损上限', unit: 'USDT' },
] as const
</script>

<template>
  <div class="page strategy">
    <header>
      <h1>自动交易</h1>
      <span class="badge" :class="{ active: auto.running }">
        {{ auto.running ? '模拟运行中' : '模拟盘 · 已暂停' }}
      </span>
    </header>
    <div class="layout">
      <section class="panel">
        <h2 class="section-title">{{ form.ai ? 'DeepSeek 趋势评审' : '双均线策略' }} · 1 分钟</h2>
        <label v-if="!auto.running">策略
          <select aria-label="策略" v-model="form.ai">
            <option :value="undefined">均线上穿</option>
            <option :value="true">DeepSeek 趋势</option>
          </select>
        </label>
        <div v-if="form.ai">
          <p>MA5 高于 MA20 且收盘价不低于 MA5 时也可评审。收盘高出 MA5 超过 1% 或现价偏离收盘超过 0.5% 时跳过。仅 AI 同意才模拟买入。</p>
          <p class="foot">仅向 DeepSeek 官方发送交易对和 21 根收盘价。每页每根候选 K 线评审一次，按量计费。密钥只留在本页内存，刷新后需重新输入，请只开一个页面。</p>
          <div v-if="!auto.linked">
            <label>API 密钥<input class="secret" type="password" autocomplete="off" aria-label="DeepSeek API 密钥" v-model="secret" placeholder="仅本页使用" /></label>
            <el-button :disabled="!secret.trim()" @click="connect">本页使用此密钥</el-button>
          </div>
          <el-button v-else @click="auto.connect('')">清除本页密钥</el-button>
          <p class="warning" v-if="auto.running && !auto.linked">未设置密钥，禁止新开仓。卖出风控仍运行。</p>
          <p class="foot">下穿、止盈、止损由本机独立执行。AI 出错时不开仓。</p>
        </div>
        <p v-if="!auto.running && !form.ai">MA5 上穿 MA20 时买入一笔，下穿或触发止盈止损时全部卖出。只看已收盘的 K 线。</p>
        <form @submit.prevent="toggle">
          <div v-if="auto.running" class="summary">
            <div class="line"><strong>{{ form.symbol }}</strong>每次 {{ fmt(form.budget) }} USDT</div>
            <div class="line"><span>止损 {{ form.stopPct }}% · 止盈 {{ form.takePct }}%</span>日亏损上限 {{ fmt(form.lossLimit) }}</div>
          </div>
          <fieldset v-else :disabled="busy || !auto.ready">
            <label>交易对
              <select v-model="form.symbol">
                <option v-for="symbol in DEFAULT_SYMBOLS" :key="symbol">{{ symbol }}</option>
              </select>
            </label>
            <label v-for="field in fields" :key="field.key">
              {{ field.label }}
              <span class="amount">
                <input v-model.number="form[field.key]" type="number" inputmode="decimal"
                  min="0" step="any" required :aria-label="field.label" />
                <small>{{ field.unit }}</small>
              </span>
            </label>
          </fieldset>
          <div class="line balance">
            <span>可用 {{ fmt(cash) }} USDT</span>
            <span>今日亏损 {{ loss.toFixed(2) }}</span>
          </div>
          <el-button native-type="submit" size="large" :loading="busy" :disabled="!auto.ready"
            :type="auto.running ? 'danger' : 'primary'" :plain="auto.running">
            {{ auto.running ? '暂停自动交易' : '启动模拟交易' }}
          </el-button>
        </form>
        <p class="foot">仅前台每 15 秒检查。锁屏或关闭时暂停，回到前台会恢复。手动暂停会保留仓位，止盈止损也会暂停。</p>
      </section>

      <div class="monitor">
        <section class="panel" aria-live="polite">
          <div class="line">
            <h2 class="section-title">策略监控</h2>
            <small>OKX · {{ auto.checkedAt ? formatTimeOnly(auto.checkedAt) : '公共行情' }}</small>
          </div>
          <div class="metrics">
            <div>最新价<b>{{ fmt(auto.result?.price) }}</b></div>
            <div>MA5<b>{{ fmt(auto.result?.cross?.ma5) }}</b></div>
            <div>MA20<b>{{ fmt(auto.result?.cross?.ma20) }}</b></div>
          </div>
          <p v-if="auto.error" class="warning">{{ auto.error }}{{ auto.running ? '，稍后自动重试' : '' }}</p>
          <p v-else-if="auto.running && loss >= form.lossLimit && !managed" class="warning">今日亏损已达上限，北京时间次日恢复开仓。</p>
          <p v-else-if="auto.running">{{ auto.result?.message ?? '正在获取最新行情…' }}</p>
          <p v-else>启动后显示行情与本轮判断。</p>
          <p v-if="managed" class="holding">
            策略持仓 · {{ managed.symbol }}<br />
            {{ fmt(managed.quantity) }} 枚 · 成本均价 {{ fmt(managed.avg_price) }}
          </p>
        </section>

        <details class="panel">
          <summary>本页检查记录 · 最近 30 条</summary>
          <p v-if="!auto.logs.length">尚未检查。锁屏或切到后台时不会运行。</p>
          <p class="foot" v-for="(line, i) in auto.logs" :key="i">{{ line }}</p>
        </details>
        <section class="panel">
          <div class="line">
            <h2 class="section-title">最近自动成交</h2>
            <RouterLink to="/orders">订单记录 ›</RouterLink>
          </div>
          <p v-if="!trades.length">暂无自动成交</p>
          <div v-for="trade in trades.slice(0, 5)" :key="trade.id" class="line trade">
            <div>
              <strong :class="trade.side === 'buy' ? 'up' : 'down'">{{ trade.side === 'buy' ? '买入' : '卖出' }}</strong>
              {{ trade.symbol }}
              <small>{{ formatDateTime(trade.created_at).slice(5) }}</small>
            </div>
            <div>
              {{ fmt(trade.quantity) }} × {{ fmt(trade.price) }}
              <small>{{ trade.auto?.reason }} · #{{ trade.order_id }}</small>
            </div>
          </div>
        </section>
        <details class="panel">
          <summary>仓位和风控规则</summary>
          <p>仅本机模拟，不连接真实资金。单次预算包含手续费和滑点，不加仓。止盈止损以最新价相对含费成本计算，成交价受滑点影响。</p>
          <p>有同币种手动持仓或挂单时不开仓。手动买入或卖出同一交易对后，剩余持仓改为手动管理。</p>
          <p>按北京时间累计当日自动卖出的亏损，盈利不抵扣。达到上限后当天不再买入，单笔实际亏损可能超出上限。断网或报价过期时无法止损。</p>
        </details>
      </div>
    </div>
  </div>
</template>

<style scoped>
.strategy { max-width: 980px; }
header, .line, label { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
header { margin-bottom: 16px; flex-wrap: wrap; }
.badge { font-size: 13px; padding: 6px 11px; border-radius: 20px; background: var(--accent-soft); }
.active { color: var(--up); background: var(--up-soft); }
.layout, .monitor { display: grid; gap: 16px; align-items: start; }
@media (min-width: 800px) { .layout { grid-template-columns: 1fr 1fr; } }
h2.section-title { margin: 0; font-size: 19px; }
p, .balance { line-height: 1.5; font-size: 17px; color: var(--text-secondary); margin: 10px 0 0; }
.foot, small, .balance, .metrics { font-size: 13px; color: var(--text-sub); }
fieldset { padding: 0; border: none; margin: 12px 0 0; min-width: 0; }
label { min-height: 56px; border-bottom: 1px solid var(--border); font-size: 17px; }
.amount, select { display: flex; align-items: center; justify-content: flex-end; width: 51%; }
input, select {
  font: inherit; font-size: 17px; color: var(--text-main); background: transparent;
  border: none; text-align: right; text-align-last: right; min-height: 44px; border-radius: 6px;
  opacity: 1; -webkit-text-fill-color: var(--text-main);
}
input.secret { width: 62%; }
input { width: 100%; min-width: 0; }
.amount small { text-align: right; min-width: 40px; }
.el-button { width: 100%; height: 48px; margin-top: 16px; font-weight: 600; }
.metrics { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 16px; overflow-wrap: anywhere; }
.metrics b { display: block; color: var(--text-main); margin-top: 6px; font-size: clamp(13px, 3.7vw, 17px); }
.summary { padding: 12px 0; border-bottom: 1px solid var(--border); }
.summary .line { font-size: 14px; flex-wrap: wrap; line-height: 1.6; }
.summary .line + .line { color: var(--text-secondary); font-size: 13px; margin-top: 4px; }
.warning { color: var(--warn); }
.holding, .trade { border-top: 1px solid var(--border); padding-top: 12px; margin-top: 12px; }
.trade { font-size: 13px; flex-wrap: wrap; }
.trade div:last-child { text-align: right; }
.trade small { display: block; margin-top: 4px; }
a { display: inline-flex; align-items: center; min-height: 44px; font-size: 15px; color: var(--accent); text-decoration: none; }
summary { line-height: 44px; cursor: pointer; font-weight: 600; }
</style>
