const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const euro = Money.format;
const plainEuro = (c) => euro(c).replace(/[.\u00a0€]/g, "");
const main = $("#main"), dialog = $("#dialog"), toastBox = $("#toast");
const dateTime = (iso) => new Date(iso).toLocaleString("it-IT", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
const day = (key) => key.split("-").reverse().join("/");
const isOff = (c) => c.status === "esaurita" || c.status === "eliminata";
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const NAMES = {
  emissione: "Carta emessa", importazione: "Carta emessa", allineamento: "Saldo aggiornato",
  spesa: "Spesa", ricarica: "Ricarica", correzione: "Saldo corretto", annullo: "Annullamento",
};
const STATUS = { attiva: "Attiva", esaurita: "Esaurita", scaduta: "Scaduta", eliminata: "Annullata" };

let state = { status: "setup" };
let page = "carte";
let filter = "attiva";
let query = "";
let selected = null;
let mode = "spesa";
let accepted = null; // expired card he has just chosen to accept

async function call(name, ...args) {
  const r = await window.api.call(name, ...args);
  if (r.state) state = r.state;
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

let toastTimer;
function toast(text, action) {
  clearTimeout(toastTimer);
  toastBox.replaceChildren(Object.assign(document.createElement("span"), { textContent: text }));
  if (action) {
    const b = Object.assign(document.createElement("button"), { textContent: action.label });
    b.onclick = () => { toastBox.replaceChildren(); action.run(); };
    toastBox.append(b);
  }
  toastTimer = setTimeout(() => toastBox.replaceChildren(), action ? 9000 : 4500);
}
async function attempt(fn) {
  try { await fn(); } catch (e) { render(); toast(e.message); }
}

// One submit at a time, so a double Enter cannot take the money twice.
function onSubmit(form, fn) {
  let busy = false;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (busy) return;
    busy = true;
    const box = $(".error", form);
    if (box) box.textContent = "";
    try { await fn(new FormData(form)); }
    catch (err) { if (box) { box.textContent = err.message; box.scrollIntoView({ block: "nearest" }); } else toast(err.message); }
    finally { busy = false; }
  });
}

