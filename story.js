'use strict';
const durationMs = 180000;
const makeStage = s => ({...s, pattern:s.pattern.replaceAll(" ",""), beat:60000/s.bpm});
// End every tempo with 125 ms left for the last tap and its full bonus window.
const makePractice = bpm => makeStage({
  name:'박자 실험', track:'metronome', isPractice:true, bpm, firstBeatMs:60000/bpm - 125,
  pattern:'YYYY BBBB YYBB YYBB YYYB BBBY YYBB YYBB YBYB YYYY YBBB BYYB BYYB BYYY BBBB Y',
  colorOnBeat:true,
});
const $ = id => document.getElementById(id);
const game = $('game'), gauge = $('gauge');
const inner = $('beat-inner'), outer = $('beat-outer'), center = $('beat-center');
const hitMarker = $('beat-hit'), hitFlash = $('beat-flash');
const feverGauge = $('fever-gauge');
// Gauge changes are percentage points. Drain rates use seconds, the song clock uses ms.
const rules = {
  beatGain:2, doubleBeatGain:1, offBeatLoss:.25, missedBeatLoss:1,
  feverGain:4, missLoss:8, feverMissLoss:20,
  feverDrainPerSecond:20, feverAcceleration:1,
  doubleAt:200/3, exitAt:50
};
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const beatWindow = 90, goodWindow = 110;
// Sweep the moving chevron's exact shape between the two bonus boundaries.
const entryX = $('beat-entry').x.baseVal.value, exitX = $('beat-exit').x.baseVal.value;
const edgeAt = x => Array.from($('beat-shape').points, p => (p.x + x) + ',' + p.y);
$('beat-band').setAttribute('points', [...edgeAt(entryX), ...edgeAt(exitX).reverse()].join(' '));
const bandWidth = entryX - exitX;
const travelSpeed = bandWidth / (2 * beatWindow);
const options = $('options'), optionsButton = $('options-button');
const guideKeys = {
  'gauge-position':'color-rail.gauge-position',
  'beat-display':'color-rail.beat-display.v2',
  'beat-spacing':'color-rail.beat-spacing'
};
const tiles = [...document.querySelectorAll('.train > .tile')];
const historyRow = document.querySelector('.history');
const carrier = document.querySelector('.carrier');
let stage, selected, count, score, pending, song, frame, motion, messageTimer, fever;
let hit = null;
const color = i => stage.pattern[i % stage.pattern.length] === 'Y' ? 'yellow' : 'blue';
const beatRate = () => fever.mode === 'normal' ? 1 : 2;
const beatInterval = () => stage.beat / beatRate();
function nearestBeat(t) {
  const interval = beatInterval();
  return stage.firstBeatMs + Math.max(0, Math.round((t - stage.firstBeatMs) / interval)) * interval;
}
// Derive each beat from the song origin so missed frames and tempo changes don't shift the grid.
function nextUnjudgedBeat() {
  const interval = beatInterval();
  const index = Math.floor((fever.judgedThrough - stage.firstBeatMs) / interval + 1e-9) + 1;
  return stage.firstBeatMs + Math.max(0,index) * interval;
}
// Scale both the chevrons and their hit window, so even 480 BPM has distinct beats.
const beatOffset = (t, beat) => (t - beat) * beatRate();
// The timing bonus is shared by scoring, gauge charge, and the moving guide.
function beatCredit(d) {
  const distance = Math.abs(d);
  if (distance <= beatWindow + 1e-7) return 1;
  return distance <= goodWindow + 1e-7 ? .5 : 0;
}

// A switch and a drive can both score, but only one can advance the streak per beat.
function registerBeat(beat) {
  if (beat <= fever.judgedThrough + 1e-7) return 0;
  fever.judgedThrough = beat;
  return ++fever.streak;
}

function changeFever(amount) {
  const value = fever.value + amount;
  fever.value = value < 1e-7 ? 0 : value >= 100 - 1e-7 ? 100 : value;
  // Both fast modes end at 50%. Starting double tempo still requires two thirds.
  const aboveExit = fever.value > rules.exitAt + 1e-7;
  const active = fever.mode === 'fever' ? aboveExit : fever.value === 100;
  const doubled = fever.mode === 'double' ? aboveExit : fever.value >= rules.doubleAt - 1e-7;
  const mode = active ? 'fever' : doubled ? 'double' : 'normal';
  if (mode === fever.mode) return;
  if (mode === 'double' || fever.mode === 'fever') {
    // Never charge for half-beats before double speed, or beats that passed in fever.
    fever.judgedThrough = Math.max(fever.judgedThrough,fever.time);
  }
  fever.mode = mode;
  if (active) {
    fever.streak = 0;
    fever.started = fever.time;
    gauge.classList.remove('bonus','good');
    center.removeAttribute('transform');
  }
  song?.setBeatMode?.(mode);
}

