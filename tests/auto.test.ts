import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  dailyLoss, defaults, getCross, pauseStrategy, readSettings, runStrategy, startStrategy,
} from '../src/engine/auto'
import { db } from '../src/engine/db'
import {
  exportBackup, getAccountState, importBackup, listOrders, listTrades,
  placeOrder, resetAccount, scanLimitOrders,
} from '../src/engine/engine'
import { getAutoQuote } from '../src/engine/market'

const symbol = 'BTC-USDT'
const minute = 60_000
const now = Date.parse('2026-12-12T15:58:30Z')
function quote(price = 100, lastClose = 101) {
  const ts = Date.now()
  const end = Math.floor(ts / minute) * minute
  const candles = Array.from({ length: 21 }, (_, i) => ({
    time: end - (21 - i) * minute, close: i === 20 ? lastClose : 100,
  }))
  return { price, symbol, ts, candles }
}
let id: string
const check = (q = quote()) => runStrategy(id, q, () => true)
async function start() {
  await startStrategy(defaults)
  id = (await readSettings()).runId!
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now })
  await resetAccount(10000)
  await start()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('自动交易', () => {
  it('空仓上穿才买入，跨页面并发也只成交一笔，含费和滑点不超过预算', async () => {
    await check(quote(100, 100))
    await check(quote(100, 99))
    expect(await listTrades()).toHaveLength(0)
    await Promise.all([check(), check(), check()])
    const [t] = await listTrades()
    expect(await listOrders()).toHaveLength(1)
    expect(t.auto?.reason).toBe('均线上穿')
    expect(t.price).toBeCloseTo(100.05)
    expect(t.price * t.quantity + t.fee).toBeLessThanOrEqual(defaults.budget)
    expect((await getAccountState()).cash).toBeCloseTo(9900, 4)
    expect((await db.positions.get(symbol))?.managed).toBe(true)
    vi.setSystemTime(now + minute)
    await check(quote(100, 99))
    expect((await listTrades())[0].auto?.reason).toBe('均线下穿')
    expect((await db.positions.get(symbol))?.quantity).toBe(0)
  })

  it.each([[95, '止损'], [110, '止盈']] as const)('K 线缺失时，价格 %s 仍触发%s，关停重启不追同一信号', async (price, reason) => {
    await check()
    await check({ ...quote(price), candles: [] })
    expect((await listTrades())[0].auto?.reason).toBe(reason)
    await pauseStrategy()
    await start()
    await check()
    expect(await listTrades()).toHaveLength(2)
  })

  it('亏损到达上限后暂停新买入，北京时间次日恢复', async () => {
    await check()
    await check(quote(70))
    expect(dailyLoss(await listTrades(), now)).toBeGreaterThan(defaults.lossLimit)
    vi.setSystemTime(now + minute)
    expect((await check())?.message).toContain('上限')
    vi.setSystemTime(now + 2 * minute)
    expect(dailyLoss(await listTrades(), Date.now())).toBe(0)
    expect((await check())?.filled).toBe(true)
  })

  it('旧轮次、隐藏页面、暂停、导入备份或重置均不能继续下单', async () => {
    const old = id
    await pauseStrategy()
    expect(await check()).toBeUndefined()
    await start()
    expect(await runStrategy(old, quote(), () => true)).toBeUndefined()
    expect(await runStrategy(id, quote(), () => false)).toBeUndefined()
    await importBackup(await exportBackup())
    expect((await readSettings()).runId).toBeNull()
    expect(await check()).toBeUndefined()
    await start()
    await resetAccount(10000)
    expect(await check()).toBeUndefined()
    expect(await listOrders()).toHaveLength(0)
  })

  it('不接管手动持仓或挂单，限价单并发扫描不重复成交', async () => {
    await placeOrder({ symbol, type: 'limit', side: 'buy', quantity: 1, price: 99 }, 100)
    expect((await check())?.message).toContain('挂单')
    await Promise.all([scanLimitOrders(async () => 98), scanLimitOrders(async () => 98)])
    expect((await check(quote(70)))?.message).toContain('手动持仓')
    expect(await listTrades()).toHaveLength(1)
  })

  it('自动持仓不能遗留到另一交易对，手动成交后剩余仓位不再自动卖出', async () => {
    await check()
    await pauseStrategy()
    await expect(startStrategy({ ...defaults, symbol: 'ETH-USDT' })).rejects.toThrow('自动持仓')
    await start()
    await placeOrder({ symbol, type: 'market', side: 'sell', quantity: 0.1 }, 100)
    expect((await check(quote(50)))?.message).toContain('手动持仓')
    expect(await listTrades()).toHaveLength(2)
  })

  it('成交中断时订单、现金、持仓和流水一起回滚', async () => {
    vi.spyOn(db.trades, 'add').mockImplementationOnce(() => { throw new Error('storage failure') })
    await expect(check()).rejects.toThrow('storage failure')
    expect(await listOrders()).toHaveLength(0)
    expect((await getAccountState()).cash).toBe(10000)
    expect(await db.positions.count()).toBe(0)
    expect(await listTrades()).toHaveLength(0)
  })

  it('恢复备份保留策略标记和触发原因，但不自动开启', async () => {
    await check()
    const backup = await exportBackup()
    await resetAccount(10000)
    await importBackup(JSON.parse(JSON.stringify(backup)))
    expect((await readSettings()).runId).toBeNull()
    expect((await db.positions.get(symbol))?.managed).toBe(true)
    expect((await listOrders())[0].auto?.reason).toBe('均线上穿')
    await start()
    await check(quote(90))
    expect((await listTrades())[0].auto?.reason).toBe('止损')
  })

  it('现金不足与非法配置不产生订单', async () => {
    await resetAccount(50)
    await expect(startStrategy({ ...defaults, stopPct: 100 })).rejects.toThrow('止损')
    await expect(startStrategy({ ...defaults, budget: NaN })).rejects.toThrow('正数')
    await start()
    expect((await check())?.message).toContain('现金不足')
    expect(await listOrders()).toHaveLength(0)
  })

  it('拒绝旧报价、错币种、缺失或过期 K 线', async () => {
    for (const price of [0, -10, NaN, Infinity]) await expect(check(quote(price))).rejects.toThrow('报价')
    await expect(check({ ...quote(), ts: now - minute })).rejects.toThrow('过期')
    await check({ ...quote(), symbol: 'ETH-USDT' })
    const q = quote()
    expect(getCross(q.candles, now + minute)).toBeNull()
    q.candles[9].time += minute
    await check(q)
    expect(await listTrades()).toHaveLength(0)
  })

  it('OKX 最新一根未确认 K 线不参与计算，断网不回退到历史报价', async () => {
    const raw = [...quote().candles.map(c => [c.time, 0, 0, 0, c.close, 0, 0, 0, '1']),
      [now - 30000, 0, 0, 0, 50, 0, 0, 0, '0']].reverse()
    const fetcher = vi.fn(async (url: string) => Response.json({
      code: '0', data: url.includes('candles') ? raw : [{ instId: symbol, last: '100', ts: now }],
    }))
    vi.stubGlobal('fetch', fetcher)
    expect(await getAutoQuote(symbol)).toEqual(quote())
    fetcher.mockRejectedValue(new Error('offline'))
    await expect(getAutoQuote(symbol)).rejects.toThrow('offline')
  })
})

