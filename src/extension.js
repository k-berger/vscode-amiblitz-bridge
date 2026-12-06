'use strict';
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const { Bridge } = require('./bridge');
const { mappingsFromUae, mappingsFromSetting, toAmiga, toHost, resolveCase, expandHome } = require('./paths');
const { parseCompilerOutput, stripAnsi } = require('./compilerOutput');
const { computeFoldingRanges } = require('./folding');
const { registerIffEditor } = require('./iffEditor');
const { ProgramRun } = require('./runner');

const SOURCE_EXT = /\.(ab3|ab2|bb2|bb)$/i;
/** Agent protocol version this extension expects (see amiga/AmiBridge.rexx). */
const AGENT_VERSION = '0.2';

/** @type {vscode.OutputChannel} */ let output;
/** @type {vscode.DiagnosticCollection} */ let diagnostics;
/** @type {vscode.StatusBarItem} */ let status;
/** @type {Bridge | undefined} */ let bridge;
let busy = false;
/** @type {ProgramRun | undefined} program currently running on the Amiga */
let running;
let versionWarned = false;

function cfg() {
    return vscode.workspace.getConfiguration('amiblitz');
}

function getBridge() {
    const c = cfg();
    const host = c.get('serial.host', '127.0.0.1');
    const port = c.get('serial.port', 1234);
    const padding = c.get('serial.padding', 204);
    if (!bridge || bridge.host !== host || bridge.port !== port || bridge.padding !== padding) {
        if (bridge) bridge.dispose();
        bridge = new Bridge({ host, port, padding, log: (m) => output.appendLine(`[bridge] ${m}`) });
    }
    return bridge;
}

function getMappings() {
    const c = cfg();
    const maps = mappingsFromSetting(c.get('pathMappings', {}));
    const uae = c.get('emulatorConfig', '~/.config/amiberry/amikit.uae');
    if (uae) {
        try {
            maps.push(...mappingsFromUae(uae));
        } catch (e) {
            output.appendLine(`Could not read emulator config ${uae}: ${e.message}`);
        }
    }
    return maps;
}

function amigaPathOrThrow(hostPath, maps) {
    const p = toAmiga(hostPath, maps);
    if (!p) {
        throw new Error(`${hostPath} is not inside a folder shared with the Amiga. ` +
            'Add a mount in Amiberry or an "amiblitz.pathMappings" entry.');
    }
    return p;
}

/** Directory part of an Amiga path ("DH0:AmiBlitz3/AmiBlitz3" -> "DH0:AmiBlitz3"). */
function amigaDir(p) {
    const slash = p.lastIndexOf('/');
    if (slash >= 0) return p.slice(0, slash);
    const colon = p.indexOf(':');
    return colon >= 0 ? p.slice(0, colon + 1) : '';
}

function substVars(s, folder) {
    return s.replace(/\$\{workspaceFolder\}/g, folder ? folder.uri.fsPath : '');
}

function resolveSourceFile() {
    const main = cfg().get('mainFile', '');
    const folder = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    if (main) {
        const p = expandHome(substVars(main, folder));
        return path.isAbsolute(p) ? p : path.join(folder ? folder.uri.fsPath : '', p);
    }
    const ed = vscode.window.activeTextEditor;
    if (ed && SOURCE_EXT.test(ed.document.fileName)) return ed.document.fileName;
    throw new Error('Open an AmiBlitz source file (.ab3) or set "amiblitz.mainFile".');
}

let statusTip;
function setStatus(text, tooltip) {
    statusTip = tooltip;
    status.text = text;
    const stoppable = busy || running;
    status.tooltip = stoppable ? `${tooltip || text}\nClick to stop` : (tooltip || 'AmiBlitz: Build & Run');
    status.command = stoppable ? 'amiblitz.cancel' : 'amiblitz.buildAndRun';
}

function quote(s) {
    return `"${s}"`;
}

async function withBusy(fn) {
    if (busy) {
        vscode.window.showWarningMessage('AmiBlitz: another operation is still running on the Amiga.');
        return;
    }
    busy = true;
    try {
        await fn();
    } catch (e) {
        busy = false;
        if (e.cancelled) {
            output.appendLine(`Cancelled: ${e.message}`);
            setStatus('$(circle-slash) AmiBlitz', e.message);
        } else {
            output.appendLine(`ERROR: ${e.message}`);
            setStatus('$(error) AmiBlitz', e.message);
            vscode.window.showErrorMessage(`AmiBlitz: ${e.message}`, 'Show Output').then((a) => a && output.show(true));
        }
    } finally {
        busy = false;
        setStatus(status.text, statusTip); // switch the click action back from Cancel
    }
}

