const DISK_SIZE = 128 * 1024 * 1024;
const session = window.nextstepSession;
const diskName = `nextstep-templeos-${session.role === 'guest' ? 'guest' : `user-${session.id}`}.img`;
const metadataName = diskName.replace(/\.img$/, '.json');
const app = document.getElementById('window-templeos');
const screen = document.getElementById('temple-screen');
const status = document.getElementById('temple-status');
const powerButton = document.getElementById('temple-power');
const mouseButton = document.getElementById('temple-mouse');
const eraseButton = document.getElementById('temple-erase');
let emulator = null;
let state = 'off';
let stopping = null;

function setState(next, message) {
  state = next;
  if (message) status.textContent = message;
  powerButton.textContent = next === 'off' ? 'Power On' : 'Shut Down';
  powerButton.disabled = next === 'starting' || next === 'stopping';
  mouseButton.disabled = next !== 'running';
  eraseButton.disabled = next !== 'off';
}

function setInput(enabled) {
  if (!emulator || state !== 'running') return;
  emulator.keyboard_set_enabled(enabled);
  emulator.mouse_set_enabled(enabled);
}

async function storageRoot() {
  if (!navigator.storage?.getDirectory) throw new Error('This browser does not support the private file storage TempleOS needs.');
  return navigator.storage.getDirectory();
}

async function prepareDisk() {
  const root = await storageRoot();
  const handle = await root.getFileHandle(diskName, { create: true });
  const file = await handle.getFile();
  if (file.size === DISK_SIZE) return;
  if (file.size !== 0) throw new Error(`The saved disk has an unexpected size (${file.size} bytes). It was left unchanged; use Erase Disk to start over.`);
  const writer = await handle.createWritable();
  await writer.truncate(DISK_SIZE);
  await writer.close();
}

function fail(error) {
  console.error('TempleOS error:', error);
  return `Error: ${error?.message || error?.reason || error}`;
}

async function powerOn() {
  setState('starting', 'Preparing the virtual hard disk…');
  try {
    if (navigator.storage.persist) navigator.storage.persist().catch(() => {});
    await prepareDisk();
    status.textContent = 'Loading the emulator…';
    const { V86 } = await import('/temple/libv86.mjs');
    const machine = new V86({
      cpu_type: 'x86_64',
      graphics_adapter: 'bochs_vga',
      graphics_adapter_path: '/temple/v86-bochs-vga.js',
      cpu_worker: true,
      cpu_worker_url: '/temple/cpu-worker.js',
      wasm_path: '/temple/v86.wasm',
      boot_order: 0x132,
      net_device: { type: 'none' },
      audio_device: 'none',
      memory_size: 512 * 1024 * 1024,
      vram_size: 8 * 1024 * 1024,
      screen_container: screen,
      bios: { url: '/temple/seabios.bin' },
      vga_bios: { url: '/temple/vgabios.bin' },
      cdrom: { url: '/temple/TempleOS-5.03.iso' },
      hda: { url: `opfs:${diskName}`, size: DISK_SIZE, disk_option: 'read_write' },
      autostart: true
    });
    emulator = machine;
    machine.add_listener('emulator-ready', () => {
      if (emulator !== machine) return;
      setState('running', 'Running. Click the screen to type. On a new disk, TempleOS starts from the live CD: answer y to install it. Once installed, press 1 (Drive C) at the boot loader.');
      setInput(screen.contains(document.activeElement));
    });
    machine.add_listener('emulator-error', error => {
      if (emulator !== machine) return;
      const message = fail(error);
      if (state === 'starting') powerOff().then(() => { status.textContent = describeStartError(message); });
      else status.textContent = message;
    });
    machine.add_listener('disk-error', error => {
      if (emulator === machine) status.textContent = `Disk error: ${error?.reason || 'the browser disk could not be read or written'}. Shut down to save, then try again.`;
    });
  } catch (error) {
    const message = fail(error);
    await powerOff();
    status.textContent = describeStartError(message);
  }
}

function describeStartError(message) {
  return /NoModificationAllowed|lock|access handle/i.test(message)
    ? 'The TempleOS disk is in use in another tab or window. Close it there first.'
    : message;
}

function powerOff() {
  if (stopping) return stopping;
  const machine = emulator;
  if (!machine) {
    setState('off');
    return Promise.resolve();
  }
  setState('stopping', 'Saving the disk and shutting down…');
  stopping = (async () => {
    try {
      await machine.destroy();
      setState('off', 'Powered off. Your disk is saved in this browser.');
    } catch (error) {
      setState('off', `${fail(error)}. Recent disk changes may not have been saved.`);
    } finally {
      emulator = null;
      stopping = null;
      screen.querySelector('.temple-text').textContent = '';
      screen.querySelector('canvas').style.display = 'none';
    }
  })();
  return stopping;
}

async function eraseDisk() {
  if (state !== 'off' || !confirm('Erase the TempleOS hard disk stored in this browser? Everything installed or saved in TempleOS will be lost.')) return;
  try {
    const root = await storageRoot();
    for (const name of [diskName, metadataName]) {
      try {
        await root.removeEntry(name);
      } catch (error) {
        if (error.name !== 'NotFoundError') throw error;
      }
    }
    status.textContent = 'Disk erased. Power on to boot the live CD and install again.';
  } catch (error) {
    status.textContent = fail(error);
  }
}

powerButton.addEventListener('click', () => (state === 'off' ? powerOn() : powerOff()));
mouseButton.addEventListener('click', () => {
  screen.focus();
  emulator?.lock_mouse();
});
eraseButton.addEventListener('click', eraseDisk);
screen.addEventListener('focus', () => setInput(true));
screen.addEventListener('blur', () => setInput(false));
screen.addEventListener('pointerdown', () => screen.focus());
app.querySelector('.window-close').addEventListener('click', () => powerOff(), { capture: true });
window.addEventListener('beforeunload', event => {
  if (emulator) event.preventDefault();
});
window.templeShutdown = powerOff;
window.templeState = () => state;
setState('off');
