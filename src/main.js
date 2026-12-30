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
  resizeImageToThumbnail,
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
let botState = null;
let liveChannel = null;
let isLiveSubscribed = false;
let localPreviewAudio = null;

// Stav nahrávání a ořezu (Upload modal)
let decodedUploadBuffer = null;
let waveformPeaks = null;
let trimStartSec = 0;
let trimEndSec = 0;
let trimPreviewCtx = null;
let trimPreviewSource = null;
let selectedImageBlob = null;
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
const waveformCanvas = document.getElementById('waveform-canvas');
const trimStartRange = document.getElementById('trim-start-range');
const trimEndRange = document.getElementById('trim-end-range');
const previewTrimBtn = document.getElementById('preview-trim-btn');
const normalizeCheckbox = document.getElementById('normalize-checkbox');
const soundNameInput = document.getElementById('sound-name-input');
const soundEmojiInput = document.getElementById('sound-emoji-input');
const soundImageInput = document.getElementById('sound-image-input');
const imagePreview = document.getElementById('image-preview');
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
  if (localPreviewAudio) {
    localPreviewAudio.pause();
    localPreviewAudio = null;
  }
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
    const card = document.createElement('div');
    card.className = `sound-card${playingId === sound.id ? ' is-playing' : ''}`;
    card.title = `Kliknutím přehraješ "${sound.name}" v Discordu`;

    const imgUrl = sound.image_path ? imageUrlCache.get(sound.image_path) : null;
    const visualHtml = imgUrl
      ? `<img src="${imgUrl}" alt="" loading="lazy" />`
      : `<span>${escapeHtml(sound.emoji || '🔊')}</span>`;

    card.innerHTML = `
      <div class="card-top-actions">
        <button type="button" class="icon-pill fav-btn ${isFav ? 'fav-active' : ''}" title="${isFav ? 'Odebrat z oblíbených' : 'Přidat do oblíbených'}">
          ${isFav ? '⭐' : '☆'}
        </button>
        <div class="card-right-pills">
          <button type="button" class="icon-pill preview-btn" title="Přehrát jen mně ve sluchátkách">🎧</button>
          <button type="button" class="icon-pill delete-btn" title="Smazat zvuk">🗑️</button>
        </div>
      </div>
      <div class="sound-visual">${visualHtml}</div>
      <div class="sound-name">${escapeHtml(sound.name)}</div>
      <div class="sound-meta">
        <span>⏱ ${formatDuration(sound.duration_ms)}</span>
        <span>•</span>
        <span>${escapeHtml(sound.uploaded_by || 'Kamarád')}</span>
      </div>
    `;

    // Klik na kartu -> Přehrát přes Discord Bota
    card.addEventListener('click', (e) => {
      if (e.target.closest('.icon-pill')) return;
      triggerPlayOnDiscord(sound);
    });

    // Hvězdička -> Oblíbené
    card.querySelector('.fav-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      toggleFavorite(sound.id);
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
  if (localPreviewAudio) {
    localPreviewAudio.pause();
    localPreviewAudio = null;
  }
  const { data, error } = await supabase.storage
    .from(STORAGE_BUCKET)
    .createSignedUrl(sound.audio_path, 300);

  if (error || !data?.signedUrl) {
    showToast('Nepodařilo se načíst audio soubor.');
    return;
  }
  localPreviewAudio = new Audio(data.signedUrl);
  localPreviewAudio.play().catch(() => {});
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
  selectedImageBlob = null;
  uploadForm.reset();
  normalizeCheckbox.checked = true;
  audioFileLabel.textContent = 'Vyber audio soubor (MP3, WAV, OGG, M4A...) nebo ho sem přetáhni';
  trimSection.classList.add('hidden');
  imagePreview.classList.add('hidden');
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
  audioFileLabel.textContent = `Načítám zvuk: ${labelName}...`;
  try {
    decodedUploadBuffer = await decodeAudioBlob(blob);
    waveformPeaks = computeWaveformPeaks(decodedUploadBuffer, 180);
    trimStartSec = 0;
    trimEndSec = decodedUploadBuffer.duration;
    trimStartRange.value = '0';
    trimEndRange.value = '100';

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

function updateTrimUI() {
  if (!decodedUploadBuffer) return;
  const total = decodedUploadBuffer.duration;
  let startPct = parseFloat(trimStartRange.value);
  let endPct = parseFloat(trimEndRange.value);

  if (startPct >= endPct - 0.5) {
    startPct = Math.max(0, endPct - 0.5);
    trimStartRange.value = String(startPct);
  }

  trimStartSec = (startPct / 100) * total;
  trimEndSec = (endPct / 100) * total;
  const cutMs = Math.max(50, (trimEndSec - trimStartSec) * 1000);

  trimTimeReadout.textContent = `${trimStartSec.toFixed(1)}s – ${trimEndSec.toFixed(1)}s (Výsledná délka: ${formatDuration(cutMs)})`;
  drawWaveform(startPct / 100, endPct / 100);
}

trimStartRange.addEventListener('input', updateTrimUI);
trimEndRange.addEventListener('input', updateTrimUI);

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

    ctx.fillStyle = inside ? '#5865f2' : 'rgba(148, 155, 164, 0.25)';
    ctx.fillRect(x, y, barWidth, barH);
  }

  // Zvýraznění ořezových hran
  const sx = startRatio * w;
  const ex = endRatio * w;
  ctx.fillStyle = '#23a55a';
  ctx.fillRect(sx, 0, 2.5, h);
  ctx.fillStyle = '#da373c';
  ctx.fillRect(Math.max(0, ex - 2.5), 0, 2.5, h);
}

function stopTrimPreview() {
  if (trimPreviewSource) {
    try {
      trimPreviewSource.stop();
    } catch {}
    trimPreviewSource = null;
  }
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
  src.onended = () => {
    trimPreviewSource = null;
    previewTrimBtn.textContent = '▶️ Přehrát oříznutou ukázku';
  };
  trimPreviewSource = src;
  previewTrimBtn.textContent = '⏹ Zastavit ukázku';
  src.start(0, trimStartSec, dur);
});

// Rychlé emoji čipy
document.getElementById('quick-emojis').addEventListener('click', (e) => {
  const btn = e.target.closest('.emoji-chip');
  if (btn) {
    soundEmojiInput.value = btn.textContent;
  }
});

// Obrázek
soundImageInput.addEventListener('change', async () => {
  const file = soundImageInput.files?.[0];
  if (!file) return;
  try {
    selectedImageBlob = await resizeImageToThumbnail(file, 256);
    imagePreview.src = URL.createObjectURL(selectedImageBlob);
    imagePreview.classList.remove('hidden');
    clearImageBtn.classList.remove('hidden');
  } catch {
    showToast('Obrázek se nepodařilo načíst.');
  }
});

clearImageBtn.addEventListener('click', () => {
  selectedImageBlob = null;
  soundImageInput.value = '';
  imagePreview.classList.add('hidden');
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
    if (selectedImageBlob) {
      imagePath = `${currentUser.id}/images/${fileId}.webp`;
      const { error: imgUpErr } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(imagePath, selectedImageBlob, { contentType: 'image/webp', upsert: false });
      if (imgUpErr) {
        imagePath = null;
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
