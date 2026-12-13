<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import api, { type Order, type Trade } from '@/api'
import { formatDateTime } from '@/utils/time'

const activeTab = ref<'orders' | 'trades'>('orders')
const status = ref<string>('')
const orders = ref<Order[]>([])
const trades = ref<Trade[]>([])
let timer: number | undefined

async function load() {
  if (activeTab.value === 'orders') {
    orders.value = await api.listOrders(status.value || undefined)
  } else {
    trades.value = await api.listTrades()
  }
}

async function cancel(row: Order) {
  try {
    await ElMessageBox.confirm(`确认撤销订单 #${row.id} (${row.symbol})?`, '确认', {
      type: 'warning', cancelButtonText: '取消', confirmButtonText: '撤销订单',
    })
    await api.cancelOrder(row.id)
    ElMessage.success('已撤销')
    load()
  } catch {}
}

function fmt(n: number | null | undefined, d = 4) {
  if (n === null || n === undefined) return '--'
  return n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d })
}

function fmtTime(s: string | null) {
  return formatDateTime(s)
}

onMounted(async () => {
  await load()
  timer = window.setInterval(load, 5000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div class="page">
    <h1>订单记录</h1>
    <div class="panel">
      <div class="order-filters">
        <el-radio-group v-model="activeTab" @change="load">
          <el-radio-button label="orders">我的订单</el-radio-button>
          <el-radio-button label="trades">成交记录</el-radio-button>
        </el-radio-group>
        <el-select
          v-if="activeTab === 'orders'"
          v-model="status"
          placeholder="全部状态"
          clearable
          class="status-filter"
          @change="load"
        >
          <el-option label="挂单中" value="open" />
          <el-option label="已成交" value="filled" />
          <el-option label="已撤销" value="cancelled" />
        </el-select>
        <el-button size="small" @click="load">刷新</el-button>
      </div>

      <template v-if="activeTab === 'orders'">
        <p v-if="!orders.length" class="empty">暂无订单</p>
        <article v-for="row in orders" :key="row.id" class="record">
          <div class="record-title">
            <h3>{{ row.symbol }} <span :class="row.side === 'buy' ? 'up' : 'down'">
              {{ row.side === 'buy' ? '买入' : '卖出' }}
            </span></h3>
            <span :class="{ up: row.status === 'filled', muted: row.status === 'cancelled' }">
              {{ row.status === 'filled' ? '已成交' : row.status === 'cancelled' ? '已撤销' : '挂单中' }}
            </span>
          </div>
          <p v-if="row.auto" class="muted">自动 · {{ row.auto.reason }}</p>
          <dl>
            <div><dt>编号</dt><dd>#{{ row.id }}</dd></div>
            <div><dt>类型</dt><dd>{{ row.type === 'market' ? '市价' : '限价' }}</dd></div>
            <div><dt>数量</dt><dd>{{ fmt(row.quantity, 6) }}</dd></div>
            <div><dt>挂单价</dt><dd>{{ fmt(row.price, 4) }}</dd></div>
            <div><dt>成交价</dt><dd>{{ fmt(row.filled_price, 4) }}</dd></div>
            <div><dt>下单时间</dt><dd>{{ fmtTime(row.created_at) }}</dd></div>
          </dl>
          <el-button v-if="row.status === 'open'" type="danger" link @click="cancel(row)">撤销</el-button>
        </article>
      </template>
      <template v-else>
        <p v-if="!trades.length" class="empty">暂无成交记录</p>
        <article v-for="row in trades" :key="row.id" class="record">
          <div class="record-title">
            <h3>{{ row.symbol }} <span :class="row.side === 'buy' ? 'up' : 'down'">
              {{ row.side === 'buy' ? '买入' : '卖出' }}
            </span></h3>
            <span class="muted">编号 #{{ row.id }}</span>
          </div>
          <p v-if="row.auto" class="muted">自动 · {{ row.auto.reason }}</p>
          <dl>
            <div><dt>订单编号</dt><dd>#{{ row.order_id }}</dd></div>
            <div><dt>数量</dt><dd>{{ fmt(row.quantity, 6) }}</dd></div>
            <div><dt>成交价</dt><dd>{{ fmt(row.price, 4) }}</dd></div>
            <div><dt>成交金额</dt><dd>${{ fmt(row.quantity * row.price, 2) }}</dd></div>
            <div><dt>手续费</dt><dd>${{ fmt(row.fee ?? 0, 4) }}</dd></div>
            <div>
              <dt>已实现盈亏</dt>
              <dd v-if="row.side === 'sell'" :class="(row.realized_pnl ?? 0) >= 0 ? 'up' : 'down'">
                ${{ fmt(row.realized_pnl ?? 0, 2) }}
              </dd>
              <dd v-else class="muted">--</dd>
            </div>
            <div><dt>成交时间</dt><dd>{{ fmtTime(row.created_at) }}</dd></div>
          </dl>
        </article>
      </template>
    </div>
  </div>
</template>