/** @returns {Promise<{ok: boolean, exeAmiga: string, srcDirAmiga: string} >} */
async function build(srcHost) {
    const c = cfg();
    const maps = getMappings();
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(srcHost))
        || (vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0]);

    await vscode.workspace.saveAll(false);

    const outDirHost = expandHome(substVars(c.get('outputDir', '${workspaceFolder}/build'), folder));
    fs.mkdirSync(outDirHost, { recursive: true });
    const exeName = path.basename(srcHost).replace(SOURCE_EXT, '') + c.get('exeSuffix', '');
    const exeHost = path.join(outDirHost, exeName);

    const srcAmiga = amigaPathOrThrow(srcHost, maps);
    const exeAmiga = amigaPathOrThrow(exeHost, maps);
    const compiler = c.get('compiler', 'DH0:AmiBlitz3.14/AmiBlitz3');

    const args = ['-s', quote(srcAmiga), '-e', quote(exeAmiga)];
    if (c.get('release', false)) args.push('-r');
    args.push(...c.get('compilerArgs', []));

    output.clear();
    await checkAgent();
    output.appendLine(`> ${compiler} ${args.join(' ')}`);
    setStatus('$(sync~spin) AmiBlitz: compiling…');

    const started = Date.now();
    const res = await getBridge().exec(compiler, args.join(' '), {
        dir: amigaDir(compiler),
        stack: c.get('compilerStack', 65536),
        timeoutMs: c.get('buildTimeout', 180) * 1000,
        onOut: (l) => output.appendLine(stripAnsi(l)),
    });

    const parsed = parseCompilerOutput(res.output);
    publishDiagnostics(parsed.messages, srcHost, maps);
    // AmiBlitz3 returns rc=0 even when compiling failed: judge by the error summary and by
    // whether a fresh executable appeared on the shared drive.
    let exeFresh = false;
    try {
        exeFresh = fs.statSync(exeHost).mtimeMs >= started - 2000;
    } catch { /* missing */ }
    const errors = parsed.errorCount !== undefined ? parsed.errorCount
        : parsed.messages.filter((m) => m.severity === 'error').length;
    const failed = res.rc !== 0 || errors > 0 || !exeFresh;
    const secs = ((Date.now() - started) / 1000).toFixed(1);
    output.appendLine(`Compiler finished in ${secs}s: ${errors} error(s), rc=${res.rc}` +
        (exeFresh ? '.' : ', no new executable.'));

    if (failed) {
        const why = errors > 0 ? `${errors} error(s)` : (res.rc !== 0 ? `rc=${res.rc}` : 'no executable was written');
        setStatus('$(error) AmiBlitz: build failed', `Build failed: ${why}`);
        output.show(true);
        vscode.window.showErrorMessage(`AmiBlitz: build failed (${why}).`, 'Show Output', 'Show Problems')
            .then((a) => {
                if (a === 'Show Output') output.show(true);
                if (a === 'Show Problems') vscode.commands.executeCommand('workbench.actions.view.problems');
            });
    } else {
        setStatus('$(check) AmiBlitz: built', `Built ${exeAmiga} in ${secs}s`);
    }
    return { ok: !failed, exeAmiga, srcDirAmiga: amigaDir(srcAmiga), outDirHost };
}

function publishDiagnostics(messages, srcHost, maps) {
    diagnostics.clear();
    /** @type {Map<string, vscode.Diagnostic[]>} */
    const byFile = new Map();
    for (const m of messages) {
        // The compiler reports Amiga paths, e.g. <RPi:source/prog.ab3>; map them back to the host.
        const mapped = m.file ? toHost(m.file, maps) : undefined;
        const file = mapped ? resolveCase(mapped) : srcHost;
        const line = Math.max(0, m.line - 1);
        const d = new vscode.Diagnostic(new vscode.Range(line, 0, line, Number.MAX_SAFE_INTEGER), m.message,
            m.severity === 'warning' ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Error);
        d.source = 'AmiBlitz3';
        if (!byFile.has(file)) byFile.set(file, []);
        byFile.get(file).push(d);
    }
    for (const [file, list] of byFile) diagnostics.set(vscode.Uri.file(file), list);
}

