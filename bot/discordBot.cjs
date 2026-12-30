const { spawn } = require('node:child_process');
const ffmpegPath = require('ffmpeg-static');
process.env.FFMPEG_PATH = ffmpegPath;

const { Client, GatewayIntentBits, ChannelType } = require('discord.js');
const {
  joinVoiceChannel,
  createAudioPlayer,
  createAudioResource,
  AudioPlayerStatus,
  VoiceConnectionStatus,
  entersState,
  StreamType,
  NoSubscriberBehavior,
} = require('@discordjs/voice');
const { createClient } = require('@supabase/supabase-js');

const SUPABASE_URL = 'https://hjhuhjbjsewzgbzhodvt.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_gXgpOdoLhU8nHDnZfP9s2g_jcbWAtjW';
const CREW_AUTH_EMAIL = 'crew@soundboard.app';
const STORAGE_BUCKET = 'soundboard-media';

class SoundboardBotService {
  constructor({ onStatusChange } = {}) {
    this.onStatusChange = onStatusChange || (() => {});
    this.discord = null;
    this.supabase = null;
    this.realtimeChannel = null;
    this.isRealtimeSubscribed = false;
    this.ownerId = null;

    this.voiceConnection = null;
    this.connectedChannelId = null;
    this.connectedChannelName = null;
    this.connectedGuildId = null;

    this.audioPlayer = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Play,
      },
    });
    this.currentFfmpeg = null;
    this.playingSoundId = null;
    this.playingSoundName = null;

    this.heartbeatTimer = null;
    this.processedCmdIds = new Set();
    this.runtimeInfo = {
      running: false,
      label: 'Neaktivní (není zadán token)',
      botUsername: null,
      clientId: null,
      inviteUrl: null,
    };

    this.audioPlayer.on(AudioPlayerStatus.Idle, () => {
      this.cleanupFfmpeg();
      if (this.playingSoundId || this.playingSoundName) {
        this.playingSoundId = null;
        this.playingSoundName = null;
        this.publishBotState();
      }
    });

    this.audioPlayer.on('error', (err) => {
      console.error('[Bot Audio Error]', err.message);
      this.cleanupFfmpeg();
      this.playingSoundId = null;
      this.playingSoundName = null;
      this.publishBotState();
    });
  }

  getRuntimeInfo() {
    return this.runtimeInfo;
  }

  updateRuntime(patch) {
    this.runtimeInfo = { ...this.runtimeInfo, ...patch };
    this.onStatusChange(this.runtimeInfo);
  }

  async start({ discordBotToken, pin }) {
    await this.stop();

    if (!discordBotToken || discordBotToken === 'SEM_VLOZ_DISCORD_BOT_TOKEN') {
      this.updateRuntime({
        running: false,
        label: 'Vlož Discord Bot Token v nastavení (pokud má bot běžet u tebe)',
        inviteUrl: null,
      });
      return;
    }

    if (!pin || pin === 'SEM_VLOZ_SPOLECNY_PIN') {
      this.updateRuntime({
        running: false,
        label: 'Čeká na přihlášení společným PINem',
      });
      return;
    }

    this.updateRuntime({ running: false, label: 'Připojuji se k Supabase a Discordu...' });

    try {
      // 1. Přihlášení ke společnému Supabase účtu pomocí PINu
      this.supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
        auth: { persistSession: false },
      });

      const { data: authData, error: authErr } = await this.supabase.auth.signInWithPassword({
        email: CREW_AUTH_EMAIL,
        password: String(pin),
      });

      if (authErr || !authData?.user) {
        this.updateRuntime({ running: false, label: 'Chyba: Nesprávný PIN pro bota' });
        return;
      }
      this.ownerId = authData.user.id;

      // 2. Přihlášení Discord klienta
      this.discord = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      });

      this.discord.on('voiceStateUpdate', (oldState, newState) => {
        // Pokud někdo bota odpojil nebo přesunul ručně na Discordu
        if (this.discord?.user && newState.id === this.discord.user.id) {
          if (!newState.channelId) {
            this.connectedChannelId = null;
            this.connectedChannelName = null;
            this.stopAudio();
          } else if (newState.channel) {
            this.connectedChannelId = newState.channel.id;
            this.connectedChannelName = newState.channel.name;
          }
        }
        this.publishBotState();
      });

      this.discord.on('channelCreate', () => this.publishBotState());
      this.discord.on('channelDelete', () => this.publishBotState());
      this.discord.on('channelUpdate', () => this.publishBotState());

      await new Promise((resolve, reject) => {
        this.discord.once('clientReady', resolve);
        this.discord.login(discordBotToken).catch(reject);
      });

      const botUser = this.discord.user;
      // Oprávnění 36701184 = View Channels + Connect + Speak + Use Voice Activity
      const inviteUrl = `https://discord.com/oauth2/authorize?client_id=${botUser.id}&permissions=36701184&scope=bot`;
      const firstGuild = this.discord.guilds.cache.first();

      this.updateRuntime({
        running: true,
        botUsername: botUser.username,
        clientId: botUser.id,
        inviteUrl,
        label: firstGuild
          ? `Online jako ${botUser.username} (server: ${firstGuild.name})`
          : `Online jako ${botUser.username} – klikni na „Pozvat bota na server“`,
      });

      // 3. Odběr příkazů z webu i overlaye přes Supabase Realtime
      this.subscribeCommands();

      // 4. Zápis stavu a pravidelný heartbeat (každých 25s)
      await this.publishBotState();
      this.heartbeatTimer = setInterval(() => {
        this.publishBotState();
      }, 25000);
    } catch (err) {
      console.error('[Bot Start Error]', err);
      this.updateRuntime({
        running: false,
        label: `Chyba spuštění bota: ${err.message || 'Zkontroluj Bot Token'}`,
      });
    }
  }

  subscribeCommands() {
    if (!this.supabase) return;

    this.realtimeChannel = this.supabase
      .channel('soundboard-live')
      .on('broadcast', { event: 'bot_cmd_fast' }, ({ payload }) => {
        if (payload) this.handleCommand(payload);
      })
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'bot_commands' },
        (payload) => {
          if (payload?.new) this.handleCommand(payload.new);
        }
      )
      .subscribe((status) => {
        this.isRealtimeSubscribed = status === 'SUBSCRIBED';
      });
  }

  async handleCommand(cmd) {
    if (!cmd || !cmd.action) return;
    if (cmd.id) {
      if (this.processedCmdIds.has(cmd.id)) return;
      this.processedCmdIds.add(cmd.id);
      if (this.processedCmdIds.size > 300) {
        const oldest = this.processedCmdIds.values().next().value;
        this.processedCmdIds.delete(oldest);
      }
    }

    try {
      switch (cmd.action) {
        case 'join':
          if (cmd.channel_id) {
            await this.joinChannel(cmd.channel_id);
          }
          break;
        case 'leave':
          this.leaveChannel();
          await this.publishBotState();
          break;
        case 'stop':
          this.stopAudio();
          await this.publishBotState();
          break;
        case 'play':
          await this.playSoundFromStorage(cmd);
          break;
        case 'refresh_channels':
          await this.publishBotState();
          break;
      }
    } catch (err) {
      console.error('[Bot Command Error]', cmd.action, err.message);
    }
  }

  collectVoiceChannels() {
    if (!this.discord) return { guildName: null, channels: [] };
    const channels = [];
    let guildName = null;

    for (const guild of this.discord.guilds.cache.values()) {
      if (!guildName) guildName = guild.name;
      for (const ch of guild.channels.cache.values()) {
        if (ch.type === ChannelType.GuildVoice || ch.type === ChannelType.GuildStageVoice) {
          const humans = ch.members
            ? ch.members.filter((m) => !m.user.bot).size
            : 0;
          channels.push({
            id: ch.id,
            guildId: guild.id,
            name: this.discord.guilds.cache.size > 1 ? `${guild.name} / ${ch.name}` : ch.name,
            rawName: ch.name,
            userCount: humans,
            position: ch.rawPosition ?? 0,
          });
        }
      }
    }

    channels.sort((a, b) => b.userCount - a.userCount || a.position - b.position);
    return { guildName, channels };
  }

  async joinChannel(channelId) {
    if (!this.discord) return false;
    const channel = await this.discord.channels.fetch(channelId).catch(() => null);
    if (!channel || !channel.guild) return false;

    this.voiceConnection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: true,
      selfMute: false,
    });

    this.voiceConnection.subscribe(this.audioPlayer);
    await entersState(this.voiceConnection, VoiceConnectionStatus.Ready, 8000);

    this.connectedChannelId = channel.id;
    this.connectedChannelName = channel.name;
    this.connectedGuildId = channel.guild.id;
    await this.publishBotState();
    return true;
  }

  leaveChannel() {
    this.stopAudio();
    if (this.voiceConnection) {
      try {
        this.voiceConnection.destroy();
      } catch {}
      this.voiceConnection = null;
    }
    this.connectedChannelId = null;
    this.connectedChannelName = null;
    this.connectedGuildId = null;
  }

  async playSoundFromStorage(cmd) {
    if (!cmd.audio_path || !this.supabase) return;

    // Pokud bot ještě nesedí v žádném voice kanálu, připojíme ho do zvoleného nebo obsazeného kanálu
    if (!this.voiceConnection || !this.connectedChannelId) {
      let targetChannelId = cmd.channel_id;
      if (!targetChannelId) {
        const { channels } = this.collectVoiceChannels();
        const active = channels.find((c) => c.userCount > 0) || channels[0];
        targetChannelId = active?.id || null;
      }
      if (!targetChannelId) return;
      const joined = await this.joinChannel(targetChannelId);
      if (!joined) return;
    }

    const { data, error } = await this.supabase.storage
      .from(STORAGE_BUCKET)
      .createSignedUrl(cmd.audio_path, 600);

    if (error || !data?.signedUrl) {
      console.error('[Bot Storage Error]', error);
      return;
    }

    // Zastavíme předchozí zvuk, pokud ještě dohrává
    this.cleanupFfmpeg();

    // Streamování přes přibalený ffmpeg-static přímo do 48kHz stereo PCM s jemným limiterem
    const ff = spawn(
      ffmpegPath,
      [
        '-nostdin',
        '-reconnect', '1',
        '-reconnect_streamed', '1',
        '-reconnect_delay_max', '3',
        '-i', data.signedUrl,
        '-vn',
        '-af', 'alimiter=limit=0.95:attack=5:release=50',
        '-f', 's16le',
        '-ar', '48000',
        '-ac', '2',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
    );

    this.currentFfmpeg = ff;
    const resource = createAudioResource(ff.stdout, {
      inputType: StreamType.Raw,
    });

    this.playingSoundId = cmd.sound_id || null;
    this.playingSoundName = cmd.sound_name || 'Zvuk';
    this.audioPlayer.play(resource);
    await this.publishBotState();
  }

  stopAudio() {
    this.cleanupFfmpeg();
    try {
      this.audioPlayer.stop(true);
    } catch {}
    this.playingSoundId = null;
    this.playingSoundName = null;
  }

  cleanupFfmpeg() {
    if (this.currentFfmpeg) {
      try {
        this.currentFfmpeg.kill('SIGKILL');
      } catch {}
      this.currentFfmpeg = null;
    }
  }

  async publishBotState(forceOffline = false) {
    if (!this.supabase || !this.ownerId) return;
    const { guildName, channels } = this.collectVoiceChannels();

    const stateRow = {
      owner_id: this.ownerId,
      is_online: !forceOffline && Boolean(this.discord?.isReady()),
      guild_name: guildName,
      connected_channel_id: forceOffline ? null : this.connectedChannelId,
      connected_channel_name: forceOffline ? null : this.connectedChannelName,
      available_channels: channels.map((c) => ({
        id: c.id,
        name: c.name,
        userCount: c.userCount,
      })),
      playing_sound_id: forceOffline ? null : this.playingSoundId,
      playing_sound_name: forceOffline ? null : this.playingSoundName,
      last_heartbeat: new Date().toISOString(),
    };

    if (this.realtimeChannel && this.isRealtimeSubscribed) {
      this.realtimeChannel.send({
        type: 'broadcast',
        event: 'bot_state_fast',
        payload: stateRow,
      });
    }

    await this.supabase
      .from('bot_state')
      .upsert(stateRow, { onConflict: 'owner_id' });
  }

  async stop() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.leaveChannel();
    await this.publishBotState(true).catch(() => {});

    if (this.realtimeChannel && this.supabase) {
      try {
        await this.supabase.removeChannel(this.realtimeChannel);
      } catch {}
      this.realtimeChannel = null;
    }

    if (this.discord) {
      try {
        this.discord.destroy();
      } catch {}
      this.discord = null;
    }
  }
}

module.exports = { SoundboardBotService };
