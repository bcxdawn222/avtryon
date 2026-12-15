import { createApp } from 'vue';
import App from './App.vue';
import { postToHost } from './host';
import { startOutput } from './output';

// Start the output loop first: the host posts the shared buffer when it sees ready.
startOutput();
createApp(App).mount('#app');
postToHost({ t: 'ready', ui: __UI_VERSION__ });