function advanceFever(t) {
  if (t <= fever.time) return;
  if (fever.mode === 'fever') {
    // Integrate the rising drain so the same input sequence works at any frame rate.
    const seconds = (t - fever.time) / 1000;
    const age = (fever.time - fever.started) / 1000;
    const a = rules.feverAcceleration;
    const rate = rules.feverDrainPerSecond + a * age;
    const loss = seconds * (rate + a * seconds / 2);
    const aboveExit = fever.value - rules.exitAt;
    if (loss < aboveExit - 1e-7) {
      fever.time = t;
      changeFever(-loss);
      return;
    }
    // A long frame can include both the end of fever and later missed beats.
    const untilExit = 2 * aboveExit / (rate + Math.sqrt(rate * rate + 2 * a * aboveExit));
    fever.time += untilExit * 1000;
    changeFever(-aboveExit);
  }
  fever.time = t;
  while (fever.value > 0) {
    const beat = nextUnjudgedBeat();
    if (beatOffset(t,beat) <= goodWindow + 1e-7) break;
    fever.judgedThrough = beat;
    fever.streak = 0;
    changeFever(-rules.missedBeatLoss);
  }
}

function drawFever() {
  const {mode,value} = fever;
  const active = mode === 'fever';
  if (game.dataset.beatMode !== mode) {
    game.dataset.beatMode = mode;
    $('fever-mode').textContent = active ? 'FEVER!' : mode === 'double' ? '박자 ×2' : 'FEVER';
    gauge.setAttribute('aria-label', active ? '피버 · 박자와 관계없이 조이기' : '박자 가이드');
    $('beat-window').setAttribute('display',active ? 'none' : 'inline');
    for (const marker of [inner,outer,$('hit-symbol')]) {
      marker.setAttribute('href',active ? '#fever-bolt' : '#chevron');
    }
    for (const outline of [$('beat-halo'),hitFlash]) {
      outline.setAttribute('href',active ? '#bolt-shape' : '#beat-shape');
    }
    if (stage.isPractice) $('stage-name').textContent = (stage.bpm * beatRate()) + ' BPM';
  }
  // Keep the display above 50% until the tempo actually drops.
  const percent = active ? Math.ceil(value)
    : mode === 'double' ? Math.min(99, Math.max(rules.exitAt + 1, Math.round(value)))
    : value === 0 ? 0 : Math.min(66, Math.max(1, Math.round(value)));
  feverGauge.classList.toggle('low',value < 15);
  $('fever-fill').style.transform = 'scaleX(' + value / 100 + ')';
  if (feverGauge.getAttribute('aria-valuenow') !== String(percent)) {
    feverGauge.setAttribute('aria-valuenow',percent);
    $('fever-percent').textContent = percent + '%';
  }
}

function setGuideOption(name, value, save = true) {
  const choices = [...options.querySelectorAll(`input[name="${name}"]`)];
  const choice = choices.find(input => input.value === value) || choices.find(input => input.defaultChecked);
  choice.checked = true;
  game.setAttribute('data-' + name, choice.value);
  if (name === 'beat-display') {
    outer.setAttribute('display',choice.value === 'all' ? 'inline' : 'none');
  }
  if (song && name !== 'gauge-position') drawBeat(fever.time);
  if (save) {
    try { localStorage.setItem(guideKeys[name], choice.value); } catch { /* Storage can be blocked on file://. */ }
  }
}

function showOptions(open) {
  options.hidden = !open;
  optionsButton.setAttribute('aria-expanded', String(open));
  const focus = open ? options.querySelector(':checked') : song ? game : $('go').hidden ? $('practice') : $('go');
  focus.focus({preventScroll:true});
}

for (const [name, key] of Object.entries(guideKeys)) {
  let saved;
  try { saved = localStorage.getItem(key); } catch { /* Keep the default. */ }
  setGuideOption(name, saved, false);
}
optionsButton.onclick = () => showOptions(options.hidden);
$('options-close').onclick = () => showOptions(false);
options.onchange = e => setGuideOption(e.target.name, e.target.value);

