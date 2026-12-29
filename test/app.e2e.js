// Drives the real app with made-up cards in a temporary folder.
// Screenshots go to the folder given as first argument, if any.
const { _electron } = require("playwright-core");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

(async () => {
  const shots = process.argv[2];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "carte-e2e-"));
  const data = path.join(root, "OneDrive", "Carte Regalo");
  const old = path.join(root, "FileCarte.txt");
  const names = ["anna|bruno", "GRUPPOPROVA|TESTANTONIO", "ditta esempio|carla", "dario|elena", "<b>x</b>|O'Neri"];
  // Bought in the last weeks, except the last one, which is long expired.
  const bought = (i) => {
    const d = new Date(Date.now() - (i + 1) * 864e5);
    return i === 23 ? "10/01/2025" : [d.getDate(), d.getMonth() + 1, d.getFullYear()].map((n) => String(n).padStart(2, "0")).join("/");
  };
  fs.writeFileSync(old, Array.from({ length: 24 }, (_, i) => `${i * 5 + 1}|${[10, 200, "4,5", 1550, 325][i % 5]}|${names[i % 5]}|${bought(i)} 12:3${i % 10}`).join("\r\n") + "\r\nriga rotta|3\r\n");

  const launch = async () => {
    const app = await _electron.launch({ executablePath: require("electron"), args: [path.join(__dirname, "..")], env: { ...process.env, CARTE_PROFILE: path.join(root, "pc"), OneDrive: path.join(root, "OneDrive") } });
    const page = await app.firstWindow();
    page.on("pageerror", (e) => { console.error("PAGE ERROR", e); process.exitCode = 1; });
    page.on("console", (m) => { if (m.type() === "error") { console.error("CONSOLE", m.text()); process.exitCode = 1; } });
    await app.evaluate(({ dialog, shell, clipboard }, file) => {
      global.opened = []; global.copied = null;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
      shell.openExternal = async (u) => { global.opened.push(u); };
      clipboard.writeImage = (i) => { global.copied = i.getSize(); };
    }, old);
    return { app, page };
  };
  let { app, page } = await launch();
  const shot = async (n) => { if (shots) { await page.waitForTimeout(250); await page.screenshot({ path: path.join(shots, `${n}.png`) }); } };
  const text = (sel) => page.locator(sel).innerText();
  const see = (t) => page.getByText(t).first().waitFor({ timeout: 4000 });

  await see("Dove salvo le carte?");
  assert.equal(await text(".path"), data);
  await shot("01-setup");
  await page.click("#ok");
  await see("Il registro è vuoto");
  await page.click("#import");
  await see("Controlla prima di importare");
  await see("La riga non ha i 5 campi previsti");
  await shot("02-import");
  await page.click("#yes");
  await see("24 carte aggiunte");
  assert.equal(await page.locator(".item").count(), 24);
  await page.getByText("Scadute 1").waitFor();
  await shot("03-home");

  // Spend on a physical card, typed with its leading zeros.
  await page.fill("#search", "000000000006");
  await page.press("#search", "Enter");
  assert.equal(await page.evaluate(() => document.activeElement.id), "amount");
  assert.equal(await text("#pay .error"), "");
  assert.match(await text(".history tbody tr"), new RegExp(`^${bought(1)}, 12:31\\s+Carta emessa\\s+\\+200`));
  await page.fill("#amount", "54,50");
  await see(/restano 145,50/);
  await shot("04-spend");
  await page.press("#amount", "Enter");
  assert.match(await text(".plastic .amount"), /^145,50/);
  await page.locator("#toast button").click();
  await see("Movimento annullato");
  assert.match(await text(".plastic .amount"), /^200/);

  // The bill is higher than the balance.
  await page.fill("#amount", "250");
  await see(/Il saldo non basta/);
  await shot("05-over");
  await page.click("#go");
  await see(/Da incassare ancora 50/);
  await see("Il saldo di questa carta è finito.");
  await shot("06-empty");
  assert.equal(await page.locator("#remove").count(), 0);

  // The same number can simply be typed again for the next customer.
  await page.click("header [data-go=nuova]");
  await page.fill("[name=code]", "6");
  await page.click("[data-cents='5000']");
  await page.fill("[name=buyer]", "Nuovo Cliente");
  await page.fill("[name=recipient]", "Nuova Persona");
  await page.click("form .primary");
  await see(/Carta 6 registrata/);
  await page.fill("#search", "6");
  await page.press("#search", "Enter");
  assert.match(await text(".plastic .amount"), /^50/);
  assert.equal(await page.locator(".tabs button", { hasText: "Annullate" }).count(), 0);

  // Physical card, number already in use, then a free one.
  await page.click("header [data-go=nuova]");
  const due = new Date(); const dayNow = due.getDate();
  due.setDate(1); due.setMonth(due.getMonth() + 6);
  due.setDate(Math.min(dayNow, new Date(due.getFullYear(), due.getMonth() + 1, 0).getDate()));
  assert.equal(await page.inputValue("[name=expiresAt]"), due.toLocaleDateString("sv-SE"));
  await page.fill("[name=code]", "11");
  await page.click("[data-cents='10000']");
  await page.fill("[name=buyer]", "Paola Finta");
  await page.fill("[name=recipient]", "Gino Finto");
  await page.click("form .primary");
  await see("La carta numero 11 è già in uso: ha ancora un saldo.");
  await page.fill("[name=code]", "0500");
  await page.click("form .primary");
  await see(/Carta 500 registrata/);

  // Digital card.
  await page.click("header [data-go=nuova]");
  await page.locator("[name=type][value=digitale]").check({ force: true });
  await page.click("[data-cents='15000']");
  await page.fill("[name=buyer]", "Lucia Inventata");
  await page.fill("[name=recipient]", "Oscar Esempio");
  await page.fill("[name=phone]", "333 000 0000");
  await page.fill("[name=email]", "prova@example.com");
  await page.fill("[name=expiresAt]", `${new Date().getFullYear() + 1}-12-31`);
  await page.click("form .primary");
  await see("Conferma di aver ricevuto il pagamento");
  await page.check("[name=paid]");
  await shot("07-new-digital");
  await page.click("form .primary");
  await see(/pronta/);
  await shot("08-send");
  if (shots) fs.writeFileSync(path.join(shots, "card.png"), Buffer.from((await page.getAttribute(".send img", "src")).split(",")[1], "base64"));
  await page.click("#wa");
  await see(/WhatsApp aperto/);
  await page.click("#mail");
  await see(/Email aperta/);
  const { opened, copied } = await app.evaluate(() => ({ opened: global.opened, copied: global.copied }));
  assert.match(opened[0], /^(whatsapp:\/\/send\?phone=|https:\/\/wa\.me\/)393330000000/);
  const message = decodeURIComponent(opened[0].split("text=")[1]);
  assert.match(message, /Codice: OE-[A-Z0-9]{5}\nValore: 150/);
  assert.ok(!/[{}]/.test(message));
  assert.match(opened[1], /^mailto:prova%40example\.com\?subject=/);
  assert.equal(copied.width, 1080);
  const code = /OE-\w{5}/.exec(message)[0];
  await page.click("[data-close]");
  await shot("09-digital");

  // Code typed sloppily, then with one wrong character.
  await page.fill("#search", code.toLowerCase().replace("-", " ").replace("o", "0"));
  await page.press("#search", "Enter");
  assert.match(await text(".plastic .num"), new RegExp(code));
  await page.fill("#search", code.slice(0, -1) + (code.at(-1) === "2" ? "3" : "2"));
  await see(/carattere sbagliato/);
  await shot("10-typo");

  // Delete and restore, edit, settings.
  await page.fill("#search", "500");
  await page.press("#search", "Enter");
  await page.click("#remove"); await shot("14-cancel"); await page.click("#yes");
  await see("Carta 500 annullata");
  await page.fill("#search", "");
  await page.getByText("Annullate 1").waitFor();
  await page.locator("#toast button").click();
  await page.locator("#pay").waitFor();
  await page.click("#edit"); await page.fill("#e-buyer", "Paola Cambiata"); await page.click("dialog .primary");
  await see("Dati salvati");
  await page.click("[data-go=impostazioni]");
  await see("Copie di sicurezza");
  await shot("11-settings");

  await page.setViewportSize({ width: 1000, height: 660 });
  await page.click("nav [data-go=carte]");
  await shot("12-small");

  // Everything is still there after a restart.
  const total = await text(".total");
  await app.close();
  ({ app, page } = await launch());
  await page.locator(".item").first().waitFor();
  assert.equal(await text(".total"), total);
  await app.close();

  // An expired card stays among the active ones, flagged, and he decides.
  const file = path.join(data, "carte.json");
  const db = JSON.parse(fs.readFileSync(file, "utf8"));
  db.cards.find((c) => c.code === "500").expiresAt = "2026-01-31";
  fs.writeFileSync(file, JSON.stringify(db));
  ({ app, page } = await launch());
  await page.getByText("Scadute 2").waitFor();
  assert.equal(await text(".total"), total);
  assert.match(await page.locator(".item", { hasText: "Gino Finto" }).innerText(), /Scaduta/);
  await page.fill("#search", "500");
  await page.press("#search", "Enter");
  await see("Decidi tu se accettarla");
  assert.equal(await page.locator("#amount").count(), 0);
  await page.fill("#search", "");
  await shot("15-expired");
  await page.click("[data-filter=scaduta]");
  assert.equal(await page.locator(".item").count(), 2);
  await page.click("#accept");
  await page.fill("#amount", "30");
  await shot("16-expired-accepted");
  await page.press("#amount", "Enter");
  await see(/Restano 70/);
  await see("Decidi tu se accettarla");
  await app.close();

  // The register file disappears: the app must say so, not start empty.
  fs.renameSync(path.join(data, "carte.json"), path.join(data, "altrove.json"));
  ({ app, page } = await launch());
  await see("Il registro non si apre");
  await shot("13-problem");
  await app.close();
  fs.rmSync(root, { recursive: true, force: true });
  console.log(process.exitCode ? "FAILED: errors above" : "All app checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
