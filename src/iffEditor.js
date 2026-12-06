'use strict';
// Read-only custom editor that shows Amiga IFF images (ILBM/PBM/ACBM/ANIM first frame).
const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const { decodeIff } = require('./iff');
const { encodePng } = require('./png');

const VIEW_TYPE = 'amiblitz.iffViewer';

class IffEditorProvider {
    /** @param {vscode.ExtensionContext} context */
    constructor(context) {
        this.context = context;
    }

    openCustomDocument(uri) {
        return { uri, dispose() {} };
    }

    /** @param {{uri: vscode.Uri}} document @param {vscode.WebviewPanel} panel */
    async resolveCustomEditor(document, panel) {
        const { uri } = document;
        panel.webview.options = { enableScripts: true };
        panel.webview.html = html(panel.webview);
        let decoded;

        const load = async () => {
            try {
                const bytes = Buffer.from(await vscode.workspace.fs.readFile(uri));
                decoded = decodeIff(bytes);
                const { rgba, indices, ...info } = decoded;
                panel.webview.postMessage({ type: 'image', name: path.basename(uri.fsPath), info, rgba, indices });
            } catch (e) {
                decoded = undefined;
                panel.webview.postMessage({ type: 'error', name: path.basename(uri.fsPath), message: e.message });
            }
        };

        // Reload when the file changes, e.g. saved again by a paint program on the Amiga.
        const watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(vscode.Uri.file(path.dirname(uri.fsPath)), path.basename(uri.fsPath)));
        let timer;
        const reload = () => { clearTimeout(timer); timer = setTimeout(load, 300); };
        watcher.onDidChange(reload);
        watcher.onDidCreate(reload);
        panel.onDidDispose(() => { watcher.dispose(); clearTimeout(timer); });

