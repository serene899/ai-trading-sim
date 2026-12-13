import { createApp } from 'vue'
import { createPinia } from 'pinia'
import ElementPlus from 'element-plus'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'

import App from './App.vue'
import router from './router'
import './styles/theme.scss'

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.use(ElementPlus)

const appearance = window.matchMedia('(prefers-color-scheme: dark)')
const syncAppearance = () => document.documentElement.classList.toggle('dark', appearance.matches)
syncAppearance()
appearance.addEventListener('change', syncAppearance)
app.mount('#app')
