# Carte Regalo

Gift card register for Ristorante Carlo Ferraioli. Windows desktop app (Electron), Italian interface, works offline on one computer.

- `npm start` runs it, `npm test` checks the money, code and import logic, `npm run test:app` drives the real app with made-up cards.
- `npm run dist` builds the Windows installer into `dist/` (works from a Mac).

## Where the data lives

- `Carte Regalo/carte.json` in OneDrive (or the folder chosen at first start): the register. Amounts are whole cents and a balance is the sum of the card's movements; nothing is overwritten.
- `Carte Regalo/Backup/`: one copy per day of use, plus one before every import or restore. The last 90 are kept.
- A second copy of the register stays in the app's own folder on the PC.

Customer data must never go into this repository; `.gitignore` excludes the register and `FileCarte*.txt`.

## Codes

Digital codes look like `MR-7K4PX`: recipient's initials, four random characters, one check character. Only codes present in the register are valid.
