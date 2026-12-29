// The register. One JSON file in the chosen (OneDrive) folder, written
// atomically, with a dated backup per day and a second copy on this PC.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const Money = require("./money");
const Codes = require("./codes");
const Legacy = require("./legacy");

const FILE = "carte.json";
const BACKUPS = "Backup";
const KEEP_BACKUPS = 90;

const DEFAULT_SETTINGS = {
  presets: [5000, 10000, 15000, 20000],
  validityMonths: 6, // replaces expiryMonths, which was saved as 0 before 6 became the default
  message:
    "Ciao {acquirente}! Ecco la carta regalo del Ristorante Carlo Ferraioli per {destinatario}.\n\n" +
    "Codice: {codice}\nValore: {importo}\n{scadenza}\n" +
    "Basta mostrare il codice al ristorante, al momento del conto.\nVia R. Paolucci 79, Pescara",
};

class UserError extends Error {}
const fail = (msg) => { throw new UserError(msg); };
const clean = (s, max = 80) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const balanceOf = (card) => card.movements.reduce((n, m) => n + m.cents, 0);
const isLive = (card) => !card.deletedAt && balanceOf(card) > 0;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pad = (n) => String(n).padStart(2, "0");
const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// Expiry day some months after a date; 31 August + 6 months is the end of February.
function expiryAfter(iso, months) {
  if (!months) return null;
  const from = new Date(iso);
  const to = new Date(from.getFullYear(), from.getMonth() + months, from.getDate());
  if (to.getDate() !== from.getDate()) to.setDate(0);
  return dayKey(to);
}