/** Quick PING so a missing/busy agent fails fast, and warn once about a version mismatch. */
async function checkAgent() {
    let res;
    try {
        res = await getBridge().ping(5000);
    } catch (e) {
        if (e.cancelled) throw e;
        throw new Error(`${e.message}\nThe agent may also still be busy with a program started earlier: ` +
            'close that program on the Amiga.');
    }
    if (res.data !== AGENT_VERSION && !versionWarned) {
        versionWarned = true;
        const msg = `AmiBridge.rexx on the Amiga is version ${res.data}, this extension expects ` +
            `${AGENT_VERSION}. Update the script on the Amiga from the extension's "amiga" folder, ` +
            'then run "AmiBlitz: Restart Amiga Agent".';
        output.appendLine(`WARNING: ${msg}`);
        vscode.window.showWarningMessage(`AmiBlitz: ${msg}`, 'Restart Agent')
            .then((a) => a && vscode.commands.executeCommand('amiblitz.restartAgent'));
    }
    return res.data;
}

/**
 * Start the program in the background. Resolves once it is running; its end is reported later.
 * @param {{exeAmiga: string, srcDirAmiga: string, outDirHost: string}} r
 */
async function startProgram(r) {
    const c = cfg();
    const maps = getMappings();
    const args = c.get('runArgs', '');
    output.appendLine('');
    output.appendLine(`> ${r.exeAmiga} ${args}   (in ${r.srcDirAmiga})`);
    const run = new ProgramRun({
        bridge: getBridge(),
        runDirHost: path.join(r.outDirHost, '.amibridge'),
        toAmiga: (p) => amigaPathOrThrow(p, maps),
        exeAmiga: r.exeAmiga,
        workDirAmiga: r.srcDirAmiga,
        args,
        stack: c.get('runStack', 16384),
        onOut: (l) => output.appendLine(stripAnsi(l)),
    });
    await run.start();
    const finished = run.finished;
    running = run;
    setStatus('$(debug-stop) AmiBlitz: running…', `${r.exeAmiga} is running on the Amiga`);
    const timeoutSec = c.get('runTimeout', 0);
    const timer = timeoutSec > 0 ? setTimeout(() => run.detach(`still running after ${timeoutSec}s`), timeoutSec * 1000) : undefined;
    finished.then((res) => {
        clearTimeout(timer);
        if (running === run) running = undefined;
        if (res.detached) {
            output.appendLine(`Stopped following the program (${res.detached}); it may still run on the Amiga.`);
            setStatus('$(warning) AmiBlitz', 'Program may still be running on the Amiga');
            return;
        }
        output.appendLine(`Program exited with rc=${res.rc}.`);
        setStatus(res.rc === 0 ? '$(check) AmiBlitz' : '$(warning) AmiBlitz', `Last run exited with rc=${res.rc}`);
        if (res.rc !== 0) vscode.window.showWarningMessage(`AmiBlitz: program exited with return code ${res.rc}.`);
    });
}

/** Ask the running program to stop. @returns {Promise<boolean>} true if nothing is running anymore */
async function stopProgram() {
    const run = running;
    if (!run) return true;
    output.appendLine('Sending Ctrl+C to the program…');
    let ended = false;
    try {
        ended = await run.stop();
    } catch (e) {
        output.appendLine(`Could not stop the program: ${e.message}`);
    }
    if (ended) return true;
    const choice = await vscode.window.showWarningMessage(
        'AmiBlitz: the program did not react to Ctrl+C. Close it on the Amiga, or stop following it in VS Code.',
        'Stop Following');
    if (choice === 'Stop Following') {
        run.detach('stopped following');
        return true;
    }
    return false;
}

/** Before building or running: deal with a program that is still running. */
async function ensureNotRunning() {
    if (!running) return true;
    const choice = await vscode.window.showWarningMessage(
        'AmiBlitz: a program is still running on the Amiga.', 'Stop It and Continue');
    return choice === 'Stop It and Continue' && stopProgram();
}

let lastRun;

async function cmdBuild(andRun) {
    if (!(await ensureNotRunning())) return;
    await withBusy(async () => {
        const src = resolveSourceFile();
        const r = await build(src);
        if (!r.ok) return;
        lastRun = r;
        if (andRun) await startProgram(r);
    });
}

