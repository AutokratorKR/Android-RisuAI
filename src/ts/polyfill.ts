import { ReadableStream, WritableStream, TransformStream } from "web-streams-polyfill/ponyfill/es2018";
import { Buffer as BufferPolyfill } from 'buffer'
import { polyfill as dragPolyfill} from "mobile-drag-drop"
import {scrollBehaviourDragImageTranslateOverride} from 'mobile-drag-drop/scroll-behaviour'
import rfdc from 'rfdc'
import { isIOS } from "./platform";
/**
 * Polyfill for structuredClone.
 * Falls back to rfdc (Really Fast Deep Clone) if structuredClone throws an error.
 */

const rfdcClone = rfdc({
  circles:false,
})
export function safeStructuredClone<T>(data:T):T{
  try {
      return structuredClone(data)
  } catch (error) {
      return rfdcClone(data)
  }
}

try {
    const testDom = document.createElement('div');
    const supports  = ('draggable' in testDom) || ('ondragstart' in testDom && 'ondrop' in testDom);
    testDom.remove()
    
    if((!supports) || isIOS()){
      globalThis.polyfilledDragDrop = true
      dragPolyfill({
        // use this to make use of the scroll behaviour
        dragImageTranslateOverride: scrollBehaviourDragImageTranslateOverride,
        // holdToDrag: 400,
        forceApply: true
      });
    }
} catch (error) {
    
}

globalThis.safeStructuredClone = safeStructuredClone

globalThis.Buffer = BufferPolyfill
//@ts-expect-error ponyfill WritableStream type is incompatible with globalThis.WritableStream
globalThis.WritableStream = globalThis.WritableStream ?? WritableStream
//@ts-expect-error ponyfill ReadableStream type is incompatible with globalThis.ReadableStream
globalThis.ReadableStream = globalThis.ReadableStream ?? ReadableStream
//@ts-expect-error ponyfill TransformStream type is incompatible with globalThis.TransformStream
globalThis.TransformStream = globalThis.TransformStream ?? TransformStream

// Resilient WebAssembly streaming fallback for Android WebView / Capacitor:
// If WebAssembly.instantiateStreaming or compileStreaming rejects due to an OEM WebView
// MIME header quirk, transparently fall back to ArrayBuffer compilation without crashing
// dynamic imports (such as @dqbd/tiktoken, RapidCBS, or wasmoon).
try {
  if (typeof WebAssembly !== 'undefined') {
    if (typeof WebAssembly.instantiateStreaming === 'function') {
      const origInstantiateStreaming = WebAssembly.instantiateStreaming.bind(WebAssembly)
      WebAssembly.instantiateStreaming = async (source: Response | PromiseLike<Response>, importObject?: WebAssembly.Imports) => {
        const resp = await source
        const fallbackClone = (resp && !resp.bodyUsed && typeof resp.clone === 'function') ? resp.clone() : null
        try {
          const result = await origInstantiateStreaming(resp, importObject)
          void fallbackClone?.body?.cancel().catch(() => {})
          return result
        } catch (err) {
          if (!fallbackClone || !resp?.ok || !(err instanceof TypeError)) {
            void fallbackClone?.body?.cancel().catch(() => {})
            throw err
          }
          const bytes = await fallbackClone.arrayBuffer()
          return await WebAssembly.instantiate(bytes, importObject)
        }
      }
    }
    if (typeof WebAssembly.compileStreaming === 'function') {
      const origCompileStreaming = WebAssembly.compileStreaming.bind(WebAssembly)
      WebAssembly.compileStreaming = async (source: Response | PromiseLike<Response>) => {
        const resp = await source
        const fallbackClone = (resp && !resp.bodyUsed && typeof resp.clone === 'function') ? resp.clone() : null
        try {
          const mod = await origCompileStreaming(resp)
          void fallbackClone?.body?.cancel().catch(() => {})
          return mod
        } catch (err) {
          if (!fallbackClone || !resp?.ok || !(err instanceof TypeError)) {
            void fallbackClone?.body?.cancel().catch(() => {})
            throw err
          }
          const bytes = await fallbackClone.arrayBuffer()
          return await WebAssembly.compile(bytes)
        }
      }
    }
  }
} catch {
  // Ignore if WebAssembly globals are read-only
}
