# Quote

> Frühe Alpha-Version. Früherer Arbeitsname: wonga.

AVA-Software für Ausschreibung, Vergabe und Abrechnung. Läuft lokal auf Windows und macOS, Oberfläche und Druck in Deutsch, Englisch und Koreanisch.

## Installer holen (ohne Entwicklungsumgebung)

Jeder Push auf `main` baut die App auf GitHub:

1. Im Repository auf **Actions** gehen, den letzten grünen Lauf von **Build** öffnen.
2. Unten unter **Artifacts** `quote-windows` (.exe/.msi) oder `quote-macos` (.dmg) laden.
3. Solange die App nicht signiert ist:
   - Windows: SmartScreen meldet einen unbekannten Herausgeber. "Weitere Informationen" und dann "Trotzdem ausführen".
   - macOS: Die App im Finder mit Rechtsklick und "Öffnen" starten, danach "Öffnen" bestätigen. Bei "beschädigt" einmal im Terminal `xattr -dr com.apple.quarantine "/Applications/Quote.app"` ausführen.

## Entwicklung in VS Code

Einmalig installieren:

| | Windows | macOS |
|---|---|---|
| Git | git-scm.com | `xcode-select --install` |
| Node.js 22 LTS | nodejs.org | nodejs.org oder `brew install node@22` |
| pnpm | `corepack enable` | `corepack enable` |
| Rust | rustup.rs (Standardauswahl, installiert die MSVC Build Tools mit) | `curl https://sh.rustup.rs -sSf \| sh` |
| WebView | WebView2 ist in Windows 10/11 enthalten | nichts nötig |

Dann:

```bash
git clone <repo-url> ava-desk
cd ava-desk
pnpm install
pnpm test          # Kern-Tests
pnpm app           # startet die Desktop-App im Entwicklungsmodus
```

`pnpm dev` startet nur die Oberfläche im Browser unter http://localhost:1420 (ohne Dateisperren, Speichern lädt herunter).

VS Code schlägt beim Öffnen die passenden Erweiterungen vor (`.vscode/extensions.json`).

## Aufbau

```
packages/core        Fachlogik in TypeScript: Datenmodell, Berechnung, OZ, Währung, Excel, LV-Prüfung
apps/desktop         Oberfläche (React) und native Hülle
  src/               Oberfläche, Übersetzungen in src/i18n
  src-tauri/         Rust: Dateisperren, atomares Speichern, Sicherungsstände
.github/workflows    Build für Windows und macOS
docs/                Architektur und Fahrplan
```

Details: [docs/ARCHITEKTUR.md](docs/ARCHITEKTUR.md), Fahrplan: [docs/ROADMAP.md](docs/ROADMAP.md).
