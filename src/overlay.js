const SLICES_PER_PAGE = 8;
const CX = 310;
const CY = 310;
const R_IN = 92;
const R_OUT = 292;
const R_LABEL = 194;

const wheelSvg = document.getElementById('wheel-svg');
const sliceItemsEl = document.getElementById('slice-items');
const centerHub = document.getElementById('center-hub');
const hubIcon = document.getElementById('hub-icon');
const hubTitle = document.getElementById('hub-title');
const hubSub = document.getElementById('hub-sub');
const pageCategory = document.getElementById('page-category');
const pageCounter = document.getElementById('page-counter');

let pages = [{ title: '⭐ Oblíbené', items: [] }];
let currentPageIdx = 0;
let hoveredSlot = -1; // -1 = Střed (Zrušit), 0..7 = slot

function polarToCartesian(cx, cy, r, angleRad) {
  return {
    x: cx + r * Math.cos(angleRad),
    y: cy + r * Math.sin(angleRad),
  };
}

function createWedgePath(slotIndex) {
  const sliceAngle = (Math.PI * 2) / SLICES_PER_PAGE;
  const gap = 0.022; // jemná mezera mezi výsečemi
  const centerAngle = -Math.PI / 2 + slotIndex * sliceAngle;
  const startAngle = centerAngle - sliceAngle / 2 + gap;
  const endAngle = centerAngle + sliceAngle / 2 - gap;

  const p1 = polarToCartesian(CX, CY, R_OUT, startAngle);
  const p2 = polarToCartesian(CX, CY, R_OUT, endAngle);
  const p3 = polarToCartesian(CX, CY, R_IN, endAngle);
  const p4 = polarToCartesian(CX, CY, R_IN, startAngle);

  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${R_OUT} ${R_OUT} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${R_IN} ${R_IN} 0 0 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    'Z',
  ].join(' ');
}

function buildPages(sounds = [], favoriteIds = []) {
  const favSet = new Set(favoriteIds);
  const favSounds = sounds.filter((s) => favSet.has(s.id));
  const otherSounds = sounds.filter((s) => !favSet.has(s.id));
  const result = [];

  if (favSounds.length > 0) {
    const totalFavPages = Math.ceil(favSounds.length / SLICES_PER_PAGE);
    for (let i = 0; i < favSounds.length; i += SLICES_PER_PAGE) {
      const pageNum = Math.floor(i / SLICES_PER_PAGE) + 1;
      const suffix = totalFavPages > 1 ? ` (${pageNum}/${totalFavPages})` : '';
      result.push({
        title: `⭐ Moje oblíbené${suffix}`,
        items: favSounds.slice(i, i + SLICES_PER_PAGE),
      });
    }
  }

  if (otherSounds.length > 0) {
    const labelBase = favSounds.length > 0 ? '🎵 Další zvuky' : '🎵 Všechny zvuky';
    for (let i = 0; i < otherSounds.length; i += SLICES_PER_PAGE) {
      result.push({
        title: labelBase,
        items: otherSounds.slice(i, i + SLICES_PER_PAGE),
      });
    }
  }

  if (result.length === 0) {
    result.push({ title: 'Soundboard je zatím prázdný', items: [] });
  }

  pages = result;
  if (currentPageIdx >= pages.length) {
    currentPageIdx = 0;
  }
}

function renderWheel() {
  const page = pages[currentPageIdx] || { title: 'Soundboard', items: [] };
  pageCategory.textContent = page.title;
  pageCounter.textContent = `${currentPageIdx + 1} / ${pages.length}`;

  wheelSvg.innerHTML = '';
  sliceItemsEl.innerHTML = '';

  const sliceAngle = (Math.PI * 2) / SLICES_PER_PAGE;

  for (let i = 0; i < SLICES_PER_PAGE; i++) {
    const sound = page.items[i] || null;
    const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    pathEl.setAttribute('d', createWedgePath(i));
    pathEl.setAttribute(
      'class',
      `wedge-path${!sound ? ' is-empty' : ''}${hoveredSlot === i && sound ? ' is-active' : ''}`
    );
    pathEl.dataset.slot = String(i);
    wheelSvg.appendChild(pathEl);

    const angle = -Math.PI / 2 + i * sliceAngle;
    const pos = polarToCartesian(CX, CY, R_LABEL, angle);
    const itemEl = document.createElement('div');
    itemEl.className = `slice-item${hoveredSlot === i && sound ? ' is-active' : ''}`;
    itemEl.style.left = `${pos.x}px`;
    itemEl.style.top = `${pos.y}px`;
    itemEl.dataset.slot = String(i);

    if (sound) {
      const visual = sound.imageUrl
        ? `<img src="${sound.imageUrl}" alt="" />`
        : `<span>${escapeHtml(sound.emoji || '🔊')}</span>`;
      itemEl.innerHTML = `
        <div class="slice-visual">${visual}</div>
        <div class="slice-label">${escapeHtml(sound.name)}</div>
      `;
    } else {
      itemEl.innerHTML = `<div class="slice-empty-dot"></div>`;
    }

    sliceItemsEl.appendChild(itemEl);
  }

  updateCenterHub();
}

