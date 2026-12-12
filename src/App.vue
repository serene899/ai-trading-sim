<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router'
import api from '@/api'
import { useAutoStore } from '@/store/auto'

const auto = useAutoStore()
const unmountAuto = auto.mount()
onUnmounted(unmountAuto)

const connected = ref(false)
const backendVersion = ref('')

async function probe() {
  try {
    const h: any = await api.health()
    connected.value = true
    backendVersion.value = h?.version || ''
  } catch {
    connected.value = false
  }
}

onMounted(() => {
  probe()
  setInterval(probe, 15000)
})

/** v2.1.6：底栏对齐阅迹 —— 悬浮玻璃胶囊 + 3D 液态指示块（拖动拉伸/倾斜、弹簧吸附）。Tab 文案/图标/主题蓝不变。 */
const TABS = [
  { path: '/dashboard', label: '总览' },
  { path: '/market', label: '行情交易' },
  { path: '/auto', label: '自动交易' },
  { path: '/orders', label: '订单记录' },
] as const

const NAV_PAD = 6
const NAV_GAP = 4
const DRAG_THRESHOLD = 6

const route = useRoute()
const router = useRouter()
const barRef = ref<HTMLElement | null>(null)
const segW = ref(0)
const drag = ref<{ x: number; stretch: number; skew: number } | null>(null)
const pressed = ref(false)
const suppressClickAt = ref(0)

const activeIdx = computed(() => {
  const i = TABS.findIndex((t) => route.path.startsWith(t.path))
  return i < 0 ? 0 : i
})
const step = computed(() => segW.value + NAV_GAP)
const dragging = computed(() => drag.value !== null)
const pillX = computed(() => (drag.value ? drag.value.x : activeIdx.value * step.value))
const pillStretch = computed(() => (drag.value ? drag.value.stretch : 1))
const pillSkew = computed(() => (drag.value ? drag.value.skew : 0))

function measure() {
  const el = barRef.value
  if (!el) return
  segW.value = Math.max(0, (el.clientWidth - NAV_PAD * 2 - NAV_GAP * (TABS.length - 1)) / TABS.length)
}

let ro: ResizeObserver | null = null
onMounted(async () => {
  await nextTick()
  measure()
  if (typeof ResizeObserver === 'function' && barRef.value) {
    ro = new ResizeObserver(measure)
    ro.observe(barRef.value)
  } else {
    window.addEventListener('resize', measure)
  }
})
onUnmounted(() => {
  ro?.disconnect()
  window.removeEventListener('resize', measure)
})
watch(() => route.path, () => nextTick(measure))

function onNavPointerDown(e: PointerEvent) {
  if (!segW.value || e.button > 0) return
  pressed.value = true
  const d = {
    startX: e.clientX,
    baseX: activeIdx.value * step.value,
    moved: false,
    lastX: e.clientX,
    lastT: performance.now(),
    skew: 0,
  }
  const maxX = (TABS.length - 1) * step.value
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - d.startX
    if (Math.abs(dx) > DRAG_THRESHOLD) d.moved = true
    const now = performance.now()
    const vel = (ev.clientX - d.lastX) / Math.max(1, now - d.lastT)
    d.lastX = ev.clientX
    d.lastT = now
    d.skew = d.skew * 0.55 + Math.min(7, Math.max(-7, vel * 5)) * 0.45
    const stretch = 1 + Math.min(1.5, Math.abs(dx) / Math.max(1, step.value)) * 0.13
    drag.value = { x: Math.min(Math.max(d.baseX + dx, 0), maxX), stretch, skew: d.skew }
  }
  const up = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
    window.removeEventListener('pointercancel', up)
    pressed.value = false
    const cur = drag.value
    drag.value = null
    if (d.moved && cur && step.value > 0) {
      suppressClickAt.value = Date.now()
      const target = Math.min(TABS.length - 1, Math.max(0, Math.round(cur.x / step.value)))
      const dest = TABS[target].path
      if (!route.path.startsWith(dest)) router.push(dest)
    }
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
  window.addEventListener('pointercancel', up)
}

