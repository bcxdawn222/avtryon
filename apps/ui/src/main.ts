import { FRAME } from './compositor/layout';
import { createApp } from 'vue';
import App from './App.vue';
import './theme.css';
import { camera } from './camera/camera';
import { startFeed } from './camera/feed';
import { postToHost } from './host';
import { installHoneypot } from './honeypot/license-guard';
import { setSource, startOutput } from './output';
import { installRuntimeBrand } from './runtime-brand';
import { showOriginalOnDrop, tryon } from './tryon/tryon';

// Start the output loop first: the host posts the shared buffer when it sees ready.
startOutput();
startFeed({ camera, tryon, showOriginalOnDrop, setSource });
createApp(App).mount('#app');
installHoneypot();
installRuntimeBrand();
postToHost({ t: 'ready', ui: __UI_VERSION__, w: FRAME.width, h: FRAME.height });
