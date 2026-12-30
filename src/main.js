import { createClient } from '@supabase/supabase-js';
import {
  SUPABASE_URL,
  SUPABASE_PUBLISHABLE_KEY,
  CREW_AUTH_EMAIL,
  STORAGE_BUCKET,
} from './config.js';
import {
  decodeAudioBlob,
  computeWaveformPeaks,
  trimAndNormalizeToWav,
  formatDuration,
} from './audioUtils.js';

const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const isDesktop = Boolean(window.electronAPI?.isDesktop);

// Stav aplikace
let currentUser = null;
let nickname = localStorage.getItem('sb_nickname') || 'Kamarád';
let sounds = [];
let favoriteIds = new Set();
let imageUrlCache = new Map(); // image_path -> signedUrl
let activeFilter = 'all';
let searchQuery = '';
let openVolumeCardId = null;
let botState = null;
let liveChannel = null;
let isLiveSubscribed = false;
const activePreviewAudios = new Set();

// Stav nahrávání a ořezu (Upload modal)
let decodedUploadBuffer = null;
let waveformPeaks = null;
let trimStartRatio = 0;
let trimEndRatio = 1;
let trimStartSec = 0;
let trimEndSec = 0;
let trimPreviewCtx = null;
let trimPreviewSource = null;
let trimPreviewStartedAt = 0;
let trimPreviewRaf = null;
let rawImageBitmap = null;
let imgCropZoom = 1;
let imgCropPanX = 0;
let imgCropPanY = 0;
let mediaRecorder = null;
let recordedChunks = [];

// DOM elementy
const authScreen = document.getElementById('auth-screen');
const appScreen = document.getElementById('app-screen');
const authForm = document.getElementById('auth-form');
const nicknameInput = document.getElementById('nickname-input');
const pinInput = document.getElementById('pin-input');
const authError = document.getElementById('auth-error');
const authSubmitBtn = document.getElementById('auth-submit-btn');

const currentNicknameEl = document.getElementById('current-nickname');
const changeNickBtn = document.getElementById('change-nick-btn');
const botStatusDot = document.getElementById('bot-status-dot');
const botStatusText = document.getElementById('bot-status-text');
const voiceChannelSelect = document.getElementById('voice-channel-select');
const connectBotBtn = document.getElementById('connect-bot-btn');
const disconnectBotBtn = document.getElementById('disconnect-bot-btn');
const stopAllBtn = document.getElementById('stop-all-btn');

const nowPlayingBar = document.getElementById('now-playing-bar');
const nowPlayingName = document.getElementById('now-playing-name');
const nowPlayingStopBtn = document.getElementById('now-playing-stop-btn');

const tabAll = document.getElementById('tab-all');
const tabFavorites = document.getElementById('tab-favorites');
const countAll = document.getElementById('count-all');
const countFavorites = document.getElementById('count-favorites');
const searchInput = document.getElementById('search-input');
const soundsGrid = document.getElementById('sounds-grid');
const emptyState = document.getElementById('empty-state');
const emptyTitle = document.getElementById('empty-title');
const emptyDesc = document.getElementById('empty-desc');

// Upload Modal elementy
const uploadModal = document.getElementById('upload-modal');
const openUploadBtn = document.getElementById('open-upload-btn');
const closeUploadBtn = document.getElementById('close-upload-btn');
const cancelUploadBtn = document.getElementById('cancel-upload-btn');
const uploadForm = document.getElementById('upload-form');
const audioDropLabel = document.getElementById('audio-drop-label');
const audioFileInput = document.getElementById('audio-file-input');
const audioFileLabel = document.getElementById('audio-file-label');
const micRecordBtn = document.getElementById('mic-record-btn');
const trimSection = document.getElementById('trim-section');
const trimTimeReadout = document.getElementById('trim-time-readout');
const waveformTrack = document.getElementById('waveform-track');
const waveformCanvas = document.getElementById('waveform-canvas');
const trimMaskLeft = document.getElementById('trim-mask-left');
const trimMaskRight = document.getElementById('trim-mask-right');
const trimSelectionBox = document.getElementById('trim-selection-box');
const trimPlayhead = document.getElementById('trim-playhead');
const trimHandleStart = document.getElementById('trim-handle-start');
const trimHandleEnd = document.getElementById('trim-handle-end');
const trimBadgeStart = document.getElementById('trim-badge-start');
const trimBadgeEnd = document.getElementById('trim-badge-end');
const previewTrimBtn = document.getElementById('preview-trim-btn');
const normalizeCheckbox = document.getElementById('normalize-checkbox');
const soundNameInput = document.getElementById('sound-name-input');
const soundEmojiInput = document.getElementById('sound-emoji-input');
const soundImageInput = document.getElementById('sound-image-input');
const imageCropperBox = document.getElementById('image-cropper-box');
const imageCropCanvas = document.getElementById('image-crop-canvas');
const imageZoomSlider = document.getElementById('image-zoom-slider');
const imageZoomValue = document.getElementById('image-zoom-value');
const resetImageCropBtn = document.getElementById('reset-image-crop-btn');
const clearImageBtn = document.getElementById('clear-image-btn');
const uploadError = document.getElementById('upload-error');
const submitUploadBtn = document.getElementById('submit-upload-btn');

// Desktop Settings elementy
const openDesktopSettingsBtn = document.getElementById('open-desktop-settings-btn');
const desktopSettingsModal = document.getElementById('desktop-settings-modal');
const closeDesktopSettingsBtn = document.getElementById('close-desktop-settings-btn');
const recordOverlayHotkeyBtn = document.getElementById('record-overlay-hotkey-btn');
const recordStopHotkeyBtn = document.getElementById('record-stop-hotkey-btn');
const desktopBotTokenInput = document.getElementById('desktop-bot-token-input');
const desktopBotRuntimeStatus = document.getElementById('desktop-bot-runtime-status');
const inviteBotLinkBtn = document.getElementById('invite-bot-link-btn');
const saveDesktopSettingsBtn = document.getElementById('save-desktop-settings-btn');
const desktopSettingsMsg = document.getElementById('desktop-settings-msg');
const logoutBtn = document.getElementById('logout-btn');

function showToast(msg) {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  container.appendChild(el);
  setTimeout(() => el.remove(), 3400);
}

