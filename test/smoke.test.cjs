'use strict';

/* ═══════════════════════════════════════════════════════════════════════════
   Quartz — el humo
   Abre la app de verdad (main.cjs) sobre un diario y una carpeta de datos
   temporales, y la recorre como Fran: escribe la de hoy, enlaza otra con
   [[ ]], la abre desde el enlace, mira el grafo, y cambia una nota desde
   afuera como lo haría CC por el MCP. No toca S:\Diario.

     npm run smoke                 (VITRA_FOTOS=<carpeta> guarda capturas)
   ═══════════════════════════════════════════════════════════════════════════ */

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vitra-humo-'));
const DIARIO = path.join(tmp, 'Diario');
fs.mkdirSync(path.join(DIARIO, 'diario'), { recursive: true });
fs.writeFileSync(path.join(DIARIO, 'Bienvenida.md'), '# Hola\n\nEsta nota ya estaba. Nombra a [[Biológica]].\n\n```js\nconst x = 1;\n```\n');
// el mismo día del año pasado (el 29 de febrero cae en el 28), para «Hace un año, hoy»
const ANIO = (() => {
  const d = new Date(); const a = new Date(d.getFullYear() - 1, d.getMonth(), d.getDate());
  if (a.getMonth() !== d.getMonth()) a.setDate(0);
  return `${a.getFullYear()}-${String(a.getMonth() + 1).padStart(2, '0')}-${String(a.getDate()).padStart(2, '0')}`;
})();
fs.writeFileSync(path.join(DIARIO, 'diario', `${ANIO}.md`), '## 21:40\n\nRendí Química Biológica. Salí sin saber si me fue bien.\n');
process.env.VITRA_DIARIO = DIARIO;
process.env.VITRA_DATA = path.join(tmp, 'data');
process.env.VITRA_VARIAS = '1';
const FOTOS = process.env.VITRA_FOTOS || '';

const { app, BrowserWindow } = require('electron');
// Perfil propio: sin esto usaba el de la Quartz instalada (su caché y su última nota).
app.setPath('userData', path.join(tmp, 'perfil'));
require('../main.cjs');

let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log(`  ok   ${n}`); } else { fail++; console.log(`  FALLA ${n} ${x}`); } };
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