// OneDrive and antivirus can hold a file for a moment on Windows.
function retry(fn) {
  for (let n = 0; ; n++) {
    try { return fn(); } catch (e) {
      if (n >= 6 || !["EPERM", "EBUSY", "EACCES"].includes(e.code)) throw e;
      sleep(60 * (n + 1));
    }
  }
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp`;
  retry(() => {
    const fd = fs.openSync(tmp, "w");
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  });
  retry(() => fs.renameSync(tmp, file));
}

function parseRegister(text) {
  const db = JSON.parse(text);
  if (db?.version !== 1 || !Array.isArray(db.cards)) throw new Error("formato non riconosciuto");
  for (const c of db.cards) {
    if (!c.id || !c.code || !Array.isArray(c.movements) || !c.movements.every((m) => Number.isInteger(m.cents)))
      throw new Error("una carta è danneggiata");
  }
  db.settings = { ...DEFAULT_SETTINGS, ...db.settings };
  delete db.settings.expiryMonths;
  // Cards imported before expiry existed get one, once: a date he clears later stays cleared.
  if (!db.importedExpirySet) {
    for (const c of db.cards) if (c.legacy && !c.expiresAt) c.expiresAt = expiryAfter(c.createdAt, db.settings.validityMonths);
    db.importedExpirySet = true;
  }
  return db;
}

function normalizePhone(text) {
  let s = String(text ?? "").trim();
  if (!s) return "";
  const international = /^(\+|00)/.test(s);
  s = s.replace(/^00/, "").replace(/\D/g, "");
  if (!international && !(s.startsWith("39") && s.length >= 11)) s = "39" + s;
  if (s.length < 8 || s.length > 15) fail("Il numero di telefono non sembra corretto.");
  return "+" + s;
}

function normalizeEmail(text) {
  const s = clean(text, 120);
  if (s && !/^[^\s@?&]+@[^\s@?&]+\.[^\s@?&]+$/.test(s)) fail("L'indirizzo email non sembra corretto.");
  return s;
}

function normalizeExpiry(text) {
  if (!text) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(text))) fail("La data di scadenza non è valida.");
  return text;
}

class Store {
  constructor({ localDir, now = () => new Date() }) {
    this.localDir = localDir;
    this.configFile = path.join(localDir, "impostazioni-pc.json");
    this.now = now;
    this.db = null;
    this.problem = null;
    this.dataDir = null;
    fs.mkdirSync(localDir, { recursive: true });
    if (fs.existsSync(this.configFile)) {
      try { this.dataDir = JSON.parse(fs.readFileSync(this.configFile, "utf8")).dataDir || null; } catch { /* ask again */ }
    }
    if (this.dataDir) this.load();
  }

  get file() { return path.join(this.dataDir, FILE); }

  // A register that was there before and is not now must never be replaced by
  // an empty one: it usually means OneDrive is not ready or a folder moved.
  load() {
    this.db = null;
    this.problem = null;
    try {
      const raw = retry(() => fs.readFileSync(this.file, "utf8"));
      this.db = parseRegister(raw);
      this.lastRaw = raw;
    } catch (e) {
      this.problem = e.code === "ENOENT"
        ? { kind: "missing", message: "Non trovo il registro delle carte in questa cartella." }
        : { kind: "damaged", message: `Non riesco a leggere il registro (${e.message}).` };
    }
  }

  state() {
    if (!this.dataDir) return { status: "setup" };
    if (this.problem) return { status: "problem", dataDir: this.dataDir, ...this.problem, backups: this.backups() };
    const today = dayKey(this.now());
    return {
      status: "ok",
      dataDir: this.dataDir,
      settings: this.db.settings,
      cards: this.db.cards.map((c) => {
        const balance = balanceOf(c);
        const expired = Boolean(c.expiresAt && c.expiresAt < today);
        return {
          ...c,
          balance,
          expired,
          key: Codes.normalize(c.code),
          status: c.deletedAt ? "eliminata" : balance <= 0 ? "esaurita" : expired ? "scaduta" : "attiva",
          lastAt: c.movements.reduce((a, m) => (m.at > a ? m.at : a), c.createdAt),
        };
      }),
    };
  }

  // Points the app at a folder. An existing register there is opened, never overwritten.
  useFolder(dir) {
    const file = path.join(dir, FILE);
    const existed = fs.existsSync(file);
    if (existed) {
      try { parseRegister(fs.readFileSync(file, "utf8")); }
      catch (e) { fail(`In questa cartella c'è un registro che non riesco a leggere (${e.message}).`); }
    }
    fs.mkdirSync(dir, { recursive: true });
    const previous = this.db;
    if (!existed) {
      const db = previous || { version: 1, settings: { ...DEFAULT_SETTINGS }, cards: [] };
      writeAtomic(file, JSON.stringify(db, null, 1));
    }
    writeAtomic(this.configFile, JSON.stringify({ dataDir: dir }));
    this.dataDir = dir;
    this.load();
    return { existed, cards: this.db.cards.length };
  }

  // Applies a change to a copy, saves it, and only then makes it current, so a
  // failed save never leaves the screen and the file disagreeing.
  change(fn) {
    if (!this.db) fail("Il registro non è aperto.");
    const next = structuredClone(this.db);
    const result = fn(next);
    this.save(next);
    return result;
  }

  save(next) {
    let raw;
    try { raw = retry(() => fs.readFileSync(this.file, "utf8")); }
    catch { fail("Non trovo più il registro. Controlla che la cartella OneDrive sia disponibile. La modifica non è stata salvata."); }
    if (raw !== this.lastRaw) {
      this.load();
      fail("Il registro è stato cambiato fuori dall'app. L'ho ricaricato: controlla e ripeti l'operazione.");
    }
    const text = JSON.stringify(next, null, 1);
    try {
      this.backup(`carte-${dayKey(this.now())}.json`, raw);
      writeAtomic(this.file, text);
    } catch (e) {
      fail(`Salvataggio non riuscito (${e.code || e.message}). La modifica non è stata registrata.`);
    }
    this.db = next;
    this.lastRaw = text;
    try { writeAtomic(path.join(this.localDir, "copia-registro.json"), text); } catch { /* the main copy is safe */ }
  }

  backup(name, raw) {
    const dir = path.join(this.dataDir, BACKUPS);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(path.join(dir, name))) writeAtomic(path.join(dir, name), raw);
    for (const old of this.backups().slice(KEEP_BACKUPS)) fs.rmSync(path.join(dir, old.name), { force: true });
  }

  stampedBackup(reason) {
    const d = this.now();
    this.backup(`carte-${dayKey(d)}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${reason}.json`, this.lastRaw);
  }

  backups() {
    let names;
    try { names = fs.readdirSync(path.join(this.dataDir, BACKUPS)); } catch { return []; }
    return names
      .filter((n) => /^carte-.*\.json$/.test(n))
      .map((name) => ({ name, at: fs.statSync(path.join(this.dataDir, BACKUPS, name)).mtime.toISOString() }))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
  }

  restoreBackup(name) {
    if (!this.backups().some((b) => b.name === name)) fail("Questa copia non esiste più.");
    const raw = fs.readFileSync(path.join(this.dataDir, BACKUPS, name), "utf8");
    try { parseRegister(raw); } catch (e) { fail(`Questa copia non è leggibile (${e.message}).`); }
    // Keep whatever is there now, even if damaged.
    if (fs.existsSync(this.file)) {
      this.lastRaw = fs.readFileSync(this.file, "utf8");
      this.stampedBackup("prima-del-ripristino");
    }
    writeAtomic(this.file, raw);
    this.load();
  }

  find(db, id) {
    return db.cards.find((c) => c.id === id) || fail("Carta non trovata.");
  }

  assertNumberFree(db, card) {
    const key = Codes.normalize(card.code);
    if (db.cards.some((c) => c.id !== card.id && isLive(c) && Codes.normalize(c.code) === key))
      fail(`La carta numero ${card.code} è già in uso: ha ancora un saldo.`);
  }

  movement(type, cents, note = "") {
    return { id: randomUUID(), at: this.now().toISOString(), type, cents, note };
  }

  issue(input) {
    const digital = input.type === "digitale";
    const cents = Money.parse(input.amount);
    if (!cents) fail("Scrivi l'importo della carta, per esempio 100 oppure 155,50.");
    const buyer = clean(input.buyer);
    const recipient = clean(input.recipient);
    if (!buyer) fail("Scrivi chi ha acquistato la carta.");
    if (!recipient) fail("Scrivi per chi è la carta.");
    if (digital && !input.paid) fail("Conferma di aver ricevuto il pagamento prima di emettere la carta.");
    const expiresAt = normalizeExpiry(input.expiresAt);
    if (expiresAt && expiresAt < dayKey(this.now())) fail("La data di scadenza è già passata.");
    const card = {
      id: randomUUID(),
      type: digital ? "digitale" : "fisica",
      code: "",
      buyer,
      recipient,
      phone: normalizePhone(input.phone),
      email: normalizeEmail(input.email),
      payment: digital ? clean(input.payment) : "",
      createdAt: this.now().toISOString(),
      expiresAt,
      deletedAt: null,
      movements: [this.movement("emissione", cents)],
    };
    return this.change((db) => {
      if (digital) {
        const taken = new Set(db.cards.map((c) => Codes.normalize(c.code)));
        card.code = Codes.generate(recipient, (code) => taken.has(Codes.normalize(code)));
      } else {
        if (!/^\d{1,20}$/.test(clean(input.code))) fail("Scrivi il numero stampato sulla carta (solo cifre).");
        card.code = Codes.normalize(input.code);
        this.assertNumberFree(db, card);
      }
      db.cards.push(card);
      return card.id;
    });
  }

  move(id, kind, amount, { acceptExpired = false } = {}) {
    const cents = Money.parse(amount);
    if (cents === null || (cents === 0 && kind !== "correzione")) fail("Scrivi un importo, per esempio 45 oppure 45,50.");
    this.change((db) => {
      const card = this.find(db, id);
      if (card.deletedAt) fail("Questa carta è stata annullata.");
      const balance = balanceOf(card);
      if (kind === "spesa") {
        if (!acceptExpired && card.expiresAt && card.expiresAt < dayKey(this.now())) fail("Questa carta è scaduta. Per usarla, premi prima Accetta lo stesso.");
        if (cents > balance) fail(`Sulla carta ci sono solo ${Money.format(balance)}.`);
        card.movements.push(this.movement("spesa", -cents));
      } else if (kind === "ricarica") {
        if (card.type === "digitale") fail("Le carte digitali non si ricaricano: emetti una carta nuova.");
        if (balance <= 0) this.assertNumberFree(db, card);
        card.movements.push(this.movement("ricarica", cents));
      } else if (kind === "correzione") {
        if (cents === balance) fail("Il saldo è già questo.");
        if (balance <= 0) this.assertNumberFree(db, card);
        card.movements.push(this.movement("correzione", cents - balance));
      } else fail("Operazione non riconosciuta.");
    });
  }

  undo(id, movementId) {
    this.change((db) => {
      const card = this.find(db, id);
      if (card.deletedAt) fail("Questa carta è stata annullata.");
      const m = card.movements.find((x) => x.id === movementId);
      if (!m || !["spesa", "ricarica", "correzione"].includes(m.type)) fail("Questo movimento non si può annullare.");
      if (card.movements.some((x) => x.undoes === m.id)) fail("Questo movimento è già stato annullato.");
      const balance = balanceOf(card);
      if (balance - m.cents < 0) fail("Non posso annullare: una parte di questo importo è già stata spesa.");
      if (balance <= 0) this.assertNumberFree(db, card);
      card.movements.push({ ...this.movement("annullo", -m.cents), undoes: m.id });
    });
  }

  edit(id, input) {
    const next = {
      buyer: clean(input.buyer) || fail("Scrivi chi ha acquistato la carta."),
      recipient: clean(input.recipient) || fail("Scrivi per chi è la carta."),
      phone: normalizePhone(input.phone),
      email: normalizeEmail(input.email),
      expiresAt: normalizeExpiry(input.expiresAt),
    };
    this.change((db) => { Object.assign(this.find(db, id), next); });
  }

  remove(id) {
    this.change((db) => { this.find(db, id).deletedAt = this.now().toISOString(); });
  }

  restore(id) {
    this.change((db) => {
      const card = this.find(db, id);
      if (balanceOf(card) > 0) this.assertNumberFree(db, card);
      card.deletedAt = null;
    });
  }

  saveSettings(input) {
    const presets = String(input.presets).split(/[\s;]+/).filter(Boolean).map(Money.parse);
    if (!presets.length || presets.some((c) => !c)) fail("Scrivi gli importi separati da uno spazio, per esempio: 50 100 150 200.");
    const months = Number(input.validityMonths || 0);
    if (!Number.isInteger(months) || months < 0 || months > 120) fail("I mesi di validità devono essere un numero tra 0 e 120.");
    const message = String(input.message ?? "").trim().slice(0, 2000);
    if (!message.includes("{codice}")) fail("Il messaggio deve contenere {codice}, altrimenti il cliente non riceve il codice.");
    this.change((db) => {
      db.settings = { presets: [...new Set(presets)].slice(0, 8), validityMonths: months, message };
    });
  }

  // Works out what importing the old file would do, without doing it. Importing
  // twice is safe: a trial import can be followed by the final one.
  planLegacy(text, db = this.db) {
    if (!db) fail("Il registro non è aperto.");
    const same = (s) => String(s).toLowerCase().replace(/\s/g, "");
    const matched = new Set();
    const seen = new Map();
    const rows = Legacy.parse(text).map((row) => {
      if (row.error) return { ...row, action: "errore" };
      if (row.cents > 0) {
        if (seen.has(row.code)) row.notes.push(`Numero ripetuto nel file (anche alla riga ${seen.get(row.code)})`);
        else seen.set(row.code, row.line);
      }
      const card = db.cards.find((c) =>
        c.legacy && !matched.has(c.id) && Codes.normalize(c.code) === row.code &&
        same(c.legacy.buyer) === same(row.buyer) && same(c.legacy.recipient) === same(row.recipient));
      if (!card) {
        if (db.cards.some((c) => isLive(c) && c.type === "fisica" && Codes.normalize(c.code) === row.code) && row.cents > 0)
          row.notes.push("Questo numero è già in uso nel registro: controlla");
        return { ...row, action: "nuova" };
      }
      matched.add(card.id);
      const before = balanceOf(card);
      const used = card.deletedAt || card.movements.some((m) => !["importazione", "allineamento"].includes(m.type));
      if (used) return { ...row, action: "saltata", cardId: card.id, before, notes: [...row.notes, "Già usata in questa app: tengo il saldo attuale"] };
      return { ...row, action: before === row.cents ? "invariata" : "aggiornata", cardId: card.id, before };
    });
    // Imported earlier, never touched here, and gone from the old file.
    const gone = db.cards
      .filter((c) => c.legacy && !matched.has(c.id) && isLive(c) && c.movements.every((m) => ["importazione", "allineamento"].includes(m.type)))
      .map((c) => ({ action: "azzerata", cardId: c.id, code: c.code, buyer: c.buyer, recipient: c.recipient, before: balanceOf(c), cents: 0, notes: ["Non c'è più nel vecchio file"] }));
    const all = [...rows, ...gone];
    const valid = rows.filter((r) => r.action !== "errore");
    return {
      rows: all,
      fileCards: valid.length,
      fileTotal: valid.reduce((n, r) => n + r.cents, 0),
      counts: all.reduce((o, r) => ({ ...o, [r.action]: (o[r.action] || 0) + 1 }), {}),
    };
  }

  importLegacy(text) {
    if (!this.db) fail("Il registro non è aperto.");
    if (!this.planLegacy(text).fileCards) fail("Nel file non ho trovato carte da importare.");
    this.stampedBackup("prima-dell-importazione");
    return this.change((db) => {
      const plan = this.planLegacy(text, db);
      const at = this.now().toISOString();
      for (const r of plan.rows) {
        if (r.action === "nuova") {
          db.cards.push({
            id: randomUUID(), type: "fisica", code: r.code,
            buyer: r.buyer || "Sconosciuto", recipient: r.recipient || "Sconosciuto",
            phone: "", email: "", payment: "",
            createdAt: r.createdAt || at, expiresAt: expiryAfter(r.createdAt || at, db.settings.validityMonths), deletedAt: null,
            legacy: { buyer: r.buyer, recipient: r.recipient },
            movements: [this.movement("importazione", r.cents)],
          });
        } else if (r.action === "aggiornata" || r.action === "azzerata") {
          this.find(db, r.cardId).movements.push(this.movement("allineamento", r.cents - r.before));
        }
      }
      return plan.counts;
    });
  }
}

module.exports = { Store, UserError, normalizePhone };