function openDialog(html, big = false) {
  dialog.className = big ? "big" : "";
  dialog.innerHTML = `<div class="dlg">${html}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => dialog.close()));
}

/* ---------- search ---------- */

const cardById = (id) => state.cards.find((c) => c.id === id);
function keyOf(text) {
  const s = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^\d+$/.test(s) ? s.replace(/^0+(?=\d)/, "") : s.replace(/O/g, "0").replace(/[IL]/g, "1");
}
const fold = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, "");

function results() {
  const newest = (a, b) => (a.lastAt < b.lastAt ? 1 : a.lastAt > b.lastAt ? -1 : 0);
  if (!query.trim()) return state.cards.filter((c) => c.status === filter || (filter === "attiva" && c.status === "scaduta")).sort(newest);
  const key = keyOf(query), text = fold(query);
  const order = { attiva: 0, scaduta: 1, esaurita: 2, eliminata: 3 };
  return state.cards
    .map((c) => ({ c, rank: key && c.key === key ? 0 : key && c.key.startsWith(key) ? 1 : text && fold(`${c.recipient} ${c.buyer}`).includes(text) ? 2 : text && fold(c.buyer).includes(text) ? 2 : 9 }))
    .filter((x) => x.rank < 9)
    .sort((a, b) => a.rank - b.rank || order[a.c.status] - order[b.c.status] || newest(a.c, b.c))
    .map((x) => x.c);
}

/* ---------- pages ---------- */

function render() {
  document.querySelectorAll("[data-go]").forEach((b) => {
    b.toggleAttribute("aria-current", b.dataset.go === page && b.closest("nav") !== null);
    b.disabled = state.status !== "ok";
  });
  if (state.status === "setup") return renderSetup();
  if (state.status === "problem") return renderProblem();
  if (page === "impostazioni") return renderSettings();
  if (!$(".desk")) {
    main.innerHTML = `<div class="desk">
      <section class="register" aria-label="Registro">
        <div class="find"><input class="input" id="search" autocomplete="off" aria-label="Cerca per numero, codice o nome" placeholder="Numero, codice o nome"></div>
        <div class="tabs"></div><ul class="list"></ul><div class="total"></div>
      </section>
      <section class="pane" aria-label="Carta"></section></div>`;
    const s = $("#search");
    s.value = query;
    s.oninput = () => { query = s.value; renderList(); };
    s.onkeydown = (e) => {
      if (e.key !== "Enter") return;
      e.preventDefault(); // or the same keypress submits the amount form it moves to
      const found = results();
      const live = found.filter((c) => c.key === keyOf(query) && c.balance > 0 && !c.deletedAt);
      const exact = found.filter((c) => c.key === keyOf(query));
      if (live.length === 1) select(live[0].id);
      else if (exact.length === 1) select(exact[0].id);
      else if (found.length === 1) select(found[0].id);
    };
  }
  renderList();
  renderPane();
}

function renderList() {
  if (["eliminata", "scaduta"].includes(filter) && !state.cards.some((c) => c.status === filter)) filter = "attiva";
  const count = (s) => state.cards.filter((c) => c.status === s || (s === "attiva" && c.status === "scaduta")).length;
  $(".tabs").hidden = Boolean(query.trim());
  $(".tabs").innerHTML = [["attiva", "Attive"], ["scaduta", "Scadute"], ["esaurita", "Esaurite"], ["eliminata", "Annullate"]]
    .filter(([k]) => !["eliminata", "scaduta"].includes(k) || count(k))
    .map(([k, l]) => `<button data-filter="${k}" ${k === "scaduta" ? 'class="warn"' : ""} aria-pressed="${filter === k}">${l} ${count(k)}</button>`).join("");
  $(".tabs").querySelectorAll("button").forEach((b) => (b.onclick = () => { filter = b.dataset.filter; renderList(); }));

  const found = results();
  const list = $(".list");
  if (found.length) {
    list.innerHTML = found.map((c) => `<li><button class="item ${isOff(c) ? "off" : ""}" data-id="${c.id}" aria-current="${c.id === selected && page === "carte"}">
      <span class="code">${esc(c.code)}</span>
      <span class="who"><span>${esc(c.recipient)}</span><span>da ${esc(c.buyer)}</span></span>
      <span class="sum">${euro(c.balance)}${c.status === "attiva" ? "" : `<small class="${c.status === "scaduta" ? "warn" : ""}">${STATUS[c.status]}</small>`}</span></button></li>`).join("");
    list.querySelectorAll(".item").forEach((b) => (b.onclick = () => select(b.dataset.id)));
  } else if (query.trim()) {
    const asked = query;
    list.innerHTML = `<li class="nothing"><strong>Nessuna carta trovata</strong><span>Controlla il numero o cerca per nome.</span></li>`;
    call("explainCode", asked).then((x) => {
      if (query !== asked || !x.digital || !$(".nothing span")) return;
      $(".nothing span").textContent = x.wellFormed
        ? "Il codice è scritto bene, ma non risulta tra le carte emesse."
        : "In questo codice c'è un carattere sbagliato. Rileggilo dal telefono del cliente.";
    });
  } else if (!state.cards.length) {
    list.innerHTML = `<li class="nothing"><strong>Il registro è vuoto</strong><span>Importa le carte dalla vecchia app oppure premi Nuova carta.</span><br><br><button class="btn" id="import">Importa FileCarte.txt</button></li>`;
    $("#import").onclick = importLegacy;
  } else list.innerHTML = `<li class="nothing">Nessuna carta qui.</li>`;

  const live = state.cards.filter((c) => !isOff(c));
  $(".total").innerHTML = `<span>${plural(live.length, "carta attiva", "carte attive")}</span><strong>${euro(live.reduce((n, c) => n + c.balance, 0))}</strong>`;
}

function select(id) {
  selected = id; page = "carte"; mode = "spesa"; accepted = null;
  render();
  $(".pane").scrollTop = 0;
  $("#amount")?.focus();
}

function renderPane() {
  if (page === "nuova") return renderNew();
  const c = selected && cardById(selected);
  const pane = $(".pane");
  if (!c) {
    pane.innerHTML = `<div class="view"><div><h2>Scrivi il numero della carta</h2><p>Poi premi Invio per vedere il saldo e scalare il conto.</p></div></div>`;
    return;
  }
  const digital = c.type === "digitale";
  const facts = [["Per", c.recipient], ["Da", c.buyer], ["Emessa", dateTime(c.createdAt)],
    c.expiresAt && ["Scadenza", day(c.expiresAt)], c.phone && ["Telefono", c.phone], c.email && ["Email", c.email], c.payment && ["Pagamento", c.payment]].filter(Boolean);
  const undone = new Set(c.movements.map((m) => m.undoes).filter(Boolean));
  let left = 0;
  const rows = c.movements.map((m) => ({ m, left: (left += m.cents) })).reverse();

  pane.innerHTML = `<div class="detail">
    <div>
      <div class="plastic ${c.type} ${isOff(c) ? "off" : ""}">
        <div class="num"><small>${digital ? "Carta digitale" : "Carta numero"}</small>${esc(c.code)}</div>
        <div><div class="amount ${euro(c.balance).length > 9 ? "long" : ""}">${euro(c.balance)}</div>
        <div class="state">${c.status === "scaduta" ? `<span class="warn">Scaduta il ${day(c.expiresAt)}</span>` : isOff(c) ? STATUS[c.status] : "Saldo disponibile"}</div></div>
      </div>
      <dl class="facts">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <div class="actions">
        ${c.deletedAt ? `<button class="link" id="restore">Ripristina la carta</button>` : `
        ${digital && c.balance > 0 ? `<button class="link" id="send">Invia al cliente</button>` : ""}
        <button class="link" id="edit">Modifica dati</button>${c.balance > 0 ? `<button class="link" id="remove">Annulla carta</button>` : ""}`}
      </div>
    </div>
    <div>${sidePanel(c)}</div>
    <div class="history"><h2>Movimenti</h2><table><thead><tr><th>Data</th><th>Movimento</th><th class="n">Importo</th><th class="n">Saldo</th><th></th></tr></thead><tbody>
      ${rows.map(({ m, left }) => `<tr><td>${dateTime(m.type === "importazione" ? c.createdAt : m.at)}</td><td>${NAMES[m.type] || esc(m.type)}</td>
        <td class="n ${undone.has(m.id) ? "struck" : ""}">${m.cents > 0 ? "+" : ""}${euro(m.cents)}</td><td class="n">${euro(left)}</td>
        <td class="n">${!c.deletedAt && ["spesa", "ricarica", "correzione"].includes(m.type) && !undone.has(m.id) ? `<button class="link" data-undo="${m.id}">Annulla</button>` : ""}</td></tr>`).join("")}
    </tbody></table></div></div>`;

  const on = (sel, fn) => { const el = $(sel, pane); if (el) el.onclick = fn; };
  on("#restore", () => attempt(async () => { await call("restore", c.id); render(); toast("Carta ripristinata"); }));
  on("#accept", () => { accepted = c.id; renderPane(); $("#amount").focus(); });
  on("#send", () => sendDialog(c.id));
  on("#edit", () => editDialog(c));
  on("#remove", () => removeDialog(c));
  pane.querySelectorAll("[data-mode]").forEach((b) => (b.onclick = () => { mode = b.dataset.mode; renderPane(); $("#amount")?.focus(); }));
  pane.querySelectorAll("[data-undo]").forEach((b) => (b.onclick = () => undo(c.id, b.dataset.undo)));
  const form = $("#pay", pane);
  if (form) wirePay(form, c);
}

function sidePanel(c) {
  if (c.deletedAt) return `<div class="notice">Questa carta è stata annullata il ${dateTime(c.deletedAt)} e non si può usare.</div>`;
  const tools = (list) => `<div class="modes">${list.map(([k, l]) => `<button class="link" data-mode="${k}">${l}</button>`).join("")}</div>`;
  const more = [c.type === "fisica" && ["ricarica", "Ricarica la carta"], ["correzione", "Correggi il saldo"]].filter(Boolean);
  if (mode === "spesa" && c.status === "esaurita")
    return `<div class="notice">Il saldo di questa carta è finito.</div>${tools(more)}`;
  if (mode === "spesa" && c.status === "scaduta" && accepted !== c.id)
    return `<div class="notice"><h2>Carta scaduta</h2><p>È scaduta il ${day(c.expiresAt)} e ha ancora ${euro(c.balance)}. Decidi tu se accettarla.</p><button class="btn" id="accept">Accetta lo stesso</button></div>${tools(more)}`;
  const t = {
    spesa: ["Quanto ha speso?", "Scala dal saldo"],
    ricarica: ["Quanto vuoi aggiungere?", "Ricarica"],
    correzione: ["Qual è il saldo giusto?", "Correggi il saldo"],
  }[mode];
  return `<form class="pay" id="pay" novalidate><h2><label for="amount">${t[0]}</label></h2>
    <input class="input" id="amount" name="amount" inputmode="decimal" autocomplete="off" placeholder="0,00 €">
    <div class="after" aria-live="polite"></div>
    <button class="btn primary" id="go">${t[1]}</button><p class="error" role="alert"></p>
    ${mode === "spesa" ? "" : `<button type="button" class="link cancel" data-mode="spesa">Torna alla spesa</button>`}</form>
    ${mode === "spesa" ? tools(more) : ""}`;
}

function wirePay(form, c) {
  const input = $("#amount", form), after = $(".after", form), go = $("#go", form);
  const label = go.textContent;
  let over = false;
  const update = () => {
    const cents = Money.parse(input.value);
    over = false;
    go.textContent = label;
    after.innerHTML = "";
    if (cents === null) return;
    if (mode === "spesa") {
      if (cents > c.balance) {
        over = true;
        after.innerHTML = `Il saldo non basta: <b>${euro(cents - c.balance)}</b> da pagare in altro modo.`;
        go.textContent = `Usa tutto il saldo (${euro(c.balance)})`;
      } else if (cents) after.innerHTML = `Sulla carta restano <b>${euro(c.balance - cents)}</b>.`;
    } else if (mode === "ricarica" && cents) after.innerHTML = `Il nuovo saldo sarà <b>${euro(c.balance + cents)}</b>.`;
    else if (mode === "correzione") after.innerHTML = `Il saldo passa da ${euro(c.balance)} a <b>${euro(cents)}</b>.`;
  };
  input.oninput = () => { $(".error", form).textContent = ""; update(); };
  onSubmit(form, async () => {
    const typed = Money.parse(input.value);
    const kind = mode;
    await call("move", c.id, kind, over ? plainEuro(c.balance) : input.value, { acceptExpired: accepted === c.id });
    const now = cardById(c.id);
    const last = now.movements.at(-1);
    mode = "spesa"; accepted = null;
    render();
    const text = kind === "spesa"
      ? `Scalati ${euro(-last.cents)}. ${over ? `Da incassare ancora ${euro(typed + last.cents)}.` : `Restano ${euro(now.balance)}.`}`
      : `Saldo aggiornato: ${euro(now.balance)}`;
    toast(text, { label: "Annulla", run: () => undo(c.id, last.id) });
    $("#search").focus(); $("#search").select();
  });
}

const undo = (id, movementId) => attempt(async () => {
  await call("undo", id, movementId);
  render();
  toast(`Movimento annullato. Saldo ${euro(cardById(id).balance)}`);
});

/* ---------- new card ---------- */

let draft = { type: "fisica" };
function startNew(values = {}) {
  draft = { type: draft.type, ...values };
  page = "nuova";
  render();
  $(draft.type === "digitale" || draft.code ? "[name=buyer]" : "[name=code]").focus();
}

function defaultExpiry() {
  const n = state.settings.validityMonths;
  if (!n) return "";
  const d = new Date(), target = d.getMonth() + n;
  const out = new Date(d.getFullYear(), target, d.getDate());
  if (out.getDate() !== d.getDate()) out.setDate(0);
  return `${out.getFullYear()}-${String(out.getMonth() + 1).padStart(2, "0")}-${String(out.getDate()).padStart(2, "0")}`;
}

function renderNew() {
  const pane = $(".pane"), digital = draft.type === "digitale", d = draft;
  const field = (name, label, attrs = "", cls = "") => `<div class="${cls}"><label for="f-${name}">${label}</label><input class="input" id="f-${name}" name="${name}" value="${esc(d[name] ?? "")}" autocomplete="off" ${attrs}></div>`;
  if (d.expiresAt === undefined) d.expiresAt = defaultExpiry();
  pane.innerHTML = `<form class="sheet" novalidate><h1>Nuova carta</h1>
    <fieldset class="choice" aria-label="Tipo di carta">
      <label><input type="radio" name="type" value="fisica" ${digital ? "" : "checked"}>Fisica<span>Consegni una carta del mazzo</span></label>
      <label><input type="radio" name="type" value="digitale" ${digital ? "checked" : ""}>Digitale<span>Invii un codice su WhatsApp o email</span></label>
    </fieldset>
    <div class="fields">
      ${digital ? "" : field("code", "Numero della carta <small>(anche senza gli zeri)</small>", 'inputmode="numeric"', "wide")}
      <div class="wide"><label for="f-amount">Importo</label><div class="presets">
        ${state.settings.presets.map((c) => `<button type="button" class="btn" data-cents="${c}" aria-pressed="${Money.parse(d.amount) === c}">${euro(c)}</button>`).join("")}
        <input class="input" id="f-amount" name="amount" value="${esc(d.amount ?? "")}" inputmode="decimal" autocomplete="off" placeholder="Altro importo"></div></div>
      ${field("buyer", "Acquistata da")}${field("recipient", "Acquistata per")}
      ${field("phone", `Telefono ${digital ? "<small>(per WhatsApp)</small>" : "<small>(facoltativo)</small>"}`, 'type="tel"')}
      ${field("email", "Email <small>(facoltativa)</small>", 'type="email"')}
      ${field("expiresAt", "Scadenza <small>(facoltativa)</small>", 'type="date"')}
      ${digital ? field("payment", "Riferimento pagamento <small>(facoltativo)</small>") + `<label class="check wide"><input type="checkbox" name="paid" ${d.paid ? "checked" : ""}><span>Ho ricevuto il pagamento</span></label>` : ""}
      <p class="error wide" role="alert"></p>
      <div class="row wide"><button class="btn primary">${digital ? "Crea la carta digitale" : "Registra la carta"}</button><button type="button" class="btn" id="cancel">Annulla</button></div>
    </div></form>`;
  const form = $("form", pane);
  const keep = () => { draft = { ...draft, ...Object.fromEntries(new FormData(form)), paid: Boolean(form.paid?.checked) }; };
  const mark = () => form.querySelectorAll("[data-cents]").forEach((b) => b.setAttribute("aria-pressed", Money.parse(form.amount.value) === Number(b.dataset.cents)));
  form.oninput = (e) => {
    keep();
    $(".error", form).textContent = "";
    if (e.target.name === "type") { renderNew(); $(`[name=type][value=${draft.type}]`).focus(); } else mark();
  };
  form.querySelectorAll("[data-cents]").forEach((b) => (b.onclick = () => { form.amount.value = plainEuro(Number(b.dataset.cents)); keep(); mark(); }));
  $("#cancel", form).onclick = () => { draft = { type: "fisica" }; page = "carte"; render(); $("#search").focus(); };
  onSubmit(form, async () => {
    keep();
    const id = await call("issue", draft);
    draft = { type: "fisica" };
    query = ""; $("#search").value = ""; filter = "attiva";
    select(id);
    const c = cardById(id);
    if (c.type === "digitale") sendDialog(id);
    else { toast(`Carta ${c.code} registrata con ${euro(c.balance)}`); $("#search").focus(); }
  });
}

/* ---------- dialogs ---------- */

function messageFor(c) {
  const values = {
    acquirente: c.buyer, destinatario: c.recipient, codice: c.code, importo: euro(c.initial),
    scadenza: c.expiresAt ? `Valida fino al ${day(c.expiresAt)}\n` : "",
  };
  return state.settings.message.replace(/\{(\w+)\}/g, (all, k) => values[k] ?? all).replace(/\n{3,}/g, "\n\n");
}

async function sendDialog(id) {
  const c = { ...cardById(id) };
  c.initial = c.movements[0].cents;
  const image = await drawCardImage(c);
  openDialog(`<div class="send"><img src="${image}" alt="Carta regalo ${esc(c.code)}"><div class="stack">
      <h2>Carta ${esc(c.code)} pronta</h2>
      <p>Si apre la chat con il messaggio già scritto e l'immagine è già copiata: premi <b>Ctrl+V</b> per incollarla, poi invia.</p>
      <button class="btn primary" id="wa" ${c.phone ? "" : "disabled"}>Apri WhatsApp</button>
      ${c.phone ? "" : `<p class="hint">Per WhatsApp aggiungi il telefono in Modifica dati.</p>`}
      <button class="btn" id="mail" ${c.email ? "" : "disabled"}>Apri email</button>
      ${c.email ? "" : `<p class="hint">Per l'email aggiungi l'indirizzo in Modifica dati.</p>`}
      <div class="row"><button class="link" id="ci">Copia immagine</button><button class="link" id="ct">Copia messaggio</button><button class="link" id="si">Salva immagine</button></div>
      <p class="hint" id="done" role="status"></p>
      <button class="btn" data-close>Chiudi</button></div></div>`, true);
  const say = (sel, fn, text) => ($(sel, dialog).onclick = async () => {
    try { const r = await fn(); if (r !== false) $("#done", dialog).textContent = typeof r === "string" ? r : text; } catch (e) { $("#done", dialog).textContent = e.message; }
  });
  // The chat must open even if the picture could not be copied.
  const sendWith = async (open) => {
    const copied = await call("copyImage", image).then(() => true, () => false);
    await open();
    if (!copied) return "Non sono riuscito a copiare l'immagine: premi Salva immagine e allegala al messaggio.";
  };
  say("#wa", () => sendWith(() => call("openWhatsApp", c.phone, messageFor(c))), "WhatsApp aperto. Incolla l'immagine con Ctrl+V e invia.");
  say("#mail", () => sendWith(() => call("openEmail", c.email, "La tua carta regalo, Ristorante Carlo Ferraioli", messageFor(c))), "Email aperta. Incolla l'immagine con Ctrl+V e invia.");
  say("#ci", () => call("copyImage", image), "Immagine copiata.");
  say("#ct", () => call("copyText", messageFor(c)), "Messaggio copiato.");
  say("#si", () => call("saveImage", image, c.code), "Immagine salvata.");
}

function editDialog(c) {
  const f = (name, label, type = "text") => `<div><label for="e-${name}">${label}</label><input class="input" id="e-${name}" name="${name}" type="${type}" value="${esc(c[name] ?? "")}"></div>`;
  openDialog(`<h2>Modifica dati della carta ${esc(c.code)}</h2><form novalidate><div class="fields">
    ${f("buyer", "Acquistata da")}${f("recipient", "Acquistata per")}${f("phone", "Telefono", "tel")}${f("email", "Email", "email")}${f("expiresAt", "Scadenza", "date")}
    <p class="error wide" role="alert"></p></div><div class="end"><button type="button" class="btn" data-close>Annulla</button><button class="btn primary">Salva</button></div></form>`);
  onSubmit($("form", dialog), async (data) => {
    await call("edit", c.id, Object.fromEntries(data));
    dialog.close(); render(); toast("Dati salvati");
  });
}

function removeDialog(c) {
  openDialog(`<h2>Annullare la carta ${esc(c.code)}?</h2>
    <p>Sulla carta ci sono ancora <b>${euro(c.balance)}</b>, che il cliente non potrà più usare. Fallo solo per una carta registrata per errore, rimborsata o persa.</p><p>La ritrovi tra le Annullate e puoi ripristinarla.</p>
    <div class="end"><button class="btn" data-close>Tieni la carta</button><button class="btn danger" id="yes">Annulla carta</button></div>`);
  $("#yes", dialog).onclick = () => attempt(async () => {
    dialog.close();
    await call("remove", c.id);
    selected = null; render();
    toast(`Carta ${c.code} annullata`, { label: "Ripristina", run: () => attempt(async () => { await call("restore", c.id); select(c.id); }) });
  });
}

async function importLegacy() {
  let plan;
  try { plan = await call("previewImport"); } catch (e) { return toast(e.message); }
  if (!plan) return;
  const what = { nuova: "Da aggiungere", aggiornata: "Saldo da aggiornare", invariata: "Già importata", saltata: "Lasciata com'è", azzerata: "Da azzerare", errore: "Non leggibile" };
  const weight = (r) => (r.action === "errore" ? 0 : r.notes.length ? 1 : 2);
  const rows = [...plan.rows].sort((a, b) => weight(a) - weight(b));
  const errors = plan.counts.errore || 0;
  openDialog(`<h2>Controlla prima di importare</h2>
    <p>Nel file ci sono <b>${plural(plan.fileCards, "carta", "carte")}</b> per un totale di <b>${euro(plan.fileTotal)}</b>. Confronta con la vecchia app. Il file originale non viene modificato.</p>
    ${errors ? `<p class="error">${plural(errors, "riga non è leggibile e resterà fuori", "righe non sono leggibili e resteranno fuori")}.</p>` : ""}
    <div class="tablebox"><table><thead><tr><th>Numero</th><th>Da</th><th>Per</th><th class="n">Saldo</th><th>Cosa succede</th></tr></thead><tbody>
    ${rows.map((r) => r.action === "errore"
      ? `<tr><td class="bad">Riga ${r.line}</td><td colspan="3">${esc(r.raw)}</td><td class="bad">${esc(r.error)}</td></tr>`
      : `<tr><td>${esc(r.code)}</td><td>${esc(r.buyer)}</td><td>${esc(r.recipient)}</td><td class="n">${euro(r.cents)}</td><td>${what[r.action]}${r.action === "aggiornata" ? ` (era ${euro(r.before)})` : ""}${r.notes.map((n) => `<div class="flag">${esc(n)}</div>`).join("")}</td></tr>`).join("")}
    </tbody></table></div>
    <div class="end"><button class="btn" data-close>Annulla</button><button class="btn primary" id="yes" ${plan.fileCards ? "" : "disabled"}>Importa</button></div>`, true);
  $("#yes", dialog).onclick = (e) => {
    e.target.disabled = true;
    attempt(async () => {
      dialog.close();
      const n = await call("confirmImport");
      page = "carte"; filter = "attiva"; render();
      toast(`Importazione finita: ${plural(n.nuova || 0, "carta aggiunta", "carte aggiunte")}`);
    });
  };
}

/* ---------- settings, first start, problems ---------- */

async function moveFolder() {
  await attempt(async () => {
    const dir = await call("chooseFolder");
    if (!dir) return;
    const r = await call("useFolder", dir);
    selected = null; render();
    toast(r.existed ? `Aperto il registro trovato nella cartella: ${plural(r.cards, "carta", "carte")}` : "Il registro ora è salvato nella nuova cartella");
  });
}

function backupList(backups) {
  return backups.length
    ? `<div class="tablebox"><table><tbody>${backups.map((b) => `<tr><td>${dateTime(b.at)}</td><td>${b.name.includes("importazione") ? "Prima dell'importazione" : b.name.includes("ripristino") ? "Prima del ripristino" : "Copia del giorno"}</td><td class="n"><button type="button" class="link" data-restore="${esc(b.name)}">Ripristina</button></td></tr>`).join("")}</tbody></table></div>`
    : `<p class="quiet">Non ci sono ancora copie. La prima viene creata alla prossima modifica.</p>`;
}
function wireBackups() {
  main.querySelectorAll("[data-restore]").forEach((b) => (b.onclick = () => {
    openDialog(`<h2>Tornare a questa copia?</h2><p>Il registro torna com'era in quella copia. Le modifiche fatte dopo spariscono dal registro, ma ne resta una copia di sicurezza.</p>
      <div class="end"><button class="btn" data-close>Annulla</button><button class="btn danger" id="yes">Ripristina</button></div>`);
    $("#yes", dialog).onclick = () => attempt(async () => {
      dialog.close(); await call("restoreBackup", b.dataset.restore);
      selected = null; page = "carte"; render(); toast("Copia ripristinata");
    });
  }));
}

async function renderSettings() {
  const s = state.settings;
  const backups = await call("backups");
  if (page !== "impostazioni") return;
  main.innerHTML = `<div class="scroll"><div class="sheet"><h1>Impostazioni</h1>
    <form class="block" novalidate>
      <div class="fields">
        <div><label for="s-p">Importi proposti</label><input class="input" id="s-p" name="presets" value="${s.presets.map(plainEuro).join(" ")}"></div>
        <div><label for="s-m">Mesi di validità <small>(0 = senza scadenza)</small></label><input class="input" id="s-m" name="validityMonths" inputmode="numeric" value="${s.validityMonths}"></div>
        <div class="wide"><label for="s-t">Messaggio per le carte digitali</label><textarea class="input" id="s-t" name="message">${esc(s.message)}</textarea>
        <p class="hint">L'app sostituisce {acquirente}, {destinatario}, {codice}, {importo} e {scadenza} con i dati della carta.</p></div>
        <p class="error wide" role="alert"></p></div>
      <button class="btn primary">Salva impostazioni</button></form>
    <section class="block"><h2>Carte della vecchia app</h2><p>Importa il file FileCarte.txt. Puoi rifarlo: le carte già importate non vengono duplicate.</p><button class="btn" id="import">Importa FileCarte.txt</button></section>
    <section class="block"><h2>Dove sono salvate le carte</h2><p class="path">${esc(state.dataDir)}</p><div class="row"><button class="btn" id="open">Apri cartella</button><button class="btn" id="move">Cambia cartella</button></div></section>
    <section class="block"><h2>Copie di sicurezza</h2><p>Ogni giorno in cui usi l'app viene salvata una copia del registro.</p>${backupList(backups)}</section></div></div>`;
  $("#import").onclick = importLegacy;
  $("#open").onclick = () => call("openFolder");
  $("#move").onclick = moveFolder;
  wireBackups();
  onSubmit($("form", main), async (data) => {
    await call("saveSettings", Object.fromEntries(data));
    render(); toast("Impostazioni salvate");
  });
}

