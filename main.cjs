'use strict';

/* ═══════════════════════════════════════════════════════════════════════════
   QUARTZ — proceso principal
   El Diario de Fran como app suelta (nació en UmbroSys 1.20.0). Se llamó
   Vitra hasta la 0.1.x y Viper de la 0.2 a la 0.4; desde la 0.5.0 es Quartz,
   sobre la plantilla Opal en la variante oscura. Lo de abajo es el arranque
   sin flash de Opal; lo propio de Quartz está al final: el diario (src/diario.cjs) y sus canales.

   Acá pasa lo único de una app Electron que no se puede resolver con CSS: que
   la ventana aparezca SIN un solo frame blanco.

   ── El problema ────────────────────────────────────────────────────────────
   Hay dos destellos blancos distintos y se arreglan distinto:

   A) Flash de contenido (FOUC). Antes de que el renderer pinte, Chromium
      muestra el fondo por defecto de la ventana. Se mata con `show:false` +
      `backgroundColor` oscuro + `paintWhenInitiallyHidden` + el splash inline
      del index.html.

   B) Flash del compositor (DWM). Cuando el HWND pasa de oculto a visible,
      el compositor de Windows pinta su backdrop POR ENCIMA del swap chain de
      Chromium. Ningún CSS lo alcanza. No se puede evitar: se puede PROVOCAR
      donde nadie lo vea. Por eso la ventana nace en x:-20000, hace su primer
      show() ahí, y recién 200 ms después se mueve a su lugar.

   Si el destello se ve en vivo pero NO en una grabación de pantalla, es el B.

   ── Los números no son arbitrarios ─────────────────────────────────────────
   · -20000  → fuera de cualquier monitor, incluso en setups multi-pantalla.
   · 200 ms  → lo que tarda DWM en asentar la superficie off-screen. Con 120
               el flash vuelve de forma intermitente. Si ves un destello "a
               veces sí, a veces no", es este número, no otra cosa.
   · Electron ≥ 40 → desde la 40, el frame fantasma de minimizar→restaurar se
               pinta con el `backgroundColor` de la ventana. En la 33 y
               anteriores es blanco hardcodeado y no hay forma de taparlo.
   ═══════════════════════════════════════════════════════════════════════════ */

const { app, BrowserWindow, ipcMain, nativeTheme, screen, shell } = require('electron');
const path = require('path');

/* Quartz se llamó Vitra hasta la 0.1.x y Viper hasta la 0.4.x, y con el
   productName cambia la carpeta de datos: %APPDATA%\Viper (o \Vitra) →
   %APPDATA%\Quartz. Quien viene de un nombre viejo se muda
   al arrancar, renombrando la carpeta entera; si no se puede, esta vez usa la
   vieja (src/carpeta.cjs). Va antes de cargar el store, que calcula su raíz
   al requerirse, y antes de que Chromium escriba nada en userData. En
   desarrollo los datos van a data/ y esto no toca nada; tampoco pisa a quien
   pide otra carpeta a propósito (--user-data-dir o VITRA_DATA, los tests). */
if (app.isPackaged && !process.env.VITRA_DATA && !app.commandLine.hasSwitch('user-data-dir')) {
  app.setPath('userData', require('./src/carpeta.cjs').elegir(app.getPath('appData')).dir);
}
const ipc = require('./src/ipc.cjs');
const store = require('./src/store.cjs');
const { keepAlive } = require('./src/recover.cjs');
const { crearDiario } = require('./src/diario.cjs');
const { mantenerVidrio } = require('./src/vidrio.cjs');
const actualizador = require('./src/actualizador.cjs');
const bandeja = require('./src/bandeja.cjs');

/* Color base de arranque. Tiene que coincidir con --op-bg de tokens.css.
   Como --op-bg es oklch y Electron solo entiende hex, el renderer se lo vuelve
   a mandar ya resuelto apenas carga (win.setBackground en app.js): si cambiás
   el matiz o la temperatura, no hace falta tocar este valor a mano. Este hex
   solo cubre los primeros milisegundos, antes de que exista el renderer. */