// Inicializace
async function init() {
  nicknameInput.value = localStorage.getItem('sb_nickname') || '';

  if (isDesktop) {
    openDesktopSettingsBtn.classList.remove('hidden');
    setupDesktopBridge();
  }

  const { data } = await supabase.auth.getSession();
  if (data?.session?.user) {
    currentUser = data.session.user;
    await enterApp();
  } else if (isDesktop) {
    // Pokud desktop appka už zná lokální PIN z .env nebo nastavení, přihlásí se automaticky
    const desktopCfg = await window.electronAPI.getSettings();
    if (desktopCfg?.pin) {
      const { data: signInData, error } = await supabase.auth.signInWithPassword({
        email: CREW_AUTH_EMAIL,
        password: String(desktopCfg.pin),
      });
      if (!error && signInData?.user) {
        currentUser = signInData.user;
        if (desktopCfg.nickname) {
          nickname = desktopCfg.nickname;
          localStorage.setItem('sb_nickname', nickname);
        }
        await enterApp();
        return;
      }
    }
    showAuthScreen();
  } else {
    showAuthScreen();
  }
}

function showAuthScreen() {
  appScreen.classList.add('hidden');
  authScreen.classList.remove('hidden');
}

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  authError.classList.add('hidden');
  authSubmitBtn.disabled = true;

  const enteredNick = nicknameInput.value.trim() || 'Kamarád';
  const enteredPin = pinInput.value.trim();

  const { data, error } = await supabase.auth.signInWithPassword({
    email: CREW_AUTH_EMAIL,
    password: enteredPin,
  });

  authSubmitBtn.disabled = false;
  if (error || !data?.user) {
    authError.textContent = 'Nesprávný PIN! Zkontroluj ho a zkus to znovu.';
    authError.classList.remove('hidden');
    return;
  }

  nickname = enteredNick;
  localStorage.setItem('sb_nickname', nickname);
  currentUser = data.user;

  if (isDesktop) {
    await window.electronAPI.saveSettings({ pin: enteredPin, nickname });
  }

  pinInput.value = '';
  await enterApp();
});

logoutBtn.addEventListener('click', async () => {
  await supabase.auth.signOut();
  currentUser = null;
  if (liveChannel) {
    supabase.removeChannel(liveChannel);
    liveChannel = null;
  }
  showAuthScreen();
});

changeNickBtn.addEventListener('click', async () => {
  const next = window.prompt('Zadej svoji přezdívku (podle ní se synchronizují tvoje ⭐ Oblíbené):', nickname);
  if (next && next.trim()) {
    nickname = next.trim().slice(0, 24);
    localStorage.setItem('sb_nickname', nickname);
    currentNicknameEl.textContent = nickname;
    if (isDesktop) {
      await window.electronAPI.saveSettings({ nickname });
    }
    await loadFavorites();
    renderSounds();
    syncDesktopOverlay();
  }
});

async function enterApp() {
  authScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');
  currentNicknameEl.textContent = nickname;

  await Promise.all([loadSounds(), loadFavorites(), loadBotState()]);
  subscribeRealtime();
  renderSounds();
  renderBotState();
  syncDesktopOverlay();

  // Periodická kontrola stáří heartbeatu bota
  setInterval(renderBotState, 15000);
}

// Načítání dat ze Supabase
async function loadSounds() {
  const { data, error } = await supabase
    .from('sounds')
    .select('*')
    .order('created_at', { ascending: false });

  if (error) {
    console.error('Chyba při načítání zvuků:', error);
    return;
  }
  sounds = data || [];
  await hydrateImageUrls(sounds);
}

async function hydrateImageUrls(soundList) {
  const missingPaths = soundList
    .map((s) => s.image_path)
    .filter((p) => p && !imageUrlCache.has(p));

  if (missingPaths.length === 0) return;

  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrls(missingPaths, 3600 * 6);

  if (!error && Array.isArray(data)) {
    for (const item of data) {
      if (item.path && item.signedUrl) {
        imageUrlCache.set(item.path, item.signedUrl);
      }
    }
  }
}

async function loadFavorites() {
  const profileKey = nickname.trim().toLowerCase() || 'default';
  const { data, error } = await supabase
    .from('user_favorites')
    .select('sound_id')
    .eq('profile_name', profileKey)
    .order('created_at', { ascending: true });

  if (!error && data) {
    favoriteIds = new Set(data.map((r) => r.sound_id));
  }
}

async function loadBotState() {
  const { data } = await supabase
    .from('bot_state')
    .select('*')
    .maybeSingle();

  if (data) {
    botState = data;
  }
}

function subscribeRealtime() {
  if (liveChannel) {
    supabase.removeChannel(liveChannel);
  }

  liveChannel = supabase
    .channel('soundboard-live')
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'sounds' },
      async () => {
        await loadSounds();
        renderSounds();
        syncDesktopOverlay();
      }
    )
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'bot_state' },
      (payload) => {
        if (payload.new && Object.keys(payload.new).length > 0) {
          botState = payload.new;
          renderBotState();
          renderSounds();
        }
      }
    )
    .on('broadcast', { event: 'bot_state_fast' }, ({ payload }) => {
      if (payload) {
        botState = { ...(botState || {}), ...payload };
        renderBotState();
        renderSounds();
      }
    })
    .subscribe((status) => {
      isLiveSubscribed = status === 'SUBSCRIBED';
    });
}

// Synchronizace dat s Electron herním overlayem
function syncDesktopOverlay() {
  if (!isDesktop) return;
  const enrichedSounds = sounds.map((s) => ({
    id: s.id,
    name: s.name,
    emoji: s.emoji || '🔊',
    imageUrl: s.image_path ? imageUrlCache.get(s.image_path) || null : null,
    audio_path: s.audio_path,
    duration_ms: s.duration_ms,
    volume: s.volume ?? 100,
  }));
  window.electronAPI.syncOverlayData({
    sounds: enrichedSounds,
    favoriteIds: Array.from(favoriteIds),
    nickname,
  });
}

// Vykreslení stavu Discord Bota
function isBotAlive() {
  if (!botState || !botState.is_online) return false;
  const ageMs = Date.now() - new Date(botState.last_heartbeat).getTime();
  return ageMs < 65000;
}

