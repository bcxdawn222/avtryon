import { createApp } from 'vue';
import '../theme.css';
import WebApp from './WebApp.vue';
import './mobile.css';

const root = document.querySelector('#app');
if (root) {
  if (!window.isSecureContext || location.protocol !== 'https:') {
    root.textContent = '请使用官方 HTTPS 地址打开幻映 Live。';
  } else if (typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype.showModal || !AbortSignal.timeout) {
    root.textContent = '此浏览器不支持安全登录，请升级 Safari 或 Chrome 后再试。';
  } else {
    createApp(WebApp).mount(root);
  }
}
