require('dotenv').config();
const { SoundboardBotService } = require('./discordBot.cjs');

const token = process.env.DISCORD_BOT_TOKEN;
const pin = process.env.SOUNDBOARD_PIN;

if (!token || token === 'SEM_VLOZ_DISCORD_BOT_TOKEN') {
  console.error('Chybí DISCORD_BOT_TOKEN v souboru .env!');
  process.exit(1);
}

if (!pin || pin === 'SEM_VLOZ_SPOLECNY_PIN') {
  console.error('Chybí SOUNDBOARD_PIN v souboru .env!');
  process.exit(1);
}

const bot = new SoundboardBotService({
  onStatusChange: (info) => console.log(`[Soundboard Bot] ${info.label}`),
});

bot.start({ discordBotToken: token, pin });

process.on('SIGINT', async () => {
  console.log('\nUkončuji Discord Bota...');
  await bot.stop();
  process.exit(0);
});