function renderBotState() {
  const alive = isBotAlive();
  const prevSelected = voiceChannelSelect.value;

  if (!alive) {
    botStatusDot.className = 'status-dot offline';
    botStatusText.textContent = 'Bot je offline';
    nowPlayingBar.classList.add('hidden');
  } else if (botState.connected_channel_id) {
    botStatusDot.className = 'status-dot connected';
    botStatusText.textContent = `Připojen: ${botState.connected_channel_name || 'Voice'}`;
  } else {
    botStatusDot.className = 'status-dot online';
    botStatusText.textContent = `Bot online (${botState.guild_name || 'Připraven'})`;
  }

  // Naplnění seznamu hlasových kanálů
  const channels = Array.isArray(botState?.available_channels)
    ? botState.available_channels
    : [];

  voiceChannelSelect.innerHTML = '';
  if (channels.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = alive ? 'Žádné hlasové kanály' : 'Spusť aplikaci s botem...';
    voiceChannelSelect.appendChild(opt);
  } else {
    for (const ch of channels) {
      const opt = document.createElement('option');
      opt.value = ch.id;
      const people = ch.userCount > 0 ? ` (${ch.userCount} 👤)` : '';
      opt.textContent = `🔊 ${ch.name}${people}`;
      voiceChannelSelect.appendChild(opt);
    }

    if (prevSelected && channels.some((c) => c.id === prevSelected)) {
      voiceChannelSelect.value = prevSelected;
    } else if (botState?.connected_channel_id) {
      voiceChannelSelect.value = botState.connected_channel_id;
    } else {
      const populated = channels.find((c) => c.userCount > 0);
      voiceChannelSelect.value = populated ? populated.id : channels[0].id;
    }
  }

  // Právě hraje lišta
  if (alive && botState?.playing_sound_name) {
    nowPlayingName.textContent = botState.playing_sound_name;
    nowPlayingBar.classList.remove('hidden');
  } else {
    nowPlayingBar.classList.add('hidden');
  }
}

// Odeslání příkazu Discord Botovi (Broadcast + DB pro 100% spolehlivost i nízkou latenci)
async function sendBotCommand(action, extra = {}) {
  if (!currentUser) return;
  const cmdId = crypto.randomUUID();
  const payload = {
    id: cmdId,
    owner_id: currentUser.id,
    action,
    channel_id: extra.channel_id || null,
    sound_id: extra.sound_id || null,
    audio_path: extra.audio_path || null,
    sound_name: extra.sound_name || null,
    volume: typeof extra.volume === 'number' ? extra.volume : 100,
    requested_by: nickname,
  };

  if (liveChannel && isLiveSubscribed) {
    liveChannel.send({
      type: 'broadcast',
      event: 'bot_cmd_fast',
      payload,
    });
  }

  const { error } = await supabase.from('bot_commands').insert(payload);
  if (error) {
    console.error('Chyba příkazu bota:', error);
    showToast('Nepodařilo se odeslat příkaz botovi.');
  }
}

connectBotBtn.addEventListener('click', async () => {
  const channelId = voiceChannelSelect.value;
  if (!channelId) {
    showToast('Nejprve vyber hlasový kanál (a ujisti se, že bot běží).');
    return;
  }
  await sendBotCommand('join', { channel_id: channelId });
  showToast('Připojuji bota do hlasového kanálu...');
});

disconnectBotBtn.addEventListener('click', async () => {
  await sendBotCommand('leave');
  showToast('Odpojuji bota z kanálu...');
});

function stopEverything() {
  for (const audio of activePreviewAudios) {
    try {
      audio.pause();
    } catch {}
  }
  activePreviewAudios.clear();
  sendBotCommand('stop');
}

stopAllBtn.addEventListener('click', () => {
  stopEverything();
  showToast('⏹ Zastavuji všechny zvuky');
});

nowPlayingStopBtn.addEventListener('click', stopEverything);

// Filtry a vyhledávání
tabAll.addEventListener('click', () => {
  activeFilter = 'all';
  tabAll.classList.add('active');
  tabFavorites.classList.remove('active');
  renderSounds();
});

tabFavorites.addEventListener('click', () => {
  activeFilter = 'favorites';
  tabFavorites.classList.add('active');
  tabAll.classList.remove('active');
  renderSounds();
});

searchInput.addEventListener('input', () => {
  searchQuery = searchInput.value.trim().toLowerCase();
  renderSounds();
});

