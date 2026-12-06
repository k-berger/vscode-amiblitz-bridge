'use strict';
// Client for the AmiBridge.rexx agent running on the emulated Amiga.
// Amiberry exposes the Amiga serial port as a TCP server (serial_port=TCP://127.0.0.1:<port>);
// we connect to it and exchange tab-separated lines prefixed with "AB!".

const net = require('net');
const { EventEmitter } = require('events');

const PFX = 'AB!';
const TAB = '\t';

class BridgeError extends Error {
    constructor(message, { cancelled = false } = {}) {
        super(message);
        this.cancelled = cancelled;
    }
}

class Bridge extends EventEmitter {
    /** @param {{host: string, port: number, padding?: number, log?: (msg: string) => void}} opts */
    constructor(opts) {
        super();
        this.host = opts.host;
        this.port = opts.port;
        // ARexx reads SER: in blocks of 204 bytes and only hands a line to ReadLn() once the whole
        // block has arrived. Padding each command with that many empty lines (ignored by the agent)
        // makes sure the block containing the command is complete.
        this.padding = opts.padding === undefined ? 204 : opts.padding;
        this.log = opts.log || (() => {});
        this.socket = null;
        this.connecting = null;
        this.buffer = '';
        this.nextId = 1;
        /** @type {Map<string, {onOut?: (line: string) => void, resolve: Function, reject: Function, timer?: NodeJS.Timeout}>} */
        this.pending = new Map();
    }

    connect() {
        if (this.socket) return Promise.resolve();
        if (this.connecting) return this.connecting;
        this.connecting = new Promise((resolve, reject) => {
            const sock = net.createConnection({ host: this.host, port: this.port });
            sock.setNoDelay(true);
            const onError = (err) => {
                this.connecting = null;
                sock.destroy();
                reject(new BridgeError(
                    `Cannot reach the Amiga serial port at ${this.host}:${this.port} (${err.message}). ` +
                    'Is Amiberry running with serial_port=TCP://...:' + this.port + ' and is AmiBridge.rexx ' +
                    'running on the Amiga? (With serial_on_demand=true the port only opens while the agent runs.)'));
            };
            sock.once('error', onError);
            sock.once('connect', () => {
                sock.off('error', onError);
                this.socket = sock;
                this.connecting = null;
                sock.on('data', (d) => this._onData(d));
                sock.on('error', (err) => this.log(`serial socket error: ${err.message}`));
                sock.on('close', () => this._onClose());
                this.log(`connected to ${this.host}:${this.port}`);
                resolve();
            });
        });
        return this.connecting;
    }

    /** Close the connection and fail all pending requests. @param {string} [reason] */
    dispose(reason) {
        this._rejectAll(new BridgeError(reason || 'Connection closed', { cancelled: !!reason }));
        if (this.socket) this.socket.destroy();
        this.socket = null;
    }

    _rejectAll(err) {
        for (const [id, p] of this.pending) {
            clearTimeout(p.timer);
            p.reject(err);
            this.pending.delete(id);
        }
    }

    _onClose() {
        this.socket = null;
        this.buffer = '';
        this.log('serial connection closed');
        this._rejectAll(new BridgeError('Serial connection closed'));
    }

    _onData(data) {
        // Amiga side is Latin-1; keep bytes 1:1.
        // Accept LF, CRLF or bare CR as line end: Amiberry's serial_translate setting
        // may rewrite the line endings the Amiga sends.
        this.buffer += data.toString('latin1');
        const parts = this.buffer.split(/\r\n|\r|\n/);
        this.buffer = parts.pop();
        for (const line of parts) {
            if (line) this._onLine(line);
        }
    }

    _onLine(raw) {
        const p = raw.indexOf(PFX);
        if (p < 0) {
            if (raw.trim()) this.log(`(noise) ${raw}`);
            return;
        }
        const fields = raw.slice(p + PFX.length).split(TAB);
        const id = fields[0];
        const kind = fields[1];
        const data = fields.slice(2).join(TAB);
        if (id === '0') {
            this.emit('agent', kind, data);
            this.log(`agent: ${kind} ${data}`);
            return;
        }
        const req = this.pending.get(id);
        if (!req) {
            this.log(`(stale reply ${id}) ${kind} ${data}`);
            return;
        }
        switch (kind) {
            case 'OUT':
                if (req.onOut) req.onOut(data);
                req.output.push(data);
                break;
            case 'END':
            case 'PONG':
            case 'BYE':
                clearTimeout(req.timer);
                this.pending.delete(id);
                req.resolve({ kind, data, rc: kind === 'END' ? parseInt(data, 10) : 0, output: req.output });
                break;
            case 'ERR':
                clearTimeout(req.timer);
                this.pending.delete(id);
                req.reject(new BridgeError(`Agent error: ${data}`));
                break;
            default:
                this.log(`(unknown reply) ${raw}`);
        }
    }

    /**
     * Send a request and wait for its terminating reply.
     * @param {string} verb
     * @param {string[]} args
     * @param {{timeoutMs?: number, onOut?: (line: string) => void}} [opts]
     */
    async request(verb, args = [], opts = {}) {
        await this.connect();
        for (const a of args) {
            if (/[\t\r\n]/.test(a)) throw new BridgeError(`Argument contains tab/newline: ${JSON.stringify(a)}`);
        }
        const id = String(this.nextId++);
        const line = PFX + [id, verb, ...args].join(TAB) + '\n';
        return new Promise((resolve, reject) => {
            const req = { resolve, reject, onOut: opts.onOut, output: [] };
            if (opts.timeoutMs) {
                req.timer = setTimeout(() => {
                    this.pending.delete(id);
                    reject(new BridgeError(`No answer from the Amiga agent after ${opts.timeoutMs / 1000}s ` +
                        '(is AmiBridge.rexx running?)'));
                }, opts.timeoutMs);
            }
            this.pending.set(id, req);
            this.socket.write(Buffer.from(line + '\n'.repeat(this.padding), 'latin1'));
        });
    }

    ping(timeoutMs = 5000) {
        return this.request('PING', [], { timeoutMs });
    }

    /**
     * Run an AmigaDOS command on the Amiga, streaming its (redirected) output.
     * @param {string} command  program path (Amiga syntax)
     * @param {string} args     argument string (already quoted)
     * @param {{dir?: string, stack?: number, timeoutMs?: number, onOut?: (line: string) => void}} [opts]
     */
    exec(command, args, opts = {}) {
        return this.request('EXEC', [command, args, opts.dir || '', opts.stack ? String(opts.stack) : ''], opts);
    }
}

module.exports = { Bridge, BridgeError };
