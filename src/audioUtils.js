/**
 * Dekódování libovolného audio souboru, výpočet křivky (waveform),
 * ořez [start, end], automatická normalizace hlasitosti a export do WAV,
 * plus zmenšení obrázku na rychlou miniaturu.
 */

let sharedAudioCtx = null;

function getAudioContext() {
  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

export async function decodeAudioBlob(fileOrBlob) {
  const arrayBuffer = await fileOrBlob.arrayBuffer();
  const ctx = getAudioContext();
  // Klonujeme buffer, protože decodeAudioData může původní detachnout
  return await ctx.decodeAudioData(arrayBuffer.slice(0));
}

export function computeWaveformPeaks(audioBuffer, barCount = 180) {
  const channels = audioBuffer.numberOfChannels;
  const length = audioBuffer.length;
  const blockSize = Math.max(1, Math.floor(length / barCount));
  const peaks = new Float32Array(barCount);

  let globalMax = 0.001;
  for (let i = 0; i < barCount; i++) {
    const start = i * blockSize;
    const end = Math.min(length, start + blockSize);
    let max = 0;
    const step = Math.max(1, Math.floor((end - start) / 256));
    for (let ch = 0; ch < channels; ch++) {
      const data = audioBuffer.getChannelData(ch);
      for (let j = start; j < end; j += step) {
        const v = Math.abs(data[j]);
        if (v > max) max = v;
      }
    }
    peaks[i] = max;
    if (max > globalMax) globalMax = max;
  }

  for (let i = 0; i < barCount; i++) {
    peaks[i] = Math.max(0.04, peaks[i] / globalMax);
  }
  return peaks;
}

/**
 * Ořízne AudioBuffer na [startSec, endSec], volitelně automaticky vyrovná
 * hlasitost (aktivní RMS na cca -15 dBFS s jemným soft-limiterem proti přebuzení)
 * a vyexportuje WAV Blob optimalizovaný i pro velmi dlouhé nahrávky.
 */
export async function trimAndNormalizeToWav(audioBuffer, startSec, endSec, normalize = true) {
  const safeStart = Math.max(0, Math.min(startSec, audioBuffer.duration - 0.05));
  const safeEnd = Math.max(safeStart + 0.05, Math.min(endSec, audioBuffer.duration));
  const durationSec = safeEnd - safeStart;

  // Volba vzorkovací frekvence a kanálů tak, aby ani 20minutová nahrávka nepřekročila limit úložiště
  let targetRate = Math.min(44100, audioBuffer.sampleRate);
  let targetChannels = Math.min(2, audioBuffer.numberOfChannels);
  if (durationSec > 240) {
    targetRate = 16000;
    targetChannels = 1;
  } else if (durationSec > 75) {
    targetRate = 24000;
    targetChannels = 1;
  }

  const frameCount = Math.max(1, Math.ceil(durationSec * targetRate));
  const offlineCtx = new OfflineAudioContext(targetChannels, frameCount, targetRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(offlineCtx.destination);
  source.start(0, safeStart, durationSec);

  const rendered = await offlineCtx.startRendering();
  const channelArrays = [];
  for (let ch = 0; ch < rendered.numberOfChannels; ch++) {
    channelArrays.push(new Float32Array(rendered.getChannelData(ch)));
  }

  if (normalize) {
    applyLoudnessNormalization(channelArrays, targetRate);
  }

  // Krátký 8ms fade-in a fade-out proti lupnutí na okrajích střihu
  const fadeSamples = Math.min(Math.floor(targetRate * 0.008), Math.floor(rendered.length / 4));
  for (let ch = 0; ch < channelArrays.length; ch++) {
    const arr = channelArrays[ch];
    for (let i = 0; i < fadeSamples; i++) {
      const gain = i / fadeSamples;
      arr[i] *= gain;
      arr[arr.length - 1 - i] *= gain;
    }
  }

  const wavBuffer = encodeWav16Bit(channelArrays, targetRate);
  return {
    blob: new Blob([wavBuffer], { type: 'audio/wav' }),
    durationMs: Math.round(durationSec * 1000),
  };
}

function applyLoudnessNormalization(channelArrays, sampleRate) {
  const len = channelArrays[0].length;
  const numCh = channelArrays.length;
  const windowSize = Math.max(1, Math.floor(sampleRate * 0.05)); // 50ms okna
  const silenceGateSq = 0.003 * 0.003; // přibližně -50 dBFS

  let activeEnergySum = 0;
  let activeFrames = 0;
  let peak = 0;

  for (let start = 0; start < len; start += windowSize) {
    const end = Math.min(len, start + windowSize);
    let winSq = 0;
    const count = (end - start) * numCh;
    for (let ch = 0; ch < numCh; ch++) {
      const arr = channelArrays[ch];
      for (let i = start; i < end; i++) {
        const s = arr[i];
        const abs = Math.abs(s);
        if (abs > peak) peak = abs;
        winSq += s * s;
      }
    }
    const meanSq = winSq / count;
    if (meanSq >= silenceGateSq) {
      activeEnergySum += meanSq;
      activeFrames++;
    }
  }

  if (peak < 0.0001) return; // prakticky ticho

  // Cílové aktivní RMS ~ 0.178 (-15 dBFS, odpovídá příjemné hlasitosti na Discordu)
  const targetRms = 0.178;
  let gain = 1.0;

  if (activeFrames > 0) {
    const currentRms = Math.sqrt(activeEnergySum / activeFrames);
    gain = targetRms / Math.max(currentRms, 0.001);
  } else {
    gain = 0.85 / peak;
  }

  // Omezení maximálního zesílení (+18 dB = ~8x), abychom nevytáhli šum mikrofonu
  gain = Math.max(0.15, Math.min(gain, 8.0));

  // Aplikace zisku + plynulý soft-knee limiter nad 0.82 do max 0.96
  const ceiling = 0.96;
  const knee = 0.82;
  const span = ceiling - knee;

  for (let ch = 0; ch < numCh; ch++) {
    const arr = channelArrays[ch];
    for (let i = 0; i < len; i++) {
      let x = arr[i] * gain;
      const sign = x < 0 ? -1 : 1;
      const ax = Math.abs(x);
      if (ax > knee) {
        x = sign * (knee + span * Math.tanh((ax - knee) / span));
      }
      arr[i] = x;
    }
  }
}

function encodeWav16Bit(channelArrays, sampleRate) {
  const numChannels = channelArrays.length;
  const numFrames = channelArrays[0].length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true);  // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // 16-bit
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let ch = 0; ch < numChannels; ch++) {
      const sample = Math.max(-1, Math.min(1, channelArrays[ch][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return buffer;
}

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export async function resizeImageToThumbnail(file, size = 256) {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  // Center-crop na čtverec
  const minSide = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - minSide) / 2;
  const sy = (bitmap.height - minSide) / 2;
  ctx.drawImage(bitmap, sx, sy, minSide, minSide, 0, 0, size, size);
  bitmap.close();

  return await new Promise((resolve) => {
    canvas.toBlob(
      (blob) => resolve(blob),
      'image/webp',
      0.86
    );
  });
}

export function formatDuration(ms) {
  if (!ms || ms <= 0) return '0:00';
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
