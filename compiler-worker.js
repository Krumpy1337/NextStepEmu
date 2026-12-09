'use strict';

import { Clang, LLD, setUpSysroot } from './node_modules/browsercc/dist/index.js';
import { WASI, File, OpenFile, ConsoleStdout } from './node_modules/@bjorn3/browser_wasi_shim/dist/index.js';

const outputLimit = 1024 * 1024;

async function invocationFor(source, includeDirectory) {
  let diagnostics = '';
  const clang = await Clang({ thisProgram: 'clang', printErr: line => { diagnostics += line + '\n'; } });
  clang.FS.writeFile('input.c', source);
  clang.FS.mkdirTree('/lib/wasm32-wasi');
  clang.FS.mkdirTree('/include/c++/v1');
  clang.FS.writeFile('/lib/wasm32-wasi/crt1-command.o', new Uint8Array());
  clang.FS.writeFile('/lib/wasm32-wasi/crt1-reactor.o', new Uint8Array());
  if (clang.callMain(['-x', 'c', '-std=c17', `-I${includeDirectory}`, 'input.c', '-###']) !== 0) {
    throw new Error(diagnostics || 'Clang driver failed.');
  }
  const argsFor = key => {
    const line = diagnostics.split('\n').find(item => item.includes(key));
    const matches = line && line.match(/"([^"]*)"/g);
    if (!matches) throw new Error(`Could not determine ${key} invocation.\n${diagnostics}`);
    const args = matches.map(item => item.slice(1, -1)).slice(1);
    const index = args.indexOf('-o');
    if (index < 0 || !args[index + 1]) throw new Error(`Missing ${key} output path.`);
    return { args, artifact: args[index + 1] };
  };
  return { compiler: argsFor('-cc1'), linker: argsFor('wasm-ld') };
}

async function compile(source, includeDirectory, extraFiles) {
  let diagnostics = '';
  const append = line => {
    if (diagnostics.length + line.length > outputLimit) throw new Error('Compiler output limit exceeded.');
    diagnostics += line + '\n';
  };
  const clangPromise = Clang({ thisProgram: 'clang', printErr: append });
  const lldPromise = LLD({ thisProgram: 'wasm-ld', printErr: append });
  const response = await fetch('./node_modules/browsercc/dist/sysroot.tar');
  if (!response.ok) throw new Error(`Could not load compiler sysroot (${response.status}).`);
  const sysroot = await response.arrayBuffer();
  const invocation = await invocationFor(source, includeDirectory);
  const clang = await clangPromise;
  clang.FS.writeFile('input.c', source);
  setUpSysroot(clang, sysroot, extraFiles);
  if (clang.callMain(invocation.compiler.args) !== 0) return { diagnostics, binary: null };
  const object = clang.FS.readFile(invocation.compiler.artifact, { encoding: 'binary' });
  const lld = await lldPromise;
  lld.FS.writeFile(invocation.compiler.artifact, object);
  setUpSysroot(lld, sysroot, extraFiles);
  if (lld.callMain(invocation.linker.args) !== 0) return { diagnostics, binary: null };
  return { diagnostics, binary: lld.FS.readFile(invocation.linker.artifact, { encoding: 'binary' }) };
}

async function run(binary, args) {
  let text = '';
  const decoder = new TextDecoder();
  const append = data => {
    text += decoder.decode(data, { stream: true });
    if (text.length > outputLimit) throw new Error('Program output limit exceeded.');
  };
  const fds = [new OpenFile(new File(new Uint8Array())), new ConsoleStdout(append), new ConsoleStdout(append)];
  const wasi = new WASI(['program', ...args], [], fds);
  const instance = await WebAssembly.instantiate(binary, { wasi_snapshot_preview1: wasi.wasiImport });
  const code = wasi.start(instance.instance);
  text += decoder.decode();
  return { text, code };
}

self.onmessage = async event => {
  try {
    const result = event.data.action === 'compile'
      ? await compile(event.data.source, event.data.includeDirectory, event.data.extraFiles)
      : await run(event.data.binary, event.data.args);
    self.postMessage({ ok: true, ...result });
  } catch (error) {
    self.postMessage({ ok: false, error: error.message || String(error) });
  }
};
