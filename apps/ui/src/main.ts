import { createApp } from 'vue';
import App from './App.vue';
import { postToHost } from './host';

createApp(App).mount('#app');
postToHost({ t: 'ready', ui: __UI_VERSION__ });