// Vykreslení karet zvuků
function renderSounds() {
  countAll.textContent = String(sounds.length);
  const validFavCount = sounds.filter((s) => favoriteIds.has(s.id)).length;
  countFavorites.textContent = String(validFavCount);

  const filtered = sounds.filter((s) => {
    if (activeFilter === 'favorites' && !favoriteIds.has(s.id)) return false;
    if (searchQuery) {
      const hay = `${s.name} ${s.uploaded_by || ''} ${s.emoji || ''}`.toLowerCase();
      if (!hay.includes(searchQuery)) return false;
    }
    return true;
  });

  soundsGrid.innerHTML = '';

  if (filtered.length === 0) {
    emptyState.classList.remove('hidden');
    if (activeFilter === 'favorites') {
      emptyTitle.textContent = 'Zatím nemáš žádné oblíbené zvuky';
      emptyDesc.textContent = 'Klikni na hvězdičku ⭐ u libovolného zvuku – zobrazí se tady i na 1. stránce herního kruhu!';
    } else if (searchQuery) {
      emptyTitle.textContent = 'Nic nenalezeno';
      emptyDesc.textContent = `Pro dotaz „${searchInput.value}“ jsme nenašli žádný zvuk.`;
    } else {
      emptyTitle.textContent = 'Zatím tu nejsou žádné zvuky';
      emptyDesc.textContent = 'Klikni vpravo nahoře na „➕ Nahrát zvuk“ a přidej první nahrávku!';
    }
    return;
  }

  emptyState.classList.add('hidden');
  const playingId = isBotAlive() ? botState?.playing_sound_id : null;

  for (const sound of filtered) {
    const isFav = favoriteIds.has(sound.id);
    const vol = typeof sound.volume === 'number' ? sound.volume : 100;
    const isVolOpen = openVolumeCardId === sound.id;
    const card = document.createElement('div');
    card.className = `sound-card${playingId === sound.id ? ' is-playing' : ''}`;
    card.title = `Kliknutím přehraješ "${sound.name}" v Discordu`;

    const imgUrl = sound.image_path ? imageUrlCache.get(sound.image_path) : null;
    const visualHtml = imgUrl
      ? `<img src="${imgUrl}" alt="" loading="lazy" />`
      : `<span>${escapeHtml(sound.emoji || '🔊')}</span>`;

    const volIcon = vol < 60 ? '🔉' : '🔊';

    card.innerHTML = `
      <div class="card-top-actions">
        <button type="button" class="icon-pill fav-btn ${isFav ? 'fav-active' : ''}" title="${isFav ? 'Odebrat z oblíbených' : 'Přidat do oblíbených'}">
          ${isFav ? '⭐' : '☆'}
        </button>
        <div class="card-right-pills">
          <button type="button" class="icon-pill vol-btn ${isVolOpen || vol !== 100 ? 'vol-active' : ''}" title="Změnit hlasitost zvuku (${vol}%)">${volIcon}</button>
          <button type="button" class="icon-pill preview-btn" title="Přehrát jen mně ve sluchátkách">🎧</button>
          <button type="button" class="icon-pill delete-btn" title="Smazat zvuk">🗑️</button>
        </div>
      </div>
      <div class="sound-visual">${visualHtml}</div>
      <div class="sound-name">${escapeHtml(sound.name)}</div>
      <div class="sound-meta">
        <span>⏱ ${formatDuration(sound.duration_ms)}</span>
        <span>•</span>
        <span>${vol !== 100 ? `🔊 ${vol}% • ` : ''}${escapeHtml(sound.uploaded_by || 'Kamarád')}</span>
      </div>
      <div class="vol-drawer ${isVolOpen ? '' : 'hidden'}">
        <input type="range" class="vol-slider" min="5" max="200" step="5" value="${vol}" title="Hlasitost zvuku (5 % – 200 %)" />
        <span class="vol-value">${vol}%</span>
      </div>
    `;

    // Klik na kartu -> Přehrát přes Discord Bota (mimo tlačítka a posuvník hlasitosti)
    card.addEventListener('click', (e) => {
      if (e.target.closest('.icon-pill') || e.target.closest('.vol-drawer')) return;
      triggerPlayOnDiscord(sound);
    });

    // Hvězdička -> Oblíbené
    card.querySelector('.fav-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFavorite(sound.id);
    });

    // Tlačítko hlasitosti -> rozbalí / sbalí slider u daného zvuku
    const volBtn = card.querySelector('.vol-btn');
    const volDrawer = card.querySelector('.vol-drawer');
    const volSlider = card.querySelector('.vol-slider');
    const volValue = card.querySelector('.vol-value');

    volBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      openVolumeCardId = openVolumeCardId === sound.id ? null : sound.id;
      renderSounds();
    });

    volDrawer.addEventListener('click', (e) => e.stopPropagation());

    volSlider.addEventListener('input', () => {
      const nextVol = Number(volSlider.value);
      sound.volume = nextVol;
      volValue.textContent = `${nextVol}%`;
      volBtn.title = `Změnit hlasitost zvuku (${nextVol}%)`;
    });

    volSlider.addEventListener('change', async () => {
      const nextVol = Number(volSlider.value);
      sound.volume = nextVol;
      syncDesktopOverlay();
      const { error } = await supabase
        .from('sounds')
        .update({ volume: nextVol })
        .eq('id', sound.id);
      if (error) {
        showToast('Nepodařilo se uložit hlasitost.');
      } else {
        showToast(`🔊 Hlasitost „${sound.name}“ nastavena na ${nextVol}%`);
      }
    });

    // Sluchátka -> Lokální poslech jen v prohlížeči
    card.querySelector('.preview-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      playLocalPreview(sound);
    });

    // Koš -> Smazat
    card.querySelector('.delete-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      deleteSound(sound);
    });

    soundsGrid.appendChild(card);
  }
}

async function triggerPlayOnDiscord(sound) {
  if (!isBotAlive()) {
    showToast('Bot je momentálně offline – přehrávám ukázku aspoň tobě do sluchátek 🎧');
    await playLocalPreview(sound);
    return;
  }

  // Pokud bot ještě není v žádném voice kanálu, rovnou pošleme i vybraný kanál z roletky
  const fallbackChannelId = !botState?.connected_channel_id ? voiceChannelSelect.value : null;

  await sendBotCommand('play', {
    sound_id: sound.id,
    audio_path: sound.audio_path,
    sound_name: sound.name,
    volume: typeof sound.volume === 'number' ? sound.volume : 100,
    channel_id: fallbackChannelId,
  });

  // Zvýšení počítadla přehrání na pozadí
  supabase
    .from('sounds')
    .update({ play_count: (sound.play_count || 0) + 1 })
    .eq('id', sound.id)
    .then(() => {});
}

async function playLocalPreview(sound) {
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(sound.audio_path, 300);

  if (error || !data?.signedUrl) {
    showToast('Nepodařilo se načíst audio soubor.');
    return;
  }
  const audio = new Audio(data.signedUrl);
  const volRatio = Math.max(0.05, Math.min(2.0, (sound.volume ?? 100) / 100));
  audio.volume = Math.min(1.0, volRatio);
  activePreviewAudios.add(audio);
  const cleanup = () => activePreviewAudios.delete(audio);
  audio.addEventListener('ended', cleanup);
  audio.addEventListener('pause', cleanup);
  audio.play().catch(cleanup);
}

async function toggleFavorite(soundId) {
  if (!currentUser) return;
  const profileKey = nickname.trim().toLowerCase() || 'default';
  const wasFav = favoriteIds.has(soundId);

  if (wasFav) {
    favoriteIds.delete(soundId);
    renderSounds();
    syncDesktopOverlay();
    await supabase
      .from('user_favorites')
      .delete()
      .eq('profile_name', profileKey)
      .eq('sound_id', soundId);
  } else {
    favoriteIds.add(soundId);
    renderSounds();
    syncDesktopOverlay();
    await supabase.from('user_favorites').insert({
      owner_id: currentUser.id,
      profile_name: profileKey,
      sound_id: soundId,
    });
  }
}

async function deleteSound(sound) {
  if (!window.confirm(`Opravdu chceš smazat zvuk „${sound.name}“ pro všechny?`)) return;

  const pathsToRemove = [sound.audio_path, sound.image_path].filter(Boolean);
  if (pathsToRemove.length > 0) {
    await supabase.storage.from(STORAGE_BUCKET).remove(pathsToRemove);
  }

  const { error } = await supabase.from('sounds').delete().eq('id', sound.id);
  if (error) {
    showToast('Smazání se nezdařilo.');
    return;
  }
  sounds = sounds.filter((s) => s.id !== sound.id);
  favoriteIds.delete(sound.id);
  renderSounds();
  syncDesktopOverlay();
  showToast(`Zvuk „${sound.name}“ byl smazán.`);
}

// ============================================================================
// NAHRÁNÍ ZVUKU + MIKROFON + WAVEFORM OŘEZ + AUTOMATICKÁ NORMALIZACE HLASITOSTI
// ============================================================================

