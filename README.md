# AmiBlitz Bridge for VS Code

Write AmiBlitz3 programs in VS Code and compile and run them on an emulated Amiga (Amiberry),
without opening the AmiBlitz IDE.

- **Build & Run with F6.** Compiler errors appear in the Problems panel, and program output
  appears live in VS Code. Running programs can be stopped from VS Code.
- **AmiBlitz language support:** syntax highlighting (including inline 68k assembler), folding,
  comment toggling, auto-indent, and Latin-1 encoding as the Amiga expects.
- **IFF image viewer:** open Amiga IFF pictures, brushes, shapes and palettes in a VS Code tab and
  export them as PNG.

```
VS Code ──TCP──▶ Amiberry serial port ──SER:──▶ AmiBridge.rexx ──▶ AmiBlitz3 -s src -e exe
   ▲   ◀──────────── compiler output, return codes ──────────────────┘          │
   │                                                                             ▼
   └──────── program output, read live from the shared folder ◀──────── your program
```

Sources and assets live in a host folder that Amiberry also mounts as an Amiga drive. Host paths
are translated to Amiga paths automatically from the mounts in the `.uae` config; for example
`/home/amikit/source/x.ab3` becomes `RPi:source/x.ab3`. A small ARexx agent on the Amiga receives
commands over the emulated serial port and runs the AmiBlitz3 **command-line compiler** and your program.

## Requirements