function beatX(d) {
  const narrow = game.dataset.beatSpacing === 'narrow';
  // Both bolt speeds end at the same distance from the drill.
  if (fever.mode === 'fever') return 76 + (narrow ? 96 : 144) * (.5 - d / stage.beat);
  // Only standard spacing adds an extra band width per beat before the timing marks.
  const untilEntry = -beatWindow - d;
  const speed = !narrow && untilEntry > 0 ? travelSpeed + bandWidth / stage.beat : travelSpeed;
  return entryX + untilEntry * speed;
}

// Capture the exact position before this hit can change the plate or tempo.
function pulseBeat(t, beat, good) {
  hit = {start:t, beat, good, x:beatX(beatOffset(t,beat))};
  hitMarker.style.color = 'var(--' + selected + ')';
  inner.setAttribute('opacity',0);
  drawHit(t, beat);
}

function clearHit() {
  hit = null;
  hitMarker.setAttribute('opacity', 0);
}

function drawHit(t, cueBeat) {
  // Finish the pulse before the next GOOD window, even on a tempo change.
  const interval = beatInterval();
  const nextStart = hit.beat + interval - (fever.mode === 'fever' ? 0 : goodWindow / beatRate());
  const duration = Math.max(1, Math.min(210, interval * .45, nextStart - hit.start));
  const p = (t - hit.start) / duration;
  if (p < 0) return clearHit();
  if (p >= 1 - 1e-7) {
    // Never redisplay a beat whose pulse has already ended.
    if (cueBeat > hit.beat + 1e-7) return clearHit();
    hitMarker.setAttribute('opacity',0);
    return;
  }
  // Quick expansion, a short hold, then ease back to normal before fading out.
  const grow = Math.min(1,p / .26);
  const shrink = Math.min(1,Math.max(0,(p - .36) / .5));
  const pulse = (1 - (1-grow)**3) * (1 - shrink*shrink*(3-2*shrink));
  const scale = 1 + (hit.good ? .30 : .75) * (reduceMotion.matches ? .2 : 1) * pulse;
  // Keep scored chevrons pinned while the bolts drift toward the center.
  const x = fever.mode === 'fever' ? hit.x - Math.max(0, hit.x - 84) * shrink : hit.x;
  hitMarker.setAttribute('transform', `translate(${x} 0) scale(${scale})`);
  hitMarker.setAttribute('opacity',Math.min(1,(1-p) / .2));
  hitFlash.setAttribute('opacity',(hit.good ? .45 : 1) * (1 - shrink));
}

// The preview passes its position to the current cue halfway between beats.
function drawPreview(d, active) {
  const progress = Math.max(0, .5 + d / stage.beat);
  const opacity = progress * (2 - progress);
  outer.setAttribute('transform', `translate(${beatX(d - stage.beat)} 0) scale(${.88 + .12 * opacity})`);
  outer.setAttribute('opacity', opacity);
  // Fade the current cue out as the preview moves into its place.
  const fadeMs = Math.min(110, stage.beat / 2 - goodWindow);
  const fade = active ? (d / stage.beat - .3) * 5 : (d - goodWindow) / fadeMs;
  return 1 - fade;
}

function drawBeat(t) {
  const active = fever.mode === 'fever';
  const preview = game.dataset.beatDisplay === 'all';
  let beat = nearestBeat(t);
  // In single mode the next cue takes over as soon as the old window expires.
  if (!preview && !active && beatOffset(t,beat) > goodWindow + 1e-7) beat += beatInterval();
  const d = beatOffset(t, beat);
  const credit = active ? 0 : beatCredit(d);
  const x = beatX(d);
  const focus = Math.max(0, 1 - Math.abs(d) / beatWindow);
  const fadeMs = Math.min(80, stage.beat - 2 * goodWindow);
  const opacity = preview ? drawPreview(d, active)
    : active ? (.5 - Math.abs(d) / stage.beat) * 8 : (d + stage.beat - goodWindow) / fadeMs;
  gauge.classList.toggle('bonus', credit === 1);
  gauge.classList.toggle('good', credit === .5);
  if (hit) drawHit(t, beat);
  inner.setAttribute('transform', `translate(${x} 0)`);
  const replaced = hit && (!preview || hit.beat >= beat - 1e-7);
  inner.setAttribute('opacity', replaced ? 0 : Math.min(1,Math.max(0,opacity)));
  const scale = 1.06 + .10*credit + .14*focus;
  center.setAttribute('transform', `scale(${reduceMotion.matches ? 1.06 : scale})`);
}