function resetUploadModal() {
  stopTrimPreview();
  decodedUploadBuffer = null;
  waveformPeaks = null;
  disposeRawImage();
  uploadForm.reset();
  normalizeCheckbox.checked = true;
  audioFileLabel.textContent = 'Vyber audio soubor (MP3, WAV, OGG, M4A...) nebo ho sem přetáhni';
  trimSection.classList.add('hidden');
  imageCropperBox.classList.add('hidden');
  resetImageCropBtn.classList.add('hidden');
  clearImageBtn.classList.add('hidden');
  uploadError.classList.add('hidden');
}

openUploadBtn.addEventListener('click', () => {
  resetUploadModal();
  uploadModal.classList.remove('hidden');
});

function closeUploadModal() {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
  }
  stopTrimPreview();
  uploadModal.classList.add('hidden');
}

closeUploadBtn.addEventListener('click', closeUploadModal);
cancelUploadBtn.addEventListener('click', closeUploadModal);

// Drag & drop audio souboru
audioDropLabel.addEventListener('dragover', (e) => {
  e.preventDefault();
  audioDropLabel.classList.add('dragover');
});
audioDropLabel.addEventListener('dragleave', () => {
  audioDropLabel.classList.remove('dragover');
});
audioDropLabel.addEventListener('drop', async (e) => {
  e.preventDefault();
  audioDropLabel.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) await loadAudioForTrimming(file, file.name);
});

audioFileInput.addEventListener('change', async () => {
  const file = audioFileInput.files?.[0];
  if (file) await loadAudioForTrimming(file, file.name);
});

// Přímé nahrávání z mikrofonu
micRecordBtn.addEventListener('click', async () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    recordedChunks = [];
    mediaRecorder = new MediaRecorder(stream);
    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) recordedChunks.push(ev.data);
    };
    mediaRecorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      micRecordBtn.classList.remove('recording');
      micRecordBtn.textContent = '🎙️ Nahrát z mikrofonu';
      const blob = new Blob(recordedChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      await loadAudioForTrimming(blob, 'Nahrávka z mikrofonu');
    };
    mediaRecorder.start();
    micRecordBtn.classList.add('recording');
    micRecordBtn.textContent = '⏹ Zastavit nahrávání';
  } catch {
    showToast('Nepodařilo se získat přístup k mikrofonu.');
  }
});

async function loadAudioForTrimming(blob, labelName) {
  uploadError.classList.add('hidden');
  stopTrimPreview();
  audioFileLabel.textContent = `Načítám zvuk: ${labelName}...`;
  try {
    decodedUploadBuffer = await decodeAudioBlob(blob);
    waveformPeaks = computeWaveformPeaks(decodedUploadBuffer, 200);
    trimStartRatio = 0;
    trimEndRatio = 1;
    trimStartSec = 0;
    trimEndSec = decodedUploadBuffer.duration;

    audioFileLabel.textContent = `✅ ${labelName} (${formatDuration(decodedUploadBuffer.duration * 1000)})`;
    if (!soundNameInput.value.trim() && labelName !== 'Nahrávka z mikrofonu') {
      soundNameInput.value = labelName.replace(/\.[^/.]+$/, '').slice(0, 48);
    }

    trimSection.classList.remove('hidden');
    updateTrimUI();
  } catch (err) {
    console.error(err);
    audioFileLabel.textContent = 'Vyber jiný audio soubor';
    uploadError.textContent = 'Tento formát se nepodařilo dekódovat. Zkus MP3, WAV, OGG nebo M4A.';
    uploadError.classList.remove('hidden');
  }
}

function getMinRatioGap() {
  if (!decodedUploadBuffer || decodedUploadBuffer.duration <= 0) return 0.01;
  return Math.min(0.25, Math.max(0.002, 0.08 / decodedUploadBuffer.duration));
}

function formatTrimSeconds(sec) {
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const m = Math.floor(sec / 60);
  const s = (sec % 60).toFixed(1).padStart(4, '0');
  return `${m}:${s}`;
}

function updateTrimUI() {
  if (!decodedUploadBuffer) return;
  const total = decodedUploadBuffer.duration;

  trimStartSec = trimStartRatio * total;
  trimEndSec = trimEndRatio * total;
  const cutMs = Math.max(50, (trimEndSec - trimStartSec) * 1000);

  const startPct = trimStartRatio * 100;
  const endPct = trimEndRatio * 100;

  trimHandleStart.style.left = `${startPct}%`;
  trimHandleEnd.style.left = `${endPct}%`;
  trimMaskLeft.style.width = `${startPct}%`;
  trimMaskRight.style.width = `${Math.max(0, 100 - endPct)}%`;
  trimSelectionBox.style.left = `${startPct}%`;
  trimSelectionBox.style.width = `${Math.max(0, endPct - startPct)}%`;

  trimBadgeStart.textContent = formatTrimSeconds(trimStartSec);
  trimBadgeEnd.textContent = formatTrimSeconds(trimEndSec);
  trimTimeReadout.textContent = `${formatTrimSeconds(trimStartSec)} – ${formatTrimSeconds(trimEndSec)} (Výsledná délka: ${formatDuration(cutMs)})`;

  drawWaveform(trimStartRatio, trimEndRatio);
}

