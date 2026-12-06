'use strict';
// Decoder for Amiga IFF images: FORM ILBM / PBM / ACBM (and the first frame of FORM ANIM).
// Supports 1-8 bitplanes, 24/32-bit, ByteRun1 compression, mask planes, transparent colour,
// Extra Half-Brite and HAM6/HAM8.

const CAMG_HAM = 0x800;
const CAMG_EHB = 0x80;
const CAMG_HIRES = 0x8000;
const CAMG_SUPERHIRES = 0x20;
const CAMG_LACE = 0x4;

class IffError extends Error {}

/** Iterate the chunks of a FORM body. @returns {{id: string, start: number, size: number}[]} */
function chunks(buf, start, end) {
    const out = [];
    let p = start;
    while (p + 8 <= end) {
        const id = buf.toString('latin1', p, p + 4);
        const size = buf.readUInt32BE(p + 4);
        out.push({ id, start: p + 8, size: Math.min(size, end - p - 8) });
        p += 8 + size + (size & 1);
    }
    return out;
}

/** Find the image FORM: the file itself, or the first ILBM inside an ANIM/CAT/LIST. */
function findImageForm(buf) {
    if (buf.length < 12) throw new IffError('File is too small to be an IFF file.');
    const outer = buf.toString('latin1', 0, 4);
    if (!['FORM', 'CAT ', 'LIST'].includes(outer)) throw new IffError('Not an IFF file (no FORM header).');
    const type = buf.toString('latin1', 8, 12);
    const end = Math.min(buf.length, 8 + buf.readUInt32BE(4));
    if (outer === 'FORM' && ['ILBM', 'PBM ', 'ACBM'].includes(type)) {
        return { type, start: 12, end, container: undefined };
    }
    // ANIM, CAT or LIST: look for a nested FORM ILBM
    for (const c of chunks(buf, 12, end)) {
        if (c.id === 'FORM' && c.size >= 4) {
            const inner = buf.toString('latin1', c.start, c.start + 4);
            if (['ILBM', 'PBM ', 'ACBM'].includes(inner)) {
                return { type: inner, start: c.start + 4, end: c.start + c.size, container: type.trim() };
            }
        }
    }
    throw new IffError(`IFF file of type "${type.trim()}" contains no image (supported: ILBM, PBM, ACBM, ANIM).`);
}

/** ByteRun1 (PackBits) decompression. */
function unpackByteRun1(src, start, end, expected) {
    const out = Buffer.alloc(expected);
    let i = start;
    let o = 0;
    while (i < end && o < expected) {
        const n = src.readInt8(i++);
        if (n >= 0) {
            const count = Math.min(n + 1, expected - o, end - i);
            src.copy(out, o, i, i + count);
            i += n + 1;
            o += count;
        } else if (n !== -128) {
            const count = Math.min(-n + 1, expected - o);
            out.fill(src[i++], o, o + count);
            o += count;
        }
    }
    return out;
}

/**
 * Decode an IFF image file.
 * @param {Buffer} buf
 * @returns {{
 *   kind: 'image'|'palette', formType: string, container?: string,
 *   width: number, height: number, planes: number, compression: number, masking: number,
 *   transparentColor: number, xAspect: number, yAspect: number, pageWidth: number, pageHeight: number,
 *   camg: number, mode: string[], palette: number[][],
 *   rgba?: Uint8Array, indices?: Uint8Array
 * }}
 */