function onTabClick(e: MouseEvent, path: string) {
  if (Date.now() - suppressClickAt.value < 350) {
    e.preventDefault()
    return
  }
}
</script>

<template>
  <div class="topbar">
    <div class="brand">
      <span style="font-size:22px">◎</span>
      <span class="app-header-title">AI 交易</span>
    </div>
    <div class="spacer" />
    <RouterLink v-if="auto.running" to="/auto" class="status" style="text-decoration:none">
      <span class="dot" :class="{ ok: !auto.error }" />
      {{ auto.error ? '自动交易 · 检查异常' : '自动交易 · 模拟中' }}
    </RouterLink>
    <div v-else class="status">
      <span class="dot" :class="{ ok: connected }" />
      {{ connected ? `本地版 · v${backendVersion}` : '未就绪' }}
    </div>
  </div>
  <RouterView v-slot="{ Component }">
    <Transition name="page" mode="out-in">
      <component :is="Component" />
    </Transition>
  </RouterView>
  <nav class="tabbar" aria-label="主导航">
    <div
      ref="barRef"
      class="tabbar-inner glass-nav"
      style="touch-action: none"
      @pointerdown="onNavPointerDown"
    >
      <div
        aria-hidden="true"
        class="nav-pill-3d"
        data-testid="nav-pill"
        :style="{
          width: segW ? segW + 'px' : undefined,
          opacity: segW ? 1 : 0,
          transform: `translateX(${pillX}px) scaleX(${dragging ? pillStretch : pressed ? 1.05 : 1}) scaleY(${dragging ? 1 - (pillStretch - 1) * 0.35 : pressed ? 1.03 : 1}) skewX(${pillSkew}deg)`,
          filter: dragging || pressed ? 'brightness(1.08)' : undefined,
          transition: dragging
            ? 'none'
            : pressed
              ? 'transform 0.18s ease-out, filter 0.18s ease-out'
              : 'transform 0.38s cubic-bezier(0.32, 0.72, 0.24, 1), filter 0.65s ease-out',
        }"
      >
        <span class="nav-pill-gloss" />
        <span class="nav-pill-caustic" />
      </div>
      <RouterLink to="/dashboard" @click="onTabClick($event, '/dashboard')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <rect x="3.5" y="3.5" width="7" height="7" rx="2" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="2" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="2" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="2" />
        </svg>
        <span>总览</span>
      </RouterLink>
      <RouterLink to="/market" @click="onTabClick($event, '/market')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M7 4v3M7 15v5M4.5 7h5M4.5 15h5" />
          <rect x="5.2" y="7" width="3.6" height="8" rx="1" />
          <path d="M17 3v2M17 13v8M14.5 5h5M14.5 13h5" />
          <rect x="15.2" y="5" width="3.6" height="8" rx="1" />
        </svg>
        <span>行情交易</span>
      </RouterLink>
      <RouterLink to="/auto" @click="onTabClick($event, '/auto')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
          <path d="M3 11a9 9 0 0 1 15.5-5.2L21 8m0-5v5h-5M21 13a9 9 0 0 1-15.5 5.2L3 16m0 5v-5h5" />
          <path d="M13 7l-4 6h6l-4 5" />
        </svg>
        <span>自动交易</span>
      </RouterLink>
      <RouterLink to="/orders" @click="onTabClick($event, '/orders')">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round">
          <path d="M8.5 6h11M8.5 12h11M8.5 18h11" />
          <circle cx="4" cy="6" r="0.6" fill="currentColor" />
          <circle cx="4" cy="12" r="0.6" fill="currentColor" />
          <circle cx="4" cy="18" r="0.6" fill="currentColor" />
        </svg>
        <span>订单记录</span>
      </RouterLink>
    </div>
  </nav>
</template>
