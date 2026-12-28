// Video del giro d'acquisto di un avviso, per vedere passo per passo cosa fa il bot e dove si ferma.
//
// Durante l'acquisto si scatta una foto JPEG della scheda circa una volta al secondo (Page.captureScreenshot)
// e la si salva su disco, nient'altro. Lo "screencast" continuo di Chromium sarebbe più fluido ma cattura ogni
// fotogramma delle animazioni (es. le rotelline di caricamento) e su una VPS piccola rallenterebbe l'acquisto.
// Anche una foto, lì, costa più di un secondo mentre una pagina si carica: per questo le foto si fermano mentre il
// bot aspetta e legge una pagina (hold) e riprendono appena ha finito (release), quando il browser è libero.
// A giro finito, con la scheda già chiusa, ffmpeg (installato da Playwright insieme a Chromium) monta le foto in un
// .webm a bassa priorità. I passaggi del bot, le pagine visitate e i messaggi del registro diventano sottotitoli
// WebVTT (.vtt), mostrati dal lettore del pannello.
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

export const VIDEO_FILE = /^video-[A-Za-z0-9._-]{1,200}\.(?:webm|vtt)$/;

const FRAME_INTERVAL_MS = 1000;
// Pagina ferma (ultime foto identiche): una foto ogni 2 secondi finché qualcosa cambia.
const STATIC_INTERVAL_MS = 2000;
// Dopo una foto lenta si aspetta almeno il triplo di quanto è durata: le foto usano al massimo un quarto del tempo.
const SLOW_SHOT_FACTOR = 3;
// Pausa massima delle foto mentre si legge una pagina: se la pagina non arriva, nel video si deve vedere.
const HOLD_MAX_MS = 8000;
const CAPTURE_TIMEOUT_MS = 10000;
const MAX_FRAMES = 1800;
const MAX_BYTES = 300 * 1024 * 1024;
// L'ultima immagine (con l'ultimo passaggio) resta a schermo qualche secondo alla fine del video.
const FINAL_HOLD_MS = 4000;
const OUTPUT_FPS = 2;
const LOG_CUE_MS = 7000;
const ENCODE_TIMEOUT_MS = 20 * 60 * 1000;

const withTimeout = (promise, ms) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('tempo scaduto')), ms).unref?.())
]);

// Dimensioni di un JPEG lette dall'intestazione (marcatore SOF), senza decodificarlo.
export function jpegSize(buffer) {
  if (!buffer || buffer.length < 4 || buffer[0] !== 0xFF || buffer[1] !== 0xD8) return null;
  let index = 2;
  while (index + 9 < buffer.length) {
    if (buffer[index] !== 0xFF) { index += 1; continue; }
    const marker = buffer[index + 1];
    if (marker === 0xFF || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD8)) { index += marker === 0xFF ? 1 : 2; continue; }
    if (marker >= 0xC0 && marker <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(marker)) {
      return { height: buffer.readUInt16BE(index + 5), width: buffer.readUInt16BE(index + 7) };
    }
    index += 2 + buffer.readUInt16BE(index + 2);
  }
  return null;
}

// Indirizzo breve della pagina per i sottotitoli: dominio e percorso, senza parametri.
function shortUrl(url) {
  try {
    const parsed = new URL(url);
    if (!/^https?:$/.test(parsed.protocol)) return '';
    const text = `${parsed.host}${parsed.pathname}`.replace(/\/$/, '');
    return text.length > 90 ? `${text.slice(0, 89)}…` : text;
  } catch {
    return '';
  }
}

