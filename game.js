/* BLOCK BEST - vanilla JavaScript, no dependencies */
(() => {
  'use strict';

  const SIZE = 8;
  const BEST_KEY = 'blockbest.best';
  const SOUND_KEY = 'blockbest.sound';
  const COMBO_GRACE = 3; // placements without a clear before the combo resets

  const COLORS = ['#ff4d6d', '#ff8a1f', '#ffc414', '#2ecc71', '#16c5d9', '#4f7cff', '#9b5cff', '#ff5fc0'];

  // [weight, rows]. Every orientation is listed because pieces cannot be rotated.
  const SHAPES = [
    [2, 'X'],
    [3, 'XX'], [3, 'X/X'],
    [3, 'XXX'], [3, 'X/X/X'],
    [2, 'XXXX'], [2, 'X/X/X/X'],
    [1.5, 'XXXXX'], [1.5, 'X/X/X/X/X'],
    [5, 'XX/XX'],
    [2, 'XXX/XXX/XXX'],
    [2, 'XXX/XXX'], [2, 'XX/XX/XX'],
    // small corners
    [1.5, 'XX/X.'], [1.5, 'XX/.X'], [1.5, 'X./XX'], [1.5, '.X/XX'],
    // big corners
    [1, 'XXX/X../X..'], [1, 'XXX/..X/..X'], [1, 'X../X../XXX'], [1, '..X/..X/XXX'],
    // L and J
    [.8, 'X./X./XX'], [.8, '.X/.X/XX'], [.8, 'XX/X./X.'], [.8, 'XX/.X/.X'],
    [.8, 'XXX/X..'], [.8, 'XXX/..X'], [.8, 'X../XXX'], [.8, '..X/XXX'],
    // T
    [1, 'XXX/.X.'], [1, '.X./XXX'], [1, 'X./XX/X.'], [1, '.X/XX/.X'],
    // S and Z
    [1, '.XX/XX.'], [1, 'XX./.XX'], [1, 'X./XX/.X'], [1, '.X/XX/X.']
  ].map(([weight, text]) => {
    const rows = text.split('/');
    const cells = [];
    rows.forEach((line, r) => [...line].forEach((ch, c) => { if (ch === 'X') cells.push([r, c]); }));
    return { weight, cells, rows: rows.length, cols: rows[0].length };
  });
  const TOTAL_WEIGHT = SHAPES.reduce((sum, s) => sum + s.weight, 0);

  const $ = (id) => document.getElementById(id);
  const boardEl = $('board');
  const boardWrap = boardEl.parentElement;
  const fxEl = $('fx');
  const scoreEl = $('score');
  const bestEl = $('best');
  const overlay = $('gameOver');
  const statusEl = $('status');
  const soundBtn = $('soundBtn');
  const slots = [...document.querySelectorAll('.slot')];

  /* ---------- Storage (safe in private mode) ---------- */
  const store = {
    get(key) { try { return localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { localStorage.setItem(key, value); } catch { /* ignore */ } }
  };

  /* ---------- Sound (synthesised, no audio files) ---------- */
  let soundOn = store.get(SOUND_KEY) !== 'off';
  let audio = null;

  function unlockAudio() {
    if (!soundOn) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      if (!audio) audio = new Ctx();
      if (audio.state !== 'running') audio.resume().catch(() => {});
    } catch { audio = null; }
  }

  function tone(freq, duration, delay = 0, type = 'sine', volume = .16, endFreq = freq) {
    if (!soundOn || !audio) return;
    const t = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    osc.frequency.exponentialRampToValueAtTime(endFreq, t + duration);
    gain.gain.setValueAtTime(.0001, t);
    gain.gain.exponentialRampToValueAtTime(volume, t + .012);
    gain.gain.exponentialRampToValueAtTime(.0001, t + duration);
    osc.connect(gain).connect(audio.destination);
    osc.start(t);
    osc.stop(t + duration + .02);
  }

  const sfx = {
    pick:  () => tone(420, .08, 0, 'triangle', .12, 620),
    place: () => tone(240, .12, 0, 'triangle', .22, 130),
    back:  () => tone(200, .1, 0, 'sine', .1, 150),
    clear(lines, combo) {
      const base = 440 * Math.pow(2, Math.min(combo - 1, 8) / 12);
      const notes = [1, 1.26, 1.5, 2, 2.52, 3];
      const count = Math.min(2 + lines, notes.length);
      for (let i = 0; i < count; i++) tone(base * notes[i], .22, i * .065, 'triangle', .16);
    },
    over: () => [392, 330, 262, 196].forEach((f, i) => tone(f, .3, i * .18, 'sine', .18))
  };

  function updateSoundButton() {
    soundBtn.setAttribute('aria-pressed', String(soundOn));
    soundBtn.setAttribute('aria-label', soundOn ? 'Sound on' : 'Sound off');
    soundBtn.title = soundOn ? 'Sound on' : 'Sound off';
  }

  /* ---------- Game state ---------- */
  let grid;          // grid[row][col] = colour string or null
  let pieces;        // three slots, each a piece or null
  let score = 0;
  let best = Math.max(0, parseInt(store.get(BEST_KEY), 10) || 0);
  let bestAtStart = best;
  let combo = 0;
  let movesSinceClear = 0;
  let over = false;
  let drag = null;
  let overTimer = 0;

  const cellEls = [];
  for (let i = 0; i < SIZE * SIZE; i++) {
    const el = document.createElement('div');
    el.className = 'cell';
    boardEl.appendChild(el);
    cellEls.push(el);
  }
  const cellAt = (r, c) => cellEls[r * SIZE + c];

  /* ---------- Rules ---------- */
  function canPlace(shape, row, col) {
    return shape.cells.every(([r, c]) => {
      const y = row + r;
      const x = col + c;
      return y >= 0 && y < SIZE && x >= 0 && x < SIZE && !grid[y][x];
    });
  }

  function fitsAnywhere(shape) {
    for (let r = 0; r <= SIZE - shape.rows; r++) {
      for (let c = 0; c <= SIZE - shape.cols; c++) {
        if (canPlace(shape, r, c)) return true;
      }
    }
    return false;
  }

  // Rows and columns that would be full after placing the shape
  function completedLines(shape, row, col) {
    const added = new Set(shape.cells.map(([r, c]) => (row + r) * SIZE + col + c));
    const full = (r, c) => grid[r][c] || added.has(r * SIZE + c);
    const rows = [];
    const cols = [];
    for (let i = 0; i < SIZE; i++) {
      let rowFull = true;
      let colFull = true;
      for (let j = 0; j < SIZE; j++) {
        if (!full(i, j)) rowFull = false;
        if (!full(j, i)) colFull = false;
      }
      if (rowFull) rows.push(i);
      if (colFull) cols.push(i);
    }
    return { rows, cols };
  }

  function randomShape() {
    let roll = Math.random() * TOTAL_WEIGHT;
    for (const shape of SHAPES) {
      roll -= shape.weight;
      if (roll <= 0) return shape;
    }
    return SHAPES[0];
  }

  // Deal three pieces, re-rolling so that at least one can be placed when possible
  function deal() {
    let shapes;
    for (let attempt = 0; attempt < 30; attempt++) {
      shapes = [randomShape(), randomShape(), randomShape()];
      if (shapes.some(fitsAnywhere)) break;
    }
    pieces = shapes.map((shape) => ({ shape, color: COLORS[Math.floor(Math.random() * COLORS.length)] }));
    pieces.forEach((_, i) => renderSlot(i));
  }

  /* ---------- Rendering ---------- */
  function buildPiece({ shape, color }) {
    const el = document.createElement('div');
    el.className = 'piece';
    el.style.setProperty('--cols', shape.cols);
    for (const [r, c] of shape.cells) {
      const block = document.createElement('div');
      block.className = 'block';
      block.style.setProperty('--c', color);
      block.style.gridArea = `${r + 1} / ${c + 1}`;
      el.appendChild(block);
    }
    return el;
  }

  function renderSlot(i) {
    slots[i].replaceChildren();
    slots[i].classList.remove('dragging', 'unfit');
    if (pieces[i]) slots[i].appendChild(buildPiece(pieces[i]));
  }

  function renderBoard() {
    grid.forEach((line, r) => line.forEach((color, c) => {
      const el = cellAt(r, c);
      el.className = color ? 'cell filled' : 'cell';
      if (color) el.style.setProperty('--c', color);
      else el.style.removeProperty('--c');
    }));
  }

  function renderScore(bump) {
    scoreEl.textContent = score;
    bestEl.textContent = best;
    if (bump) {
      scoreEl.classList.remove('bump');
      void scoreEl.offsetWidth; // restart the animation
      scoreEl.classList.add('bump');
    }
  }

  function markUnfit() {
    pieces.forEach((p, i) => slots[i].classList.toggle('unfit', !!p && !fitsAnywhere(p.shape)));
  }

  /* ---------- Effects ---------- */
  function addFx(className, styles, text) {
    const el = document.createElement('div');
    el.className = className;
    for (const [key, value] of Object.entries(styles)) el.style.setProperty(key, value);
    if (text) el.textContent = text;
    el.addEventListener('animationend', () => el.remove());
    fxEl.appendChild(el);
    // Fallback for elements that never animate (reduced motion)
    setTimeout(() => el.remove(), 1600);
  }

  function burst(r, c, color, delay) {
    const el = cellAt(r, c);
    const x = el.offsetLeft;
    const y = el.offsetTop;
    const w = el.offsetWidth;
    addFx('pop', {
      left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${w}px`,
      '--c': color, 'animation-delay': `${delay}ms`
    });
    for (let i = 0; i < 3; i++) {
      const angle = Math.random() * Math.PI * 2;
      const dist = w * (.7 + Math.random() * 1.3);
      addFx('spark', {
        left: `${x + w / 2 - 4}px`, top: `${y + w / 2 - 4}px`, '--c': color,
        '--dx': `${Math.cos(angle) * dist}px`, '--dy': `${Math.sin(angle) * dist}px`,
        'animation-delay': `${delay + 80}ms`, 'animation-fill-mode': 'both'
      });
    }
  }

  function floatText(text, x, y, banner) {
    // Keep the text inside the board
    const w = boardWrap.clientWidth;
    const px = banner ? w / 2 : Math.min(Math.max(x, 40), w - 40);
    if (banner) fxEl.querySelector('.banner')?.remove(); // never stack titles
    addFx(banner ? 'float banner' : 'float', { left: `${px}px`, top: `${y}px` }, text);
  }

  /* ---------- Placing a piece ---------- */
  function place(index, row, col) {
    const { shape, color } = pieces[index];
    const { rows, cols } = completedLines(shape, row, col);

    for (const [r, c] of shape.cells) grid[row + r][col + c] = color;
    pieces[index] = null;
    renderSlot(index);

    let gained = shape.cells.length;
    const lines = rows.length + cols.length;
    const cleared = new Map();
    rows.forEach((r) => { for (let c = 0; c < SIZE; c++) cleared.set(r * SIZE + c, [r, c]); });
    cols.forEach((c) => { for (let r = 0; r < SIZE; r++) cleared.set(r * SIZE + c, [r, c]); });

    const clearedColors = [...cleared.values()].map(([r, c]) => grid[r][c]);
    for (const [r, c] of cleared.values()) grid[r][c] = null;

    renderBoard();
    for (const [r, c] of shape.cells) {
      if (grid[row + r][col + c]) cellAt(row + r, col + c).classList.add('placed');
    }

    const centre = cellAt(row + Math.floor(shape.rows / 2), col + Math.floor(shape.cols / 2));
    const cx = centre.offsetLeft + centre.offsetWidth / 2;
    const cy = centre.offsetTop;

    if (lines) {
      combo += 1;
      movesSinceClear = 0;
      // More lines at once and longer streaks are worth much more
      let linePoints = 10 * lines * lines * combo;
      const boardEmpty = grid.every((line) => line.every((v) => !v));
      if (boardEmpty) linePoints += 300;
      gained += linePoints;

      [...cleared.values()].forEach(([r, c], i) => burst(r, c, clearedColors[i], (r + c) * 14));
      floatText(`+${gained}`, cx, cy, false);

      const title = boardEmpty ? 'ALL CLEAR!'
        : combo > 1 ? `COMBO ×${combo}`
        : lines > 2 ? 'AMAZING!'
        : lines === 2 ? 'DOUBLE!' : '';
      if (title) floatText(title, 0, boardWrap.clientHeight * .36, true);
      if (lines > 1 || combo > 2) {
        boardWrap.classList.remove('shake');
        void boardWrap.offsetWidth;
        boardWrap.classList.add('shake');
      }
      sfx.clear(lines, combo);
      if (navigator.vibrate && navigator.userActivation?.hasBeenActive) navigator.vibrate(lines > 1 ? [25, 30, 40] : 25);
    } else {
      movesSinceClear += 1;
      if (movesSinceClear >= COMBO_GRACE) combo = 0;
      sfx.place();
    }

    score += gained;
    if (score > best) {
      best = score;
      store.set(BEST_KEY, String(best));
    }
    renderScore(true);
    statusEl.textContent = lines
      ? `${lines} ${lines === 1 ? 'line' : 'lines'} cleared. Score ${score}.`
      : `Block placed. Score ${score}.`;

    if (pieces.every((p) => !p)) deal();
    markUnfit();
    if (!pieces.some((p) => p && fitsAnywhere(p.shape))) endGame();
  }

  function endGame() {
    over = true;
    overTimer = setTimeout(() => {
      $('finalScore').textContent = score;
      $('finalBest').textContent = best;
      $('newBest').hidden = !(score > bestAtStart);
      overlay.hidden = false;
      $('restartBtn').focus({ preventScroll: true });
      statusEl.textContent = `Game over. Score ${score}.`;
      sfx.over();
    }, 900);
  }

  function newGame() {
    cancelDrag();
    clearTimeout(overTimer);
    grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(null));
    score = 0;
    combo = 0;
    movesSinceClear = 0;
    over = false;
    bestAtStart = best;
    overlay.hidden = true;
    fxEl.replaceChildren();
    boardWrap.classList.remove('shake');
    renderBoard();
    renderScore(false);
    deal();
    markUnfit();
  }

  /* ---------- Drag and drop (Pointer Events: mouse, touch, pen) ---------- */
  function clearPreview() {
    grid.forEach((line, r) => line.forEach((color, c) => {
      const el = cellAt(r, c);
      el.classList.remove('ghost', 'will-clear');
      if (color) el.style.setProperty('--c', color);
      else el.style.removeProperty('--c');
    }));
  }

  function showPreview() {
    clearPreview();
    if (!drag.target) return;
    const { shape, color } = drag.piece;
    const { row, col } = drag.target;

    for (const [r, c] of shape.cells) {
      const el = cellAt(row + r, col + c);
      el.classList.add('ghost');
      el.style.setProperty('--c', color);
    }
    const { rows, cols } = completedLines(shape, row, col);
    const light = (r, c) => {
      const el = cellAt(r, c);
      el.classList.add('will-clear');
      el.style.setProperty('--hint', color);
    };
    rows.forEach((r) => { for (let c = 0; c < SIZE; c++) light(r, c); });
    cols.forEach((c) => { for (let r = 0; r < SIZE; r++) light(r, c); });
  }

  function onPointerDown(event) {
    const index = Number(event.currentTarget.dataset.slot);
    if (drag || over || !pieces[index]) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    event.preventDefault();
    unlockAudio();

    const piece = pieces[index];
    const first = cellAt(0, 0).getBoundingClientRect();
    const next = cellAt(0, 1).getBoundingClientRect();
    const step = next.left - first.left;

    const el = buildPiece(piece);
    el.classList.add('drag-piece');
    el.style.setProperty('--size', `${first.width}px`);
    el.style.gap = `${step - first.width}px`;
    document.body.appendChild(el);

    drag = {
      id: event.pointerId,
      touch: event.pointerType !== 'mouse',
      index, piece, el, step,
      startX: event.clientX,
      startY: event.clientY,
      moved: false,
      target: null
    };
    slots[index].classList.add('dragging');
    moveDrag(event.clientX, event.clientY);
    sfx.pick();
  }

  function moveDrag(x, y) {
    const { el, piece, step, touch } = drag;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    const left = x - width / 2;
    // On touch screens, lift the piece so the finger does not hide it
    const top = touch ? y - height - 55 : y - height / 2;
    el.style.transform = `translate(${left}px, ${top}px)`;

    const origin = cellAt(0, 0).getBoundingClientRect();
    const col = Math.round((left - origin.left) / step);
    const row = Math.round((top - origin.top) / step);
    const valid = drag.moved && canPlace(piece.shape, row, col);
    const target = valid ? { row, col } : null;

    if (target?.row !== drag.target?.row || target?.col !== drag.target?.col) {
      drag.target = target;
      showPreview();
    }
  }

  function onPointerMove(event) {
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault();
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 8) drag.moved = true;
    moveDrag(event.clientX, event.clientY);
  }

  function onPointerUp(event) {
    if (!drag || event.pointerId !== drag.id) return;
    unlockAudio(); // some mobile browsers only unlock audio on release
    if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 8) drag.moved = true;
    moveDrag(event.clientX, event.clientY);

    const { index, target, el, moved } = drag;
    if (target) {
      drag = null;
      el.remove();
      clearPreview();
      place(index, target.row, target.col);
      return;
    }

    // Invalid drop: glide back to the tray
    const home = slots[index].getBoundingClientRect();
    el.classList.add('returning');
    el.style.transform =
      `translate(${home.left + (home.width - el.offsetWidth) / 2}px, ${home.top + (home.height - el.offsetHeight) / 2}px) scale(.5)`;
    drag = null;
    clearPreview();
    if (moved) sfx.back();
    setTimeout(() => {
      el.remove();
      if (!drag || drag.index !== index) slots[index].classList.remove('dragging');
    }, 180);
  }

  function cancelDrag() {
    document.querySelectorAll('.drag-piece').forEach((el) => el.remove());
    slots.forEach((s) => s.classList.remove('dragging'));
    if (!drag) return;
    drag = null;
    clearPreview();
  }

  /* ---------- Events ---------- */
  slots.forEach((slot) => slot.addEventListener('pointerdown', onPointerDown));
  window.addEventListener('pointermove', onPointerMove, { passive: false });
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('pointercancel', (e) => { if (drag && e.pointerId === drag.id) cancelDrag(); });
  window.addEventListener('blur', cancelDrag);
  window.addEventListener('resize', cancelDrag);
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape') cancelDrag(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelDrag(); });
  document.addEventListener('contextmenu', (e) => e.preventDefault());

  $('newBtn').addEventListener('click', () => { unlockAudio(); newGame(); sfx.pick(); });
  $('restartBtn').addEventListener('click', () => { unlockAudio(); newGame(); sfx.pick(); });
  soundBtn.addEventListener('click', () => {
    soundOn = !soundOn;
    store.set(SOUND_KEY, soundOn ? 'on' : 'off');
    updateSoundButton();
    unlockAudio();
    sfx.pick();
  });

  updateSoundButton();
  newGame();
})();
