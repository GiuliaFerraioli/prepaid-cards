// Amounts are whole cents everywhere; text is parsed and formatted only here.
// Loaded by both the main process (require) and the window (script tag).
(function (root) {
  // Accepts 50 | 4,5 | 155.50 | 1.550 | 1.550,50. Returns cents, or null.
  function parse(text) {
    const s = String(text ?? "").replace(/[€\s]/g, "");
    let m;
    if ((m = /^(\d+)(?:[.,](\d{1,2}))?$/.exec(s))) return cents(m[1], m[2]);
    if ((m = /^([1-9]\d{0,2}(?:\.\d{3})+)(?:,(\d{1,2}))?$/.exec(s))) return cents(m[1].replace(/\./g, ""), m[2]);
    return null;
  }
  function cents(whole, dec) {
    const c = Number(whole) * 100 + Number((dec || "").padEnd(2, "0"));
    return Number.isSafeInteger(c) ? c : null;
  }
  function format(c) {
    const a = Math.abs(c);
    const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+$)/g, ".");
    const dec = a % 100 ? "," + String(a % 100).padStart(2, "0") : "";
    return (c < 0 ? "\u2212" : "") + whole + dec + "\u00a0€";
  }
  const api = { parse, format };
  if (typeof module !== "undefined") module.exports = api;
  else root.Money = api;
})(globalThis);
