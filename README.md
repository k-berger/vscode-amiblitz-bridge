# AmiBlitz Bridge for VS Code

Compile and run AmiBlitz3 programs on an emulated Amiga (Amiberry) without opening the AmiBlitz IDE.

```
VS Code ──TCP──▶ Amiberry serial port ──SER:──▶ AmiBridge.rexx ──▶ AmiBlitz3 -s src -e exe
        ◀── output / return code ◀────────────────────────────────┘
```

- Sources and assets live in a host folder that Amiberry also mounts as an Amiga drive.
  Host paths are translated to Amiga paths automatically from the mounts in the `.uae` config;
  for example `/home/amikit/source/x.ab3` becomes `RPi:source/x.ab3`.
- The extension sends commands over the emulated serial port to a small ARexx agent, which runs the
  AmiBlitz3 **command-line compiler** and then the program, and sends output and return codes back.
- Compiler errors go to the *AmiBlitz* output channel and the Problems panel.

## Install

```
python3 scripts/package.py                          # builds amiblitz-bridge-<version>.vsix
code --install-extension amiblitz-bridge-0.3.0.vsix
```

## Setup (one time)

1. **Serial port over TCP.** In Amiberry's serial settings choose `TCP://0.0.0.0:1234`. Don't use the
   `/wait` variant, which blocks emulator start until a client connects, or `LOOPBACK_SERIAL`, which
   only echoes back into the Amiga. The extension connects to `127.0.0.1:1234` (settings
   `amiblitz.serial.host` / `.port`).

   > **Security:** `0.0.0.0` makes the serial port reachable from your whole network, and the agent
   > runs any command it receives. To restrict it to this machine, edit the `.uae` config by hand
   > (the GUI does not offer this) and restart the emulator:
   > ```
   > serial_port=TCP://127.0.0.1:1234
   > ```
   > Or block port 1234 in the host firewall.
   Other serial settings in the `.uae`:

   | Setting | Recommended | Why |
   |---|---|---|
   | `serial_on_demand` | `true` (fine) | The TCP port only opens while the Amiga has the serial port open, so "connection refused" means the agent isn't running. |
   | `serial_hardware_ctsrts` | `false` | Host-side flow control; meaningless for TCP. |
   | `serial_status` | `true` (harmless) | Passes modem status lines through. It doesn't matter if the Amiga uses no handshake (step 2). |
   | `serial_direct` | `false` | Keeps the emulated serial timing, so the baud rate in Serial prefs limits throughput (step 2). |
   | `serial_translate` | `disabled` | `crlf_cr` rewrites the line endings the Amiga sends. The extension accepts LF, CR and CRLF, so either works, but `disabled` keeps the data unmodified. |

2. **Serial prefs on the Amiga.** *Prefs/Serial*: set a high baud rate (115200 or more, since Amiberry
   emulates the timing), 8 data bits, no parity, 1 stop bit, and **Handshaking: None**. With RTS/CTS
   handshaking, serial.device waits for a CTS signal that a TCP connection may never send.
3. **Start the agent** on the Amiga (RexxMast must be running, which AmiKit does by default):
   ```
   run >NIL: rx RPi:source/vscodeamibridge/amiga/AmiBridge.rexx
   ```
   The agent ships with the extension, in its `amiga/` folder. Copy it somewhere the Amiga can see,
   such as `S:`, and point the line there. Before each build the extension checks the agent's version
   and warns if it is out of date.
   To start it automatically, add that line to `S:User-Startup`, preceded by
   `WaitForPort REXX`. Or copy the script to `S:` and point the line there.
4. In VS Code run **AmiBlitz: Check Amiga Connection**.

## Usage

| Command | Key | |
|---|---|---|
| AmiBlitz: Build & Run | F6 | save all, compile, run on the Amiga, report its return code |
| AmiBlitz: Build | Shift+F6 | compile only |
| AmiBlitz: Run Last Build | | |
| AmiBlitz: Cancel Build / Run | click status bar while busy | frees VS Code; a running program must be closed on the Amiga |
| AmiBlitz: Check Amiga Connection | | pings the agent and shows its version |
| AmiBlitz: Copy Amiga Path of Current File | | helps check the path mapping |

The status bar item (▶ AmiBlitz) also starts Build & Run.
Executables go to `build/` in the workspace (setting `amiblitz.outputDir`).
The program runs with its source folder as the current directory, so relative asset paths work.