const BG = '#0a0a0a';

/* El vidrio «acrilico» (tokens.css): Windows 11 pinta detrás de la ventana el
   escritorio desenfocado y la página encima es translúcida. Un backgroundColor
   opaco taparía el acrílico, así que en ese nivel va transparente y el último
   --op-bg que mandó el renderer queda guardado para cuando se apague. El tema
   va forzado a oscuro porque el acrílico sigue al de Windows: en modo claro
   sería blanco. Sin foco, Windows lo cambia por un gris liso: src/vidrio.cjs
   se lo devuelve con WM_NCACTIVATE, como Moji.
   Vitra nacía acrílica; Viper y Quartz son OSCURAS (Fran, 3/11/2026): la ventana es
   opaca y el vidrio queda apagado. La receta sigue acá por si vuelve. */
const CLEAR = '#00000000';
let acrilico = false;
let bgHex = BG;
nativeTheme.themeSource = 'dark';

const DEFAULT_W = 1180;
const DEFAULT_H = 760;
const MIN_W = 640;
const MIN_H = 420;

/** @type {BrowserWindow | null} */
let win = null;
/** Se está cerrando de verdad (ver «La bandeja», abajo): la X ya no esconde. */
let saliendo = false;

/* ── Estado de la ventana ────────────────────────────────────────────────────
   Recordar tamaño y posición entre sesiones. La trampa: si el monitor donde
   estaba ya no existe, la posición guardada deja la ventana en la nada. Por
   eso se valida contra las pantallas actuales antes de usarla. */
const winState = store.doc('window', null);

function visibleOn(x, y, w, h) {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    // Con que se vea una esquina razonable alcanza para poder agarrarla.
    return x + w > a.x + 40 && x < a.x + a.width - 40
        && y + h > a.y && y < a.y + a.height - 40;
  });
}

function centered(w, h) {
  const a = screen.getPrimaryDisplay().workArea;
  return { x: Math.round(a.x + (a.width - w) / 2), y: Math.round(a.y + (a.height - h) / 2) };
}

/* La ventana tiene que ENTRAR en el área útil de la pantalla donde cae. En una
   1366×768 con la barra de tareas (área útil 1366×720), los 820 px por defecto
   no entraban: centered() daba y = (720 - 820) / 2 = -50, Windows recortaba el
   alto a 720 pero dejaba esa y, y la titlebar quedaba 50 px por arriba de la
   pantalla, sin forma de agarrarla. Lo mismo con un tamaño guardado en un
   monitor más grande. Por eso se achica al área útil y se empuja adentro. */
function fitIn(w, h, pos) {
  const a = pos ? screen.getDisplayMatching({ ...pos, width: w, height: h }).workArea
                : screen.getPrimaryDisplay().workArea;
  const width = Math.min(w, a.width);
  const height = Math.min(h, a.height);
  const p = pos ?? centered(width, height);
  return {
    width, height,
    x: Math.max(a.x, Math.min(p.x, a.x + a.width - width)),
    y: Math.max(a.y, Math.min(p.y, a.y + a.height - height)),
  };
}

async function loadWindowState() {
  const s = await winState.read().catch(() => null);
  const w = Math.max(MIN_W, Number(s?.width) || DEFAULT_W);
  const h = Math.max(MIN_H, Number(s?.height) || DEFAULT_H);
  const hasPos = Number.isFinite(s?.x) && Number.isFinite(s?.y) && visibleOn(s.x, s.y, w, h);
  return { maximized: !!s?.maximized, ...fitIn(w, h, hasPos ? { x: s.x, y: s.y } : null) };
}