it('趋势持续时可评审，拒绝过期或观望意见，买入后无密钥也能止损', async () => {
  await pauseStrategy()
  await startStrategy({ ...defaults, ai: true })
  id = (await readSettings()).runId!
  const q = quote(100.2)
  q.candles.forEach((c,i) => c.close = 100 + i * 0.01)
  expect(getCross(q.candles, now)?.up).toBe(false)
  expect((await check(q))?.needsReview).toBe(true)
  const decision = {symbol, time:q.candles[20].time, action:'BUY' as const, reason:'延续'}
  const run = (v: Parameters<typeof runStrategy>[3]) => runStrategy(id,q,()=>true,v)
  await run({...decision,time:decision.time-minute})
  await run({...decision,action:'WAIT'})
  await run({...decision,symbol:'ETH-USDT'})
  expect(await listTrades()).toHaveLength(0)
  await Promise.all([run(decision),run(decision)])
  expect(await listTrades()).toHaveLength(1)
  await check(quote(95))
  expect((await listTrades())[0].auto?.reason).toBe('止损')
})

it('DeepSeek 请求仅发送行情，异常回应不产生许可', async () => {
  const { review } = await import('../src/engine/deepseek')
  const mock = vi.fn().mockResolvedValue({ok:true,json:async()=>({choices:[{message:{content:'{"action":"SELL","reason":"x"}'}}]})})
  vi.stubGlobal('fetch',mock)
  await expect(review('dummy-token', quote())).rejects.toThrow()
  const [url, opts] = mock.mock.calls[0]
  expect(url).toBe('https://api.deepseek.com/chat/completions')
  expect(opts.body).not.toContain('dummy-token')
  expect(Object.keys(JSON.parse(JSON.parse(opts.body).messages[1].content))).toEqual(['symbol','closes'])
})