function render() {
  const target = color(count), change = selected !== target;
  game.dataset.choice = selected;
  game.dataset.targetColor = target;
  $('target').setAttribute('aria-label', target === 'blue' ? '파란 판' : '노란 판');
  gauge.classList.toggle('needs-switch', change);
  $('color-cue').hidden = !change;
  $('color-cue').textContent = target === 'blue' ? '파랑으로 변경' : '노랑으로 변경';
  $('selected-name').textContent = selected === 'blue' ? '파랑' : '노랑';
  $('stage-progress').textContent = stage.isPractice
    ? '작업 ' + count + '장 · 가산점 +' + (score - count)
    : count + ' / ' + stage.goal + '장';
  $('score').textContent = String(score).padStart(2,'0');
  tiles.forEach((tile,i) => tile.dataset.color = color(count+i));
}

function panel(title, button = '', action = null, stats = '') {
  cancelAnimationFrame(frame);
  clearHit();
  song?.stop();
  song = null;
  game.classList.remove('playing');
  $('title').textContent = title;
  $('stats').hidden = !stats;
  $('stats').textContent = stats;
  $('practice-modes').hidden = !!stats;
  $('back-to-menu').hidden = fever.value > 0;
  $('end-practice').hidden = true;
  $('go').textContent = button;
  $('go').onclick = action;
  $('go').hidden = $('go').disabled = !action;
  $('panel').hidden = false;
  showOptions(false);
}

function menu() {
  reset(makePractice(120));
  panel('COLOR RAIL');
}
$('back-to-menu').onclick = menu;

function stats() {
  return stage.isPractice
    ? '작업 ' + count + '장　가산점 +' + (score - count) + '　점수 ' + score
    : '완료 ' + count + ' / ' + stage.goal + '　점수 ' + score;
}

function finishPractice() {
  panel('실험 종료','메인 메뉴',menu,stats());
}

for (const button of $('practice-modes').querySelectorAll('button')) {
  const mode = makePractice(Number(button.value));
  button.textContent = mode.bpm + ' BPM';
  button.onclick = () => start(mode);
}
$('end-practice').onclick = () => {
  if (song && syncClock(song.elapsedMs())) finishPractice();
};

function reset(next) {
  motion?.cancel();
  historyRow.replaceChildren();
  game.classList.remove('driving','miss','charging','soft-hit');
  stage = next;
  fever = {value:100/3, mode:'normal', time:0, started:0, judgedThrough:-1, streak:0};
  clearHit();
  count = score = 0;
  pending = false;
  selected = 'yellow';
  $('stage-number').textContent = stage.isPractice ? stage.name : String(stage.number).padStart(2,'0');
  $('stage-name').textContent = stage.isPractice ? stage.bpm + ' BPM' : stage.name;
  message('');
  drawFever();
  render();
}

function start(next) {
  if (!options.hidden) showOptions(false);
  reset(next);
  $('end-practice').hidden = !stage.isPractice;
  $('panel').hidden = true;
  game.classList.add('playing');
  game.focus();
  function audioError() {
    panel('재생 오류','메인 메뉴',menu,'박자 소리를 재생할 수 없습니다. 브라우저의 소리 설정을 확인하세요.');
  }
  try {
    song = WorkSong.start({track:stage.track, durationMs, beat:stage.beat, firstBeatMs:stage.firstBeatMs, onError:audioError});
  } catch (error) {
    if (!stage.isPractice) throw error;
    return audioError();
  }
  tick();
}

function gameOver() {
  if (fever.value > 0) return false;
  drawFever();
  panel('게임 오버','다시 도전',() => start(stage),stats());
  return true;
}

// Settle expired windows before both inputs and animation frames.
function syncClock(t) {
  advanceFever(Math.min(t,durationMs));
  if (gameOver()) return false;
  if (t < durationMs) return true;
  if (stage.isPractice) finishPractice();
  else {
    const clear = count >= stage.goal;
    const end = clear && !stage.next;
    panel(clear ? '스테이지 완료' : '목표 미달',end ? '메인 메뉴' : clear ? '다음 스테이지' : '다시 도전',
      end ? menu : () => start(clear ? stage.next : stage),stats());
  }
  return false;
}

function tick() {
  const t = song.elapsedMs();
  if (!syncClock(t)) return;
  const sec = Math.ceil((durationMs-t)/1000);
  $('stage-clock').textContent = Math.floor(sec/60)+':'+String(sec%60).padStart(2,'0');
  drawFever();
  drawBeat(t);
  frame = requestAnimationFrame(tick);
}