function decodeIff(buf) {
    const form = findImageForm(buf);
    const info = {
        kind: 'image', formType: form.type.trim(), container: form.container,
        width: 0, height: 0, planes: 0, compression: 0, masking: 0, transparentColor: 0,
        xAspect: 0, yAspect: 0, pageWidth: 0, pageHeight: 0, camg: 0, mode: [], palette: [],
    };
    let body;
    let bmhdFound = false;
    for (const c of chunks(buf, form.start, form.end)) {
        if (c.id === 'BMHD' && c.size >= 20) {
            bmhdFound = true;
            info.width = buf.readUInt16BE(c.start);
            info.height = buf.readUInt16BE(c.start + 2);
            info.planes = buf[c.start + 8];
            info.masking = buf[c.start + 9];
            info.compression = buf[c.start + 10];
            info.transparentColor = buf.readUInt16BE(c.start + 12);
            info.xAspect = buf[c.start + 14];
            info.yAspect = buf[c.start + 15];
            info.pageWidth = buf.readInt16BE(c.start + 16);
            info.pageHeight = buf.readInt16BE(c.start + 18);
        } else if (c.id === 'CMAP') {
            for (let p = c.start; p + 2 < c.start + c.size; p += 3) info.palette.push([buf[p], buf[p + 1], buf[p + 2]]);
        } else if (c.id === 'CAMG' && c.size >= 4) {
            info.camg = buf.readUInt32BE(c.start);
        } else if (c.id === 'BODY' || c.id === 'ABIT') {
            body = c;
        }
    }
    if (!bmhdFound) throw new IffError('Image has no BMHD (bitmap header) chunk.');

    // Old 4-bit (OCS) palettes are often stored as $X0 values: stretch $F0 to $FF.
    if (info.palette.length && info.palette.every((c) => c.every((v) => (v & 0x0f) === 0))) {
        info.palette = info.palette.map((c) => c.map((v) => v | (v >> 4)));
    }

    const ham = (info.camg & CAMG_HAM) !== 0 && (info.planes === 6 || info.planes === 8);
    const ehb = !ham && info.planes === 6 && ((info.camg & CAMG_EHB) !== 0 || info.palette.length === 32);
    if (info.camg & CAMG_SUPERHIRES) info.mode.push('SuperHires');
    else if (info.camg & CAMG_HIRES) info.mode.push('Hires');
    else if (info.camg) info.mode.push('Lores');
    if (info.camg & CAMG_LACE) info.mode.push('Interlace');
    if (ham) info.mode.push(info.planes === 8 ? 'HAM8' : 'HAM6');
    if (ehb) info.mode.push('EHB');
    if (info.planes > 8) info.mode.push(`${info.planes}-bit`);
    if (!info.xAspect || !info.yAspect) {
        // Derive from the screen mode when the file doesn't say.
        const hires = (info.camg & (CAMG_HIRES | CAMG_SUPERHIRES)) !== 0;
        const lace = (info.camg & CAMG_LACE) !== 0;
        info.xAspect = hires && !lace ? 1 : (!hires && lace ? 2 : 1);
        info.yAspect = hires && !lace ? 2 : 1;
    }

    if (!body || info.planes === 0 || !info.width || !info.height) {
        if (!info.palette.length) throw new IffError('Image has neither pixel data nor a palette.');
        info.kind = 'palette';
        return info;
    }
    if (info.compression > 1) throw new IffError(`Unsupported compression method ${info.compression}.`);

    const { width: w, height: h, planes } = info;
    const pbm = info.formType === 'PBM';
    const rowBytes = pbm ? (w + 1) & ~1 : ((w + 15) >> 4) * 2;
    const hasMaskPlane = info.masking === 1;
    const planesInBody = pbm ? 1 : planes + (hasMaskPlane ? 1 : 0);
    const expected = rowBytes * planesInBody * h;
    const data = info.compression === 1
        ? unpackByteRun1(buf, body.start, body.start + body.size, expected)
        : buf.subarray(body.start, body.start + Math.min(body.size, expected));
    const byteAt = (i) => (i < data.length ? data[i] : 0);

    const rgba = new Uint8Array(w * h * 4);
    const indexed = !ham && planes <= 8;
    const indices = indexed ? new Uint8Array(w * h) : undefined;
    const pal = info.palette.length ? info.palette : greyRamp(Math.min(planes, 8));
    const acbm = info.formType === 'ACBM';

    for (let y = 0; y < h; y++) {
        let hamColor = pal[0] || [0, 0, 0];
        for (let x = 0; x < w; x++) {
            let value = 0;
            let maskBit = 1;
            if (pbm) {
                value = byteAt(y * rowBytes + x);
            } else {
                const byteInRow = x >> 3;
                const bit = 7 - (x & 7);
                for (let p = 0; p < planes; p++) {
                    // ILBM: rows interleaved by plane; ACBM: whole planes one after another
                    const offset = acbm ? p * rowBytes * h + y * rowBytes : (y * planesInBody + p) * rowBytes;
                    value |= ((byteAt(offset + byteInRow) >> bit) & 1) << p;
                }
                if (hasMaskPlane) maskBit = (byteAt((y * planesInBody + planes) * rowBytes + byteInRow) >> bit) & 1;
            }
            const o = (y * w + x) * 4;
            let r, g, b, a = 255;
            if (planes >= 24) {
                r = value & 0xff; g = (value >>> 8) & 0xff; b = (value >>> 16) & 0xff;
                if (planes === 32) a = (value >>> 24) & 0xff;
            } else if (ham) {
                const bits = planes - 2;
                const ctrl = value >> bits;
                const v = value & ((1 << bits) - 1);
                const scaled = bits === 4 ? v * 17 : (v << 2) | (v >> 4);
                if (ctrl === 0) hamColor = pal[v] || [0, 0, 0];
                else if (ctrl === 1) hamColor = [hamColor[0], hamColor[1], scaled];
                else if (ctrl === 2) hamColor = [scaled, hamColor[1], hamColor[2]];
                else hamColor = [hamColor[0], scaled, hamColor[2]];
                [r, g, b] = hamColor;
            } else {
                indices[y * w + x] = value;
                let c = pal[value];
                if (!c && ehb && value >= 32 && pal[value - 32]) c = pal[value - 32].map((v) => v >> 1);
                [r, g, b] = c || [0, 0, 0];
                if (info.masking === 2 && value === info.transparentColor) a = 0;
            }
            if (!maskBit) a = 0;
            rgba[o] = r; rgba[o + 1] = g; rgba[o + 2] = b; rgba[o + 3] = a;
        }
    }
    info.rgba = rgba;
    info.indices = indices;
    return info;
}

function greyRamp(planes) {
    const n = 1 << planes;
    return Array.from({ length: n }, (_, i) => {
        const v = Math.round((i * 255) / Math.max(1, n - 1));
        return [v, v, v];
    });
}

module.exports = { decodeIff, IffError };
