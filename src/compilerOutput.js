'use strict';
// Parse AmiBlitz3 CLI compiler output into diagnostics.
//
// Observed format (AmiBlitz3 3.14, build 693):
//   ESC[1mCompiler Error #1 in <RPi:src/prog.ab3>ESC[0m:
//   Line 3: Garbage at the end of line
//   Hint: Maybe some unwanted characters pending?      (optional)
//     --> ThisIsNoCommand 1,2                          (source context, may be stale)
//   ...
//   6 line(s) compiled, ESC[1m2 error(s)!ESC[0m        |  "... 0 errors."
// The compiler's return code is 0 even when errors occurred.

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]|\x9b[0-9;]*[A-Za-z]/g;

function stripAnsi(s) {
    return s.replace(ANSI, '');
}

/**
 * @typedef {{file?: string, line: number, message: string, severity: 'error'|'warning'}} CompilerMessage
 *   file: Amiga path as reported by the compiler
 */

/**
 * @param {string[]} lines  raw output lines from the compiler
 * @returns {{messages: CompilerMessage[], errorCount?: number, linesCompiled?: number}}
 */
function parseCompilerOutput(lines) {
    const messages = [];
    let errorCount, linesCompiled;
    /** @type {{file?: string, severity: 'error'|'warning'} | undefined} */
    let header;
    /** @type {CompilerMessage | undefined} */
    let last;

    for (const raw of lines) {
        const text = stripAnsi(raw).trim();
        if (!text) continue;
        let m;

        if ((m = /^Compiler (Error|Warning)\s*#\d+(?:\s+in\s+<(.*)>)?/i.exec(text))) {
            header = { file: m[2], severity: /warn/i.test(m[1]) ? 'warning' : 'error' };
            last = undefined;
            continue;
        }
        if (header && (m = /^Line\s+(\d+)\s*:\s*(.*)$/i.exec(text))) {
            last = { file: header.file, line: +m[1], message: m[2] || 'error', severity: header.severity };
            messages.push(last);
            header = undefined;
            continue;
        }
        if (last && (m = /^Hint:\s*(.*)$/i.exec(text))) {
            last.message += ` (Hint: ${m[1]})`;
            continue;
        }
        if ((m = /(\d+)\s+line\(s\) compiled(?:,\s*(\d+)\s+error)?/i.exec(text))) {
            linesCompiled = +m[1];
            errorCount = m[2] !== undefined ? +m[2] : 0;
            continue;
        }
        if (header && /error|warn/i.test(text)) {
            // Header without a "Line n:" line (e.g. global errors): report it on line 1.
            messages.push({ file: header.file, line: 1, message: text, severity: header.severity });
            header = undefined;
        }
    }
    return { messages, errorCount, linesCompiled };
}

module.exports = { parseCompilerOutput, stripAnsi };
