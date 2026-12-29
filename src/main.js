const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, ClipboardItem, nativeImage, Menu, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const { Store, UserError } = require("./lib/store");
const Legacy = require("./lib/legacy");
const Codes = require("./lib/codes");

// Tests run against a throwaway profile.
if (process.env.CARTE_PROFILE) app.setPath("userData", process.env.CARTE_PROFILE);

let win = null;
let store = null;
let pendingImport = null;

function suggestedFolder() {
  const base = process.env.OneDrive || process.env.OneDriveConsumer || app.getPath("documents");
  return path.join(base, "Carte Regalo");
}

function cardImage(dataUrl) {
  if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,")) throw new UserError("Immagine non valida.");
  return nativeImage.createFromDataURL(dataUrl);
}

const actions = {
  state: () => null,
  suggestedFolder,
  async chooseFolder() {
    const r = await dialog.showOpenDialog(win, { title: "Scegli la cartella del registro", properties: ["openDirectory", "createDirectory"] });
    return r.canceled ? null : r.filePaths[0];
  },
  useFolder: (dir) => store.useFolder(String(dir)),
  reload: () => { store.load(); },
  issue: (input) => store.issue(input),
  move: (id, kind, amount, options) => store.move(id, kind, amount, options),
  undo: (id, movementId) => store.undo(id, movementId),
  edit: (id, input) => store.edit(id, input),
  remove: (id) => store.remove(id),
  restore: (id) => store.restore(id),
  saveSettings: (input) => store.saveSettings(input),
  backups: () => store.backups(),
  restoreBackup: (name) => store.restoreBackup(name),
  openFolder: async () => { await shell.openPath(store.dataDir); },
  explainCode: (text) => ({ digital: Codes.looksDigital(text), wellFormed: Codes.isWellFormed(text) }),
  async previewImport() {
    const r = await dialog.showOpenDialog(win, {
      title: "Scegli FileCarte.txt", properties: ["openFile"],
      filters: [{ name: "File di testo", extensions: ["txt"] }],
    });
    if (r.canceled) return null;
    const text = Legacy.decode(fs.readFileSync(r.filePaths[0]));
    pendingImport = text;
    return { file: r.filePaths[0], ...store.planLegacy(text) };
  },
  confirmImport() {
    if (pendingImport === null) throw new UserError("Scegli prima il file da importare.");
    const counts = store.importLegacy(pendingImport);
    pendingImport = null;
    return counts;
  },
  async copyImage(dataUrl) {
    const png = new Blob([cardImage(dataUrl).toPNG()], { type: "image/png" });
    await clipboard.write([new ClipboardItem({ "image/png": png })]);
  },
  async copyText(text) { await clipboard.writeText(String(text)); },
  async saveImage(dataUrl, name) {
    const image = cardImage(dataUrl);
    const file = `Carta regalo ${String(name).replace(/[^\w-]/g, "")}.png`;
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath("pictures"), file), filters: [{ name: "Immagine PNG", extensions: ["png"] }] });
    if (r.canceled) return false;
    fs.writeFileSync(r.filePath, image.toPNG());
    return true;
  },
  // Opens the chat with the text ready; a person still presses send.
  async openWhatsApp(phone, text) {
    const number = String(phone).replace(/\D/g, "");
    if (!number) throw new UserError("Manca il numero di telefono.");
    const t = encodeURIComponent(text);
    const installed = Boolean(app.getApplicationNameForProtocol("whatsapp://"));
    await shell.openExternal(installed ? `whatsapp://send?phone=${number}&text=${t}` : `https://wa.me/${number}?text=${t}`);
  },
  async openEmail(address, subject, text) {
    const body = encodeURIComponent(String(text).replace(/\r?\n/g, "\r\n"));
    await shell.openExternal(`mailto:${encodeURIComponent(address)}?subject=${encodeURIComponent(subject)}&body=${body}`);
  },
};

ipcMain.handle("call", async (event, name, args) => {
  if (event.senderFrame !== win?.webContents.mainFrame || !Object.hasOwn(actions, name)) return { ok: false, error: "Richiesta non valida." };
  try {
    const value = await actions[name](...args);
    return { ok: true, value, state: store.state() };
  } catch (e) {
    if (!(e instanceof UserError)) console.error(e);
    return { ok: false, error: e instanceof UserError ? e.message : `Qualcosa non ha funzionato: ${e.message}`, state: store.state() };
  }
});

function createWindow() {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 1000, minHeight: 660,
    show: false, backgroundColor: "#ffffff", title: "Carte Regalo",
    webPreferences: { preload: path.join(__dirname, "preload.js"), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.once("ready-to-show", () => { if (!process.env.CARTE_PROFILE) win.maximize(); win.show(); });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.on("closed", () => { win = null; });
  win.loadFile(path.join(__dirname, "ui", "index.html"));
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    app.setAppUserModelId("it.carloferraioli.carteregalo");
    if (process.platform !== "darwin") Menu.setApplicationMenu(null);
    session.defaultSession.setPermissionRequestHandler((_w, _p, done) => done(false));
    store = new Store({ localDir: app.getPath("userData") });
    createWindow();
    app.on("activate", () => { if (!win) createWindow(); });
  });
  app.on("window-all-closed", () => app.quit());
}