// Avvia la registrazione della scheda. Restituisce { step(testo), hold(), release(), snap(), stop() }: hold() sospende
// le foto mentre si legge una pagina, release() le riprende subito, snap() ne scatta una e la aspetta, stop() scatta
// l'ultima, chiude la sessione CDP e restituisce i dati da passare a encodeRunVideo/buildCaptions.
export async function startRunRecording(page, { framesDir }) {
  await mkdir(framesDir, { recursive: true });
  // Anche l'apertura e la chiusura della sessione hanno un tempo massimo: se il browser non risponde, il giro non
  // deve restare fermo per il video.
  const cdp = await withTimeout(page.context().newCDPSession(page), CAPTURE_TIMEOUT_MS);
  const startedAt = Date.now();
  const frames = [];
  const events = [];
  let bytes = 0;
  let unchanged = 0;
  let lastBuffer = null;
  let stopped = false;
  let endedAt = 0;
  let timer = null;
  let heldUntil = 0;
  let lastShotMs = 0;
  let inFlight = null;
  let writes = Promise.resolve();

  const shoot = async () => {
    if (frames.length >= MAX_FRAMES || bytes >= MAX_BYTES || page.isClosed()) return;
    try {
      const shot = await withTimeout(cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 60, optimizeForSpeed: true }), CAPTURE_TIMEOUT_MS);
      const buffer = shot?.data ? Buffer.from(shot.data, 'base64') : null;
      if (!buffer || endedAt) return;
      // Pagina identica alla foto precedente: non si salva (il video tiene l'immagine finché cambia).
      if (lastBuffer && buffer.equals(lastBuffer)) { unchanged += 1; return; }
      const size = jpegSize(buffer);
      if (!size) return;
      // Foto scattata mentre il bot fa una schermata "pagina intera" (alta quanto tutta la pagina): scartata.
      const viewport = page.viewportSize();
      if (viewport && Math.abs(size.height / size.width - viewport.height / viewport.width) > 0.05) return;
      unchanged = 0;
      lastBuffer = buffer;
      const file = path.join(framesDir, `${String(frames.length).padStart(5, '0')}.jpg`);
      frames.push({ file, t: Date.now() - startedAt, ...size });
      bytes += buffer.length;
      writes = writes.then(() => writeFile(file, buffer)).catch(() => {});
    } catch {
      // Pagina in caricamento o scheda chiusa: si riprova alla foto successiva.
    }
  };
  const capture = () => {
    if (!inFlight) {
      const begun = Date.now();
      inFlight = shoot().finally(() => {
        lastShotMs = Date.now() - begun;
        inFlight = null;
      });
    }
    return inFlight;
  };
  const schedule = (delay) => {
    clearTimeout(timer);
    if (!stopped) timer = setTimeout(loop, delay);
  };
  const loop = async () => {
    const wait = heldUntil - Date.now();
    if (wait > 0) return schedule(wait);
    await capture();
    schedule(Math.max(unchanged >= 3 ? STATIC_INTERVAL_MS : FRAME_INTERVAL_MS, lastShotMs * SLOW_SHOT_FACTOR));
  };
  const onNavigated = (frame) => {
    if (stopped || frame !== page.mainFrame()) return;
    const text = shortUrl(frame.url());
    if (text) events.push({ t: Date.now() - startedAt, kind: 'page', text });
  };
  page.on('framenavigated', onNavigated);
  schedule(FRAME_INTERVAL_MS);

  return {
    startedAt,
    step(text) {
      if (!stopped) events.push({ t: Date.now() - startedAt, kind: 'step', text: String(text).replace(/\s+/g, ' ').trim().slice(0, 240) });
    },
    hold() {
      heldUntil = Date.now() + HOLD_MAX_MS;
    },
    release() {
      heldUntil = 0;
      schedule(0);
    },
    // Foto subito, aspettandola: per una pagina che il bot sta per lasciare (quella in cui si è fermato).
    async snap() {
      if (stopped) return;
      heldUntil = 0;
      await inFlight;
      await capture();
    },
    async stop() {
      if (!stopped) {
        stopped = true;
        clearTimeout(timer);
        page.off('framenavigated', onNavigated);
        // Ultima foto: la pagina com'è nel momento in cui il bot finisce o si ferma.
        await inFlight;
        await capture();
        endedAt = Date.now();
        await withTimeout(cdp.detach(), CAPTURE_TIMEOUT_MS).catch(() => {});
        await writes;
      }
      return { framesDir, frames, events, startedAt, endedAt };
    }
  };
}

// --- ffmpeg -------------------------------------------------------------------------------------------

function runTool(file, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    let output = '';
    let child;
    try {
      child = spawn(file, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => { output += chunk; });
    child.stderr.on('data', () => {});
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('close', (code) => { clearTimeout(timer); code === 0 ? resolve(output) : reject(new Error(`uscita ${code}`)); });
  });
}

