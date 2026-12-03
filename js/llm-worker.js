// The model runs in this Web Worker so that loading it (seconds of GPU compilation) and generating text never freeze the page.
// WebLLM's own handler does all the work; the page talks to it through CreateWebWorkerMLCEngine (see js/local-llm.js).
import { WebWorkerMLCEngineHandler } from '../vendor/web-llm/index.js';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => handler.onmessage(msg);
