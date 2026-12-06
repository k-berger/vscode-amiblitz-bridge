'use strict';
// Runs a compiled program on the Amiga in the background, so the agent stays responsive.
//
// The host writes a small AmigaDOS script into a shared folder; the agent starts it with
// "Run Execute <script>" (SPAWN) and answers at once. The script records the CLI process
// number, redirects the program's output to a file and finally writes the return code.
// The host reads these files directly from its own disk: live output without serial traffic.
// Stop sends "Break <cli> C" (Ctrl+C) to the program's process.

const fs = require('fs');
const path = require('path');

class ProgramRun {
    /**
     * @param {object} o
     * @param {import('./bridge').Bridge} o.bridge
     * @param {string} o.runDirHost     shared host folder for the run files
     * @param {(hostPath: string) => string} o.toAmiga
     * @param {string} o.exeAmiga
     * @param {string} o.workDirAmiga
     * @param {string} o.args
     * @param {number} o.stack
     * @param {(line: string) => void} o.onOut
     */
    constructor(o) {
        Object.assign(this, o);
        this.id = Date.now().toString(36);
        fs.mkdirSync(this.runDirHost, { recursive: true });
        // Files left by earlier runs, e.g. a program VS Code stopped following that ended later.
        for (const f of fs.readdirSync(this.runDirHost)) {
            if (f.startsWith('run-')) {
                try { fs.unlinkSync(path.join(this.runDirHost, f)); } catch { /* ignore */ }
            }
        }
        const f = (ext) => path.join(this.runDirHost, `run-${this.id}.${ext}`);
        this.files = { script: f('script'), out: f('out'), rc: f('rc'), pid: f('pid') };
        this.cli = undefined;
        this.offset = 0;
        this.partial = '';
        this.done = false;
        this.finished = new Promise((resolve) => { this._resolve = resolve; });
    }

    async start() {
        const a = (k) => this.toAmiga(this.files[k]);
        const script = [
            'FailAt 2147483647',               // keep going whatever the program returns
            `Stack ${this.stack}`,
            `CD "${this.workDirAmiga}"`,
            `Echo >"${a('pid')}" $process`,
            `"${this.exeAmiga}" >"${a('out')}" ${this.args}`,
            `Echo >"${a('rc')}" $RC`,
            '',
        ].join('\n');
        fs.writeFileSync(this.files.script, script, 'latin1');
        const res = await this.bridge.request('SPAWN', [a('script')], { timeoutMs: 10000 });
        if (res.rc !== 0) throw new Error(`Could not start the program on the Amiga (Run returned ${res.rc}).`);
        this.timer = setInterval(() => this._poll(), 250);
        // Note: deliberately not returning this.finished: an async function would wait for it.
    }

    _readNew() {
        let fd;
        try {
            fd = fs.openSync(this.files.out, 'r');
        } catch {
            return;
        }
        try {
            const size = fs.fstatSync(fd).size;
            if (size <= this.offset) return;
            const buf = Buffer.alloc(size - this.offset);
            fs.readSync(fd, buf, 0, buf.length, this.offset);
            this.offset = size;
            const lines = (this.partial + buf.toString('latin1')).split(/\r\n|\r|\n/);
            this.partial = lines.pop();
            for (const l of lines) this.onOut(l);
        } finally {
            fs.closeSync(fd);
        }
    }

    _readText(k) {
        try {
            return fs.readFileSync(this.files[k], 'latin1').trim();
        } catch {
            return '';
        }
    }

    _poll() {
        if (this.done) return;
        if (this.cli === undefined) {
            const pid = parseInt(this._readText('pid'), 10);
            if (pid > 0) this.cli = pid;
        }
        this._readNew();
        const rcText = this._readText('rc');
        if (rcText !== '') {
            this._readNew();
            if (this.partial) this.onOut(this.partial);
            this._finish({ rc: parseInt(rcText, 10) || 0 });
        }
    }

    _finish(result) {
        if (this.done) return;
        this.done = true;
        clearInterval(this.timer);
        this.cleanup();
        this._resolve(result);
    }

    /** Stop following the program (it may keep running on the Amiga). */
    detach(reason) {
        this._finish({ rc: undefined, detached: reason });
    }

    /**
     * Send Ctrl+C to the program. Resolves true if it ended within timeoutMs.
     * @param {number} [timeoutMs]
     */
    async stop(timeoutMs = 4000) {
        if (this.done) return true;
        if (this.cli === undefined) this._poll();
        if (this.cli === undefined) throw new Error('The program\'s process number is not known yet.');
        await this.bridge.exec('Break', `${this.cli} C`, { timeoutMs: 10000 });
        const ended = await Promise.race([
            this.finished.then(() => true),
            new Promise((r) => setTimeout(() => r(false), timeoutMs)),
        ]);
        return ended;
    }

    cleanup() {
        for (const f of Object.values(this.files)) {
            for (const p of [f, `${f}.uaem`]) {
                try { fs.unlinkSync(p); } catch { /* gone or still in use */ }
            }
        }
    }
}

module.exports = { ProgramRun };