// Cartelle dove Playwright installa i browser (e il suo ffmpeg, scaricato insieme a Chromium).
function playwrightBrowserRoots() {
  const roots = [];
  const envRoot = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (envRoot && envRoot !== '0') roots.push(path.resolve(envRoot));
  try {
    let dir = path.dirname(chromium.executablePath());
    while (dir !== path.dirname(dir)) {
      if (/^chromium[-_]/i.test(path.basename(dir))) { roots.push(path.dirname(dir)); break; }
      dir = path.dirname(dir);
    }
  } catch {}
  const home = os.homedir();
  if (process.platform === 'win32') roots.push(path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'ms-playwright'));
  else if (process.platform === 'darwin') roots.push(path.join(home, 'Library', 'Caches', 'ms-playwright'));
  else roots.push(path.join(process.env.XDG_CACHE_HOME || path.join(home, '.cache'), 'ms-playwright'));
  return [...new Set(roots)];
}

async function locateFfmpeg() {
  const exe = { linux: 'ffmpeg-linux', darwin: 'ffmpeg-mac', win32: 'ffmpeg-win64.exe' }[process.platform];
  const candidates = [];
  for (const root of playwrightBrowserRoots()) {
    const names = (await readdir(root).catch(() => [])).filter((name) => /^ffmpeg[-_]\d+$/i.test(name));
    names.sort((a, b) => Number(b.match(/\d+/)[0]) - Number(a.match(/\d+/)[0]));
    for (const name of names) {
      const file = exe && path.join(root, name, exe);
      if (file && existsSync(file)) candidates.push(file);
    }
  }
  candidates.push('ffmpeg'); // installato nel sistema (es. apt install ffmpeg)
  for (const file of candidates) {
    const encoders = await runTool(file, ['-hide_banner', '-encoders'], 15000).catch(() => '');
    // Le versioni di ffmpeg di Playwright hanno un solo codificatore: VP8 (le più vecchie) oppure VP9.
    // Si guarda la colonna del nome ("libvpx" compare anche nella descrizione di VP9).
    if (/^\s*V\S*\s+libvpx\s/m.test(encoders)) return { path: file, encoder: 'vp8' };
    if (/^\s*V\S*\s+libvpx-vp9\s/m.test(encoders)) return { path: file, encoder: 'vp9' };
  }
  return null;
}

let ffmpegLookup = null;
export async function findFfmpeg() {
  ffmpegLookup ||= locateFfmpeg().catch(() => null);
  const found = await ffmpegLookup;
  // Non trovato: si cerca di nuovo al prossimo video (es. dopo "npx playwright install ffmpeg").
  if (!found) ffmpegLookup = null;
  return found;
}

// Flusso Matroska con le foto JPEG (V_MJPEG) e il loro istante in millisecondi: ffmpeg legge così anche le pause
// tra una foto e l'altra (le stesse strutture che Playwright usa per i suoi video).
function vint(value) {
  let length = 1;
  while (value >= 2 ** (7 * length) - 1) length += 1;
  const buffer = Buffer.alloc(length);
  let rest = value;
  for (let index = length - 1; index >= 0; index -= 1) {
    buffer[index] = rest & 255;
    rest = Math.floor(rest / 256);
  }
  buffer[0] |= 1 << (8 - length);
  return buffer;
}

function uint(value) {
  if (value === 0) return Buffer.from([0]);
  const bytes = [];
  let rest = value;
  while (rest > 0) {
    bytes.unshift(rest & 255);
    rest = Math.floor(rest / 256);
  }
  return Buffer.from(bytes);
}

const ebml = (id, payload) => Buffer.concat([Buffer.from(id, 'hex'), vint(payload.length), payload]);

