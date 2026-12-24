import "./ts/polyfill";
import "core-js/actual"
import "./ts/storage/database.svelte"
import App from "./App.svelte";
import { loadData } from "./ts/bootstrap";
import { initHotkey } from "./ts/hotkey";
import { preLoadCheck } from "./preload";
import { mount } from "svelte";

import { isCapacitor } from "./ts/platform";

window.addEventListener('vite:preloadError', (event) => {
    console.error("Chunk load error detected:", event);
    if (isCapacitor) {
        // Android RisuAI runs locally without a remote web server; prevent misleading
        // "server updated" alerts and let caller/fallback handle or surface the real error.
        event.preventDefault();
        return;
    }
    alert("The server has been updated or the network connection has been lost. Please refresh the page.");
});

preLoadCheck()
let app = mount(App, {
    target: document.getElementById("app"),
});
loadData()
initHotkey()
document.getElementById('preloading').remove()

export default app;