function windowState() {
  if (!win || win.isDestroyed()) return null;
  // Guardar el bounds NORMAL: si guardás el maximizado, al desmaximizar la
  // próxima vez la ventana queda del tamaño de la pantalla y sin poder volver.
  const b = win.getNormalBounds();
  return { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
}

let saveTimer = null;
function saveWindowState() {
  if (!win || win.isDestroyed()) return;
  clearTimeout(saveTimer);
  // Debounce: arrastrar una ventana emite decenas de eventos por segundo.
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const s = windowState();
    if (s) winState.write(s).catch((err) => console.error('[window] no se pudo guardar el estado:', err.message));
  }, 400);
}

/* Lo que el debounce tenía pendiente, al disco YA y sin soltar el hilo. Al
   cerrar, la app se va antes de que llegue una escritura asíncrona; al
   apagar Windows, el sistema puede matar el proceso en cualquier momento
   después de avisar (store.cjs, trampa 4). Movida y cerrada enseguida, la
   ventana volvía a abrir donde estaba antes. */
function flushWindowState() {
  if (!saveTimer) return;
  clearTimeout(saveTimer);
  saveTimer = null;
  const s = windowState();
  try { if (s) winState.writeSync(s); } catch (err) { console.error('[window] no se pudo guardar el estado:', err.message); }
}

