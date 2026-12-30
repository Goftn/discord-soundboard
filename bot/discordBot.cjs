const { spawn } = require('node:child_process');
const { PassThrough } = require('node:stream');
const { performance } = require('node:perf_hooks');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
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

// Parametry real-time 48kHz 16-bit stereo PCM mixeru (20ms rámec)
const FRAME_MS = 20;
const SAMPLES_PER_FRAME = 960 * 2; // 960 stereo vzorků = 1920 Int16 hodnot
const BYTES_PER_FRAME = SAMPLES_PER_FRAME * 2; // 3840 bajtů
const MAX_CONCURRENT_TRACKS = 12;
const IDLE_WARM_TICKS = 25; // 500ms ticha po dohrání udrží stream zahřátý pro rychlé spamování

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

    // Vícestopý mixer + lokální cache stažených zvuků pro okamžité opakované spouštění
    this.tracks = [];
    this.mixerStream = null;
    this.mixerTimer = null;
    this.nextFrameTime = 0;
    this.idleTicks = 0;
    this.mixAccumulator = new Int32Array(SAMPLES_PER_FRAME);

    this.cacheDir = path.join(os.tmpdir(), 'pepegy-soundboard-cache');
    this.inflightDownloads = new Map();
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
    } catch {}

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
      if (this.tracks.length === 0 && (this.playingSoundId || this.playingSoundName)) {
        this.playingSoundId = null;
        this.playingSoundName = null;
        this.publishBotState();
      }
    });

    this.audioPlayer.on('error', (err) => {
      console.error('[Bot Audio Error]', err.message);
      this.stopAudio();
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

      this.discord = new Client({
        intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
      });

      this.discord.on('voiceStateUpdate', (_oldState, newState) => {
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

      this.subscribeCommands();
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
      if (this.processedCmdIds.size > 400) {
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

  async ensureCachedAudioFile(audioPath) {
    const ext = path.extname(audioPath) || '.wav';
    const hash = crypto.createHash('sha1').update(audioPath).digest('hex');
    const localFile = path.join(this.cacheDir, `${hash}${ext}`);

    if (fs.existsSync(localFile)) {
      try {
        const st = fs.statSync(localFile);
        if (st.size > 44) return localFile;
      } catch {}
    }

    if (this.inflightDownloads.has(audioPath)) {
      return await this.inflightDownloads.get(audioPath);
    }

    const dlPromise = (async () => {
      const { data, error } = await this.supabase.storage
        .from(STORAGE_BUCKET)
        .download(audioPath);

      if (error || !data) {
        throw new Error(error?.message || 'Stažení zvuku selhalo');
      }

      const buf = Buffer.from(await data.arrayBuffer());
      const tmpFile = `${localFile}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpFile, buf);
      fs.renameSync(tmpFile, localFile);
      return localFile;
    })();

    this.inflightDownloads.set(audioPath, dlPromise);
    try {
      return await dlPromise;
    } finally {
      this.inflightDownloads.delete(audioPath);
    }
  }

  async playSoundFromStorage(cmd) {
    if (!cmd.audio_path || !this.supabase) return;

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

    const localFile = await this.ensureCachedAudioFile(cmd.audio_path);

    // Při překročení limitu souběžných vrstev uvolníme nejstarší stopu
    if (this.tracks.length >= MAX_CONCURRENT_TRACKS) {
      const oldest = this.tracks.shift();
      this.destroyTrack(oldest);
    }

    const rawVol = typeof cmd.volume === 'number' ? cmd.volume : Number(cmd.volume) || 100;
    const gain = Math.max(0.05, Math.min(2.0, rawVol / 100));

    const track = this.spawnPcmTrack(localFile, {
      soundId: cmd.sound_id || null,
      soundName: cmd.sound_name || 'Zvuk',
      gain,
    });

    this.tracks.push(track);
    this.idleTicks = 0;
    this.refreshPlayingLabel();
    this.ensureMixerRunning();
    await this.publishBotState();
  }

  spawnPcmTrack(localFile, meta) {
    const ff = spawn(
      ffmpegPath,
      [
        '-nostdin',
        '-i', localFile,
        '-vn',
        '-f', 's16le',
        '-ar', '48000',
        '-ac', '2',
        'pipe:1',
      ],
      { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
    );

    const track = {
      ff,
      soundId: meta.soundId,
      soundName: meta.soundName,
      gain: typeof meta.gain === 'number' ? meta.gain : 1.0,
      chunks: [],
      chunkOffset: 0,
      availableBytes: 0,
      paused: false,
      started: false,
      ended: false,
    };

    ff.stdout.on('data', (chunk) => {
      track.chunks.push(chunk);
      track.availableBytes += chunk.length;
      // Řízení paměti u dlouhých písniček (drží max ~1.5s dopředu v RAM)
      if (!track.paused && track.availableBytes > BYTES_PER_FRAME * 75) {
        track.paused = true;
        ff.stdout.pause();
      }
    });

    const markEnded = () => {
      track.ended = true;
    };
    ff.stdout.on('end', markEnded);
    ff.stdout.on('close', markEnded);
    ff.on('close', markEnded);
    ff.on('error', markEnded);

    return track;
  }

  mixTrackIntoAccumulator(track, acc) {
    // Počkáme na první plný 20ms rámec, aby začátek neškobrtl
    if (!track.started) {
      if (track.availableBytes < BYTES_PER_FRAME && !track.ended) {
        return true;
      }
      track.started = true;
    }

    // Zarovnání na celé 4bajtové stereo vzorky
    const toRead = Math.min(BYTES_PER_FRAME, track.availableBytes - (track.availableBytes % 4));
    let sampleIdx = 0;
    let remaining = toRead;

    while (remaining > 0 && track.chunks.length > 0) {
      const head = track.chunks[0];
      const availInHead = head.length - track.chunkOffset;
      const take = Math.min(remaining, availInHead);

      const g = track.gain;
      for (let b = 0; b < take; b += 2) {
        acc[sampleIdx++] += Math.round(head.readInt16LE(track.chunkOffset + b) * g);
      }

      track.chunkOffset += take;
      track.availableBytes -= take;
      remaining -= take;

      if (track.chunkOffset >= head.length) {
        track.chunks.shift();
        track.chunkOffset = 0;
      }
    }

    if (track.paused && track.availableBytes < BYTES_PER_FRAME * 35) {
      track.paused = false;
      try {
        track.ff.stdout.resume();
      } catch {}
    }

    if (track.ended && track.availableBytes < 4) {
      this.destroyTrack(track);
      return false;
    }
    return true;
  }

  ensureMixerRunning() {
    if (this.mixerTimer && this.mixerStream && !this.mixerStream.destroyed) {
      return;
    }

    this.mixerStream = new PassThrough({ highWaterMark: BYTES_PER_FRAME * 12 });
    const resource = createAudioResource(this.mixerStream, {
      inputType: StreamType.Raw,
    });
    this.audioPlayer.play(resource);
    this.nextFrameTime = performance.now() + FRAME_MS;

    const tick = () => {
      if (!this.mixerStream || this.mixerStream.destroyed) {
        this.mixerTimer = null;
        return;
      }

      const prevCount = this.tracks.length;
      const acc = this.mixAccumulator;
      acc.fill(0);

      for (let i = this.tracks.length - 1; i >= 0; i--) {
        const alive = this.mixTrackIntoAccumulator(this.tracks[i], acc);
        if (!alive) {
          this.tracks.splice(i, 1);
        }
      }

      if (this.tracks.length !== prevCount) {
        this.refreshPlayingLabel();
        this.publishBotState().catch(() => {});
      }

      const outBuf = Buffer.allocUnsafe(BYTES_PER_FRAME);
      if (prevCount === 0 && this.tracks.length === 0) {
        outBuf.fill(0);
        this.idleTicks++;
      } else {
        this.idleTicks = 0;
        // Převod součtu Int32 -> Int16 s plynulým soft-knee limiterem při překryvu více zvuků
        const knee = 24000;
        const ceiling = 32650;
        const span = ceiling - knee;

        for (let s = 0; s < SAMPLES_PER_FRAME; s++) {
          let val = acc[s];
          const abs = val < 0 ? -val : val;
          if (abs > knee) {
            const sign = val < 0 ? -1 : 1;
            val = Math.round(sign * (knee + span * Math.tanh((abs - knee) / span)));
          }
          outBuf.writeInt16LE(val, s * 2);
        }
      }

      this.mixerStream.write(outBuf);

      if (this.tracks.length === 0 && this.idleTicks >= IDLE_WARM_TICKS) {
        const s = this.mixerStream;
        this.mixerStream = null;
        this.mixerTimer = null;
        try {
          s.end();
        } catch {}
        return;
      }

      this.nextFrameTime += FRAME_MS;
      const now = performance.now();
      if (this.nextFrameTime < now - FRAME_MS * 3) {
        this.nextFrameTime = now + FRAME_MS;
      }
      const delay = Math.max(1, Math.round(this.nextFrameTime - now));
      this.mixerTimer = setTimeout(tick, delay);
    };

    this.mixerTimer = setTimeout(tick, FRAME_MS);
  }

  refreshPlayingLabel() {
    if (this.tracks.length === 0) {
      this.playingSoundId = null;
      this.playingSoundName = null;
      return;
    }
    const latest = this.tracks[this.tracks.length - 1];
    this.playingSoundId = latest.soundId;
    this.playingSoundName =
      this.tracks.length > 1
        ? `${latest.soundName} (+${this.tracks.length - 1} souběžně)`
        : latest.soundName;
  }

  destroyTrack(track) {
    if (!track) return;
    if (track.ff) {
      try {
        track.ff.kill('SIGKILL');
      } catch {}
      track.ff = null;
    }
    track.chunks = [];
    track.availableBytes = 0;
  }

  stopAudio() {
    if (this.mixerTimer) {
      clearTimeout(this.mixerTimer);
      this.mixerTimer = null;
    }
    for (const track of this.tracks) {
      this.destroyTrack(track);
    }
    this.tracks = [];
    this.idleTicks = 0;

    if (this.mixerStream) {
      try {
        this.mixerStream.destroy();
      } catch {}
      this.mixerStream = null;
    }

    try {
      this.audioPlayer.stop(true);
    } catch {}
    this.playingSoundId = null;
    this.playingSoundName = null;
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
      this.isRealtimeSubscribed = false;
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
