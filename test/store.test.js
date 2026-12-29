const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Money = require("../src/lib/money");
const Codes = require("../src/lib/codes");
const Legacy = require("../src/lib/legacy");
const { Store, normalizePhone } = require("../src/lib/store");

function fresh() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "carte-"));
  const clock = { t: new Date(2026, 11, 29, 14, 0, 0) };
  const opts = { localDir: path.join(root, "pc"), now: () => new Date(clock.t) };
  const store = new Store(opts);
  store.useFolder(path.join(root, "OneDrive"));
  return { root, clock, opts, store };
}
const physical = (o = {}) => ({ type: "fisica", code: "50", amount: "100", buyer: "Anna Prova", recipient: "Marco Test", ...o });
const card = (s, id) => s.state().cards.find((c) => c.id === id);

test("money: Italian and dotted input, exact cents", () => {
  for (const [t, c] of [["50", 5000], ["4,5", 450], ["155.50", 15550], ["1.550", 155000], ["1.550,50", 155050], ["€ 10", 1000], ["0,29", 29]])
    assert.equal(Money.parse(t), c, t);
  for (const t of ["", "abc", "-5", "1,555", "1.55.0", "1e3", "0.125", null]) assert.equal(Money.parse(t), null, String(t));
  assert.equal(Money.format(155050), "1.550,50\u00a0€");
  assert.equal(Money.format(-450), "\u22124,50\u00a0€");
  assert.equal(Money.format(123456700), "1.234.567\u00a0€");
});

test("codes: initials, format, typo detection, lookalikes", () => {
  assert.equal(Codes.initials("Niccolò De Àngelis"), "NA");
  assert.equal(Codes.initials("Li"), "LI");
  assert.equal(Codes.initials("王"), "CF");
  for (let n = 0; n < 300; n++) {
    const c = Codes.generate("Olivia Longo", () => false);
    assert.match(c, /^OL-[2-9A-HJKMNP-Z]{5}$/);
    assert.ok(Codes.isWellFormed(c.toLowerCase().replace("-", " ")));
    const s = c.replace("-", "");
    for (let i = 2; i < 7; i++) for (const ch of Codes.ALPHABET)
      if (ch !== s[i]) assert.ok(!Codes.isWellFormed(s.slice(0, i) + ch + s.slice(i + 1)));
    for (let i = 2; i < 5; i++) if (s[i] !== s[i + 1])
      assert.ok(!Codes.isWellFormed(s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2)));
  }
  assert.equal(Codes.normalize("0l-7k4px"), Codes.normalize("OL-7K4PX"));
  assert.equal(Codes.normalize("000000000050"), "50");
});

test("phones", () => {
  assert.equal(normalizePhone("333 123 4567"), "+393331234567");
  assert.equal(normalizePhone("+44 7700 900123"), "+447700900123");
  assert.equal(normalizePhone("0039 333 1234567"), "+393331234567");
  assert.equal(normalizePhone("393331234567"), "+393331234567");
  assert.equal(normalizePhone("391 234 5678"), "+393912345678");
});

test("spend, overspend, undo, run out, reuse the number", () => {
  const { store } = fresh();
  const id = store.issue(physical({ code: "000000000050" }));
  assert.equal(card(store, id).code, "50");
  assert.throws(() => store.issue(physical()), /già in uso/);
  store.move(id, "spesa", "30,10");
  assert.equal(card(store, id).balance, 6990);
  assert.throws(() => store.move(id, "spesa", "70"), /solo 69,90/);
  store.move(id, "spesa", "69,90");
  assert.equal(card(store, id).status, "esaurita");
  const second = store.issue(physical({ recipient: "Altro" }));
  const last = card(store, id).movements.at(-1);
  assert.throws(() => store.undo(id, last.id), /già in uso/);
  store.remove(second);
  store.undo(id, last.id);
  assert.equal(card(store, id).balance, 6990);
  assert.throws(() => store.undo(id, last.id), /già stato annullato/);
  assert.throws(() => store.restore(second), /già in uso/);
});