async function cmdRunLast() {
    if (!lastRun) return cmdBuild(true);
    if (!(await ensureNotRunning())) return;
    await withBusy(async () => {
        await checkAgent();
        await startProgram(lastRun);
    });
}

async function cmdRestartAgent() {
    await withBusy(async () => {
        output.appendLine('Restarting the Amiga agent…');
        try {
            await getBridge().request('RESTART', [], { timeoutMs: 8000 });
        } catch (e) {
            if (/unknown verb/i.test(e.message)) {
                throw new Error('The agent on the Amiga is too old to restart itself. Stop it (reboot the Amiga, ' +
                    'or run "AmiBlitz: Check Amiga Connection" after starting the new AmiBridge.rexx manually).');
            }
            throw e;
        }
        getBridge().dispose();
        // the new agent needs a moment to load and open the serial port
        let version;
        for (let i = 0; i < 10 && !version; i++) {
            await new Promise((r) => setTimeout(r, 1000));
            try {
                version = (await getBridge().ping(3000)).data;
            } catch { /* not up yet */ }
        }
        if (!version) throw new Error('The agent did not come back after the restart.');
        versionWarned = false;
        const msg = `Amiga agent restarted (AmiBridge ${version}).`;
        output.appendLine(msg);
        setStatus('$(plug) AmiBlitz', msg);
        vscode.window.showInformationMessage(`AmiBlitz: ${msg}`);
    });
}

async function cmdCheckConnection() {
    await withBusy(async () => {
        const res = await getBridge().ping();
        const msg = `Amiga agent is alive (AmiBridge ${res.data}).`;
        output.appendLine(msg);
        setStatus('$(plug) AmiBlitz', msg);
        vscode.window.showInformationMessage(`AmiBlitz: ${msg}`);
    });
}

async function cmdCancel() {
    if (running && !busy) {
        await stopProgram();
        return;
    }
    if (!busy) {
        vscode.window.showInformationMessage('AmiBlitz: nothing is running.');
        return;
    }
    // A build in progress: stop waiting for it (the compiler itself finishes on the Amiga).
    if (bridge) bridge.dispose('Cancelled.');
    busy = false;
}

async function cmdShowAmigaPath() {
    const ed = vscode.window.activeTextEditor;
    const file = ed ? ed.document.fileName : undefined;
    if (!file) return;
    const p = toAmiga(file, getMappings());
    if (!p) {
        vscode.window.showWarningMessage('AmiBlitz: this file is not in a folder shared with the Amiga.');
        return;
    }
    await vscode.env.clipboard.writeText(p);
    vscode.window.showInformationMessage(`Amiga path: ${p} (copied)`);
}

function activate(context) {
    output = vscode.window.createOutputChannel('AmiBlitz');
    diagnostics = vscode.languages.createDiagnosticCollection('amiblitz');
    status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    status.command = 'amiblitz.buildAndRun';
    setStatus('$(play) AmiBlitz');
    status.show();

    registerIffEditor(context);
    context.subscriptions.push(
        output, diagnostics, status,
        vscode.commands.registerCommand('amiblitz.build', () => cmdBuild(false)),
        vscode.commands.registerCommand('amiblitz.buildAndRun', () => cmdBuild(true)),
        vscode.commands.registerCommand('amiblitz.run', cmdRunLast),
        vscode.commands.registerCommand('amiblitz.checkConnection', cmdCheckConnection),
        vscode.commands.registerCommand('amiblitz.showAmigaPath', cmdShowAmigaPath),
        vscode.commands.registerCommand('amiblitz.cancel', cmdCancel),
        vscode.commands.registerCommand('amiblitz.restartAgent', cmdRestartAgent),
        vscode.languages.registerFoldingRangeProvider('amiblitz', {
            provideFoldingRanges(document) {
                const lines = [];
                for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
                return computeFoldingRanges(lines).map((r) => new vscode.FoldingRange(r.start, r.end,
                    r.kind === 'comment' ? vscode.FoldingRangeKind.Comment
                        : r.kind === 'region' ? vscode.FoldingRangeKind.Region : undefined));
            },
        }),
        { dispose: () => { if (running) running.detach('extension closed'); if (bridge) bridge.dispose(); } },
    );
}

function deactivate() {
    if (bridge) bridge.dispose();
}

module.exports = { activate, deactivate };