- Amiberry with a directory mount of the folder your sources are in (tested with Amiberry 8.5)
- AmigaOS 3.x with ARexx (`RexxMast` running) inside the emulation (tested with AmiKit, OS 3.9)
- AmiBlitz3 installed on the Amiga (tested with 3.14; the compiler's command-line mode is used)
- VS Code 1.80 or later

## Install

Download a `.vsix` from the releases, or build one from the repository (needs only Python 3):

```
git clone https://github.com/k-berger/vscode-amiblitz-bridge.git
cd vscode-amiblitz-bridge
python3 scripts/package.py                          # builds amiblitz-bridge-<version>.vsix
code --install-extension amiblitz-bridge-0.4.0.vsix
```

## Setup (one time)

1. **Serial port over TCP.** In Amiberry's serial settings choose `TCP://0.0.0.0:1234`. Don't use the
   `/wait` variant, which blocks emulator start until a client connects, or `LOOPBACK_SERIAL`, which
   only echoes back into the Amiga. The extension connects to `127.0.0.1:1234` (settings
   `amiblitz.serial.host` / `.port`).

   > **Security:** `0.0.0.0` makes the serial port reachable from your whole network, and the agent
   > runs any command it receives. To restrict it to this machine, edit the `.uae` config by hand
   > (the GUI does not offer this) and restart the emulator: `serial_port=TCP://127.0.0.1:1234`.
   > Or block port 1234 in the host firewall.

   Other serial settings in the `.uae`:

   | Setting | Recommended | Why |
   |---|---|---|
   | `serial_on_demand` | either | With `true` the TCP port only opens while the agent runs, so "connection refused" means the agent isn't running. |
   | `serial_hardware_ctsrts` | `false` | Host-side flow control; meaningless for TCP. |
   | `serial_status` | either | Passes modem status lines through; irrelevant with no handshake (step 2). |
   | `serial_direct` | `false` | Keeps the emulated serial timing, so the baud rate in Serial prefs sets the speed (step 2). |
   | `serial_translate` | `disabled` | `crlf_cr` rewrites line endings. The extension copes with either, but `disabled` keeps data unmodified. |

2. **Serial prefs on the Amiga.** In *Prefs/Serial* set a high baud rate (115200 or more, because
   Amiberry emulates the timing), 8 data bits, no parity, 1 stop bit, and **Handshaking: None**.
   With RTS/CTS handshaking, serial.device waits for a CTS signal that a TCP connection may never send.

3. **Start the agent automatically.** The agent is `amiga/AmiBridge.rexx` in this repository (and in
   the installed extension). Put it where the Amiga can see it, for example in the shared folder or
   in `S:`, and add these lines to `S:User-Startup`:
   ```
   WaitForPort REXX
   run >NIL: rx RPi:source/vscode-amiblitz-bridge/amiga/AmiBridge.rexx
   ```
   Adjust the path to where the script is. It must not contain spaces. To start it right away
   without rebooting, run the second line in an Amiga Shell.

4. In VS Code run **AmiBlitz: Check Amiga Connection**. It should report the agent's version.

## Usage

| Command | Key | |
|---|---|---|
| AmiBlitz: Build & Run | F6 | save all, compile, run on the Amiga with live output |
| AmiBlitz: Build | Shift+F6 | compile only |
| AmiBlitz: Run Last Build | | |
| AmiBlitz: Stop Program / Cancel Build | click the status bar while running | sends Ctrl+C to the running program |
| AmiBlitz: Restart Amiga Agent | | reloads `AmiBridge.rexx` on the Amiga, e.g. after an update |
| AmiBlitz: Check Amiga Connection | | pings the agent and shows its version |
| AmiBlitz: Copy Amiga Path of Current File | | shows how a host path maps to the Amiga |

The status bar item (▶ AmiBlitz) starts Build & Run. Executables go to `build/` in the workspace
(setting `amiblitz.outputDir`, which must be inside a shared folder). Compiler errors appear in the
Problems panel; click one to jump to the line, also in include files.

The program runs with its source folder as the current directory, so relative asset paths work.
It runs in the background: its output appears live in the *AmiBlitz* output channel, and the agent
stays available. **Stop** sends Ctrl+C to the program. AmiBlitz programs don't stop on Ctrl+C by
themselves, so long-running programs should check the break signal, for example in their main loop:

```
If SetSignal_(0, 4096) & 4096 Then End   ; 4096 = SIGBREAKF_CTRL_C
```

If a program ignores Ctrl+C, VS Code offers to stop following it; close it on the Amiga then.
Pressing F6 while a program runs asks to stop it first.

## Language support

- **Syntax highlighting:** keywords, directives, about 2,300 built-in commands and 1,450 AmigaOS
  library calls (`OpenWindow_`), `#constants`, `!macros`, labels, newtype fields (`\x`), type suffixes
  (`.w`, `.l`, …), and inline 68k assembler (mnemonics, registers, `#immediates`). The XTRA settings
  header at the top of a source is shown as a documentation block.
- **Folding** of `Statement`/`Function`, `Macro`, `NEWTYPE`, `Select`, block `If`, `While`, `Repeat`,
  `For`, `CNIF`…`CEND`, the XTRA header, and runs of comment lines. This works without indentation.
- **Editing:** `;` comments (Ctrl+/), bracket and quote auto-closing, auto-indent after block keywords.
- **Encoding:** AmiBlitz files open and save as **Latin-1** (ISO-8859-1), the Amiga's character set,
  so characters such as `ü` or `©` reach the compiler as single bytes. Override with
  `"[amiblitz]": { "files.encoding": "utf8" }` if needed.

The grammar is generated from the AmiBlitz IDE's token table. After an AmiBlitz update, run
`python3 scripts/gen_grammar.py [path-to-AmiBlitz3]` to regenerate `syntaxes/amiblitz.tmLanguage.json`.

## IFF image viewer

`.iff`, `.ilbm`, `.lbm`, `.bsh`, `.pic`, `.brush`, `.anim`, `.col` and `.pal` files open in an image
tab. Supported: ILBM, PBM and ACBM with 1–8 bitplanes or 24/32-bit, ByteRun1 compression, mask planes
and transparent colours, EHB and HAM6/HAM8; for ANIM files the first frame.

The tab offers zoom (Ctrl+wheel, Fit, 1:1), an *Amiga aspect* option for the original pixel
proportions, image details, the palette (click a colour to copy its `$RGB` value), the colour index
under the mouse, and *Export PNG…*. It reloads when the file changes, for example when a paint program
on the Amiga saves it. Palette-only files show their colours. For IFF files without one of these
extensions, right-click the file in the Explorer and choose *Open as IFF Image*.

## Settings

| Setting | Default |
|---|---|
| `amiblitz.serial.host` / `.port` | `127.0.0.1` / `1234` |
| `amiblitz.emulatorConfig` | `~/.config/amiberry/amikit.uae` (its mounts define the path mapping) |
| `amiblitz.pathMappings` | `{}`; extra `{ "/host/dir": "Vol:dir" }` mappings |
| `amiblitz.compiler` | `DH0:AmiBlitz3.14/AmiBlitz3` |
| `amiblitz.compilerArgs` | `[]`, e.g. `["-maxerrors","20"]` |
| `amiblitz.release` | `false` (passes `-r`) |
| `amiblitz.mainFile` | empty: build the active file |
| `amiblitz.outputDir`, `exeSuffix` | `${workspaceFolder}/build`, empty |
| `amiblitz.runArgs`, `runStack`, `compilerStack`, `buildTimeout` | |
| `amiblitz.runTimeout` | `0` = follow the program until it exits |
| `amiblitz.serial.padding` | `204`, see "Agent protocol" |

## Development

No build step: the extension is plain JavaScript. Press F5 ("Run Extension") to start an Extension
Development Host with the `examples/` folder open.

- `src/`: the extension (`extension.js`), serial bridge, path mapping, compiler-output parser,
  background runner, folding, IFF decoder, IFF viewer and PNG encoder
- `amiga/AmiBridge.rexx`: the agent on the Amiga
- `scripts/package.py`: builds the `.vsix`; `scripts/gen_grammar.py`: regenerates the grammar
- `examples/`: `hello.ab3`, `broken.ab3` (compiler errors), `ticker.ab3` (live output and Stop),
  `latin1.ab3` / `utf8.ab3` (encoding test)

## Agent protocol

Lines over serial: `AB!<id>\t<VERB>\t<args…>` from the host; `AB!<id>\t<OUT|END|PONG|BYE|ERR>\t<data>` back.

| Verb | Effect |
|---|---|
| `PING` | answers `PONG <version>` |
| `EXEC <command> <args> <dir> <stack>` | runs `<command> >T:AmiBridge.out <args>`, replies with one `OUT` line per output line, then `END <rc>` (used for the compiler) |
| `SPAWN <script>` | starts `Run >NIL: Execute <script>` and answers `END` at once |
| `RESTART` | answers `BYE`, then starts itself again from disk |
| `QUIT` | answers `BYE` and ends |

To run a program, VS Code writes a script to `build/.amibridge/` and starts it with `SPAWN`. The script
records the CLI process number (`$process`), redirects the program's output to a file there, and
finally writes `$RC`. VS Code reads these files from the host disk, which gives live output without
serial traffic. Stop runs `Break <process> C` via `EXEC`.

ARexx reads `SER:` in 204-byte blocks, and `ReadLn()` only returns once a block is full. The host
therefore sends 204 empty lines after every command (`amiblitz.serial.padding`), which the agent
skips. Only one agent can run at a time. It registers the ARexx port `AMIBRIDGE`, and a second copy
stops with "AmiBridge is already running".

## Limitations

- *Stop* only works for programs that check Ctrl+C (see Usage).
- Only one program is followed at a time.
- AmiBlitz3 returns rc=0 even when compilation fails. A build counts as successful only if the error
  summary says 0 errors and a new executable was written.
- The agent's path must not contain spaces (`rx` takes it unquoted).

## License

MIT, see [LICENSE](LICENSE).