test("top-up cannot be undone after being spent; used-up and cancelled numbers are free again", () => {
  const { store } = fresh();
  const id = store.issue(physical({ amount: "10" }));
  store.move(id, "ricarica", "20");
  store.move(id, "spesa", "25");
  const up = card(store, id).movements.find((m) => m.type === "ricarica");
  assert.throws(() => store.undo(id, up.id), /già stata spesa/);
  store.move(id, "correzione", "0");
  const second = store.issue(physical({ recipient: "Seconda" }));
  assert.throws(() => store.issue(physical()), /già in uso/);
  store.remove(second);
  const third = store.issue(physical({ recipient: "Terza" }));
  assert.equal(card(store, third).balance, 10000);
  assert.deepEqual(store.state().cards.map((c) => c.status), ["esaurita", "eliminata", "attiva"]);
});

test("digital cards need payment, get unique codes, expire, do not top up", () => {
  const { store, clock } = fresh();
  const base = { type: "digitale", amount: "100", buyer: "Anna", recipient: "Marco Rossi", expiresAt: "2026-12-30" };
  assert.throws(() => store.issue(base), /pagamento/);
  const id = store.issue({ ...base, paid: true });
  assert.match(card(store, id).code, /^MR-/);
  assert.throws(() => store.move(id, "ricarica", "10"), /non si ricaricano/);
  clock.t = new Date(2026, 11, 30, 23, 59);
  store.move(id, "spesa", "10");
  clock.t = new Date(2026, 11, 31, 0, 1);
  assert.equal(card(store, id).status, "scaduta");
  assert.throws(() => store.move(id, "spesa", "10"), /scaduta/);
  store.move(id, "spesa", "10", { acceptExpired: true });
  assert.equal(card(store, id).balance, 8000);
  assert.equal(card(store, id).status, "scaduta");
});

test("saved data survives reopening; missing or damaged register is never replaced", () => {
  const { store, opts } = fresh();
  const id = store.issue(physical());
  store.move(id, "spesa", "1");
  assert.equal(card(new Store(opts), id).balance, 9900);
  const good = fs.readFileSync(store.file, "utf8");
  fs.renameSync(store.file, store.file + ".away");
  assert.throws(() => store.move(id, "spesa", "1"), /non è stata salvata/);
  assert.equal(card(store, id).balance, 9900);
  assert.equal(new Store(opts).state().kind, "missing");
  assert.ok(!fs.existsSync(store.file));
  fs.writeFileSync(store.file, good.slice(0, 200));
  const broken = new Store(opts);
  assert.equal(broken.state().kind, "damaged");
  broken.restoreBackup(broken.state().backups[0].name);
  assert.equal(broken.state().status, "ok");
  assert.ok(broken.backups().some((b) => b.name.includes("prima-del-ripristino")));
});

test("a change made outside the app is not overwritten", () => {
  const { store } = fresh();
  const id = store.issue(physical());
  const other = JSON.parse(fs.readFileSync(store.file, "utf8"));
  other.cards[0].buyer = "Cambiato";
  fs.writeFileSync(store.file, JSON.stringify(other));
  assert.throws(() => store.move(id, "spesa", "1"), /ricaricato/);
  assert.equal(card(store, id).buyer, "Cambiato");
  store.move(id, "spesa", "1");
});

test("six months is the default, also for registers saved before it was", () => {
  const { store, opts } = fresh();
  assert.equal(store.state().settings.validityMonths, 6);
  const db = JSON.parse(fs.readFileSync(store.file, "utf8"));
  delete db.settings.validityMonths;
  db.settings.expiryMonths = 0;
  fs.writeFileSync(store.file, JSON.stringify(db));
  const reopened = new Store(opts);
  assert.equal(reopened.state().settings.validityMonths, 6);
  reopened.saveSettings({ ...reopened.state().settings, presets: "50", validityMonths: "0" });
  assert.equal(new Store(opts).state().settings.validityMonths, 0);
});

