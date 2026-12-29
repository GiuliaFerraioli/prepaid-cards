// Draws the picture the customer receives. Returns a PNG data URL.
async function drawCardImage(card) {
  const W = 1080, H = 1600, SEA = 950;
  const canvas = document.createElement("canvas");
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext("2d");
  const photo = new Image();
  photo.src = "img/porto.webp";
  await Promise.all([photo.decode(), document.fonts.load("500 90px Fraunces"), document.fonts.load("600 40px Archivo")]);

  const fit = (text, font, size, max, min = 30) => {
    let s = size;
    do g.font = font.replace("$", s); while (g.measureText(text).width > max && (s -= 2) > min);
    let t = text;
    while (g.measureText(t).width > max && t.length > 2) t = t.slice(0, -2).trimEnd() + "…";
    return t;
  };

  g.fillStyle = "#0a3244"; g.fillRect(0, 0, W, H);
  const scale = W / photo.width;
  g.drawImage(photo, 0, 20 / scale, photo.width, SEA / scale, 0, 0, W, SEA);

  const x = 80, max = W - x * 2;
  g.fillStyle = "#fff"; g.textBaseline = "alphabetic";
  g.font = "500 60px Fraunces"; g.fillText("Carta regalo", x, 1056);
  const amount = Money.format(card.initial);
  g.font = "500 60px Fraunces"; g.textAlign = "right"; g.fillText(amount, W - x, 1056); g.textAlign = "left";

  g.fillStyle = "#d8edf6";
  g.fillText(fit(`Per ${card.recipient}`, "500 $px Archivo", 40, max), x, 1122);
  g.fillText(fit(`Da parte di ${card.buyer}`, "400 $px Archivo", 34, max), x, 1172);

  g.fillStyle = "#fff";
  g.beginPath(); g.roundRect(x, 1216, max, 168, 16); g.fill();
  g.fillStyle = "#0a3244"; g.textAlign = "center";
  g.letterSpacing = "8px"; g.font = "700 104px Archivo"; g.fillText(card.code, W / 2 + 4, 1337); g.letterSpacing = "0px";

  g.textAlign = "left"; g.fillStyle = "#d8edf6"; g.font = "400 32px Archivo";
  g.fillText("Mostra questo codice al ristorante, al momento del conto.", x, 1440);
  if (card.expiresAt) g.fillText(`Valida fino al ${card.expiresAt.split("-").reverse().join("/")}.`, x, 1482);
  g.fillStyle = "#fff"; g.font = "600 32px Archivo";
  g.fillText("Ristorante Carlo Ferraioli, Via R. Paolucci 79, Pescara", x, 1544);
  return canvas.toDataURL("image/png");
}