// Přímé tažení úchytů (začátek, konec i posun celého okna výřezu) na zvukové křivce
function setupWaveformHandles() {
  let dragMode = null; // 'start' | 'end' | 'window'
  let dragOriginX = 0;
  let originStart = 0;
  let originEnd = 1;

  function ratioFromClientX(clientX) {
    const rect = waveformTrack.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  }

  function beginDrag(mode, e, targetEl) {
    if (!decodedUploadBuffer) return;
    e.preventDefault();
    e.stopPropagation();
    stopTrimPreview();
    dragMode = mode;
    dragOriginX = e.clientX;
    originStart = trimStartRatio;
    originEnd = trimEndRatio;
    targetEl.classList.add('dragging');
    targetEl.setPointerCapture(e.pointerId);
  }

  function onMove(e) {
    if (!dragMode || !decodedUploadBuffer) return;
    const minGap = getMinRatioGap();

    if (dragMode === 'start') {
      const r = ratioFromClientX(e.clientX);
      trimStartRatio = Math.max(0, Math.min(r, trimEndRatio - minGap));
      updateTrimUI();
    } else if (dragMode === 'end') {
      const r = ratioFromClientX(e.clientX);
      trimEndRatio = Math.min(1, Math.max(r, trimStartRatio + minGap));
      updateTrimUI();
    } else if (dragMode === 'window') {
      const rect = waveformTrack.getBoundingClientRect();
      if (rect.width <= 0) return;
      const delta = (e.clientX - dragOriginX) / rect.width;
      const span = originEnd - originStart;
      let nextStart = originStart + delta;
      if (nextStart < 0) nextStart = 0;
      if (nextStart + span > 1) nextStart = 1 - span;
      trimStartRatio = nextStart;
      trimEndRatio = nextStart + span;
      updateTrimUI();
    }
  }

  function endDrag(e, targetEl) {
    if (!dragMode) return;
    dragMode = null;
    targetEl.classList.remove('dragging');
    try {
      targetEl.releasePointerCapture(e.pointerId);
    } catch {}
  }

  trimHandleStart.addEventListener('pointerdown', (e) => beginDrag('start', e, trimHandleStart));
  trimHandleStart.addEventListener('pointermove', onMove);
  trimHandleStart.addEventListener('pointerup', (e) => endDrag(e, trimHandleStart));
  trimHandleStart.addEventListener('pointercancel', (e) => endDrag(e, trimHandleStart));

  trimHandleEnd.addEventListener('pointerdown', (e) => beginDrag('end', e, trimHandleEnd));
  trimHandleEnd.addEventListener('pointermove', onMove);
  trimHandleEnd.addEventListener('pointerup', (e) => endDrag(e, trimHandleEnd));
  trimHandleEnd.addEventListener('pointercancel', (e) => endDrag(e, trimHandleEnd));

  trimSelectionBox.addEventListener('pointerdown', (e) => beginDrag('window', e, trimSelectionBox));
  trimSelectionBox.addEventListener('pointermove', onMove);
  trimSelectionBox.addEventListener('pointerup', (e) => endDrag(e, trimSelectionBox));
  trimSelectionBox.addEventListener('pointercancel', (e) => endDrag(e, trimSelectionBox));

  // Kliknutí mimo výřez rovnou přitáhne bližší úchyt (začátek nebo konec)
  waveformTrack.addEventListener('pointerdown', (e) => {
    if (
      e.target.closest('.trim-handle') ||
      e.target === trimSelectionBox ||
      !decodedUploadBuffer
    ) {
      return;
    }
    const r = ratioFromClientX(e.clientX);
    const minGap = getMinRatioGap();
    const distStart = Math.abs(r - trimStartRatio);
    const distEnd = Math.abs(r - trimEndRatio);
    if (distStart <= distEnd) {
      trimStartRatio = Math.max(0, Math.min(r, trimEndRatio - minGap));
      updateTrimUI();
      beginDrag('start', e, trimHandleStart);
    } else {
      trimEndRatio = Math.min(1, Math.max(r, trimStartRatio + minGap));
      updateTrimUI();
      beginDrag('end', e, trimHandleEnd);
    }
  });
}

setupWaveformHandles();

function drawWaveform(startRatio, endRatio) {
  if (!waveformPeaks) return;
  const ctx = waveformCanvas.getContext('2d');
  const w = waveformCanvas.width;
  const h = waveformCanvas.height;
  ctx.clearRect(0, 0, w, h);

  const barCount = waveformPeaks.length;
  const barStep = w / barCount;
  const barWidth = Math.max(1.5, barStep * 0.68);

  for (let i = 0; i < barCount; i++) {
    const ratio = i / barCount;
    const inside = ratio >= startRatio && ratio <= endRatio;
    const barH = waveformPeaks[i] * (h * 0.84);
    const x = i * barStep;
    const y = (h - barH) / 2;

    ctx.fillStyle = inside ? '#5865f2' : 'rgba(148, 155, 164, 0.32)';
    ctx.fillRect(x, y, barWidth, barH);
  }
}

function stopTrimPreview() {
  if (trimPreviewRaf) {
    cancelAnimationFrame(trimPreviewRaf);
    trimPreviewRaf = null;
  }
  if (trimPreviewSource) {
    try {
      trimPreviewSource.onended = null;
      trimPreviewSource.stop();
    } catch {}
    trimPreviewSource = null;
  }
  trimPlayhead.classList.add('hidden');
  previewTrimBtn.textContent = '▶️ Přehrát oříznutou ukázku';
}

previewTrimBtn.addEventListener('click', () => {
  if (!decodedUploadBuffer) return;
  if (trimPreviewSource) {
    stopTrimPreview();
    return;
  }

  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!trimPreviewCtx || trimPreviewCtx.state === 'closed') {
    trimPreviewCtx = new Ctx();
  }

  const src = trimPreviewCtx.createBufferSource();
  src.buffer = decodedUploadBuffer;
  src.connect(trimPreviewCtx.destination);
  const dur = Math.max(0.05, trimEndSec - trimStartSec);
  const totalDur = decodedUploadBuffer.duration;
  const startAtSec = trimStartSec;

  src.onended = () => {
    stopTrimPreview();
  };
  trimPreviewSource = src;
  trimPreviewStartedAt = trimPreviewCtx.currentTime;
  previewTrimBtn.textContent = '⏹ Zastavit ukázku';
  trimPlayhead.classList.remove('hidden');
  src.start(0, startAtSec, dur);

  const tickPlayhead = () => {
    if (!trimPreviewSource || !trimPreviewCtx) return;
    const elapsed = trimPreviewCtx.currentTime - trimPreviewStartedAt;
    const curRatio = Math.min(trimEndRatio, (startAtSec + elapsed) / totalDur);
    trimPlayhead.style.left = `${curRatio * 100}%`;
    trimPreviewRaf = requestAnimationFrame(tickPlayhead);
  };
  trimPreviewRaf = requestAnimationFrame(tickPlayhead);
});

// Rychlé emoji čipy
document.getElementById('quick-emojis').addEventListener('click', (e) => {
  const btn = e.target.closest('.emoji-chip');
  if (btn) {
    soundEmojiInput.value = btn.textContent;
  }
});

// ============================================================================
// INTERAKTIVNÍ OŘEZ A PŘIBLÍŽENÍ OBRÁZKU (DRAG + ZOOM)
// ============================================================================

const CROP_VIEW_SIZE = 180;

function disposeRawImage() {
  if (rawImageBitmap) {
    try {
      rawImageBitmap.close();
    } catch {}
    rawImageBitmap = null;
  }
  imgCropZoom = 1;
  imgCropPanX = 0;
  imgCropPanY = 0;
}

