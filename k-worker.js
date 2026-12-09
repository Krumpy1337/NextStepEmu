'use strict';

import { WASI, File, OpenFile, PreopenDirectory, ConsoleStdout } from './node_modules/@bjorn3/browser_wasi_shim/dist/index.js';

self.onmessage = async event => {
  try {
    const { args, sources, output } = event.data;
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let text = '';
    const append = bytes => {
      text += decoder.decode(bytes, { stream: true });
      if (text.length > 1024 * 1024) throw new Error('K output limit exceeded.');
    };
    const entries = new Map(sources.map((source, index) => [`input${index}.k`, new File(encoder.encode(source))]));
    const directory = new PreopenDirectory('.', entries);
    const fds = [new OpenFile(new File(new Uint8Array())), new ConsoleStdout(append), new ConsoleStdout(append), directory];
    const wasi = new WASI(['k', ...args], [], fds);
    const response = await fetch('k.wasm?v=0ff4e694');
    if (!response.ok) throw new Error(`Could not load K compiler (${response.status}).`);
    const module = await WebAssembly.instantiate(await response.arrayBuffer(), { wasi_snapshot_preview1: wasi.wasiImport });
    const code = wasi.start(module.instance);
    text += decoder.decode();
    const artifact = output && entries.get('output.s');
    self.postMessage({ ok: true, code, text, assembly: artifact ? decoder.decode(artifact.data) : null });
  } catch (error) {
    self.postMessage({ ok: false, error: error.message || String(error) });
  }
};