test("choosing a folder with a register opens it", () => {
  const { store, root } = fresh();
  store.issue(physical());
  const other = new Store({ localDir: path.join(root, "pc2") });
  assert.deepEqual(other.useFolder(path.join(root, "OneDrive")), { existed: true, cards: 1 });
});

const OLD = "\ufeff4|10|GRUPPOPROVA|TESTANTONIO|16/05/2024 23:15\r\n33|4,5|vera|ida|19/09/2025 12:42\r\n116|1550|bruno|ale|31/01/2026 19:39\r\n7|0|x|y|01/02/2026 10:00\r\nrotta|1\r\n4|20|p|p|32/13/2026 10:00\r\n";

test("old file: values, dates, warnings, broken rows", () => {
  const { store } = fresh();
  const plan = store.planLegacy(OLD);
  assert.deepEqual(plan.counts, { nuova: 5, errore: 1 });
  assert.equal(plan.fileTotal, 1000 + 450 + 155000 + 2000);
  assert.equal(plan.rows[5].notes.length, 2);
  store.importLegacy(OLD);
  const c = store.state().cards;
  assert.equal(c.length, 5);
  assert.equal(new Date(c[0].createdAt).getTime(), new Date(2024, 4, 16, 23, 15).getTime());
  assert.equal(c[3].status, "esaurita");
  // duplicate numbers from the old file stay usable
  store.move(c[0].id, "spesa", "1", { acceptExpired: true });
  // six months from purchase
  assert.deepEqual(c.slice(0, 3).map((x) => [x.expiresAt, x.status]), [["2024-11-16", "scaduta"], ["2026-03-19", "scaduta"], ["2026-07-31", "scaduta"]]);
});

test("cards imported by an earlier version get their expiry once", () => {
  const { store, opts } = fresh();
  store.importLegacy("1|100|a|b|31/08/2026 10:00\n2|100|c|d|01/01/2026 10:00\n");
  const id = store.issue(physical({ expiresAt: "" }));
  const db = JSON.parse(fs.readFileSync(store.file, "utf8"));
  delete db.importedExpirySet;
  db.cards.forEach((c) => { c.expiresAt = null; });
  fs.writeFileSync(store.file, JSON.stringify(db));
  const next = new Store(opts);
  const [one, two] = next.state().cards;
  assert.deepEqual([one.expiresAt, one.status, two.expiresAt, two.status], ["2027-02-28", "attiva", "2026-07-01", "scaduta"]);
  assert.equal(card(next, id).expiresAt, null);
  assert.equal(two.balance, 10000);
  next.edit(two.id, { ...two, expiresAt: "" });
  assert.equal(card(new Store(opts), two.id).expiresAt, null);
});

test("importing again aligns untouched cards and respects used ones", () => {
  const { store } = fresh();
  store.importLegacy("1|100|a|b|01/01/2026 10:00\n2|100|c|d|01/01/2026 10:00\n3|100|e|f|01/01/2026 10:00\n");
  assert.deepEqual(store.planLegacy("1|100|a|b|01/01/2026 10:00\n2|100|c|d|01/01/2026 10:00\n3|100|e|f|01/01/2026 10:00\n").counts, { invariata: 3 });
  const [one] = store.state().cards;
  store.move(one.id, "spesa", "40", { acceptExpired: true });
  store.importLegacy("1|100|a|b|01/01/2026 10:00\n2|55,5|c|d|05/01/2026 10:00\n9|10|g|h|01/01/2026 10:00\n");
  const by = Object.fromEntries(store.state().cards.map((c) => [c.code, c.balance]));
  assert.deepEqual(by, { 1: 6000, 2: 5550, 3: 0, 9: 1000 });
});

test("old file in Windows encoding", () => {
  assert.equal(Legacy.decode(Buffer.from([0x4e, 0x69, 0x63, 0xf2])), "Nicò");
});