function message(text) {
  clearTimeout(messageTimer);
  $('gauge-feedback').textContent = text;
  messageTimer = setTimeout(() => $('gauge-feedback').textContent = '',420);
}

function advance() {
  const pitch = tiles[1].getBoundingClientRect().left - tiles[0].getBoundingClientRect().left;
  const offset = pitch + Math.max(0,carrier.getBoundingClientRect().left-game.getBoundingClientRect().left);
  motion?.cancel();
  const tile = document.createElement('div');
  tile.className = 'tile';
  tile.dataset.color = selected;
  historyRow.append(tile);
  while (historyRow.childElementCount > 7 + Math.ceil(offset/pitch)) historyRow.firstChild.remove();
  if (reduceMotion.matches) return;
  carrier.style.setProperty('--tread-overhang',Math.ceil(offset/pitch)*pitch+'px');
  motion = carrier.animate([{transform:'translateX('+offset+'px)'},{transform:'translateX(0)'}],
    {duration:140,easing:'ease-out'});
}

function input(change) {
  if (!song) return;
  const t = song.elapsedMs();
  if (!syncClock(t)) return;
  const active = fever.mode === 'fever';
  const beat = nearestBeat(t);
  const credit = active ? 0 : beatCredit(beatOffset(t, beat));
  const good = credit === .5;
  game.classList.remove('driving','miss','charging','soft-hit');
  void game.offsetWidth;
  if (change) selected = selected === 'yellow' ? 'blue' : 'yellow';
  const correct = selected === color(count);
  if (!correct || !credit) fever.streak = 0;
  if (!correct) {
    game.classList.add('miss');
    clearHit();
    changeFever(active ? -rules.feverMissLoss : -rules.missLoss);
    message(change ? '색 변경 실패' : '색 불일치');
  } else {
    const streak = credit ? registerBeat(beat) : 0;
    if (good) game.classList.add('soft-hit');
    if (active || credit) pulseBeat(t, beat, good);
    if (active || streak >= 2) {
      game.classList.add('charging');
      // The double-tempo section starts at 2/3 and takes 34 full-credit beats.
      const gain = active ? rules.feverGain : fever.mode === 'double' ? rules.doubleBeatGain * credit
        : Math.min(rules.beatGain * credit, rules.doubleAt - fever.value);
      changeFever(gain);
    } else if (!credit) {
      changeFever(-rules.offBeatLoss);
    }
    const feedback = streak === 1 ? ' · 충전 준비' : streak > 1 ? ' · ' + streak + '연속' : '';
    if (change) {
      const points = pending && stage.colorOnBeat ? credit : 0;
      pending = false;
      score += points;
      if (good) message('색 변경 GOOD' + (points ? ' +' + points + '점' : '') + feedback);
      else if (active || credit) message((points ? '색 변경 +1점' : '색 변경 성공') + feedback);
      else message('색 변경 · 엇박 −' + rules.offBeatLoss + '%p');
    } else {
      advance();
      count++;
      pending = selected !== color(count);
      score += active ? 2 : 1 + credit;
      if (active) message('피버 +2점');
      else if (credit) message((good ? 'GOOD +1.5점' : '박자 성공 +2점') + feedback);
      else message('엇박 +1점 · −' + rules.offBeatLoss + '%p');
      game.classList.add('driving');
    }
  }
  if (gameOver()) return;
  drawFever();
  render();
}

game.oncontextmenu = e => e.preventDefault();
game.onpointerdown = e => {
  if (e.target.closest('#options, #options-button')) return;
  if (!options.hidden) {
    showOptions(false);
    return;
  }
  if (!song || ![0,2].includes(e.button)) return;
  e.preventDefault();
  input(e.button === 2 || !!e.target.closest('#swatch,#color-cue'));
};
document.onkeydown = e => {
  if (e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
  if (!options.hidden) {
    if (e.code === 'Escape') showOptions(false);
    return;
  }
  if (e.code === 'Escape') { menu(); return; }
  if (!song) return;
  if (e.code === 'KeyP') {
    setGuideOption('gauge-position',game.dataset.gaugePosition === 'center' ? 'top' : 'center');
    return;
  }
  if (e.target === optionsButton) return;
  if (['ArrowLeft','ArrowRight','Space'].includes(e.code)) {
    e.preventDefault();
    input(e.code !== 'Space');
  }
};
menu();
