# 🎛️ Discord Soundboard + Herní Kruhový Overlay

Sdílený **Discord Soundboard** bez omezení délky nahrávek pro partu kamarádů. Obsahuje:

- 🌐 **Webovou stránku** (běží online přes GitHub Pages – bez nutnosti cokoliv instalovat)
- ✂️ **Ořez nahrávek přímo na zvukové křivce** – posuvné úchyty začátku i konce přímo na waveformu + záznam z mikrofonu
- 🔊 **Automatické srovnání hlasitosti + individuální posuvník hlasitosti (5 % – 200 %)** u každého zvuku
- 🔁 **Vícestopé překrývání zvuků (Polyfonní mixer)** – můžeš pouštět více zvuků přes sebe nebo rychle spamovat stejný zvuk po sobě
- 🤖 **Discord Bota** – tlačítka **Připojit bota**, **Odpojit bota** a **⏹ STOP** přímo na webu i v aplikaci
- 🎮 **Herní kruhový Overlay (Desktop aplikace pro Windows)** – podržením klávesové zkratky vyskočí uprostřed hry kruhové menu:
  - **1. strana = tvoje ⭐ Oblíbené zvuky**
  - **Kolečko myši** = přepínání dalších stránek všech zvuků
  - **Střed kruhu** = Zrušit (nic se nepřehraje)
  - **Puštění klávesy** = okamžitě přehraje zvuk pod myší přes bota do Discord hovoru
  - **STOP zkratka** = okamžitě utne právě hrající zvuk
- 🔒 **Ochrana společným PINem** – nikdo cizí bez PINu zvuky neuvidí, nenahraje ani nespustí bota

---

## 1️⃣ Používání přes Web (pro kamarády – bez instalace)

1. Otevři webovou adresu Soundboardu:  
   👉 **[https://goftn.github.io/discord-soundboard/](https://goftn.github.io/discord-soundboard/)**
2. Zadej svoji **přezdívku** (podle ní se ukládají tvoje ⭐ Oblíbené zvuky) a **společný PIN** (pošle ti ho admin na Discordu).
3. V horní liště vyber váš hlasový kanál a klikni na **🔌 Připojit bota** (nebo rovnou klikni na zvuk – pokud bot ještě není v kanálu, automaticky skočí do kanálu, kde zrovna sedíte).
4. Kliknutím na **➕ Nahrát zvuk** můžeš nahrát libovolně dlouhý zvuk (MP3, WAV, OGG, M4A...) nebo ho nahrát rovnou z mikrofonu, **oříznout začátek/konec**, přidat emoji nebo fotku a uložit.

> **Poznámka:** Aby byl Discord Bot online, musí běžet desktopová aplikace (nebo `npm run bot`) aspoň na jednom PC (typicky u zakladatele), případně na serveru.

---

## 2️⃣ Instalace Desktop aplikace s Herním Overlayem (Windows)

Pokud chceš během hraní používat **globální klávesové zkratky (Hotkeys) a kruhový overlay přes hru**, máš dvě možnosti:

### Varianta A: Nejjednodušší – hotová `.exe` složka (bez instalace Node.js)
1. Stáhni si hotový ZIP balíček z **[GitHub Releases (Pepegy-Soundboard-Windows-x64.zip)](https://github.com/Goftn/discord-soundboard/releases/latest)**.
2. **Rozbal celý ZIP do libovolné složky** (např. na Plochu nebo do Dokumentů).
3. Ve složce spusť **`Pepegy Soundboard.exe`**.
4. Zadej svoji **přezdívku** a **společný PIN** (pole *Discord Bot Token* v nastavení nech prázdné – bot už běží u admina).

---

### Varianta B: Ze zdrojového kódu (s Node.js)
Pokud si chceš spouštět nebo upravovat přímo zdrojový kód:
1. Nainstaluj **[Node.js (LTS verze 20 nebo 22+)](https://nodejs.org/)**.
2. Stáhni repozitář (`git clone https://github.com/Goftn/discord-soundboard.git` nebo přes `Code -> Download ZIP`).
3. Při prvním spuštění dvakrát klikni na **`Start-Soundboard.bat`** (a od dalšího spuštění klidně na tichý **`Spustit-Bez-Terminalu.vbs`**).
3. V aplikaci zadej svoji **přezdívku** a **společný PIN**.
4. Vpravo nahoře klikni na **⚙️ Hotkeys & Bot** a nastav si klávesové zkratky podle sebe:
   - Výchozí zkratka pro kruhový Soundboard (podržení): **`Ctrl + CapsLock`**
   - Výchozí zkratka pro okamžitý STOP všech zvuků: **`F9`**
   - *(Kamarádi nemusí v nastavení vyplňovat Discord Bot Token – ten vyplňuje jen ten, u koho na PC běží samotný bot!)*

### 💡 Tip pro hry (aby se kruh vykreslil přes hru)
V nastavení grafiky ve hře měj zapnutý režim **Okno bez okrajů (`Borderless Windowed`)** místo starého exkluzivního fullscreenu. Díky tomu Windows vykreslí průhledný kruh okamžitě nad hrou bez rizika konfliktů s anti-cheaty (Vanguard, EAC, Faceit).

---

## 3️⃣ Konfigurace pro provozovatele Discord Bota (`.env`)

Pokud chceš, aby samotný Discord Bot běžel na tvém PC (nebo na VPS serveru 24/7):

1. Zkopíruj soubor `.env.example` a přejmenuj kopii na `.env` *(soubor `.env` je v `.gitignore`, takže se tvůj tajný token nikdy nenahraje na GitHub)*.
2. Vyplň do `.env` (nebo přímo v aplikaci přes tlačítko **⚙️ Hotkeys & Bot**):
   ```env
   DISCORD_BOT_TOKEN=tvuj_tajny_token_z_discord_developer_portalu
   SOUNDBOARD_PIN=vas_spolecny_pin
   ```
3. Chceš-li bota spustit samostatně na serveru bez grafického okna (např. přes PM2 na VPS), stačí spustit:
   ```bash
   npm install
   npm run bot
   ```
