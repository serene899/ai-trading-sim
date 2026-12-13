<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import * as echarts from 'echarts/core'
import { CandlestickChart, LineChart, BarChart } from 'echarts/charts'
import {
  GridComponent,
  TooltipComponent,
  DataZoomComponent,
  LegendComponent,
  TitleComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import api from '@/api'
import { useChartPalette } from './useChartPalette'

echarts.use([
  CandlestickChart, LineChart, BarChart,
  GridComponent, TooltipComponent, DataZoomComponent, LegendComponent, TitleComponent,
  CanvasRenderer,
])

const props = defineProps<{ symbol: string; interval?: string }>()

const chartEl = ref<HTMLElement | null>(null)
let chart: echarts.ECharts | null = null
let timer: number | undefined

const palette = useChartPalette()
const start = ref(60)
const end = ref(100)

// 用独立点按控件保留区间平移和缩放，图面不截获页面滚动。
function adjustWindow(shift: number, zoom: number) {
  const width = Math.min(100, Math.max(5, (end.value - start.value) * zoom))
  end.value = Math.min(100, Math.max(width, end.value + shift * width / 2))
  start.value = end.value - width
  chart?.dispatchAction({ type: 'dataZoom', start: start.value, end: end.value })
}

let latest: Awaited<ReturnType<typeof api.kline>> | undefined
async function load() {
  if (!chart || !props.symbol) return
  try {
    const data = await api.kline(props.symbol, props.interval || '1m', 120)
    if (!chart) return
    latest = data
    renderChart()
  } catch (e) {
    console.warn('kline load failed', e)
  }
}

function renderChart() {
  const data = latest
  if (!chart || !data) return
  const colors = palette.value
  const times = data.candles.map((c) => {
    const d = new Date(c[0])
    return d.toLocaleTimeString('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
    })
  })
  // ECharts candlestick data: [open, close, low, high]
  const candles = data.candles.map((c) => [c[1], c[4], c[3], c[2]])
  const volumes = data.candles.map((c, i) => ({
    value: c[5],
    itemStyle: { color: c[4] >= c[1] ? colors.up : colors.down },
  }))
  chart.setOption({
    backgroundColor: 'transparent',
    animation: false,
    tooltip: {
      trigger: 'axis', triggerOn: 'click', confine: true,
      backgroundColor: colors.panel, borderColor: colors.grid,
      textStyle: { color: colors.text }, axisPointer: { type: 'cross' },
    },
    grid: [
      { left: 64, right: 16, top: 30, height: '60%' },
      { left: 64, right: 16, top: '75%', height: '18%' },
    ],
    xAxis: [
      { type: 'category', data: times, axisLabel: { color: colors.label, hideOverlap: true }, axisLine: { lineStyle: { color: colors.grid } } },
      { type: 'category', gridIndex: 1, data: times, axisLabel: { show: false }, axisLine: { lineStyle: { color: colors.grid } } },
    ],
    yAxis: [
      { scale: true, splitLine: { lineStyle: { color: colors.grid } }, axisLabel: { color: colors.label } },
      { gridIndex: 1, splitNumber: 2, splitLine: { show: false }, axisLabel: { color: colors.label } },
    ],
    dataZoom: [{ type: 'slider', show: false, xAxisIndex: [0, 1], start: start.value, end: end.value }],
    series: [
      {
        name: props.symbol,
        type: 'candlestick',
        data: candles,
        itemStyle: {
          color: colors.up, color0: colors.down,
          borderColor: colors.up, borderColor0: colors.down,
        },
      },
      {
        name: 'Vol',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: volumes,
      },
    ],
  })
}

watch(palette, renderChart)
onMounted(() => {
  if (chartEl.value) {
    chart = echarts.init(chartEl.value)
    load()
    timer = window.setInterval(load, 10000)
    window.addEventListener('resize', onResize)
  }
})

function onResize() {
  chart?.resize()
}

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  window.removeEventListener('resize', onResize)
  chart?.dispose()
  chart = null
})

watch(() => [props.symbol, props.interval], load)
</script>

<template>
  <div ref="chartEl" style="width:100%;height:clamp(260px, 44dvh, 420px)" />
  <div class="chart-controls" role="group" aria-label="K 线显示区间">
    <button :disabled="start <= 0" @click="adjustWindow(-1, 1)">更早</button>
    <button :disabled="end - start >= 100" @click="adjustWindow(0, 2)">缩小</button>
    <button :disabled="end - start <= 5" @click="adjustWindow(0, 0.5)">放大</button>
    <button :disabled="end >= 100" @click="adjustWindow(1, 1)">更近</button>
  </div>
</template>