async function renderSetup(dir) {
  dir ??= await call("suggestedFolder");
  main.innerHTML = `<div class="welcome"><div class="sheet"><h1>Dove salvo le carte?</h1>
    <p>Il registro resta su questo computer. Se la cartella è in OneDrive, ne hai anche una copia online.</p>
    <p class="path">${esc(dir)}</p><p class="error" role="alert"></p>
    <div class="row"><button class="btn primary" id="ok">Usa questa cartella</button><button class="btn" id="other">Scegli un'altra</button></div></div><div class="photo"></div></div>`;
  $("#ok").onclick = async () => {
    try {
      const r = await call("useFolder", dir);
      render();
      if (r.existed) toast(`Ho trovato un registro con ${plural(r.cards, "carta", "carte")}`);
    } catch (e) { $(".error", main).textContent = e.message; }
  };
  $("#other").onclick = async () => { const d = await call("chooseFolder"); if (d) renderSetup(d); };
}

function renderProblem() {
  main.innerHTML = `<div class="scroll"><div class="sheet"><h1>Il registro non si apre</h1>
    <section class="block"><p class="error">${esc(state.message)}</p><p class="path">${esc(state.dataDir)}</p>
    <p>${state.kind === "missing" ? "Controlla che OneDrive sia avviato e che la cartella non sia stata spostata, poi riprova." : "Puoi tornare a una copia di sicurezza. Il file attuale viene conservato."}</p>
    <div class="row"><button class="btn primary" id="retry">Riprova</button><button class="btn" id="move">Scegli la cartella</button></div></section>
    <section class="block"><h2>Copie di sicurezza</h2>${backupList(state.backups)}</section></div></div>`;
  $("#retry").onclick = () => attempt(async () => { await call("reload"); render(); });
  $("#move").onclick = moveFolder;
  wireBackups();
}

/* ---------- start ---------- */

document.querySelectorAll("[data-go]").forEach((b) => (b.onclick = () => {
  if (b.dataset.go === "nuova") return startNew();
  page = b.dataset.go; render();
  if (page === "carte") $("#search").focus();
}));
document.addEventListener("keydown", (e) => {
  if (state.status !== "ok" || dialog.open) return;
  if (e.key.toLowerCase() === "n" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); startNew(); }
  if (e.key === "Escape" && page !== "impostazioni") {
    if (page === "nuova" && (draft.buyer || draft.recipient || draft.amount || draft.code)) return;
    page = "carte"; query = ""; selected = null; mode = "spesa";
    $("#search").value = ""; render(); $("#search").focus();
  }
});
// Left open overnight, a card can expire: look again when the window comes back.
let seenDay = new Date().toDateString();
window.addEventListener("focus", async () => {
  if (new Date().toDateString() === seenDay) return;
  seenDay = new Date().toDateString();
  await call("state");
  if (state.status !== "ok" || page !== "carte" || dialog.open || !$(".desk")) return;
  renderList();
  if (!$("#amount")?.value) renderPane();
});
call("state").then(() => { render(); $("#search")?.focus(); });