function clampImageCropPan() {
  if (!rawImageBitmap) return;
  const baseScale = CROP_VIEW_SIZE / Math.min(rawImageBitmap.width, rawImageBitmap.height);
  const drawW = rawImageBitmap.width * baseScale * imgCropZoom;
  const drawH = rawImageBitmap.height * baseScale * imgCropZoom;
  const maxPanX = Math.max(0, (drawW - CROP_VIEW_SIZE) / 2);
  const maxPanY = Math.max(0, (drawH - CROP_VIEW_SIZE) / 2);
  imgCropPanX = Math.max(-maxPanX, Math.min(maxPanX, imgCropPanX));
  imgCropPanY = Math.max(-maxPanY, Math.min(maxPanY, imgCropPanY));
}

function renderImageCropCanvas() {
  if (!rawImageBitmap) return;
  clampImageCropPan();
  const ctx = imageCropCanvas.getContext('2d');
  ctx.clearRect(0, 0, CROP_VIEW_SIZE, CROP_VIEW_SIZE);

  const baseScale = CROP_VIEW_SIZE / Math.min(rawImageBitmap.width, rawImageBitmap.height);
  const drawW = rawImageBitmap.width * baseScale * imgCropZoom;
  const drawH = rawImageBitmap.height * baseScale * imgCropZoom;
  const dx = (CROP_VIEW_SIZE - drawW) / 2 + imgCropPanX;
  const dy = (CROP_VIEW_SIZE - drawH) / 2 + imgCropPanY;

  ctx.drawImage(rawImageBitmap, dx, dy, drawW, drawH);

  // Jemná pomocná mřížka třetin pro přesnější centrování
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(CROP_VIEW_SIZE / 3, 0);
  ctx.lineTo(CROP_VIEW_SIZE / 3, CROP_VIEW_SIZE);
  ctx.moveTo((CROP_VIEW_SIZE * 2) / 3, 0);
  ctx.lineTo((CROP_VIEW_SIZE * 2) / 3, CROP_VIEW_SIZE);
  ctx.moveTo(0, CROP_VIEW_SIZE / 3);
  ctx.lineTo(CROP_VIEW_SIZE, CROP_VIEW_SIZE / 3);
  ctx.moveTo(0, (CROP_VIEW_SIZE * 2) / 3);
  ctx.lineTo(CROP_VIEW_SIZE, (CROP_VIEW_SIZE * 2) / 3);
  ctx.stroke();
}

async function exportCroppedImageBlob(outSize = 256) {
  if (!rawImageBitmap) return null;
  clampImageCropPan();
  const outCanvas = document.createElement('canvas');
  outCanvas.width = outSize;
  outCanvas.height = outSize;
  const ctx = outCanvas.getContext('2d');

  const k = outSize / CROP_VIEW_SIZE;
  const baseScale = CROP_VIEW_SIZE / Math.min(rawImageBitmap.width, rawImageBitmap.height);
  const drawW = rawImageBitmap.width * baseScale * imgCropZoom * k;
  const drawH = rawImageBitmap.height * baseScale * imgCropZoom * k;
  const dx = ((CROP_VIEW_SIZE - rawImageBitmap.width * baseScale * imgCropZoom) / 2 + imgCropPanX) * k;
  const dy = ((CROP_VIEW_SIZE - rawImageBitmap.height * baseScale * imgCropZoom) / 2 + imgCropPanY) * k;

  ctx.drawImage(rawImageBitmap, dx, dy, drawW, drawH);
  return await new Promise((resolve) => {
    outCanvas.toBlob((blob) => resolve(blob), 'image/webp', 0.88);
  });
}

function setupImageCropInteractions() {
  let dragging = false;
  let lastX = 0;
  let lastY = 0;

  imageCropCanvas.addEventListener('pointerdown', (e) => {
    if (!rawImageBitmap) return;
    e.preventDefault();
    dragging = true;
    lastX = e.clientX;
    lastY = e.clientY;
    imageCropCanvas.setPointerCapture(e.pointerId);
  });

  imageCropCanvas.addEventListener('pointermove', (e) => {
    if (!dragging || !rawImageBitmap) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    imgCropPanX += dx;
    imgCropPanY += dy;
    renderImageCropCanvas();
  });

  const stopDrag = (e) => {
    if (!dragging) return;
    dragging = false;
    try {
      imageCropCanvas.releasePointerCapture(e.pointerId);
    } catch {}
  };
  imageCropCanvas.addEventListener('pointerup', stopDrag);
  imageCropCanvas.addEventListener('pointercancel', stopDrag);

  // Kolečko myši přímo nad obrázkem plynule přibližuje/oddaluje
  imageCropCanvas.addEventListener('wheel', (e) => {
    if (!rawImageBitmap) return;
    e.preventDefault();
    const step = e.deltaY < 0 ? 0.12 : -0.12;
    imgCropZoom = Math.max(1, Math.min(4, imgCropZoom + step));
    imageZoomSlider.value = imgCropZoom.toFixed(2);
    imageZoomValue.textContent = `${imgCropZoom.toFixed(1)}×`;
    renderImageCropCanvas();
  });

  imageZoomSlider.addEventListener('input', () => {
    imgCropZoom = parseFloat(imageZoomSlider.value) || 1;
    imageZoomValue.textContent = `${imgCropZoom.toFixed(1)}×`;
    renderImageCropCanvas();
  });

  resetImageCropBtn.addEventListener('click', () => {
    imgCropZoom = 1;
    imgCropPanX = 0;
    imgCropPanY = 0;
    imageZoomSlider.value = '1';
    imageZoomValue.textContent = '1.0×';
    renderImageCropCanvas();
  });
}

setupImageCropInteractions();

soundImageInput.addEventListener('change', async () => {
  const file = soundImageInput.files?.[0];
  if (!file) return;
  try {
    disposeRawImage();
    rawImageBitmap = await createImageBitmap(file);
    imgCropZoom = 1;
    imgCropPanX = 0;
    imgCropPanY = 0;
    imageZoomSlider.value = '1';
    imageZoomValue.textContent = '1.0×';

    imageCropperBox.classList.remove('hidden');
    resetImageCropBtn.classList.remove('hidden');
    clearImageBtn.classList.remove('hidden');
    renderImageCropCanvas();
  } catch {
    showToast('Obrázek se nepodařilo načíst.');
  }
});

clearImageBtn.addEventListener('click', () => {
  disposeRawImage();
  soundImageInput.value = '';
  imageCropperBox.classList.add('hidden');
  resetImageCropBtn.classList.add('hidden');
  clearImageBtn.classList.add('hidden');
});

