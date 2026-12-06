'use strict';
// Host <-> Amiga path mapping, derived from Amiberry's directory mounts
// (filesystem2=rw,DEV:VOLUME:/host/path/,pri) plus user overrides.

const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * @typedef {{host: string, amiga: string, aliases?: string[]}} Mapping
 *   host: absolute dir; amiga: "DEV:" or "DEV:sub/dir"; aliases: other names for the same place (volume name)
 */

function expandHome(p) {
    return p.startsWith('~') ? path.join(os.homedir(), p.slice(1)) : p;
}

/** Parse directory mounts from an Amiberry/UAE config file. @returns {Mapping[]} */
function mappingsFromUae(configFile) {
    const text = fs.readFileSync(expandHome(configFile), 'latin1');
    const result = [];
    for (const line of text.split(/\r?\n/)) {
        // filesystem2=rw,RPi:RPi:/home/amikit/,-128
        const m = /^filesystem2=(?:rw|ro),([^:,]+):([^:]*):(.+),(-?\d+)\s*$/.exec(line);
        if (!m) continue;
        const [, device, volume, hostDir] = m;
        result.push({ host: path.resolve(expandHome(hostDir)), amiga: `${device}:`,
            aliases: volume && volume !== device ? [`${volume}:`] : [] });
    }
    return result;
}

/** @param {Record<string,string>} obj  { "/host/dir": "DH1:dir" } */
function mappingsFromSetting(obj) {
    return Object.entries(obj || {}).map(([h, a]) => ({ host: path.resolve(expandHome(h)), amiga: a }));
}

function joinAmiga(base, rel) {
    if (!rel) return base;
    return base.endsWith(':') || base.endsWith('/') ? base + rel : `${base}/${rel}`;
}

/**
 * Translate a host path to an Amiga path using the longest matching mapping.
 * @param {string} hostPath
 * @param {Mapping[]} mappings
 * @returns {string | undefined}
 */
function toAmiga(hostPath, mappings) {
    const abs = path.resolve(hostPath);
    let best;
    for (const m of mappings) {
        const rel = path.relative(m.host, abs);
        if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
        if (!best || m.host.length > best.m.host.length) best = { m, rel };
    }
    if (!best) return undefined;
    return joinAmiga(best.m.amiga, best.rel.split(path.sep).join('/'));
}

/**
 * Translate an Amiga path (as reported by the compiler) back to a host path.
 * Amiga names are case-insensitive; device and volume names both match.
 * @param {string} amigaPath
 * @param {Mapping[]} mappings
 * @returns {string | undefined}
 */
function toHost(amigaPath, mappings) {
    const lower = amigaPath.toLowerCase();
    let best;
    for (const m of mappings) {
        for (const prefix of [m.amiga, ...(m.aliases || [])]) {
            const pl = prefix.toLowerCase();
            const withSep = pl.endsWith(':') || pl.endsWith('/') ? pl : pl + '/';
            let rest;
            if (lower === pl) rest = '';
            else if (lower.startsWith(withSep)) rest = amigaPath.slice(withSep.length);
            else continue;
            if (!best || prefix.length > best.len) best = { len: prefix.length, host: path.join(m.host, ...rest.split('/')) };
        }
    }
    return best && best.host;
}

/**
 * Amiga file systems are case-insensitive, the host's usually is not: find the existing
 * host path whose components match case-insensitively. Returns the input if nothing matches.
 */
function resolveCase(hostPath) {
    if (fs.existsSync(hostPath)) return hostPath;
    const parts = path.resolve(hostPath).split(path.sep).filter(Boolean);
    let cur = path.sep;
    for (const part of parts) {
        const exact = path.join(cur, part);
        if (fs.existsSync(exact)) { cur = exact; continue; }
        let entries;
        try { entries = fs.readdirSync(cur); } catch { return hostPath; }
        const hit = entries.find((e) => e.toLowerCase() === part.toLowerCase());
        if (!hit) return hostPath;
        cur = path.join(cur, hit);
    }
    return cur;
}

module.exports = { mappingsFromUae, mappingsFromSetting, toAmiga, toHost, resolveCase, expandHome };
