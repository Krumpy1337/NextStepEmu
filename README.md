# NeXTstep on the web

A browser-based desktop inspired by NeXTSTEP and the Workspace Manager, with a touch of early-2000s anime nostalgia. Explore a virtual filesystem, use a Unix-style terminal, write code, and run TempleOS in an emulator.

**[Open the desktop](https://nextstep.krumpy.xyz/)** · [Getting started](#getting-started) · [Terminal and compilers](#terminal-and-compilers) · [Applications](#applications) · [Deployment](#deployment)

This is an independent homage, not an official NeXT or Apple product. It simulates a desktop in the browser; it is not NeXTSTEP itself.

## Highlights

- **A desktop to explore:** movable windows, a dock, File Viewer, themes, and a shared virtual filesystem.
- **A Unix-style terminal:** file commands, pipes, `grep`, `tree`, `history`, a lightweight Vim-style editor, and a browser resource monitor.
- **In-browser compilers:** compile C to WebAssembly with `cc`, or use [K](https://github.com/Krumpy1337/k) to emit x86-64 assembly.
- **TempleOS:** boot the stock TempleOS 5.03 ISO in a browser-based x86-64 emulator with a persistent virtual disk.
- **Windows XP:** use your own licensed installation ISO in a separate, offline browser VM.
- **Everyday apps:** Code Editor, Project Tracker, office tools, Pixel Paint, games, music, chat, and more.
- **Account workspaces:** virtual files sync for signed-in accounts; guest files stay in the browser.

## Getting started

You need Python 3, Node.js and npm. From the project directory, install the dependencies:

```sh
npm ci --ignore-scripts
python -m pip install -r requirements.txt
```

Set the origin and start the application server. In PowerShell:

```powershell
$env:NEXTSTEP_ORIGIN = 'http://127.0.0.1:18765'
python server.py
```

In a POSIX shell:

```sh
export NEXTSTEP_ORIGIN='http://127.0.0.1:18765'
python server.py
```

Open [http://127.0.0.1:18765](http://127.0.0.1:18765) and select **Continue as guest**. A static file server alone cannot provide login or account management. To initialize a new account store, run `python server.py --init-admin` and provide the initial admin password on standard input. Discord and Spotify integrations require separate configuration described below.

Run the server tests with:

```sh
python -m unittest discover -s tests -p test_server.py
```

## Using the desktop

The Workspace button opens the application menu. Right-click the desktop or items and empty space in File Viewer for context menus: create or delete virtual files, open items, or open Terminal in a virtual folder. Desktop-created items appear in the Desktop folder in File Viewer; they are not files on your device. Open applications from the Workspace menu, the dock, or the desktop icons. Drag windows by their title bars, resize them from the bottom-right corner, or use their title-bar buttons to close or minimize them. Windows can cover the dock and workspace button. Minimized windows appear along the bottom; select one to restore it. Closing does not add a minimized item. Each window has File and Window menus; Save is available for editable documents and Ctrl+S also saves. Preferences lets you choose the supplied wallpaper or a solid background and a window color theme. System Properties displays simulated historical specifications, not the VM's real hardware.

Window animations are on by default, including when the system requests reduced motion. In Preferences, set **Window animations** to **Follow system motion preference** or **Off** to reduce motion.

Preferences separates **Solid colors** from **Images**. Add PNG, JPG/JPEG, GIF, WebP, AVIF, BMP, or ICO pictures directly to `wallpapers/`; the server discovers them automatically without a manifest or restart. Select **Refresh images** (or reload the desktop) to pick up added or removed pictures. Image choices have thumbnail previews and remember your selection using the existing background settings. Choosing a background replaces a Pixel Paint wallpaper and any Theme Studio desktop color override. Files in this folder are public; subfolders, symbolic links, and other file types are not listed or served.

## Terminal and compilers

The terminal shows a simulated NeXTstation and runs a small Unix-style command set against a virtual filesystem. Account files are cached in the browser and synced to the server; guest files stay in the browser. The prompt shows the current user, simulated computer, and directory. Type `help` for the supported commands; `>` and `>>` write virtual files, Tab completes commands and virtual paths, and the up/down arrows recall commands. `history` lists this session's commands. `tree [-a] [path]` shows virtual files and folders; `grep [-invF] pattern [files...]` searches files or piped input using JavaScript regular expressions (`-F` matches literal text). Text commands can be piped and redirected, for example `ls | grep -F .txt > matches.txt`; interactive apps, filesystem-changing commands, `cc`, `k`, and compiled programs cannot use pipes. ANSI text colors are supported; try `echo -e '\e[35mHello\e[0m'`. Command chaining, input redirection, permissions, and a real shell are not implemented. The virtual filesystem is shared with File Viewer, but separate from Notes. File copy and move refuse to overwrite existing files.

`vim filename` opens a lightweight editor for virtual text files. Press `i` (or `a`) to insert, Tab to insert a tab, Escape for normal mode, and use `:w`, `:q`, `:wq`, or `:q!`. C source and header files have basic syntax colors. Arrow keys move the cursor; this is not a full Vim implementation. Saving refuses to overwrite a file changed in File Viewer while it was open.

`btop` opens a full-screen resource monitor modeled on btop++, and enlarges the Terminal window if needed. It shows live measurements from the browser: the CPU graph is the main thread's load, plus the JS heap (Chromium-based browsers only), the site's browser storage, the files in your workspace, and download and request rates. The process list shows simulated NeXT system processes alongside the desktop apps you have open or minimized, Terminal's shell and btop itself, and a running TempleOS VM. Use ↑/↓, Page Up/Page Down, the mouse wheel, or a click to select a process. Enter (or a double-click) brings its window to the front, and `k` then `y` closes it (system processes can't be killed). `+`/`-` change the update interval, and `q`, Escape, or Ctrl+C quit.

`cc hello.c` compiles one virtual C17 source file to `a.out`; use `cc hello.c -o hello` to choose another output, then run `./hello`. Local quoted headers in the source directory are available. The first compilation downloads approximately 95 MB of compiler assets. Compilation and execution run in a browser worker, never on the VM. Ctrl+C cancels them; compilation times out after 120 seconds and programs after 10 seconds. Output is limited to 1 MiB. Executables are WebAssembly stored in the virtual filesystem, so they count against the account sync limit. This is a limited WASI runtime: standard input is empty, arguments must be ASCII, programs cannot access the virtual filesystem or network, and pipes, redirection, multiple source files and compiler flags other than `-o` are unsupported. It is not a native Unix compiler or shell.

The compiler uses [browsercc](https://github.com/BertalanD/browsercc) (MIT) and [browser_wasi_shim](https://github.com/bjorn3/browser_wasi_shim) (MIT or Apache-2.0); their license texts are included in the installed packages. The worker's compilation pipeline adapts browsercc's driver and linking steps to retain the generated WebAssembly bytes.

`k` runs the [K compiler](https://github.com/Krumpy1337/k) in a browser worker. Use `k check hello.k`, `k emit hello.k`, or `k compile hello.k hello.s x86_64-krumpyos`; `lex` and `parse` are also available. Compile supports multiple source files and `-o output.s`. The default target is `x86_64-unknown-linux-gnu`; `aarch64-krumpyos` is reserved upstream and reports an error. The output is x86-64 assembly, not a WASI executable, and cannot be run by `./program` or booted as KrumpyOS here. K has no access to the host filesystem or network; sources and output use the virtual filesystem. Ctrl+C cancels compilation, which times out after 120 seconds, and diagnostics are limited to 1 MiB. The bundled `k.wasm` was built from K revision `0ff4e694052d60a099636a654eb3f34781caeefa` with Rust 1.98.1 using `cargo build --release --target wasm32-wasip1`. Its upstream Cargo manifest declares MIT licensing; see [K-NOTICE.txt](K-NOTICE.txt).

## TempleOS

**TempleOS** runs the stock TempleOS 5.03 ISO in the [v64](https://github.com/speedyHKjournalist/v64) x86-64 emulator, entirely in your browser. Open it from the Workspace menu, the dock, or `open templeos` in Terminal, then select **Power On**; the first start downloads about 23 MB. Click the screen to type into TempleOS; keystrokes go to the VM only while its screen is focused. **Capture Mouse** locks the pointer to the VM; press Escape to release it. A new disk starts the live CD: answer `y` to install TempleOS, `y` for a virtual machine, then press Enter to accept the defaults. After installation, choose `1` (Drive C) at the TempleOS boot loader. Some steps take a few minutes.

The 128 MiB TempleOS hard disk is stored in the browser's private origin storage (OPFS), separately for each account and for guests in that browser. It is not uploaded or synced and does not count against account file storage; clearing site data deletes it. Writes are saved about a second after they happen, and **Shut Down**, closing the window, and signing out save and stop the VM. Minimizing keeps it running. The disk can be open in only one tab at a time. **Erase Disk…** deletes the disk while the VM is off. TempleOS has no network or sound card here; it needs a browser with OPFS and module workers and has been tested in Chromium-based browsers.

The TempleOS assets are in `temple/`; see [temple/NOTICE.txt](temple/NOTICE.txt). TempleOS is in the public domain. v64 is BSD-2-Clause (with MIT floppy-controller code). The SeaBIOS firmware is LGPL-3.0; its license texts, build configuration, and corresponding source are in `temple/licenses` and are served with the site.

## Windows XP

The **Windows XP** app uses the same browser-based v64 emulator. Open it from the Workspace menu, the dock, or `open windowsxp` in Terminal. Bring your own licensed, bootable 32-bit Windows XP installation ISO and product key; neither is included. Select the ISO using the file picker (for example, from your local `winxp` folder) and power on to run Setup on a new 4 GiB virtual disk. During Setup's reboots, do not press a key at the CD boot prompt; after installation, power off and use **Eject ISO** to boot the hard disk directly. The ISO is read locally and must be selected again after reloading the page.

Click the screen to send keyboard input; **Capture Mouse** locks the pointer (Escape releases it). Shut Windows down from its Start menu before using **Power Off**, closing the window, or signing out: these controls stop the VM, not a graceful Windows shutdown. Minimizing keeps the VM running. The disk is stored locally in browser OPFS, separately from TempleOS and per account (guests share a guest disk on the same browser). It is not synced or backed up; clearing site data or **Erase Disk…** deletes it. Only one tab can use the disk at a time. Allow at least 4 GiB of browser storage and use a Chromium-based browser with OPFS and module workers. The VM has no network or sound. XP is obsolete; keep it offline. Installation speed and compatibility depend on the image and emulator; a full XP installation has not been verified by this project.

## Applications

The Web Browser includes original retro-themed bookmarks and attempts to display HTTP(S) addresses in a sandboxed frame. Many websites prohibit embedding, and insecure HTTP pages may be blocked on HTTPS; use **Open in new tab** when that happens. Its back and forward buttons track addresses entered or selected using the browser's own controls.

The File Viewer shares the terminal's virtual filesystem: create, open, edit, and delete files and folders there. Applications and Office are shortcut collections. Office contains an independent plain-text Writer, a small spreadsheet with arithmetic and cell references, and a simple slide editor. These apps do not import or export Microsoft Office formats.

**Code Editor** is a lightweight retro-inspired, single-file text editor. Its Explorer expands the desktop's virtual workspace and a local folder selected with **Open folder...** or connected through File Viewer's Local Drive. Open UTF-8 text files (up to 5 MiB), edit with line numbers, basic syntax colors and Tab indentation, and use Save or Ctrl+S. Syntax colors support common markup, JavaScript/TypeScript, CSS, JSON, Python, C-family and shell files; highlighting is disabled for files over 200 KiB. Virtual files use the existing account sync and refuse to overwrite changes made elsewhere. Supported browsers can save local files directly; other browsers download a copy instead. Files with mixed line endings, binary contents, or invalid UTF-8 are not supported. Drafts are held only in the current tab and are not automatically saved. Local files are not uploaded; saved account workspace files sync to the server. Closing the editor window retains the draft until the tab is closed or reloaded.

File Viewer's **Local Drive** maps a folder you choose on your device using browser folder permissions; it is not a network drive. It requires a browser supporting the File System Access API and a secure context (for example, Chromium over HTTPS). Open files in Code Editor, or right-click empty space and items to create or permanently delete real files and folders. The selected folder handle is remembered in browser storage separately for guests and each account; reconnecting may require permission again. **Forget drive** removes the saved handle but does not revoke browser site permission. The virtual Desktop and simulated Terminal remain separate and cannot access local-drive files. Local files are not uploaded by these apps.

The Workspace menu includes **Pixel Paint** (draw, save a PNG to the virtual Desktop, or use it as wallpaper), **Arcade** (Snake and Minesweeper), **Media Viewer** (supported media stored as data URLs in virtual files and media on a connected Local Drive), **System Monitor** (browser storage, open windows and Spotify status), **Calendar & Tasks**, **Sticky Notes**, **Retro Chat**, and **Theme Studio** (colors, icon style and optional interface sounds). Reminders appear only while the desktop is open. Local media stays on the device. Virtual media counts toward the virtual file sync limit.

**Project Tracker**, also in the Workspace menu, keeps personal projects and issues in Backlog, In Progress, and Done. Add or edit issues, select a status to move them, and confirm before deleting issues or projects. A new workspace starts with a KrumpyOS boot-image backlog issue; no KrumpyOS VM is included yet. Its data is stored in the hidden `.project-tracker.json` virtual home file, so account file sync and conflict recovery apply; guest data stays in the browser. If the file changes elsewhere, select Reload before editing. The tracker is not a shared or collaborative board.

Retro Chat is a public room: guests can read, and signed-in accounts can post. Administrators can delete messages. Messages are hidden after 30 days and deleted on startup or by the hourly cleanup while the server is running; deleting an account also deletes its messages. The latest 100 messages are shown. Messages are visible to other visitors and server operators and are not end-to-end encrypted.

## Accounts and storage

Visitors can enter as a guest, with an existing password account, or with Discord. Discord accounts are standard users identified by their immutable Discord ID; guest data is not transferred. Administrators can add accounts, inspect account files and settings, and delete standard users and their server data in **Users & Groups**. Administrator accounts cannot be deleted there. Passwords are hashed on the server. Account virtual files sync automatically across devices and are stored in the account database, not as host filesystem files. The File Viewer shows sync errors; retry occurs periodically. Signing out waits for sync. Existing browser files are uploaded when the account has no server copy. If both copies differ, the server copy is kept and the entire local tree is preserved in a dated **Recovered files** folder in Home. A single sync request is limited to 2 MiB. File sync requires a browser supporting Web Locks; without it files stay local and an error is displayed.

Discord accounts also sync notes, office drafts, background, window theme and animation settings, as well as calendar entries, sticky notes, arcade scores and Theme Studio settings. If another device changes the same item, the server version is not overwritten; the local draft stays in this browser and Preferences offers a download before it is discarded. Unsynced drafts from closed tabs likewise remain available for download in that browser. Password accounts keep these settings browser-local. Guest data is shared by guests using the same browser. These data are not end-to-end encrypted; the VM administrator and people with access to the browser or account database can read them.

Configure `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET` privately in the server environment and register `https://krumpy.xyz/auth/discord/callback` and `https://nextstep.krumpy.xyz/auth/discord/callback` in the Discord application. Both services must use the same account database. Do not put credentials in the public site directory.

Discord usernames appear in account labels, Users & Groups, and the terminal. The username is refreshed when the user signs in; existing accounts must sign in again to populate it. The immutable Discord ID remains the account key, and existing virtual home-folder paths stay unchanged when a username changes.

At `krumpy.xyz`, visitors enter automatically as guests and the Web Browser opens the portfolio at `portfolio.krumpy.xyz`. Cloudflare redirects `www.krumpy.xyz` to `https://krumpy.xyz` and HTTP requests for `krumpy.xyz` to HTTPS, preserving the path and query string. Use Sign out in Preferences to reach account sign-in. The existing `nextstep.krumpy.xyz` desktop retains its original login and welcome screen. Browser-local data, including TempleOS disks, is separate for each hostname.

When the portfolio is open in the Web Browser, it follows the workspace window theme selected in Preferences. Direct visits to the portfolio use the blue theme; other websites are not themed.

## Spotify integration

**Music Player** connects a Spotify Premium account using Spotify's Web Playback SDK and authorization code flow with PKCE. It periodically displays and controls playback on the active Spotify Connect device, and offers track search and paginated playlists. Search results and playlists play on the active device; if none is active, they use **NeXT Jukebox** when available. Choose **Play on this desktop** to transfer playback here. Spotify may not report every device or allow every action, and changes can take a few seconds to appear. Playback continues when the window is minimized or closed; disconnect or close the tab to stop the desktop player. Mobile browsers may require a tap before audio plays.

The Spotify client ID is public; configure `spotify-config.js` and the server's `SPOTIFY_CLIENT_ID` with the ID from the Spotify developer dashboard. Never publish the client secret. Register `https://krumpy.xyz/spotify-callback.html` and `https://nextstep.krumpy.xyz/spotify-callback.html` as redirect URIs. Spotify's personal tier limits the app to the developer and authorized users. Guests and password accounts keep Spotify tokens only in the current tab. For Discord accounts the refresh token is sent to the server and encrypted in the account database; the server refreshes and rotates it and returns short-lived access tokens to the browser. Search and playback requests go directly to Spotify. Disconnect removes the stored token; to revoke authorization, visit [Spotify account apps](https://www.spotify.com/account/apps/). Spotify can expire or revoke a connection, requiring a new sign-in.

Set `NEXTSTEP_SPOTIFY_KEY` to a private Fernet key generated with `python -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"`. Both desktop services need the same key. Store it outside public files and back it up separately from the account database; losing or changing it makes stored Spotify connections unreadable and requires users to reconnect. Server operators with the key can decrypt the tokens. Never show the key or tokens in the administration UI.

The `.env` file contains deployment credentials and is excluded from Git. Never commit it or publish it through the web server; serve only the website files.

## Deployment

The VM serves the website files from `~/nextstep-auth-site` on `127.0.0.1:18765`, using `~/nextstep-server/server.py`. The `nextstep-site` and `nextstep-tunnel` systemd services start the application server and Cloudflare connector at boot. The public hostname is `nextstep.krumpy.xyz`; its remotely managed Cloudflare tunnel is `nextstep-web`.

After editing the site, upload the public HTML, CSS, JavaScript, images, `k.wasm`, `K-NOTICE.txt`, `wallpapers`, `retro` and `temple` directories, and the compiler's pinned `node_modules/browsercc/dist` and `node_modules/@bjorn3/browser_wasi_shim/dist` assets to `~/nextstep-auth-site` on the VM. The server program belongs outside that directory. Restart `nextstep-site` after changing `server.py`; static asset changes do not require a restart. Do not upload `.env` or the project directory itself.

The `krumpy-desktop` service uses the same server and account database with `NEXTSTEP_ORIGIN=https://krumpy.xyz`, port `18767`, and a separate public directory at `~/nextstep-krumpy-site`. Upload public asset changes to both site directories when they should apply to both hostnames, and restart both desktop services after changing `server.py`. The `nextstep-web` tunnel routes each hostname to its corresponding port.

On the VM, check the services with `systemctl status nextstep-site krumpy-desktop nextstep-tunnel`. The account database is in `~/.local/share/nextstep`, outside the public directories. The tunnel token is kept in `~/.config/nextstep/tunnel.token`; keep it private and out of Git.

Stopping the desktop services can also stop `nextstep-tunnel`; after maintenance, start the tunnel and verify both public hostnames as well as the local services.
