const DISK_SIZE = 4 * 1024 * 1024 * 1024;
const session = window.nextstepSession;
const diskName = `nextstep-windowsxp-${session.role === 'guest' ? 'guest' : `user-${session.id}`}.img`;
const metadataName = diskName.replace(/\.img$/, '.json');
const app = document.getElementById('window-windowsxp');
const screen = document.getElementById('xp-screen');
const status = document.getElementById('xp-status');
const powerButton = document.getElementById('xp-power');
const mouseButton = document.getElementById('xp-mouse');
const eraseButton = document.getElementById('xp-erase');
const isoInput = document.getElementById('xp-iso');
const ejectButton = document.getElementById('xp-eject');
let emulator = null;
let state = 'off';
let starting = null;
let stopping = null;
let cancelled = false;

function setState(next, message) {
  state = next;
  if (message) status.textContent = message;
  powerButton.textContent = next === 'off' ? 'Power On' : 'Power Off';
  powerButton.disabled = next === 'starting' || next === 'stopping';
  mouseButton.disabled = next !== 'running';
  eraseButton.disabled = next !== 'off';
  isoInput.disabled = next !== 'off';
  ejectButton.disabled = next !== 'off' || !isoInput.files.length;
}

function setInput(enabled) {
  if (!emulator || state !== 'running') return;
  emulator.keyboard_set_enabled(enabled);
  emulator.mouse_set_enabled(enabled);
}

async function storageRoot() {
  if (!navigator.storage?.getDirectory) throw new Error('This browser does not support the private file storage required by the VM.');
  return navigator.storage.getDirectory();
}

async function prepareDisk(hasIso) {
  const root = await storageRoot();
  let handle;
  try {
    handle = await root.getFileHandle(diskName);
  } catch (error) {
    if (error.name !== 'NotFoundError') throw error;
    if (!hasIso) throw new Error('Select your Windows XP installation ISO before starting a new disk.');
    handle = await root.getFileHandle(diskName, { create: true });
  }
  const file = await handle.getFile();
  if (file.size === DISK_SIZE) return;
  if (file.size !== 0) throw new Error(`The saved disk has an unexpected size (${file.size} bytes). It was left unchanged; use Erase Disk to start over.`);
  if (!hasIso) throw new Error('Select your Windows XP installation ISO before starting a new disk.');
  const writer = await handle.createWritable();
  await writer.truncate(DISK_SIZE);
  await writer.close();
}

function errorMessage(error) {
  console.error('Windows XP VM error:', error);
  if (error?.name === 'QuotaExceededError') return 'Not enough browser storage for the 4 GiB Windows XP disk. Free space or increase the site storage quota, then try again.';
  const message = error?.message || error?.reason || String(error);
  return /NoModificationAllowed|lock|access handle/i.test(message)
    ? 'The Windows XP disk may be in use in another tab or window. Close it there first.'
    : `Error: ${message}`;
}

function powerOn() {
  if (state !== 'off') return;
  cancelled = false;
  const iso = isoInput.files[0];
  setState('starting', 'Preparing the 4 GiB virtual disk…');
  starting = (async () => {
    try {
      await prepareDisk(Boolean(iso));
      if (cancelled) return;
      status.textContent = 'Loading the emulator…';
      const { V86 } = await import('/temple/libv86.mjs');
      if (cancelled) return;
      const machine = new V86({
        cpu_type: 'x86',
        graphics_adapter: 'bochs_vga',
        graphics_adapter_path: '/temple/v86-bochs-vga.js',
        cpu_worker: true,
        cpu_worker_url: '/temple/cpu-worker.js',
        wasm_path: '/temple/v86.wasm',
        boot_order: iso ? 0x123 : 0x132,
        net_device: { type: 'none' },
        audio_device: 'none',
        memory_size: 512 * 1024 * 1024,
        vram_size: 8 * 1024 * 1024,
        screen_container: screen,
        bios: { url: '/temple/seabios.bin' },
        vga_bios: { url: '/temple/vgabios.bin' },
        ...(iso ? { cdrom: { buffer: iso, async: true } } : {}),
        hda: { url: `opfs:${diskName}`, size: DISK_SIZE, disk_option: 'read_write' },
        autostart: true
      });
      emulator = machine;
      machine.add_listener('emulator-ready', () => {
        if (emulator !== machine || cancelled) return;
        setState('running', 'Running. Click the screen to type. Shut down Windows inside the guest before powering off the VM.');
        setInput(screen.contains(document.activeElement));
      });
      machine.add_listener('emulator-error', error => {
        if (emulator !== machine || cancelled) return;
        const message = errorMessage(error);
        if (state === 'starting') {
          powerOff().then(() => { status.textContent = message; }).catch(() => {});
        } else status.textContent = message;
      });
      machine.add_listener('disk-error', error => {
        if (emulator === machine) status.textContent = `Disk error: ${error?.reason || 'the browser disk could not be read or written'}. Shut down Windows and power off the VM.`;
      });
    } catch (error) {
      if (!cancelled) setState('off', errorMessage(error));
    }
  })();
}

function powerOff() {
  if (stopping) return stopping;
  if (state === 'off') return Promise.resolve();
  cancelled = true;
  setState('stopping', 'Stopping the VM and saving the disk…');
  stopping = (async () => {
    try {
      if (starting) await starting;
      if (emulator) await emulator.destroy();
      emulator = null;
      screen.querySelector('.temple-text').textContent = '';
      screen.querySelector('canvas').style.display = 'none';
      setState('off', 'Powered off. Your disk is stored in this browser.');
    } catch (error) {
      setState('running', `${errorMessage(error)}. The VM could not be stopped; try again.`);
      throw error;
    } finally {
      starting = null;
      stopping = null;
    }
  })();
  return stopping;
}

async function eraseDisk() {
  if (state !== 'off' || !confirm('Erase the Windows XP disk stored in this browser? Everything on it will be lost.')) return;
  try {
    const root = await storageRoot();
    for (const name of [diskName, metadataName]) {
      try {
        await root.removeEntry(name);
      } catch (error) {
        if (error.name !== 'NotFoundError') throw error;
      }
    }
    status.textContent = 'Disk erased. Select an installation ISO to start again.';
  } catch (error) {
    status.textContent = errorMessage(error);
  }
}

powerButton.addEventListener('click', () => {
  if (state === 'off') powerOn();
  else powerOff().catch(() => {});
});
mouseButton.addEventListener('click', () => {
  screen.focus();
  emulator?.lock_mouse();
});
eraseButton.addEventListener('click', eraseDisk);
isoInput.addEventListener('change', () => { ejectButton.disabled = !isoInput.files.length; });
ejectButton.addEventListener('click', () => {
  isoInput.value = '';
  ejectButton.disabled = true;
});
screen.addEventListener('focus', () => setInput(true));
screen.addEventListener('blur', () => setInput(false));
screen.addEventListener('pointerdown', () => screen.focus());
app.querySelector('.window-close').addEventListener('click', () => powerOff().catch(() => {}), { capture: true });
window.addEventListener('beforeunload', event => {
  if (state !== 'off') event.preventDefault();
});
window.windowsXpShutdown = powerOff;
window.windowsXpState = () => state;
setState('off');