async function hasta(win, expr, ms = 4000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (await win.webContents.executeJavaScript(expr).catch(() => false)) return true;
    await espera(60);
  }
  return false;
}
const js = (win, expr) => win.webContents.executeJavaScript(expr);
async function teclas(win, combos) {
  for (const k of combos) {
    const [mod, key] = k.includes('+') ? k.split('+') : [null, k];
    const modifiers = mod ? [mod.toLowerCase()] : [];
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
    if (!mod && key.length === 1) win.webContents.sendInputEvent({ type: 'char', keyCode: key });
    if (key === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
    await espera(20);
  }
}
async function escribir(win, texto) {
  await js(win, `(() => { const e = document.querySelector('.vt-diario__editor'); e.focus(); })()`);
  await win.webContents.insertText(texto);
}
async function foto(win, nombre) {
  if (!FOTOS) return;
  fs.mkdirSync(FOTOS, { recursive: true });
  const img = await win.webContents.capturePage();
  fs.writeFileSync(path.join(FOTOS, `${nombre}.png`), img.toPNG());
}

async function correr() {
  let win = null;
  for (let i = 0; i < 100 && !win; i++) { win = BrowserWindow.getAllWindows()[0] || null; await espera(50); }
  if (!win) throw new Error('no apareció la ventana');
  await new Promise((r) => (win.webContents.isLoading() ? win.webContents.once('did-finish-load', r) : r()));
  win.setPosition(-20000, -20000);   // fuera de la vista: el humo no le tapa la pantalla a nadie
  await espera(400);

  console.log('\n1. El arranque');
  ok('el splash se va', await hasta(win, `!document.getElementById('boot-splash')`, 3000));
  ok('las tres hojas', await js(win, `['.vt-diario__lado', '.vt-diario__hoja', '.vt-diario__panel'].every((s) => document.querySelector(s))`));
  ok('la ventana oscura: sin el vidrio acrílico', await js(win, `!document.documentElement.classList.contains('vidrio-acrilico')`));
  ok('la marca sola en la titlebar: el corte, sin el nombre', await js(win, `!!document.querySelector('.op-brand svg.vp-marca') && document.querySelectorAll('.op-brand svg.vp-marca polygon').length === 6 && !document.querySelector('.op-brand__name') && document.querySelector('.op-brand svg.vp-marca').getBoundingClientRect().width === 22`));
  ok('las capas del cristal en el sustrato', await js(win, `getComputedStyle(document.querySelector('.op-fog')).backgroundImage.includes('255%2C184%2C64')`), await js(win, `getComputedStyle(document.querySelector('.op-fog')).backgroundImage.slice(0, 400)`));
  ok('el acento es el ámbar citrino', await js(win, `getComputedStyle(document.documentElement).getPropertyValue('--op-accent-rgb').trim() === '255 184 64'`));
  ok('hace un año, hoy: la nota del año pasado arriba en el panel', await hasta(win, `document.querySelector('.vt-diario__anio')?.classList.contains('is-hay') && document.querySelector('.vt-diario__anio').textContent.includes('Rendí Química Biológica')`));
  ok('la tinta envejece: la nota de hace un año, más gris que la de hoy', await hasta(win, `(() => { const v = document.querySelector('.vt-diario__item[data-id="diario/${ANIO}"]'); return v && Number(v.style.getPropertyValue('--vt-edad')) > .99 && getComputedStyle(v.querySelector('.vt-diario__nom')).color !== getComputedStyle(document.querySelector('.vt-diario__item.is-activo .vt-diario__nom') || v.querySelector('.vt-diario__nom')).color; })()`));
  ok('la nota abierta lleva la luz en el canto', await hasta(win, `!!document.querySelector('.vt-diario__item.is-activo') && getComputedStyle(document.querySelector('.vt-diario__item.is-activo'), '::after').opacity === '1'`));
  ok('sin statusbar', await js(win, `document.querySelector('.op-app').classList.contains('sin-statusbar')`));
  ok('la nota que había, en la lista', await hasta(win, `[...document.querySelectorAll('.vt-diario__item')].some((b) => b.textContent.includes('Bienvenida'))`));
  ok('abre sola la única nota que hay', await hasta(win, `document.querySelector('.vt-diario__titulo')?.textContent.includes('Bienvenida')`));
  ok('el enlace a una nota que no existe sale fantasma', await hasta(win, `!!document.querySelector('.vt-md .md-wiki.is-fantasma')`));
  ok('el bloque de código, coloreado por Prism', await hasta(win, `!!document.querySelector('.vt-md .md-codigo .token')`, 5000));
  ok('ninguna hoja del Diario lleva blur propio', await js(win, `['.vt-diario__lado', '.vt-diario__hoja', '.vt-diario__panel'].every((s) => getComputedStyle(document.querySelector(s)).backdropFilter === 'none')`));
  await foto(win, '1-arranque');

  console.log('\n2. La de hoy, con el teclado y sin foco');
  await js(win, `document.activeElement?.blur()`);
  await teclas(win, ['Control+D']);
  ok('Ctrl+D sin foco abre la de hoy, para escribir', await hasta(win, `document.querySelector('.vt-diario__hoja').classList.contains('is-escribir') && /^Today/.test(document.querySelector('.vt-diario__titulo').textContent)`));
  await escribir(win, 'Hoy estudié para el final. Mañana sigo con [[Biol');
  ok('[[ abre el menú de notas', await hasta(win, `document.querySelector('.vt-diario__sugerir').classList.contains('is-on')`));
  await foto(win, '2-sugerir');
  await teclas(win, ['Tab']);
  ok('Tab completa el enlace', await hasta(win, `document.querySelector('.vt-diario__editor').value.includes('[[Biológica]]') || document.querySelector('.vt-diario__editor').value.includes('[[Biol]]')`), await js(win, `document.querySelector('.vt-diario__editor').value`));
  await teclas(win, ['Control+S']);
  const hoy = new Date();
  const f = `${hoy.getFullYear()}-${String(hoy.getMonth() + 1).padStart(2, '0')}-${String(hoy.getDate()).padStart(2, '0')}`;
  const archivo = path.join(DIARIO, 'diario', `${f}.md`);
  let guardado = false;
  for (let i = 0; i < 60 && !guardado; i++) { guardado = fs.existsSync(archivo) && fs.readFileSync(archivo, 'utf8').includes('estudié para el final'); await espera(50); }
  ok('se guarda en diario/AAAA-MM-DD.md', guardado);
  ok('  y lo dice', await hasta(win, `document.querySelector('.vt-diario__estado').textContent.includes('Saved')`));
  const enDisco = fs.readFileSync(archivo, 'utf8');
  ok('la entrada empieza con la hora en que se escribió, una sola vez', /^## \d{2}:\d{2}\n\nHoy estudié/.test(enDisco) && (enDisco.match(/^## \d{2}:\d{2}$/gm) || []).length === 1, JSON.stringify(enDisco));

  console.log('\n3. Leer y seguir un enlace');
  await teclas(win, ['Control+E']);
  ok('Ctrl+E pasa a leer', await hasta(win, `!document.querySelector('.vt-diario__hoja').classList.contains('is-escribir')`));
  ok('  la hora se lee como la marca de la entrada', await hasta(win, `/^\\d{2}:\\d{2}$/.test(document.querySelector('.vt-md h2.md-hora time')?.textContent || '')`));
  await teclas(win, ['Control+E']);
  ok('  volver a escribir y corregir arriba no pone otra hora', await hasta(win, `document.querySelector('.vt-diario__hoja').classList.contains('is-escribir')`));
  await js(win, `(() => { const e = document.querySelector('.vt-diario__editor'); e.focus(); const i = e.value.indexOf('estudié'); e.setSelectionRange(i, i); })()`);
  await escribir(win, 'x');
  ok('  (sigue habiendo una sola)', ((await js(win, `document.querySelector('.vt-diario__editor').value`)).match(/^## \d{2}:\d{2}$/gm) || []).length === 1);
  await teclas(win, ['Control+Z']);
  await js(win, `(() => { const e = document.querySelector('.vt-diario__editor'); e.setSelectionRange(e.value.length, e.value.length); })()`);
  await escribir(win, 'Otra cosa.');
  ok('  pero escribir al final es una entrada nueva, con su hora', ((await js(win, `document.querySelector('.vt-diario__editor').value`)).match(/^## \d{2}:\d{2}$/gm) || []).length === 2 && /## \d{2}:\d{2}\n\nOtra cosa\.$/.test(await js(win, `document.querySelector('.vt-diario__editor').value`)), await js(win, `document.querySelector('.vt-diario__editor').value`));
  await teclas(win, ['Control+E']);
  ok('  y de vuelta a leer', await hasta(win, `!document.querySelector('.vt-diario__hoja').classList.contains('is-escribir')`));
  ok('  en la de hoy, la última hora late (y la primera no)', await hasta(win, `(() => { const h = [...document.querySelectorAll('.vt-md h2.md-hora')]; return h.length === 2 && document.querySelector('.vt-diario__hoja').classList.contains('is-hoy') && getComputedStyle(h[1], '::before').animationName === 'vt-latido' && getComputedStyle(h[0], '::before').animationName === 'none'; })()`));
  await espera(700);
  await foto(win, '2b-horas');
  await js(win, `document.querySelector('.vt-md .md-wiki')?.click()`);
  ok('el enlace crea la nota que no existía y la abre', await hasta(win, `/Biol/.test(document.querySelector('.vt-diario__titulo').textContent)`));
  ok('  y quedó en disco', fs.readdirSync(DIARIO).some((x) => /^Biol.*\.md$/.test(x)), fs.readdirSync(DIARIO).join(', '));
  ok('quién la nombra: la de hoy y la Bienvenida', await hasta(win, `document.querySelectorAll('.vt-diario__bl').length >= 1`));
  await foto(win, '3-backlinks');

  console.log('\n4. El grafo');
  await teclas(win, ['Control+G']);
  ok('Ctrl+G muestra el grafo grande', await hasta(win, `document.querySelector('.vt-diario__hoja').classList.contains('is-grafo') && !!document.querySelector('.vt-diario__grande canvas')`));
  await espera(500);
  await foto(win, '4-grafo');
  await teclas(win, ['Control+G']);
  ok('  y vuelve a la nota', await hasta(win, `!document.querySelector('.vt-diario__hoja').classList.contains('is-grafo')`));

  console.log('\n5. Lo que cambia afuera (CC por el MCP)');
  await js(win, `window.vitra.diario.abrir('Bienvenida')`);
  await hasta(win, `document.querySelector('.vt-diario__titulo').textContent.includes('Bienvenida')`);
  fs.appendFileSync(path.join(DIARIO, 'Bienvenida.md'), '\nUna línea que sumó CC desde afuera.\n');
  ok('la nota abierta se pone al día sola', await hasta(win, `document.querySelector('.vt-md').textContent.includes('sumó CC desde afuera')`, 5000));
  ok('  y lo avisa', await hasta(win, `document.querySelector('.vt-diario__estado').textContent.includes('outside')`));

  console.log('\n6. Buscar');
  await teclas(win, ['Control+K']);
  await win.webContents.insertText('final');
  ok('Ctrl+K busca en el texto', await hasta(win, `document.querySelectorAll('.vt-diario__item').length === 2 && document.querySelector('.vt-diario__res')?.textContent.includes('final')`), await js(win, `document.querySelector('.vt-diario__lista').textContent`));
  await teclas(win, ['Escape']);

  console.log('\n7. Angosta');
  win.setSize(820, 560);
  await espera(300);
  ok('a 820 px se va el panel de la derecha', await js(win, `getComputedStyle(document.querySelector('.vt-diario__panel')).display === 'none'`));
  await foto(win, '7-angosta');

  console.log('\n7-bis. No perder nada: un guardado que falla, las versiones y la papelera');
  {
    const { ipcMain } = require('electron');
    const abrirFila = (id) => js(win, `document.querySelector('.vt-diario__item[data-id="${id}"]')?.click()`);
    const tipear = (t) => js(win, `(() => { const e = document.querySelector('.vt-diario__editor'); e.value = ${JSON.stringify(t)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const titulo = () => js(win, `document.querySelector('.vt-diario__titulo').textContent`);
    const boton = (t) => js(win, `[...document.querySelectorAll('.op-modal .op-btn')].find((b) => b.textContent.trim() === ${JSON.stringify(t)})?.click()`);
    const menu = async (t) => {
      await js(win, `document.querySelector('[data-accion="mas"]').click()`); await espera(300);
      await js(win, `[...document.querySelectorAll('.op-menuitem')].find((b) => b.textContent.includes(${JSON.stringify(t)}))?.click()`); await espera(700);
    };
    win.setSize(1280, 820); await espera(300);
    fs.writeFileSync(path.join(DIARIO, 'Una.md'), 'antes'); fs.writeFileSync(path.join(DIARIO, 'Otra mas.md'), 'la otra');
    await hasta(win, `!!document.querySelector('.vt-diario__item[data-id="Una"]') && !!document.querySelector('.vt-diario__item[data-id="Otra mas"]')`);
    await abrirFila('Una'); await espera(500);
    const handlers = ipcMain._invokeHandlers; const real = handlers?.get('diario:guardar');
    ok('se puede hacer fallar el guardado', !!real);
    ipcMain.removeHandler('diario:guardar'); ipcMain.handle('diario:guardar', () => ({ ok: false, error: 'EBUSY' }));
    await tipear('antes y lo NUEVO'); await abrirFila('Otra mas');
    ok('con el guardado fallando, no cambia de nota sin preguntar', await hasta(win, `/couldn't be saved/.test(document.querySelector('.op-modal__title')?.textContent || '')`));
    await boton('Cancel'); await espera(500);
    ok('  quedarse deja el texto en el editor', /Una/.test(await titulo()) && (await js(win, `document.querySelector('.vt-diario__editor').value`)) === 'antes y lo NUEVO');
    ipcMain.removeHandler('diario:guardar'); if (real) handlers.set('diario:guardar', real);
    await abrirFila('Otra mas'); await espera(900);
    ok('  y cuando vuelve a andar, se guarda y cambia', /Otra mas/.test(await titulo()) && fs.readFileSync(path.join(DIARIO, 'Una.md'), 'utf8') === 'antes y lo NUEVO');
    await abrirFila('Una'); await espera(500); await menu('Version history');
    ok('el historial muestra la versión de antes', await hasta(win, `document.querySelector('.vt-antes__texto pre')?.textContent === 'antes'`));
    ok('  y cae adentro de la ventana', await js(win, `(() => { const r = document.querySelector('.op-modal').getBoundingClientRect(); return r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth; })()`));
    await foto(win, '7-versiones');
    await boton('Restore'); await espera(1000);
    ok('  Restore la devuelve al disco', fs.readFileSync(path.join(DIARIO, 'Una.md'), 'utf8') === 'antes');
    await js(win, `window.opal.diario.papelera('Otra mas')`); await espera(500); await menu('Trash');
    ok('la papelera la muestra', await hasta(win, `document.querySelector('.vt-antes__texto pre')?.textContent === 'la otra'`));
    await foto(win, '7-papelera');
    await boton('Restore'); await espera(900);
    ok('  y Restore la devuelve al diario', fs.existsSync(path.join(DIARIO, 'Otra mas.md')) && /Otra mas/.test(await titulo()));
  }

  console.log('\n8. La bandeja');
  const bandeja = require('../src/bandeja.cjs');
  ok('el ícono está en la bandeja', bandeja.existe());
  win.close();
  await espera(300);
  ok('la X esconde la ventana, no cierra Quartz', !win.isDestroyed() && !win.isVisible());
  app.emit('second-instance');
  await espera(300);
  ok('abrirla otra vez la trae de vuelta', !win.isDestroyed() && win.isVisible());

  // Va último: después de esto la app se da por cerrándose.
  console.log('\n9. Windows apagándose');
  await js(win, `(() => { const e = document.querySelector('.vt-diario__editor'); e.value = 'lo último antes de apagar'; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  win.emit('query-session-end', {});
  ok('lo recién escrito ya está en el disco', fs.readFileSync(path.join(DIARIO, 'Otra mas.md'), 'utf8') === 'lo último antes de apagar');
}

app.whenReady().then(async () => {
  try { await correr(); } catch (err) { fail++; console.log(`  FALLA el humo se cortó: ${err.stack || err}`); }
  console.log(`\n═══ ${pass} ok · ${fail} fallas ═══`);
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* el vigía puede tenerla tomada */ }
  app.exit(fail ? 1 : 0);
});