function matroskaHeader() {
  const header = ebml('1A45DFA3', Buffer.concat([
    ebml('4286', uint(1)), ebml('42F7', uint(1)), ebml('42F2', uint(4)), ebml('42F3', uint(8)),
    ebml('4282', Buffer.from('matroska')), ebml('4287', uint(4)), ebml('4285', uint(2))
  ]));
  const info = ebml('1549A966', Buffer.concat([
    ebml('2AD7B1', uint(1e6)), // istanti in millisecondi
    ebml('4D80', Buffer.from('keepa-buyer')), ebml('5741', Buffer.from('keepa-buyer'))
  ]));
  const track = ebml('AE', Buffer.concat([
    ebml('D7', uint(1)), ebml('73C5', uint(1)), ebml('83', uint(1)), ebml('9C', uint(0)),
    ebml('86', Buffer.from('V_MJPEG')),
    // Larghezza e altezza obbligatorie: quelle vere le legge il decodificatore da ogni JPEG.
    ebml('E0', Buffer.concat([ebml('B0', uint(1)), ebml('BA', uint(1))]))
  ]));
  const segment = Buffer.concat([Buffer.from('18538067', 'hex'), Buffer.from([1, 255, 255, 255, 255, 255, 255, 255])]);
  return Buffer.concat([header, segment, info, ebml('1654AE6B', track)]);
}

function matroskaCluster(timestampMs, frameLength) {
  const block = Buffer.concat([Buffer.from('A3', 'hex'), vint(4 + frameLength), vint(1), Buffer.from([0, 0]), Buffer.from([128])]);
  const timestamp = ebml('E7', uint(timestampMs));
  return Buffer.concat([Buffer.from('1F43B675', 'hex'), vint(timestamp.length + block.length + frameLength), timestamp, block]);
}

const even = (value) => Math.max(2, Math.ceil(value / 2) * 2);

// Monta le foto in un .webm (a bassa priorità, un solo thread). Errore se ffmpeg manca o non riesce.
export async function encodeRunVideo(recording, outputFile) {
  const tool = await findFfmpeg();
  if (!tool) throw new Error('ffmpeg non trovato (sulla VPS: cd ~/keepa-buyer && npx playwright install ffmpeg)');
  const frames = recording.frames.filter((frame) => existsSync(frame.file));
  if (!frames.length) throw new Error('nessuna immagine registrata');
  // Dimensione del video: quella più frequente tra le foto (la finestra del browser). Una foto diversa, per esempio
  // alta quanto tutta la pagina perché scattata durante una schermata "pagina intera", viene tagliata o completata.
  const sizes = new Map();
  for (const frame of frames) sizes.set(`${frame.width}x${frame.height}`, (sizes.get(`${frame.width}x${frame.height}`) || 0) + 1);
  const [width, height] = [...sizes.entries()].sort((a, b) => b[1] - a[1])[0][0].split('x').map((value) => even(Number(value)));
  const lastShot = frames.length > 1 ? Math.max(...frames.slice(1).map((frame) => frame.t)) : 0;
  const duration = Math.max(lastShot + 1000, recording.endedAt - recording.startedAt + FINAL_HOLD_MS);
  const codec = tool.encoder === 'vp9'
    ? ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-lag-in-frames', '0', '-row-mt', '1']
    : ['-c:v', 'libvpx', '-deadline', 'realtime', '-speed', '8'];
  const args = [
    '-loglevel', 'error', '-threads', '1', '-f', 'matroska', '-fpsprobesize', '0', '-probesize', '32', '-analyzeduration', '0', '-i', 'pipe:0',
    '-y', '-an', '-r', String(OUTPUT_FPS), ...codec, '-qmin', '0', '-qmax', '50', '-crf', '10', '-b:v', '1M', '-threads', '1',
    // Ogni foto in alto a sinistra: tagliata se più grande del video, su fondo bianco se più piccola.
    '-vf', `crop=w=min(iw\\,${width}):h=min(ih\\,${height}):x=0:y=0,pad=${width}:${height}:0:0:white`,
    outputFile
  ];
  await mkdir(path.dirname(outputFile), { recursive: true });
  const child = spawn(tool.path, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  try { os.setPriority(child.pid, 19); } catch {}
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-2000); });
  child.stdin.on('error', () => {});
  const exited = new Promise((resolve) => {
    child.on('error', (error) => resolve({ error }));
    child.on('close', (code) => resolve({ code }));
  });
  const killer = setTimeout(() => child.kill('SIGKILL'), ENCODE_TIMEOUT_MS);
  const write = (chunk) => new Promise((resolve, reject) => {
    if (child.stdin.destroyed || child.exitCode !== null) { reject(new Error('ffmpeg si è chiuso')); return; }
    child.stdin.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
  try {
    await write(matroskaHeader());
    // Ritmo fisso: ogni istante del video mostra l'ultima foto scattata fino a lì, ripetuta finché la pagina
    // cambia. Con foto a intervalli irregolari ffmpeg sbaglierebbe la durata (ultima immagine troppo lunga
    // o tagliata). La prima foto copre il video dall'inizio, così i sottotitoli restano allineati.
    const step = 1000 / OUTPUT_FPS;
    let index = 0;
    let loaded = -1;
    let buffer = null;
    for (let tick = 0; tick < Math.ceil(duration / step); tick += 1) {
      const at = tick * step;
      while (index + 1 < frames.length && frames[index + 1].t <= at + step / 2) index += 1;
      if (loaded !== index) {
        buffer = (await readFile(frames[index].file).catch(() => null)) || buffer;
        loaded = index;
      }
      if (!buffer) continue;
      await write(matroskaCluster(Math.round(at), buffer.length));
      await write(buffer);
    }
    child.stdin.end();
  } catch {
    child.stdin.destroy();
  }
  const result = await exited;
  clearTimeout(killer);
  if (result.error) throw new Error(`ffmpeg non avviato: ${result.error.message}`);
  if (result.code !== 0) throw new Error(`ffmpeg non riuscito${stderr.trim() ? `: ${stderr.trim().split('\n').pop().slice(0, 300)}` : ` (uscita ${result.code})`}`);
  return { width, height, encoder: tool.encoder, frames: frames.length };
}

// --- Sottotitoli ---------------------------------------------------------------------------------------

function vttTime(ms) {
  const value = Math.max(0, Math.round(ms));
  const pad = (number, size = 2) => String(number).padStart(size, '0');
  return `${pad(Math.floor(value / 3600000))}:${pad(Math.floor(value / 60000) % 60)}:${pad(Math.floor(value / 1000) % 60)}.${pad(value % 1000, 3)}`;
}

const vttText = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n{2,}/g, '\n');