## Editor support

- **Syntax highlighting** for AmiBlitz3 sources: keywords, directives, about 2,300 built-in commands
  and 1,450 AmigaOS library calls (`OpenWindow_`), `#constants`, `!macros`, labels, newtype fields
  (`\x`), type suffixes (`.w`, `.l`, …), and inline 68k assembler (mnemonics, registers, `#immediates`).
  The XTRA settings header is shown as a documentation block.
- **Folding** of `Statement`/`Function`, `Macro`, `NEWTYPE`, `Select`, block `If`, `While`, `Repeat`,
  `For`, `CNIF`…`CEND`, the XTRA header, and runs of comment lines. This works without indentation.
- **Editing:** `;` comments (Ctrl+/), bracket and quote auto-closing, auto-indent after block keywords.
- **Encoding:** AmiBlitz files open and save as **Latin-1** (ISO-8859-1), the Amiga's character set,
  so characters such as `ü` or `©` reach the compiler as single bytes. Override with
  `"[amiblitz]": { "files.encoding": "utf8" }` if needed.

- **IFF image viewer:** `.iff`, `.ilbm`, `.lbm`, `.bsh`, `.pic`, `.brush`, `.anim`, `.col` and `.pal`
  files open in an image tab. It supports ILBM/PBM/ACBM with 1-8 bitplanes, 24/32-bit, ByteRun1
  compression, mask planes and transparent colours, EHB and HAM6/HAM8; for ANIM files it shows the
  first frame. The tab shows zoom (Ctrl+wheel), optional Amiga pixel aspect, image details, the
  palette (click a colour to copy its `$RGB` value), the colour index under the mouse, and
  *Export PNG…*. It reloads automatically when the file changes. Palette-only files show their
  colours. For IFF files without one of these extensions, right-click the file in the Explorer and
  choose *Open as IFF Image*.

The grammar is generated from the AmiBlitz IDE's token table. After an AmiBlitz update, run
`python3 scripts/gen_grammar.py [path-to-AmiBlitz3]` to regenerate `syntaxes/amiblitz.tmLanguage.json`.

## Settings

| Setting | Default |
|---|---|
| `amiblitz.serial.host` / `.port` | `127.0.0.1` / `1234` |
| `amiblitz.emulatorConfig` | `~/.config/amiberry/amikit.uae` |
| `amiblitz.pathMappings` | `{}`, extra `{ "/host/dir": "Vol:dir" }` mappings |
| `amiblitz.compiler` | `DH0:AmiBlitz3.14/AmiBlitz3` |
| `amiblitz.compilerArgs` | `[]`, e.g. `["-maxerrors","20"]` |
| `amiblitz.release` | `false` (passes `-r`) |
| `amiblitz.mainFile` | empty: build the active file |
| `amiblitz.outputDir`, `exeSuffix` | `${workspaceFolder}/build`, empty |
| `amiblitz.runArgs`, `runStack`, `compilerStack`, `buildTimeout` | |
| `amiblitz.runTimeout` | `0` = wait until the program exits |
| `amiblitz.serial.padding` | `204`, see "Agent protocol" |

## Development

No build step: the extension is plain JavaScript. Press F5 ("Run Extension") to start an Extension
Development Host with the `examples/` folder open.

## Agent protocol

Lines over serial: `AB!<id>\t<VERB>\t<args…>` from the host; `AB!<id>\t<OUT|END|PONG|BYE|ERR>\t<data>` back.
`EXEC <command>\t<args>\t<dir>\t<stack>` runs `<command> >T:AmiBridge.out <args>` and replies with one
`OUT` line per output line, then `END <rc>`.

ARexx reads `SER:` in 204-byte blocks and `ReadLn()` only returns once a block is full. The host
therefore sends 204 empty lines after every command (`amiblitz.serial.padding`), which the agent
skips. Only one agent may run at a time: a second copy fails with "cannot open SER:" because
`serial.device` is opened exclusively.

## Limitations (v0.1)

- Program output is sent back after the program exits, not live.
- While a program runs, the agent is busy. *Cancel* only frees VS Code: close the program on the Amiga.
- AmiBlitz3 returns rc=0 even when compilation fails. A build counts as successful only if the error
  summary says 0 errors and a new executable was written.
