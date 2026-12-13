import type { AutoQuote } from './market'

export interface Verdict {
  action: 'BUY' | 'WAIT'
  reason: string
  time: number
  symbol: string
}

export async function review(key: string, quote: AutoQuote): Promise<Verdict> {
  if (!key.trim()) throw new Error('请在本页输入 DeepSeek 密钥')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12000)
  try {
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error',
      referrerPolicy: 'no-referrer', signal: ctrl.signal,
      headers: { Authorization: 'Bearer ' + key.trim(), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'deepseek-v4-flash', thinking: { type: 'disabled' },
        response_format: { type: 'json_object' }, max_tokens: 180,
        messages: [
          { role: 'system', content: '你是现货模拟盘趋势过滤器。输入是由旧到新的1分钟收盘价。仅当上涨延续、动量稳定、扣除往返约0.3%成本后仍有空间时考虑BUY。震荡、冲高回落、追高或不确定一律WAIT。只输出 JSON，格式 {"action":"BUY或WAIT","reason":"一句中文理由"}。' },
          { role: 'user', content: JSON.stringify({ symbol: quote.symbol, closes: quote.candles.map(c => c.close) }) },
        ],
      }),
    })
    if (!res.ok) {
      const hint: Record<number,string> = {401:'密钥无效',402:'余额不足',429:'请求受限'}
      throw new Error('DeepSeek ' + (hint[res.status] || '服务异常') + ' · ' + res.status)
    }
    const data = JSON.parse((await res.json()).choices[0].message.content)
    if (!['BUY','WAIT'].includes(data.action) || typeof data.reason !== 'string' || !data.reason.trim())
      throw new Error('DeepSeek 返回格式无效')
    return { action: data.action, reason: data.reason.slice(0,120), symbol: quote.symbol, time: quote.candles[20].time }
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('DeepSeek ')) throw e
    throw new Error('DeepSeek 超时、网络异常或回复无效')
  } finally { clearTimeout(timer) }
}