// In basso: il passaggio in corso e la pagina aperta. In alto: i messaggi del registro scritti durante il giro.
export function buildCaptions(recording, logs = []) {
  const total = Math.max(1000, recording.endedAt - recording.startedAt + FINAL_HOLD_MS);
  const steps = recording.events.filter((event) => event.kind === 'step');
  const pages = recording.events.filter((event) => event.kind === 'page');
  const latest = (list, at) => list.filter((event) => event.t <= at).pop();
  const cuts = [...new Set([0, ...recording.events.map((event) => event.t), total])]
    .filter((time) => time >= 0 && time <= total).sort((a, b) => a - b);
  const segments = [];
  for (let index = 0; index < cuts.length - 1; index += 1) {
    const at = cuts[index];
    const step = latest(steps, at);
    const page = latest(pages, at);
    const text = [step ? `▶ ${step.text}` : '', page ? `🌐 ${page.text}` : ''].filter(Boolean).join('\n');
    if (!text) continue;
    const previous = segments[segments.length - 1];
    if (previous && previous.text === text && previous.end === at) previous.end = cuts[index + 1];
    else segments.push({ start: at, end: cuts[index + 1], text });
  }
  const lines = ['WEBVTT', ''];
  segments.forEach((segment, index) => {
    lines.push(`passo-${index + 1}`, `${vttTime(segment.start)} --> ${vttTime(segment.end)}`, vttText(segment.text), '');
  });
  const icons = { success: '✓', warning: '⚠', error: '✕', info: 'ℹ' };
  logs.map((entry) => ({ ...entry, t: Date.parse(entry.time) - recording.startedAt }))
    .filter((entry) => Number.isFinite(entry.t) && entry.t >= 0 && entry.t <= total)
    .forEach((entry, index) => {
      lines.push(`registro-${index + 1}`, `${vttTime(entry.t)} --> ${vttTime(Math.min(total, entry.t + LOG_CUE_MS))} line:0`,
        vttText(`${icons[entry.level] || 'ℹ'} ${entry.message}`), '');
    });
  return lines.join('\n');
}