// Uložení zvuku
uploadForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  uploadError.classList.add('hidden');

  if (!decodedUploadBuffer) {
    uploadError.textContent = 'Nejprve vyber audio soubor nebo nahraj zvuk z mikrofonu.';
    uploadError.classList.remove('hidden');
    return;
  }

  const name = soundNameInput.value.trim();
  if (!name) {
    uploadError.textContent = 'Zadej prosím název zvuku.';
    uploadError.classList.remove('hidden');
    return;
  }

  submitUploadBtn.disabled = true;
  submitUploadBtn.textContent = '⏳ Ořezávám a srovnávám hlasitost...';

  try {
    const { blob: wavBlob, durationMs } = await trimAndNormalizeToWav(
      decodedUploadBuffer,
      trimStartSec,
      trimEndSec,
      normalizeCheckbox.checked
    );

    if (wavBlob.size > 49 * 1024 * 1024) {
      throw new Error('Výsledný soubor je větší než 49 MB. Zkus nahrávku mírně zkrátit.');
    }

    submitUploadBtn.textContent = '☁️ Nahrávám do cloudu...';
    const fileId = crypto.randomUUID();
    const audioPath = `${currentUser.id}/audio/${fileId}.wav`;

    const { error: audioUpErr } = await supabase.storage
      .from(STORAGE_BUCKET)
      .upload(audioPath, wavBlob, { contentType: 'audio/wav', upsert: false });

    if (audioUpErr) throw audioUpErr;

    let imagePath = null;
    if (rawImageBitmap) {
      const croppedBlob = await exportCroppedImageBlob(256);
      if (croppedBlob) {
        imagePath = `${currentUser.id}/images/${fileId}.webp`;
        const { error: imgUpErr } = await supabase.storage
          .from(STORAGE_BUCKET)
          .upload(imagePath, croppedBlob, { contentType: 'image/webp', upsert: false });
        if (imgUpErr) {
          imagePath = null;
        }
      }
    }

    const emoji = soundEmojiInput.value.trim() || null;
    const { error: dbErr } = await supabase.from('sounds').insert({
      owner_id: currentUser.id,
      name,
      emoji,
      image_path: imagePath,
      audio_path: audioPath,
      duration_ms: durationMs,
      uploaded_by: nickname,
    });

    if (dbErr) throw dbErr;

    closeUploadModal();
    await loadSounds();
    renderSounds();
    syncDesktopOverlay();
    showToast(`✅ Zvuk „${name}“ byl nahrán!`);
  } catch (err) {
    console.error(err);
    uploadError.textContent = err.message || 'Nahrávání se nezdařilo.';
    uploadError.classList.remove('hidden');
  } finally {
    submitUploadBtn.disabled = false;
    submitUploadBtn.textContent = '💾 Uložit zvuk';
  }
});

// ============================================================================
// NASTAVENÍ DESKTOPOVÉ APLIKACE (HOTKEYS & DISCORD BOT TOKEN)
// ============================================================================

let pendingOverlayHotkey = null;
let pendingStopHotkey = null;

function setupDesktopBridge() {
  // Když hráč vybere zvuk v herním kruhovém overlayi, přehrajeme ho přes stejný kanál
  window.electronAPI.onOverlayTriggerSound((sound) => {
    if (sound) {
      triggerPlayOnDiscord(sound);
    }
  });

  window.electronAPI.onOverlayTriggerStop(() => {
    stopEverything();
    showToast('⏹ Zastaveno klávesovou zkratkou');
  });

  window.electronAPI.onBotRuntimeStatus((info) => {
    updateDesktopBotInfo(info);
  });
}

function updateDesktopBotInfo(info) {
  if (!info) return;
  desktopBotRuntimeStatus.textContent = `Stav lokálního bota: ${info.label || '—'}`;
  if (info.inviteUrl) {
    inviteBotLinkBtn.classList.remove('hidden');
    inviteBotLinkBtn.onclick = () => window.electronAPI.openExternal(info.inviteUrl);
  } else {
    inviteBotLinkBtn.classList.add('hidden');
  }
}

openDesktopSettingsBtn.addEventListener('click', async () => {
  if (!isDesktop) return;
  desktopSettingsMsg.classList.add('hidden');
  const cfg = await window.electronAPI.getSettings();
  pendingOverlayHotkey = cfg.overlayHotkey;
  pendingStopHotkey = cfg.stopHotkey;
  recordOverlayHotkeyBtn.textContent = cfg.overlayHotkey?.label || 'Ctrl + CapsLock';
  recordStopHotkeyBtn.textContent = cfg.stopHotkey?.label || 'F9';
  desktopBotTokenInput.value = cfg.discordBotToken || '';
  updateDesktopBotInfo(cfg.botRuntime);
  desktopSettingsModal.classList.remove('hidden');
});

closeDesktopSettingsBtn.addEventListener('click', () => {
  desktopSettingsModal.classList.add('hidden');
});

recordOverlayHotkeyBtn.addEventListener('click', async () => {
  recordOverlayHotkeyBtn.classList.add('recording');
  recordOverlayHotkeyBtn.textContent = 'Stiskni klávesu...';
  const captured = await window.electronAPI.captureHotkey();
  recordOverlayHotkeyBtn.classList.remove('recording');
  if (captured) {
    pendingOverlayHotkey = captured;
    recordOverlayHotkeyBtn.textContent = captured.label;
  } else if (pendingOverlayHotkey) {
    recordOverlayHotkeyBtn.textContent = pendingOverlayHotkey.label;
  }
});

recordStopHotkeyBtn.addEventListener('click', async () => {
  recordStopHotkeyBtn.classList.add('recording');
  recordStopHotkeyBtn.textContent = 'Stiskni klávesu...';
  const captured = await window.electronAPI.captureHotkey();
  recordStopHotkeyBtn.classList.remove('recording');
  if (captured) {
    pendingStopHotkey = captured;
    recordStopHotkeyBtn.textContent = captured.label;
  } else if (pendingStopHotkey) {
    recordStopHotkeyBtn.textContent = pendingStopHotkey.label;
  }
});

saveDesktopSettingsBtn.addEventListener('click', async () => {
  const updated = await window.electronAPI.saveSettings({
    overlayHotkey: pendingOverlayHotkey,
    stopHotkey: pendingStopHotkey,
    discordBotToken: desktopBotTokenInput.value.trim(),
  });
  updateDesktopBotInfo(updated.botRuntime);
  desktopSettingsMsg.textContent = '✅ Nastavení uloženo a klávesové zkratky jsou aktivní!';
  desktopSettingsMsg.classList.remove('hidden');
});

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

init();