function createWindow(state) {
  win = new BrowserWindow({
    // Nace fuera de pantalla: el flash del compositor ocurre donde nadie lo ve.
    x: -20000,
    y: -20000,
    width: state.width,
    height: state.height,
    minWidth: MIN_W,
    minHeight: MIN_H,
    frame: false,
    show: false,
    paintWhenInitiallyHidden: true,
    icon: path.join(__dirname, 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    backgroundColor: acrilico ? CLEAR : BG,
    ...(acrilico && { backgroundMaterial: 'acrylic' }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  win.setMenu(null);   // sin el menú de Electron: Ctrl+R no recarga la nota a medio escribir
  mantenerVidrio(win, () => acrilico);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Si se cae el proceso de la interfaz, la ventana se recarga sola (recover.cjs).
  keepAlive(win);

  win.once('ready-to-show', () => {
    win.show();
    setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      win.setPosition(state.x, state.y);
      if (state.maximized) win.maximize();
    }, 200);
  });

  // En dev, la consola del renderer sale por la terminal: si un módulo no carga
  // o una vista revienta, se ve acá sin tener que abrir devtools.
  if (process.argv.includes('--dev')) {
    win.webContents.on('console-message', (e) => {
      const level = ['debug', 'info', 'warn', 'error'][e.level] ?? e.level;
      console.log(`[renderer:${level}] ${e.message}`);
    });
    win.webContents.on('did-fail-load', (_e, code, desc, url) => {
      console.error(`[renderer] no cargó (${code} ${desc}) → ${url}`);
    });
  }

  const pushMaximized = () => {
    if (win && !win.isDestroyed()) win.webContents.send('win:maximized', win.isMaximized());
  };
  win.on('maximize', () => { pushMaximized(); saveWindowState(); });
  win.on('unmaximize', () => { pushMaximized(); saveWindowState(); });
  win.on('resize', saveWindowState);
  win.on('move', saveWindowState);
  /* Apagar, reiniciar o cerrar la sesión de Windows no pasa por la cruz:
     Windows avisa y después puede cortar. Lo tuyo que quede pendiente (un
     borrador con debounce) va acá también, con writeSync. */
  // La X esconde (Quartz queda en la bandeja), salvo que se esté saliendo de verdad.
  win.on('close', (e) => {
    flushWindowState();
    if (saliendo) return;
    e.preventDefault();
    win.hide();
  });
  // Windows apagándose: tiene que poder cerrar, no esconder.
  win.on('query-session-end', () => { saliendo = true; flushWindowState(); guardarPendiente(); });
  win.on('session-end', () => { saliendo = true; flushWindowState(); guardarPendiente(); });

  // Nada de navegación fuera de la app; los links externos van al navegador.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());

  win.on('closed', () => { win = null; });
}

/* ── Controles de ventana ────────────────────────────────────────────────────
   La titlebar es nuestra (frame:false), así que minimizar/maximizar/cerrar
   los tiene que cablear la app. */
ipcMain.on('win:minimize', () => win && win.minimize());
ipcMain.on('win:toggle-maximize', () => {
  if (!win) return;
  win.isMaximized() ? win.unmaximize() : win.maximize();
});
ipcMain.on('win:close', () => win && win.close());
ipcMain.handle('win:is-maximized', () => (win ? win.isMaximized() : false));

// El renderer manda su --op-bg ya resuelto a hex. Es lo que hace que el frame
// fantasma del restore siga camuflado aunque cambies el matiz en tokens.css.
ipcMain.on('win:set-bg', (_e, hex) => {
  if (win && !win.isDestroyed() && /^#[0-9a-f]{6}$/i.test(String(hex))) {
    bgHex = hex;
    if (!acrilico) win.setBackgroundColor(hex);
  }
});

ipcMain.on('win:set-acrilico', (_e, on) => {
  on = on === true;
  if (on === acrilico) return;
  acrilico = on;
  if (!win || win.isDestroyed()) return;
  win.setBackgroundMaterial(on ? 'acrylic' : 'none');
  win.setBackgroundColor(on ? CLEAR : bgHex);
});

/* ── El Diario ───────────────────────────────────────────────────────────────
   Los .md de S:\Diario (src/diario.cjs; VITRA_DIARIO cambia la carpeta, para
   probar sin tocar la de verdad). UmbroSys abre la misma carpeta con su
   copia del núcleo, y CC por el MCP (mcp/diario.cjs): lo que cambie afuera
   llega por 'diario:cambio'. Guardar va con la base que se leyó, así dos que
   escriben a la vez dan conflicto en vez de pisarse. */
const diario = crearDiario({ dir: process.env.VITRA_DIARIO || undefined, vigilar: true });
diario.on('cambio', (c) => { if (win && !win.isDestroyed()) win.webContents.send('diario:cambio', c); });
const propio = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;
const deDiario = (canal, fn) => ipcMain.handle(canal, async (e, ...a) => {
  if (!propio(e)) return { ok: false, error: 'no permitido' };
  try { return { ok: true, data: await fn(...a) }; } catch (err) { return { ok: false, error: String(err?.message || err) }; }
});
const txt = (x) => String(x ?? '');
deDiario('diario:carpeta', () => diario.dir);
deDiario('diario:listar', () => diario.listar());
deDiario('diario:leer', (ref) => diario.leer(txt(ref)));
deDiario('diario:backlinks', (ref) => diario.backlinks(txt(ref)));
deDiario('diario:buscar', (q) => diario.buscar(txt(q), { limite: 50 }));
deDiario('diario:grafo', () => diario.grafo());
deDiario('diario:crear', (o) => diario.crear({ titulo: txt(o?.titulo), texto: txt(o?.texto), etiquetas: Array.isArray(o?.etiquetas) ? o.etiquetas.map(txt) : [] }));
deDiario('diario:dia', (f) => diario.dia(f ? txt(f) : undefined));
/* Lo escrito y todavía sin guardar. El renderer lo manda en cada cambio, y si la
   app se cierra o Windows se apaga antes del autoguardado, se escribe acá, de
   forma sincrónica: un IPC desde beforeunload no llega al disco a tiempo. */
let pendiente = null;
ipcMain.on('diario:pendiente', (e, p) => {
  if (!propio(e)) return;
  pendiente = p && typeof p.id === 'string' && typeof p.texto === 'string' ? { id: p.id, texto: p.texto, base: typeof p.base === 'string' ? p.base : null } : null;
});
function guardarPendiente() {
  const p = pendiente;
  if (!p) return;
  try { diario.guardarSync(p.id, p.texto, p.base); pendiente = null; } catch (err) { console.error('[diario] lo pendiente no se pudo guardar:', err); }
}
deDiario('diario:guardar', async (ref, texto, base) => {
  const r = await diario.guardar(txt(ref), txt(texto), { base: typeof base === 'string' ? base : null });
  // si se siguió escribiendo mientras guardaba, lo pendiente ya parte de esto
  if (!r.conflicto && pendiente?.id === ref) pendiente = pendiente.texto === texto ? null : { ...pendiente, base: r.nota.hash };
  return r;
});
deDiario('diario:rescatar', async (id, texto) => { const r = await diario.rescatar(txt(id), txt(texto)); if (pendiente?.id === id) pendiente = null; return r; });
deDiario('diario:versiones', (ref) => diario.versiones(txt(ref)));
deDiario('diario:version', (ref, archivo) => diario.version(txt(ref), txt(archivo)));
deDiario('diario:restaurar-version', (ref, archivo) => diario.restaurarVersion(txt(ref), txt(archivo)));
deDiario('diario:en-papelera', (archivo) => (archivo ? diario.enPapelera(txt(archivo)) : diario.papelera()));
deDiario('diario:restaurar', (archivo) => diario.restaurar(txt(archivo)));
deDiario('diario:renombrar', (ref, nuevo) => diario.renombrar(txt(ref), txt(nuevo)));
deDiario('diario:papelera', async (ref) => { const r = await diario.aPapelera(txt(ref)); if (pendiente?.id === ref) pendiente = null; return r; });
deDiario('diario:abrir-carpeta', async () => { const err = await shell.openPath(diario.dir); if (err) throw new Error(err); return true; });
app.on('before-quit', () => { guardarPendiente(); diario.cerrar(); });
app.on('will-quit', guardarPendiente);

/* ── Una sola Quartz ──────────────────────────────────────────────────────────
   Dos ventanas sobre la misma carpeta no se pisan (el guardado con base lo
   evita), pero se confunde cuál es cuál: la segunda trae la primera adelante. */
const unica = process.env.VITRA_VARIAS === '1' || app.requestSingleInstanceLock();
if (!unica) app.quit();
/* Traer la ventana: desde otra instancia, desde la bandeja. Escondida con la
   X o minimizada, vuelve igual. */
function mostrar() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
app.on('second-instance', mostrar);

/* ── La bandeja (pedido de Fran, 3/11/2026) ──────────────────────────────────
   La X esconde la ventana y Quartz sigue en la bandeja (src/bandeja.cjs). Eso
   convierte al cierre en algo que hay que poder DESACTIVAR, porque si no la
   app no se muere nunca: `saliendo` es esa llave, y la levantan los cierres
   de verdad: «Salir» en la bandeja, un reinicio para actualizar
   (quitAndInstall pasa por before-quit) y Windows apagándose. Como la X ya
   no cierra, la actualización bajada entra al salir desde la bandeja, al
   apagar la PC o desde «Reiniciar con Quartz X» en el menú «Más». */
app.on('before-quit', () => { saliendo = true; });
app.on('will-quit', () => bandeja.destruir());

app.whenReady().then(async () => {
  if (!unica) return;
  ipc.register();
  createWindow(await loadWindowState());
  bandeja.crear({ mostrar, salir: () => { saliendo = true; app.quit(); } });
  /* Autoupdate (pedido de Fran, 2/11/2026): busca un rato después de abrir y
     cada 4 horas, una versión nueva se baja sola y entra al cerrar Quartz
     (src/actualizador.cjs). Reiniciar antes queda en el menú «Más». */
  actualizador.iniciar(() => win, { autoDescargar: true });
  setTimeout(() => actualizador.buscar({ manual: false }), 6000);
  setInterval(() => actualizador.buscar({ manual: false }), 4 * 60 * 60 * 1000);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', async () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow(await loadWindowState());
});
