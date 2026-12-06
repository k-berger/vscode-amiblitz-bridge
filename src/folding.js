'use strict';
// Folding ranges for AmiBlitz blocks. AmiBlitz code is often not indented, so indentation-based
// folding is not enough: match block keywords instead.

/** Remove string literals and comments from a line, so keywords inside them are ignored. */
function codeOnly(line) {
    let out = '';
    let inStr = false;
    for (const ch of line) {
        if (inStr) {
            if (ch === '"') inStr = false;
            continue;
        }
        if (ch === '"') { inStr = true; continue; }
        if (ch === ';') break;
        out += ch;
    }
    return out;
}

// kind -> [opening regex (tested on each ':'-separated statement), closing regex]
const BLOCKS = [
    ['func', /^(Statement|Function)\b(?!\s+Return\b)/i, /^End\s+(Statement|Function)\b/i],
    ['macro', /^Macro\b/i, /^End\s+Macro\b/i],
    ['newtype', /^NEWTYPE\b/i, /^End\s+NEWTYPE\b/i],
    ['select', /^Select\b/i, /^End\s*Select\b/i],
    ['if', /^If\b(?!.*\bThen\b)/i, /^(End\s*If|EndIf)\b/i],
    ['while', /^While\b/i, /^Wend\b/i],
    ['repeat', /^Repeat\b/i, /^(Until|Forever)\b/i],
    ['for', /^For\b/i, /^Next\b/i],
    ['cnif', /^(CNIF|CSIF)\b/i, /^CEND\b/i],
];

/**
 * @param {string[]} lines
 * @returns {{start: number, end: number, kind?: 'comment'|'region'}[]}  0-based line numbers
 */
function computeFoldingRanges(lines) {
    const ranges = [];
    const stack = []; // {kind, line}

    // XTRA header
    let xtraStart = -1;
    // consecutive comment lines
    let commentStart = -1;

    for (let i = 0; i < lines.length; i++) {
        const raw = lines[i];
        const trimmed = raw.trim();

        if (/^;\s*XTRA\b/i.test(trimmed)) xtraStart = i;
        if (/^;\s*\/XTRA\b/i.test(trimmed) && xtraStart >= 0) {
            ranges.push({ start: xtraStart, end: i, kind: 'region' });
            xtraStart = -1;
            commentStart = -1;
            continue;
        }
        if (xtraStart >= 0) continue;

        const isComment = trimmed.startsWith(';');
        if (isComment && commentStart < 0) commentStart = i;
        if (!isComment && commentStart >= 0) {
            if (i - 1 - commentStart >= 2) ranges.push({ start: commentStart, end: i - 1, kind: 'comment' });
            commentStart = -1;
        }
        if (isComment) continue;

        const statements = codeOnly(raw).split(':').map((s) => s.trim()).filter(Boolean);
        for (const stmt of statements) {
            for (const [kind, open, close] of BLOCKS) {
                if (close.test(stmt)) {
                    // close the innermost open block of this kind (tolerate unbalanced code)
                    for (let k = stack.length - 1; k >= 0; k--) {
                        if (stack[k].kind === kind) {
                            if (stack[k].line < i) ranges.push({ start: stack[k].line, end: i });
                            stack.length = k;
                            break;
                        }
                    }
                    break;
                }
                if (open.test(stmt)) {
                    stack.push({ kind, line: i });
                    break;
                }
            }
        }
    }
    if (commentStart >= 0 && lines.length - 1 - commentStart >= 2) {
        ranges.push({ start: commentStart, end: lines.length - 1, kind: 'comment' });
    }
    return ranges;
}

module.exports = { computeFoldingRanges, codeOnly };
