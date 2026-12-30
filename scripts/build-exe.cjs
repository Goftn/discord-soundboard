const path = require('node:path');
const fs = require('node:fs');
const { packager } = require('@electron/packager');

async function buildPortableExe() {
  const rootDir = path.resolve(__dirname, '..');
  const outDir = path.join(rootDir, 'release');

  console.log('Balím přenosnou Windows .exe aplikaci (bez .env a bez vývojových nástrojů)...');

  const appPaths = await packager({
    dir: rootDir,
    name: 'Pepegy Soundboard',
    executableName: 'Pepegy Soundboard',
    platform: 'win32',
    arch: 'x64',
    out: outDir,
    overwrite: true,
    asar: false,
    prune: true,
    ignore: [
      /^\/\.env($|\.)/,
      /^\/\.git($|\/)/,
      /^\/\.github($|\/)/,
      /^\/release($|\/)/,
      /^\/scripts($|\/)/,
      /^\/src($|\/)/,
      /^\/index\.html$/,
      /^\/overlay\.html$/,
      /^\/vite\.config\.mjs$/,
      /^\/Start-Soundboard\.bat$/,
      /^\/Spustit-Bez-Terminalu\.vbs$/,
      /^\/config\.local\.json$/,
    ],
  });

  const builtFolder = appPaths[0];
  if (!builtFolder) {
    throw new Error('Balení selhalo – výstupní složka nebyla vytvořena.');
  }

  // Bezpečnostní pojistka: ujistíme se, že v balíčku není žádný .env soubor
  const leakedEnv = path.join(builtFolder, 'resources', 'app', '.env');
  if (fs.existsSync(leakedEnv)) {
    fs.rmSync(leakedEnv, { force: true });
    throw new Error('Bezpečnostní chyba: .env byl detekován a smazán!');
  }

  // Promazání prebuildů pro Linux/macOS u uiohook-napi pro menší velikost ZIPu
  const prebuildsDir = path.join(
    builtFolder,
    'resources',
    'app',
    'node_modules',
    'uiohook-napi',
    'prebuilds'
  );
  if (fs.existsSync(prebuildsDir)) {
    for (const entry of fs.readdirSync(prebuildsDir)) {
      if (!entry.startsWith('win32-')) {
        fs.rmSync(path.join(prebuildsDir, entry), { recursive: true, force: true });
      }
    }
  }

  // Krátký návod přímo ve složce u .exe souboru pro kamarády
  const quickGuide = [
    '====================================================',
    '  PEPEGY DISCORD SOUNDBOARD + HERNÍ KRUHOVÝ OVERLAY',
    '====================================================',
    '',
    '1. Spusť soubor "Pepegy Soundboard.exe" (žádná instalace není potřeba).',
    '2. Zadej svoji přezdívku a společný PIN od Honzy.',
    '3. Vpravo nahoře klikni na "Hotkeys & Bot" a nastav si vlastní klávesy:',
    '   - Výchozí pro kruhový overlay ve hře (podržení): Ctrl + CapsLock',
    '   - Výchozí pro okamžitý STOP všech zvuků: F9',
    '   (Pole "Discord Bot Token" nech prázdné – bot už běží u Honzy!)',
    '4. Ve hrách měj zapnutý režim "Okno bez okrajů" (Borderless Windowed),',
    '   aby se kruh vykreslil přímo nad hrou.',
    '5. Když okno zavřeš křížkem, aplikace běží tiše v liště u hodin (System Tray).',
    '',
  ].join('\r\n');

  fs.writeFileSync(path.join(builtFolder, 'JAK-SPUSTIT.txt'), quickGuide, 'utf8');
  console.log('Hotovo! Složka vytvořena v:', builtFolder);
}

buildPortableExe().catch((err) => {
  console.error(err);
  process.exit(1);
});
