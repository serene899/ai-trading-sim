import type { Verdict } from './deepseek'
import { movingAverage } from './analysis'
import { AUTO_KEY, db, type AutoFill, type TradeRow } from './db'
import { applySlippage, engineConfig, getAccountState, placeOrder } from './engine'
import { DEFAULT_SYMBOLS, type AutoQuote } from './market'

export interface Strategy {
  ai?: boolean
  symbol: string
  budget: number
  stopPct: number
  takePct: number
  lossLimit: number
}

export interface AutoSettings extends Strategy {
  runId: string | null
}

export const defaults: AutoSettings = {
  symbol: DEFAULT_SYMBOLS[0], budget: 100, stopPct: 2, takePct: 4, lossLimit: 20, runId: null,
}

export async function readSettings(): Promise<AutoSettings> {
  return (await db.meta.get(AUTO_KEY))?.value ?? { ...defaults }
}

export function validateStrategy(s: Strategy) {
  if (!DEFAULT_SYMBOLS.includes(s.symbol)) throw new Error('请选择交易对')
  if (![s.budget, s.stopPct, s.takePct, s.lossLimit].every(n => Number.isFinite(n) && n > 0))
    throw new Error('金额和百分比必须为正数')
  if (s.stopPct >= 100) throw new Error('止损比例必须低于 100%')
}

export async function startStrategy(s: Strategy) {
  validateStrategy(s)
  const settings: AutoSettings = { ...s, runId: crypto.randomUUID() }
  await db.transaction('rw', db.meta, db.positions, async () => {
    if ((await readSettings()).runId) throw new Error('策略已开启，请先暂停')
    const managed = await db.positions.filter(p => !!p.managed && p.quantity > 0).first()
    if (managed && managed.symbol !== s.symbol)
      throw new Error(`还有 ${managed.symbol} 自动持仓，请先平仓或选回该交易对`)
    await db.meta.put({ key: AUTO_KEY, value: settings })
  })
}

export async function pauseStrategy() {
  await db.meta.update(AUTO_KEY, { 'value.runId': null })
}

const MINUTE = 60_000

/** 只用最近两根已收盘 K 线对应的均线，拒绝缺口和滞后的交叉。 */
export function getCross(candles: AutoQuote['candles'], now: number) {
  const end = Math.floor(now / MINUTE) * MINUTE
  if (candles.length !== 21 || candles.some((c, i) =>
    c.time !== end - (21 - i) * MINUTE || !Number.isFinite(c.close) || c.close <= 0)) return null
  const closes = candles.map(c => c.close)
  const prev = closes.slice(0, -1)
  const ma5 = movingAverage(closes, 5)!
  const ma20 = movingAverage(closes, 20)!
  const diff = movingAverage(prev, 5)! - movingAverage(prev, 20)!
  const up = diff <= 0 && ma5 > ma20
  const down = diff >= 0 && ma5 < ma20
  return { ma5, ma20, up, down, time: end - MINUTE }
}

// 按上海时间自然日累计策略亏损单，不用盈利抵扣。与订单时间显示一致。
export function dailyLoss(trades: TradeRow[], now: number) {
  const day = (ts: number) => Math.floor((ts + 8 * 3600_000) / 86400_000)
  return trades.reduce((sum, t) => t.auto && t.side === 'sell' && day(Date.parse(t.created_at)) === day(now)
    ? sum + Math.max(0, -t.realized_pnl) : sum, 0)
}

export interface CheckResult {
  message: string
  cross: ReturnType<typeof getCross>
  price: number
  filled?: boolean
  needsReview?: boolean
}

/** 请求在事务外完成。下单前在同一写事务中复核开关、持仓和成交记录，跨标签页串行。 */
export async function runStrategy(
  runId: string, quote: AutoQuote, isActive: () => boolean, verdict?: Verdict,
): Promise<CheckResult | undefined> {
  return db.transaction('rw', [db.meta, db.positions, db.orders, db.trades], async () => {
    const s = await readSettings()
    const { price, ts, symbol } = quote
    if (!s.runId || s.runId !== runId || symbol !== s.symbol || !isActive()) return
    validateStrategy(s)
    const pos = await db.positions.get(symbol)
    const now = Date.now()
    const fresh = () => Number.isFinite(price) && price > 0 && Number.isFinite(ts)
      && Date.now() - ts <= 30_000 && ts <= Date.now() + 5_000
    if (!fresh()) throw new Error('报价无效或过期，本轮跳过')
    const cross = getCross(quote.candles, now)
    const wait = (message: string) => ({ message, price, cross })
    const missing = '等待连续的已收盘 K 线'
    let reason: AutoFill['reason']
    let quantity: number
    if (pos && pos.quantity > 0) {
      if (!pos.managed) return wait('已有手动持仓，策略不接管')
      if (price <= pos.avg_price * (1 - s.stopPct / 100)) reason = '止损'
      else if (price >= pos.avg_price * (1 + s.takePct / 100)) reason = '止盈'
      else if (cross?.down) reason = '均线下穿'
      else return wait(cross ? '持仓中，等待卖出条件' : missing + '，仍检查止盈止损')
      quantity = pos.quantity
    } else {
      if (!cross) return wait(missing)
      const open = await db.orders.where('status').equals('open').filter(o => o.symbol === symbol).first()
      if (open) return wait('该交易对有挂单，暂不开仓')
      const trades = await db.trades.toArray()
      if (trades.some(t => t.symbol === symbol && (t.auto?.candleTime === cross.time ||
        Date.parse(t.created_at) >= cross.time + MINUTE))) return wait('本周期已成交，不重复买入')
      if (dailyLoss(trades, now) >= s.lossLimit) return wait('已达到今日亏损上限，暂停开仓')
      const cash = (await getAccountState()).cash
      if (!Number.isFinite(cash) || cash < s.budget) return wait('现金不足，请调低单次预算')
      const unitCost = applySlippage(price, 'buy') * (1 + engineConfig.feeRate)
      quantity = Math.floor(s.budget / unitCost * 1e8) / 1e8
      if (!Number.isFinite(quantity) || quantity <= 0) return wait('预算无法买入最小数量')
      if (s.ai) {
        const last = quote.candles[20].close
        if (cross.ma5 <= cross.ma20 || last < cross.ma5)
          return wait('等待上涨趋势 · MA5 需高于 MA20，收盘价需不低于 MA5')
        if (last > cross.ma5 * 1.01 || Math.abs(price / last - 1) > 0.005)
          return wait('价格偏离过大，跳过追涨或急跌')
        if (!verdict || verdict.time !== cross.time || verdict.symbol !== symbol)
          return { ...wait('趋势符合，等待 DeepSeek 评审'), needsReview: true }
        if (verdict.action !== 'BUY') return wait('AI 观望 · ' + verdict.reason)
        reason = 'AI 趋势确认'
      } else {
        if (!cross.up) return wait('空仓，等待 MA5 上穿 MA20')
        reason = '均线上穿'
      }
    }
    if (!isActive() || !fresh() || Math.floor(now / MINUTE) !== Math.floor(Date.now() / MINUTE)) return
    const side = reason === '均线上穿' || reason === 'AI 趋势确认' ? 'buy' : 'sell'
    const order = await placeOrder({
      symbol, side, type: 'market', quantity, auto: { reason, candleTime: cross?.time },
    }, price)
    return { price, cross, filled: true, message: `${reason}，已${side === 'buy' ? '买入' : '卖出'} · #${order.id}` }
  })
}