function updateHoverHighlight() {
  const page = pages[currentPageIdx] || { items: [] };
  const paths = wheelSvg.querySelectorAll('.wedge-path');
  const items = sliceItemsEl.querySelectorAll('.slice-item');

  paths.forEach((p, idx) => {
    const hasSound = Boolean(page.items[idx]);
    p.classList.toggle('is-active', idx === hoveredSlot && hasSound);
  });

  items.forEach((el, idx) => {
    const hasSound = Boolean(page.items[idx]);
    el.classList.toggle('is-active', idx === hoveredSlot && hasSound);
  });

  updateCenterHub();
}

function updateCenterHub() {
  const page = pages[currentPageIdx] || { items: [] };
  const activeSound = hoveredSlot >= 0 ? page.items[hoveredSlot] : null;

  if (!activeSound) {
    centerHub.className = 'center-hub is-cancel';
    hubIcon.textContent = '✕';
    hubTitle.textContent = 'Zrušit';
    hubSub.textContent = pages.length > 1 ? 'Kolečko myši = další strana' : 'Ponech ve středu pro zrušení';
  } else {
    centerHub.className = 'center-hub has-selection';
    hubIcon.textContent = activeSound.emoji || '🔊';
    hubTitle.textContent = activeSound.name;
    hubSub.textContent = 'Pusť klávesu pro přehrání';
  }
}

function updateCursorFromStageCoords(stageX, stageY) {
  const dx = stageX - CX;
  const dy = stageY - CY;
  const dist = Math.hypot(dx, dy);

  let nextSlot = -1;
  if (dist >= R_IN) {
    const sliceAngle = (Math.PI * 2) / SLICES_PER_PAGE;
    // Posun tak, aby 0 rad bylo nahoře uprostřed slotu 0
    let angle = Math.atan2(dy, dx) + Math.PI / 2 + sliceAngle / 2;
    while (angle < 0) angle += Math.PI * 2;
    angle = angle % (Math.PI * 2);
    nextSlot = Math.floor(angle / sliceAngle) % SLICES_PER_PAGE;
  }

  if (nextSlot !== hoveredSlot) {
    hoveredSlot = nextSlot;
    updateHoverHighlight();
    notifySelectedSound();
  }
}

function notifySelectedSound() {
  if (!window.overlayAPI) return;
  const page = pages[currentPageIdx] || { items: [] };
  const activeSound = hoveredSlot >= 0 ? page.items[hoveredSlot] || null : null;
  window.overlayAPI.setHoveredSound(activeSound);
}

function stepPage(delta) {
  if (pages.length <= 1) return;
  currentPageIdx = (currentPageIdx + delta + pages.length) % pages.length;
  renderWheel();
  notifySelectedSound();
}

// Podpora kolečka myši přímo v okně i z globálního hooku
let lastWheelTs = 0;
window.addEventListener('wheel', (e) => {
  const now = Date.now();
  if (now - lastWheelTs < 85) return;
  lastWheelTs = now;
  stepPage(e.deltaY > 0 ? 1 : -1);
});

window.addEventListener('mousemove', (e) => {
  const rect = wheelSvg.getBoundingClientRect();
  updateCursorFromStageCoords(e.clientX - rect.left, e.clientY - rect.top);
});

if (window.overlayAPI) {
  window.overlayAPI.onOpen(({ sounds, favoriteIds, cursorX, cursorY }) => {
    currentPageIdx = 0;
    hoveredSlot = -1;
    buildPages(sounds, favoriteIds);
    renderWheel();
    if (typeof cursorX === 'number' && typeof cursorY === 'number') {
      const rect = wheelSvg.getBoundingClientRect();
      updateCursorFromStageCoords(cursorX - rect.left, cursorY - rect.top);
    }
    notifySelectedSound();
  });

  window.overlayAPI.onDataSync(({ sounds, favoriteIds }) => {
    buildPages(sounds, favoriteIds);
    renderWheel();
  });

  window.overlayAPI.onCursorMove(({ x, y }) => {
    const rect = wheelSvg.getBoundingClientRect();
    updateCursorFromStageCoords(x - rect.left, y - rect.top);
  });

  window.overlayAPI.onWheel(({ delta }) => {
    const now = Date.now();
    if (now - lastWheelTs < 85) return;
    lastWheelTs = now;
    stepPage(delta > 0 ? 1 : -1);
  });
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

renderWheel();