        panel.webview.onDidReceiveMessage(async (msg) => {
            if (msg.type === 'ready') {
                await load();
            } else if (msg.type === 'exportPng' && decoded && decoded.rgba) {
                const target = await vscode.window.showSaveDialog({
                    defaultUri: vscode.Uri.file(uri.fsPath.replace(/(\.[^./]*)?$/, '.png')),
                    filters: { 'PNG image': ['png'] },
                });
                if (!target) return;
                await vscode.workspace.fs.writeFile(target, encodePng(decoded.width, decoded.height, decoded.rgba));
                vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)}`);
            } else if (msg.type === 'copy') {
                await vscode.env.clipboard.writeText(msg.text);
                vscode.window.setStatusBarMessage(`Copied ${msg.text}`, 2000);
            } else if (msg.type === 'openAsText') {
                await vscode.commands.executeCommand('vscode.openWith', uri, 'default');
            }
        });
    }
}

function html(webview) {
    const nonce = crypto.randomBytes(16).toString('base64');
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<style>
  body { margin: 0; padding: 0; color: var(--vscode-foreground); font: var(--vscode-font-size) var(--vscode-font-family);
         display: flex; flex-direction: column; height: 100vh; overflow: hidden; }
  .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 6px 10px;
         border-bottom: 1px solid var(--vscode-panel-border); background: var(--vscode-editor-background); }
  .bar .info { opacity: .8; }
  .bar .spacer { flex: 1; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground);
           border: none; padding: 3px 9px; cursor: pointer; border-radius: 2px; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  #view { flex: 1; overflow: auto; display: grid; place-items: center; padding: 16px; }
  canvas { image-rendering: pixelated; image-rendering: crisp-edges;
           background-color: #ccc;
           background-image: linear-gradient(45deg,#999 25%,transparent 25%,transparent 75%,#999 75%),
                             linear-gradient(45deg,#999 25%,transparent 25%,transparent 75%,#999 75%);
           background-size: 16px 16px; background-position: 0 0, 8px 8px; }
  #palette { display: flex; flex-wrap: wrap; gap: 2px; padding: 8px 10px; border-top: 1px solid var(--vscode-panel-border);
             max-height: 30vh; overflow: auto; }
  #palette.full { max-height: none; flex: 1; align-content: flex-start; }
  .sw { width: 22px; height: 22px; box-sizing: border-box; border: 1px solid rgba(128,128,128,.4); cursor: pointer;
        font-size: 9px; display: grid; place-items: center; }
  .sw.transparent { outline: 2px dashed var(--vscode-focusBorder); outline-offset: -3px; }
  #pixel { font-family: var(--vscode-editor-font-family); min-width: 22em; }
  .error { padding: 24px; }
  .error p { margin: 0 0 12px; }
  label { display: flex; gap: 4px; align-items: center; cursor: pointer; }
  .hidden { display: none !important; }
</style>
</head>
<body>
<div class="bar" id="bar">
  <button id="zoomOut" title="Zoom out (Ctrl+wheel)">−</button>
  <span id="zoomLabel">100%</span>
  <button id="zoomIn" title="Zoom in (Ctrl+wheel)">+</button>
  <button id="fit">Fit</button>
  <button id="one">1:1</button>
  <label title="Show pixels with the proportions they had on an Amiga display"><input type="checkbox" id="aspect"> Amiga aspect</label>
  <span class="info" id="info"></span>
  <span class="spacer"></span>
  <span class="info" id="pixel"></span>
  <button class="primary" id="export">Export PNG…</button>
</div>
<div id="view"><canvas id="canvas" width="1" height="1"></canvas></div>
<div id="palette"></div>
<script nonce="${nonce}">
const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const canvas = $('canvas'), ctx = canvas.getContext('2d');
let img, zoom = 1, aspect = false, state = vscode.getState() || {};
aspect = !!state.aspect; $('aspect').checked = aspect;

const hex2 = (v) => v.toString(16).toUpperCase().padStart(2, '0');
const rgb12 = (c) => '$' + [c[0], c[1], c[2]].map((v) => (v >> 4).toString(16).toUpperCase()).join('');
const rgb24 = (c) => '$' + c.map(hex2).join('');

function pixelRatio() {
  if (!img || !aspect) return [1, 1];
  const r = img.info.xAspect / img.info.yAspect;    // width : height of one Amiga pixel
  return r >= 1 ? [r, 1] : [1, 1 / r];
}

function layout() {
  if (!img) return;
  const [sx, sy] = pixelRatio();
  canvas.style.width = img.info.width * zoom * sx + 'px';
  canvas.style.height = img.info.height * zoom * sy + 'px';
  $('zoomLabel').textContent = Math.round(zoom * 100) + '%';
}

function fitZoom() {
  if (!img) return 1;
  const v = $('view'), [sx, sy] = pixelRatio();
  const z = Math.min((v.clientWidth - 32) / (img.info.width * sx), (v.clientHeight - 32) / (img.info.height * sy));
  return z >= 1 ? Math.floor(z) : z;
}

const STEPS = [0.125, 0.25, 0.5, 1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
function step(dir) {
  const next = dir > 0 ? STEPS.find((s) => s > zoom + 1e-6) : [...STEPS].reverse().find((s) => s < zoom - 1e-6);
  if (next) { zoom = next; layout(); }
}

function showPalette(pal, transparent, full) {
  const el = $('palette');
  el.innerHTML = '';
  el.classList.toggle('full', full);
  el.classList.toggle('hidden', !pal.length);
  pal.forEach((c, i) => {
    const d = document.createElement('div');
    d.className = 'sw' + (i === transparent ? ' transparent' : '');
    d.style.background = 'rgb(' + c.join(',') + ')';
    d.title = i + ': ' + rgb12(c) + '  ' + rgb24(c) + (i === transparent ? '  (transparent)' : '') + '\\nClick to copy';
    d.onclick = () => vscode.postMessage({ type: 'copy', text: rgb12(c) });
    el.appendChild(d);
  });
}

window.addEventListener('message', (e) => {
  const m = e.data;
  document.querySelector('.error')?.remove();
  if (m.type === 'error') {
    img = undefined;
    $('view').classList.add('hidden'); $('palette').classList.add('hidden'); $('bar').classList.add('hidden');
    const d = document.createElement('div');
    d.className = 'error';
    d.innerHTML = '<p><b></b></p><p></p><button>Open as Text</button>';
    d.querySelector('b').textContent = m.name + ' cannot be shown as an IFF image.';
    d.querySelectorAll('p')[1].textContent = m.message;
    d.querySelector('button').onclick = () => vscode.postMessage({ type: 'openAsText' });
    document.body.appendChild(d);
    return;
  }
  $('bar').classList.remove('hidden');
  const i = m.info;
  const transparent = i.masking === 2 ? i.transparentColor : -1;
  const parts = [i.formType + (i.container ? ' (from ' + i.container + ')' : '')];
  if (m.info.kind === 'palette') {
    img = undefined;
    $('view').classList.add('hidden');
    ['zoomOut','zoomLabel','zoomIn','fit','one','export'].forEach((id) => $(id).classList.add('hidden'));
    $('aspect').parentElement.classList.add('hidden');
    parts.push('palette only, ' + i.palette.length + ' colours');
    $('info').textContent = parts.join(' · ');
    showPalette(i.palette, transparent, true);
    return;
  }
  ['zoomOut','zoomLabel','zoomIn','fit','one','export'].forEach((id) => $(id).classList.remove('hidden'));
  $('aspect').parentElement.classList.remove('hidden');
  $('view').classList.remove('hidden');
  const first = !img;
  img = m;
  canvas.width = i.width; canvas.height = i.height;
  const data = new ImageData(new Uint8ClampedArray(m.rgba), i.width, i.height);
  ctx.putImageData(data, 0, 0);
  parts.push(i.width + '×' + i.height);
  parts.push(i.planes > 8 ? i.planes + '-bit' : i.planes + (i.planes === 1 ? ' plane' : ' planes'));
  if (i.mode.length) parts.push(i.mode.join(' '));
  parts.push(i.compression === 1 ? 'ByteRun1' : 'uncompressed');
  if (i.masking === 1) parts.push('mask plane');
  if (i.masking === 2) parts.push('transparent colour ' + i.transparentColor);
  $('info').textContent = parts.join(' · ');
  showPalette(i.planes <= 8 ? i.palette : [], transparent, false);
  if (first) zoom = fitZoom();
  layout();
});

canvas.addEventListener('mousemove', (e) => {
  if (!img) return;
  const r = canvas.getBoundingClientRect();
  const x = Math.floor((e.clientX - r.left) / r.width * img.info.width);
  const y = Math.floor((e.clientY - r.top) / r.height * img.info.height);
  if (x < 0 || y < 0 || x >= img.info.width || y >= img.info.height) return;
  const o = (y * img.info.width + x) * 4, p = img.rgba;
  const c = [p[o], p[o + 1], p[o + 2]];
  let t = x + ',' + y + '  ';
  if (img.indices) t += 'colour ' + img.indices[y * img.info.width + x] + '  ';
  t += rgb12(c) + (p[o + 3] === 0 ? ' (transparent)' : '');
  $('pixel').textContent = t;
});
canvas.addEventListener('mouseleave', () => { $('pixel').textContent = ''; });
$('view').addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); step(e.deltaY < 0 ? 1 : -1); } }, { passive: false });
$('zoomIn').onclick = () => step(1);
$('zoomOut').onclick = () => step(-1);
$('fit').onclick = () => { zoom = fitZoom(); layout(); };
$('one').onclick = () => { zoom = 1; layout(); };
$('aspect').onchange = (e) => { aspect = e.target.checked; vscode.setState({ aspect }); layout(); };
$('export').onclick = () => vscode.postMessage({ type: 'exportPng' });
vscode.postMessage({ type: 'ready' });
</script>
</body>
</html>`;
}

/** @param {vscode.ExtensionContext} context */
function registerIffEditor(context) {
    context.subscriptions.push(
        vscode.window.registerCustomEditorProvider(VIEW_TYPE, new IffEditorProvider(context), {
            webviewOptions: { retainContextWhenHidden: false },
            supportsMultipleEditorsPerDocument: true,
        }),
        vscode.commands.registerCommand('amiblitz.openAsIff', (uri) => {
            const target = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
            if (target) return vscode.commands.executeCommand('vscode.openWith', target, VIEW_TYPE);
        }),
    );
}

module.exports = { registerIffEditor };
