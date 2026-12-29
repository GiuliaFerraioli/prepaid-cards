const { randomInt } = require("node:crypto");

// No 0/O or 1/I/L. 31 is prime, so the weighted check character catches every
// single wrong character and every swap inside the random part.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
const RANDOM_LENGTH = 4;

const plain = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();

function initials(name) {
  const words = plain(name).replace(/[^A-Z\s-]/g, "").split(/[\s-]+/).filter(Boolean);
  if (!words.length) return "CF";
  if (words.length === 1) return (words[0] + "X").slice(0, 2);
  return words[0][0] + words[words.length - 1][0];
}

function checkChar(body) {
  let sum = 0;
  [...body].forEach((ch, i) => {
    const v = ALPHABET.indexOf(ch);
    sum += (i + 1) * (v >= 0 ? v : ch.charCodeAt(0));
  });
  return ALPHABET[sum % ALPHABET.length];
}

function generate(name, isTaken) {
  for (let n = 0; n < 1000; n++) {
    let body = initials(name);
    for (let i = 0; i < RANDOM_LENGTH; i++) body += ALPHABET[randomInt(ALPHABET.length)];
    const code = `${body.slice(0, 2)}-${body.slice(2)}${checkChar(body)}`;
    if (!isTaken(code)) return code;
  }
  throw new Error("Non riesco a generare un codice libero.");
}

// The form used to compare codes: spaces, dashes and case ignored, leading
// zeros of physical cards dropped, lookalike letters folded together.
function normalize(code) {
  const s = plain(code).replace(/[^A-Z0-9]/g, "");
  if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/, "");
  return s.replace(/O/g, "0").replace(/[IL]/g, "1");
}

const looksDigital = (code) => /^[A-Z]{2}[A-Z0-9]{5}$/.test(plain(code).replace(/[^A-Z0-9]/g, ""));

function isWellFormed(code) {
  const s = plain(code).replace(/[^A-Z0-9]/g, "");
  return looksDigital(s) && checkChar(s.slice(0, 6)) === s[6];
}

module.exports = { ALPHABET, initials, generate, normalize, looksDigital, isWellFormed };
