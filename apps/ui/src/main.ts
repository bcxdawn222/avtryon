import { createApp } from 'vue';
import App from './App.vue';
import { camera } from './camera/camera';
import { startCameraFeed } from './camera/feed';
import { postToHost } from './host';
import { setSource, startOutput } from './output';

// Start the output loop first: the host posts the shared buffer when it sees ready.
startOutput();
startCameraFeed(camera, setSource);
createApp(App).mount('#app');
postToHost({ t: 'ready', ui: __UI_VERSION__ });
