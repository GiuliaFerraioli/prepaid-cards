// Reads FileCarte.txt from the old Unity app: code|amount|from|for|dd/mm/yyyy hh:mm
const { normalize } = require("./codes");

function decode(buffer) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return new TextDecoder("windows-1252").decode(buffer);
  }
}

function parseDate(text) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2})[:.](\d{2})(?::\d{2})?)?$/.exec(text.trim());
  if (!m) return null;
  const [d, mo, y, h, mi] = [m[1], m[2], m[3], m[4] || 0, m[5] || 0].map(Number);
  const date = new Date(y, mo - 1, d, h, mi);
  return date.getDate() === d && date.getMonth() === mo - 1 && h < 24 && mi < 60 ? date : null;
}

function parse(text) {
  const rows = [];
  text.replace(/^\ufeff/, "").split(/\r\n|\n|\r/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const row = { line: i + 1, raw, notes: [] };
    rows.push(row);
    const parts = raw.split("|").map((p) => p.trim());
    if (parts.length !== 5) return void (row.error = "La riga non ha i 5 campi previsti");
    const [code, amount, buyer, recipient, date] = parts;
    row.code = normalize(code);
    if (!row.code) return void (row.error = "Manca il numero della carta");
    if (!/^\d+([.,]\d+)?$/.test(amount)) return void (row.error = `Importo non leggibile: "${amount}"`);
    // The old app stored a plain number, so any separator is a decimal one.
    row.cents = Math.round(Number(amount.replace(",", ".")) * 100);
    if (/[.,]\d{3,}$/.test(amount)) row.notes.push(`Importo scritto "${amount}": controlla`);
    if (row.cents > 200000) row.notes.push("Importo molto alto: controlla");
    row.buyer = buyer;
    row.recipient = recipient;
    const when = parseDate(date);
    if (when) row.createdAt = when.toISOString();
    else row.notes.push(`Data non leggibile: "${date}"`);
  });
  return rows;
}

module.exports = { decode, parse };
