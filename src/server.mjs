import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { classifyAmazonOffer, offerMatchesCondition, describeCondition } from './offer-condition.mjs';
import { startRunRecording, encodeRunVideo, buildCaptions, VIDEO_FILE } from './run-video.mjs';
import { firstAmount, readProduct, readCoupon, redeemCoupon, COUPON_ATTR, submitProductForm, BUY_NOW, ADD_TO_CART, readOffers, OFFERS_PER_PAGE, submitOfferForm, readCart, submitCart, saveLineForLater, setLineQuantityToOne, readTotalCents, readCheckout } from './amazon-pages.mjs';
import { settings, projectRoot, reloadSettings, amazonBaseUrl, amazonMarketplaceFromUrl, normalizeText, extractMarketplaceMinor, formatMarketplacePrice, validateTrigger, persistEnvValue, normalizeAmazonMarketplaceHost, EU_AMAZON_MARKETPLACES, AMAZON_MARKETPLACE_LABELS, readAmazonMarkets, recordAmazonMarket, forgetAmazonMarket, affiliateTagFor } from './common.mjs';

await mkdir(settings.profileDir, { recursive: true });
await mkdir(settings.dataDir, { recursive: true });

const journalPath = `${settings.dataDir}/processed.json`;
let journal = {};
try {
  journal = JSON.parse(await readFile(journalPath, 'utf8'));
} catch {
  journal = {};
}
// Video lasciati a metà da una chiusura del programma: foto temporanee eliminate, niente "in preparazione".
for (const event of Object.values(journal)) if (event && typeof event === 'object') delete event.videoPending;
for (const name of await readdir(path.join(settings.dataDir, 'debug')).catch(() => [])) {
  if (/^frames-/.test(name)) await rm(path.join(settings.dataDir, 'debug', name), { recursive: true, force: true }).catch(() => {});
}

let context;
let queue = Promise.resolve();
let interactiveChild = null;
let interactiveKind = null;
let monitorChild = null;
let monitorStoppedByUser = false;
let monitorRestartTimer = null;
let monitorRestartDelay = 10000;
let amazonLoginContext = null;
const activityLog = [];

function logActivity(level, message) {
  activityLog.push({ time: new Date().toISOString(), level, message: String(message).slice(0, 1000) });
  // Copia anche nel registro di sistema (journalctl / server.log).
  (level === 'error' ? console.error : level === 'warning' ? console.warn : console.log)(`[${level}] ${String(message).slice(0, 1000)}`);
  if (activityLog.length > 120) activityLog.splice(0, activityLog.length - 120);
}

// Traduce l'output tecnico dei processi figli in messaggi comprensibili; restituisce null per nascondere il rumore.
function humanizeChildLine(rawLine, level, stack) {
  const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '').replace(/\[\d+m/g, '').trim();
  if (!line) return null;
  // Traccia di un errore Node: nasconde file, righe di codice e "at ...", tiene solo il messaggio.
  if (/^at\s|^\^+$|^Node\.js v\d|node:internal|^\s*\}\s*$|^\{$/.test(line)) return null;
  if (/\.(?:m?js|cjs):\d+(?::\d+)?\)?$/.test(line) && !/^(?:\w*Error|Errore)/.test(line)) { stack.skipping = true; return null; }
  const errorMatch = line.match(/^(?:\w*Error|Errore):\s*(.+)$/);
  if (errorMatch) { stack.skipping = false; return { level: 'error', message: `Errore: ${errorMatch[1]}` }; }
  if (stack.skipping) return null;

  const rules = [
    [/Running teleproto version/i, null],
    [/\[INFO\].*Connected to dc/i, { level: 'info', message: 'Telegram: connesso ai server.' }],
    // teleproto scrive "Connection to dc N closed (…)" quando la connessione cade e "Handling reconnect!"
    // quando è già di nuovo attiva: prima la seconda riga veniva mostrata come "connessione persa".
    [/Connection to dc \d+ closed/i, { level: 'warning', message: 'Telegram: connessione persa, riconnessione in corso…' }],
    [/Handling reconnect/i, { level: 'success', message: 'Telegram: connessione ripristinata.' }],
    [/Error while trying to reconnect|Reconnect handler failed/i, { level: 'warning', message: 'Telegram: problema durante la riconnessione; se continua, il monitoraggio si riavvia da solo.' }],
    [/\[INFO\].*(?:Disconnecting|Disconnected|connection closed)/i, { level: 'warning', message: 'Telegram: connessione chiusa.' }],
    [/(?:Reconnecting|Connection to .* lost|reconnect)/i, { level: 'warning', message: 'Telegram: connessione persa, riconnessione in corso…' }],
    [/failed \(attempt (\d+)\):\s*(?:connect\s+)?(E[A-Z]+)/i, (m) => ({ level: 'warning', message: `Telegram: ${{
      ENETUNREACH: 'rete non raggiungibile (internet assente?)', ECONNREFUSED: 'connessione rifiutata', ETIMEDOUT: 'tempo di connessione scaduto',
      ENOTFOUND: 'indirizzo dei server non trovato (DNS)', ECONNRESET: 'connessione interrotta', EAI_AGAIN: 'DNS temporaneamente non disponibile'
    }[m[2].toUpperCase()] || m[2]}; nuovo tentativo ${m[1]}…` })],
    [/Connessione Telegram ripristinata/i, { level: 'success', message: 'Telegram: connessione ripristinata.' }],
    [/Maximum reconnection retries reached/i, { level: 'error', message: 'Telegram: tentativi di riconnessione esauriti.' }],
    [/\[(?:INFO|DEBUG)\]/i, null],
    [/\[WARN\]\s*-?\s*\[?(.*?)\]?$/i, (m) => ({ level: 'warning', message: `Telegram: ${m[1]}` })],
    [/\[ERROR\]\s*-?\s*\[?(.*?)\]?$/i, (m) => ({ level: 'error', message: `Telegram: ${m[1]}` })],
    [/Ascolto locale delle notifiche Keepa Telegram/i, { level: 'success', message: 'In ascolto degli avvisi Keepa su Telegram.' }],
    [/Keepa alert inoltrato: .*ASIN (\w+), marketplace (?:www\.)?([\w.]+), tetto articolo (.+?), condizione (.+?)(?: \(".*"\))?\. Stato/i,
      (m) => ({ level: 'info', message: `Nuovo avviso Keepa: ${m[1]} su ${m[2]} · prezzo massimo ${m[3]} · ${m[4]}. Verifica in corso…` })],
    [/Keepa alert (\d+) ignorato: (.+)$/i, (m) => ({ level: 'warning', message: `Messaggio Keepa ignorato: ${m[2]}` })],
    [/letto dal controllo periodico/i, (m, line) => ({ level: 'warning', message: line })],
    [/ignorato: arriva dal mittente|non riconosciuto come avviso di prezzo/i, (m, line) => ({ level: 'warning', message: line })]
  ];
  for (const [pattern, result] of rules) {
    const match = line.match(pattern);
    if (!match) continue;
    if (result === null) return null;
    return typeof result === 'function' ? result(match, line) : result;
  }
  return { level, message: line };
}

function attachChild(child, label) {
  let pending = '';
  let promptTimer;
  const stack = { skipping: false };
  const consume = (chunk, level) => {
    pending += chunk.toString();
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() || '';
    for (const line of lines) {
      const detectedSender = line.trim().match(/^KEEP_BUY_KEEPA_SENDER_ID=([^\s]+)$/);
      if (detectedSender) {
        reloadSettings();
        logActivity('success', 'ID mittente Keepa rilevato automaticamente e salvato.');
      } else if (line.trim()) {
        const friendly = humanizeChildLine(line, level, stack);
        if (friendly) logActivity(friendly.level, friendly.message);
      }
    }
    clearTimeout(promptTimer);
    if (pending.trim()) {
      promptTimer = setTimeout(() => {
        const friendly = pending.trim() && humanizeChildLine(pending, level, stack);
        if (friendly) logActivity(friendly.level, friendly.message);
        pending = '';
      }, 250);
    }
  };
  child.stdout?.on('data', (chunk) => consume(chunk, 'info'));
  child.stderr?.on('data', (chunk) => consume(chunk, 'warning'));
  child.on('error', (error) => logActivity('error', `${label}: ${error.message}`));
  child.on('close', (code) => {
    clearTimeout(promptTimer);
    const lastLine = pending.trim() && humanizeChildLine(pending, code === 0 ? 'info' : 'error', stack);
    if (lastLine) logActivity(lastLine.level, lastLine.message);
    if (child === monitorChild) {
      logActivity(code === null || code === 0 ? 'info' : 'error', code === null || code === 0
        ? 'Monitoraggio fermato.'
        : `Monitoraggio interrotto per un errore (codice ${code}).`);
    } else {
      logActivity(code === 0 ? 'success' : 'warning', code === 0 ? `${label}: completato.` : `${label}: chiuso${code === null ? '' : ` (codice ${code})`}.`);
    }
    if (child === interactiveChild) {
      interactiveChild = null;
      interactiveKind = null;
    }
    if (child === monitorChild) {
      monitorChild = null;
      if (!monitorStoppedByUser && settings.autoStartMonitor) scheduleMonitorRestart(code);
    }
  });
}

function scheduleMonitorRestart(code) {
  if (monitorRestartTimer) return;
  const delay = monitorRestartDelay;
  monitorRestartDelay = Math.min(monitorRestartDelay * 2, 5 * 60 * 1000);
  logActivity('warning', `Riavvio automatico del monitoraggio tra ${Math.round(delay / 1000)} secondi.`);
  monitorRestartTimer = setTimeout(() => {
    monitorRestartTimer = null;
    tryStartMonitoring('riavvio automatico');
  }, delay);
}

function tryStartMonitoring(reason) {
  if (monitorChild || monitorStoppedByUser) return;
  try {
    startMonitoring();
    // Se resta attivo per 2 minuti, l'attesa tra i riavvii torna al minimo.
    setTimeout(() => { if (monitorChild) monitorRestartDelay = 10000; }, 120000);
  } catch (error) {
    logActivity('warning', `Monitoraggio non avviato (${reason}): ${error.message}`);
  }
}

async function getContext() {
  if (!context) {
    const launched = await chromium.launchPersistentContext(settings.profileDir, {
      // Su Linux senza schermo (es. VPS senza Xvfb) la finestra non può aprirsi: si ripiega su headless.
      headless: settings.headless || (process.platform === 'linux' && !process.env.DISPLAY),
      viewport: { width: 1440, height: 1000 },
      // Pagine più leggere: niente immagini e font (prezzi, testi e pulsanti restano). Spenti con le opzioni del browser
      // e non con context.route: Playwright, quando filtra le richieste, disattiva la cache, e a ogni avviso si
      // riscaricherebbero e ricompilerebbero tutti gli script di Amazon.
      args: settings.blockImages ? ['--blink-settings=imagesEnabled=false', '--disable-remote-fonts'] : []
    });
    // Il confronto serve quando un browser scartato (discardBrowser) si chiude dopo che ne è già partito uno nuovo.
    launched.on('close', () => { if (context === launched) context = null; });
    context = launched;
  }
  return context;
}

// Attesa con un tempo massimo, per le operazioni del browser che non ne hanno uno proprio: se il browser non
// risponde si prosegue comunque (la promessa abbandonata non produce errori non gestiti).
function within(promise, ms, message) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

const TAB_TIMEOUT_MS = 15000;
const BROWSER_CLOSE_TIMEOUT_MS = 40000;

// Browser che non risponde più: lo si chiude (dopo 30 secondi Playwright ne termina il processo) e il prossimo
// avviso ne avvia uno nuovo.
async function discardBrowser(browserContext) {
  if (context !== browserContext) return;
  context = null;
  logActivity('warning', 'Il browser usato per Amazon non risponde: lo chiudo e al prossimo avviso ne avvio uno nuovo.');
  await within(browserContext.close(), BROWSER_CLOSE_TIMEOUT_MS, 'chiusura del browser non riuscita').catch(() => {});
}

// Scheda vuota già pronta per il prossimo avviso: aprirne una sul momento, su una VPS piccola, costa fino a un secondo.
const emptyTab = (browserContext) => browserContext.pages().find((page) => page.url() === 'about:blank');

async function takeTab(browserContext) {
  const ready = emptyTab(browserContext);
  if (ready) {
    const alive = await Promise.race([
      ready.bringToFront().then(() => true, () => false),
      new Promise((resolve) => setTimeout(() => resolve(false), 5000).unref())
    ]);
    if (alive) return ready;
    ready.close().catch(() => {});
  }
  try {
    return await within(browserContext.newPage(), TAB_TIMEOUT_MS, `Il browser non ha aperto una scheda entro ${TAB_TIMEOUT_MS / 1000} secondi; nessun ordine inviato.`);
  } catch (error) {
    await discardBrowser(browserContext);
    throw error;
  }
}

// Chiude la scheda del giro e lascia una scheda vuota per il prossimo avviso. Si usa anche quando la pagina non
// risponde più: ogni passo ha un tempo massimo e, se la scheda non si chiude, si scarta tutto il browser.
async function returnTab(page) {
  const browserContext = page.context();
  // Prima la scheda vuota: con la finestra visibile, chiudere l'ultima scheda chiude anche il browser.
  const blank = emptyTab(browserContext) || await within(browserContext.newPage(), TAB_TIMEOUT_MS, 'scheda non aperta').catch(() => null);
  if (blank) await within(page.close(), TAB_TIMEOUT_MS, 'scheda non chiusa').catch(() => {});
  if (!page.isClosed()) await discardBrowser(browserContext);
}

// Scritture una alla volta (il registro lo aggiornano anche il montaggio dei video e il pannello).
let journalWrites = Promise.resolve();
function saveJournal() {
  const write = journalWrites.then(() => writeFile(journalPath, JSON.stringify(journal, null, 2), 'utf8'));
  journalWrites = write.catch(() => {});
  return write;
}

const PLACE_ORDER_SELECTOR = '#submitOrderButtonId input, #submitOrderButtonId, input[name="placeYourOrder1"], #placeOrder input, #placeOrder, #bottomSubmitOrderButtonId input, #bottomSubmitOrderButtonId';
const PLACE_ORDER_TEXT = /^\s*(?:acquista ora|effettua (?:l['’])?ordine|invia (?:l['’])?ordine|buy now|place your order|jetzt kaufen|kaufen|bestellen|acheter maintenant|passer (?:votre|la) commande|comprar ahora|realizar pedido|nu kopen|bestelling plaatsen|kup teraz|kupuj[eę] i płac[eę]|k[oö]p nu|slutf[oö]r k[oö]p)\s*$/i;
const ORDER_TOTAL_LABEL = /totale (?:dell['’])?ordine|importo totale|order total|gesamtsumme|gesamtbetrag|total de la commande|montant total|total del pedido|importe total|totaal bestelling|suma zam[oó]wienia|razem|ordersumma|totalt/i;

// Condizioni che l'offerta in evidenza di solito non ha (o non riporta per intero): si leggono subito tutte le offerte.
const OFFERS_ONLY_KINDS = ['used', 'warehouse', 'buybox_used', 'refurbished', 'collectible'];

// Dati da leggere nella pagina prodotto secondo l'avviso e le impostazioni.
function productOptions(trigger, options = {}) {
  return {
    offersOnly: OFFERS_ONLY_KINDS.includes(trigger.condition?.kind),
    subscribe: settings.autoBuy && settings.subscribeSave,
    snsLabel: SNS_LABEL,
    ...options
  };
}

// Apre la pagina prodotto e la legge appena è arrivata la parte che serve (vedi readProduct).
async function openProduct(page, trigger, url, options = {}) {
  const reading = productOptions(trigger, options);
  trigger.video?.hold();
  await page.goto(url, { waitUntil: reading.wholePage ? 'domcontentloaded' : 'commit', timeout: 45000 });
  let product = await readProduct(page, reading);
  if (!product.recognized) {
    // Nessuna zona del prodotto: può essere la pagina "Continua con gli acquisti" o un CAPTCHA.
    await passAmazonInterstitial(page, url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    product = await readProduct(page, reading);
  }
  trigger.headerOnly = product.stopped && reading.offersOnly;
  return product;
}

// Tutte le offerte del prodotto. Se Amazon non risponde alla richiesta diretta, si apre il suo pannello.
async function loadOffers(page, trigger, productUrl, pageNumber) {
  const query = { asin: trigger.asin, condition: trigger.condition, pageNumber };
  const direct = await readOffers(page, query).catch(() => null);
  if (direct?.valid || pageNumber > 1) return direct?.offers || [];
  logActivity('info', `Offerte di ${trigger.asin}: richiesta diretta non riuscita, apro il pannello "Tutte le offerte".`);
  await openProduct(page, trigger, productUrl.replace('?', '?aod=1&'), { wholePage: true });
  // Il pannello si apre quando la foto principale è caricata: con le immagini spente lo si segnala a mano.
  await page.evaluate(() => document.querySelector('#landingImage')?.dispatchEvent(new Event('load'))).catch(() => {});
  await page.waitForSelector('#aod-offer, #aod-pinned-offer', { state: 'attached', timeout: 10000 }).catch(() => {});
  return (await readOffers(page, { ...query, fromPanel: true }).catch(() => null))?.offers || [];
}

/**
 * Sceglie l'offerta da comprare. L'offerta in evidenza, se è nella condizione dell'avviso ed entro il prezzo, si prende
 * subito: è la strada più veloce ("Compra ora"). Altrimenti si leggono tutte le offerte e si prende la meno cara.
 * L'offerta scelta ha featured = true se è quella in evidenza nella pagina, form se si aggiunge al carrello dall'elenco.
 */
async function detectOffer(page, trigger, product, productUrl) {
  const price = (cents) => formatMarketplacePrice(cents, trigger.currency);
  // Tolleranza: piccole differenze di prezzo (arrotondamenti, pochi centesimi) non fanno perdere l'offerta.
  const itemCap = trigger.maxItemCents + Math.floor(trigger.maxItemCents * settings.priceTolerancePercent / 100);
  trigger.itemCapCents = itemCap;
  const assess = (raw, heading) => {
    const condition = { ...classifyAmazonOffer(heading, raw.seller), featured: Boolean(raw.featured) };
    if (raw.used) condition.kind = 'used';
    const cents = firstAmount(raw.prices, trigger.currency);
    return { heading, seller: raw.seller, cents, effectiveCents: cents, couponCents: 0, coupon: null, featured: false,
      form: raw.form || null, referenceCents: firstAmount(raw.references, trigger.currency), suitable: offerMatchesCondition(condition, trigger.condition) };
  };

  // Offerta in evidenza, letta dalla pagina prodotto.
  const { box } = product;
  const main = box ? { ...assess({ ...box, featured: true }, box.used ? box.condition || 'Usato' : 'Nuovo'), featured: true } : null;
  const buyable = Boolean(main) && main.cents !== null && (box.buyNow || box.addToCart);
  if (buyable) {
    // Coupon della pagina prodotto: vale solo per questa offerta. Il confronto con l'avviso usa il prezzo scontato.
    const coupon = settings.applyCoupons ? parseCoupon(product.coupon?.text, trigger.currency) : null;
    main.couponCents = Math.max(0, Math.min(main.cents - 1, couponValueCents(coupon, main.cents)));
    main.effectiveCents = main.cents - main.couponCents;
    main.coupon = main.couponCents > 0 ? coupon : null;
    if (main.suitable && main.effectiveCents <= itemCap) return main;
  }

  if (!product.recognized && !box) {
    throw new Error(`Amazon non ha mostrato la pagina del prodotto${product.pageTitle ? ` (titolo: "${product.pageTitle.slice(0, 80)}")` : ''}; nessun acquisto eseguito.`);
  }
  trigger.step?.('Leggo tutte le offerte del prodotto');
  const offers = buyable ? [main] : [];
  for (let pageNumber = 1; pageNumber <= 2; pageNumber += 1) {
    const found = await loadOffers(page, trigger, productUrl, pageNumber);
    for (const raw of found) {
      // L'offerta in evidenza c'è anche nell'elenco: conta una volta sola, con la condizione letta nella pagina.
      if (raw.featured && buyable) continue;
      const offer = assess(raw, raw.featured && main ? main.heading : raw.heading);
      if (offer.cents !== null) offers.push(offer);
    }
    // Seconda pagina solo se la prima è piena e nessuna offerta è nella condizione dell'avviso.
    if (found.filter((raw) => !raw.featured).length < OFFERS_PER_PAGE || offers.some((offer) => offer.suitable && offer.form)) break;
  }
  const describe = (offer) => `${price(offer.effectiveCents)} (${[offer.heading, offer.seller].filter(Boolean).join(', ')})`;
  const suitable = offers.filter((offer) => offer.suitable).sort((a, b) => a.effectiveCents - b.effectiveCents);
  const chosen = suitable.find((offer) => offer.form && offer.cents <= itemCap);
  if (chosen) {
    logActivity('info', `Offerte di ${trigger.asin}: ${offers.length === 1 ? '1 letta' : `${offers.length} lette`}, scelta ${describe(chosen)}.`);
    return chosen;
  }

  if (offers.length) logActivity('info', `Offerte di ${trigger.asin} lette: ${offers.slice(0, 6).map(describe).join(' · ')}${offers.length > 6 ? ` · altre ${offers.length - 6}` : ''}.`);
  else trigger.debugHtml = await saveProductHtml(page, trigger);
  if (offers.length && !suitable.length) {
    throw new Error(`Nessuna offerta nella condizione tracciata su Keepa (${describeCondition(trigger.condition)}); ${offers.length === 1 ? '1 offerta di altra condizione ignorata' : `${offers.length} offerte di altra condizione ignorate`}.`);
  }
  const wanted = trigger.condition?.kind && trigger.condition.kind !== 'any' ? `, condizione ${describeCondition(trigger.condition)}` : '';
  const seen = suitable.length ? `migliore offerta vista ${price(suitable[0].effectiveCents)}${wanted}` : `nessuna offerta con un prezzo leggibile${wanted}`;
  throw new Error(`Nessuna offerta del prodotto è disponibile entro il prezzo indicato da Keepa${settings.priceTolerancePercent ? ` più ${settings.priceTolerancePercent}% di tolleranza (${price(itemCap)})` : ''} (${seen}).`);
}

// Sposta in "Salva per dopo" le righe del carrello per cui shouldMove(riga, posizione) è vero (nessun articolo viene
// eliminato). Restituisce il carrello aggiornato e quante righe ha spostato.
async function saveCartItemsForLater(page, trigger, cart, shouldMove) {
  let current = cart;
  let moved = 0;
  while (moved < 15) {
    const position = current.lines.findIndex(shouldMove);
    if (position < 0) break;
    const reloaded = page.waitForNavigation({ waitUntil: 'commit', timeout: 25000 }).then(() => true, () => false);
    if (!(await saveLineForLater(page, position).catch(submittedAnyway)) || !(await reloaded)) break;
    current = await readCartPage(page, trigger);
    moved += 1;
  }
  return { cart: current, moved };
}

// Riporta a 1 la quantità dell'unico articolo nel carrello: se lo stesso prodotto c'era già, Amazon somma i pezzi.
async function setQuantityToOne(page, trigger, marketplaceUrl) {
  await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  // Se lo script di Amazon non è ancora pronto non parte nessuna richiesta: si riprova.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const sent = page.waitForResponse((response) => response.request().method() === 'POST' && /\/cart\/ref=/.test(response.url()), { timeout: 4000 }).then((response) => response.ok(), () => false);
    if (!(await setLineQuantityToOne(page)) || await sent) break;
  }
  const cart = await openCart(page, trigger, marketplaceUrl);
  const quantity = cart.lines[0]?.quantity || 0;
  if (quantity > 1) throw new Error(`Nel carrello ci sono ${quantity} pezzi dell'articolo e non riesco a riportarli a 1; fermo prima del checkout.`);
  console.log(`[${trigger.notificationId}] Quantità nel carrello riportata a 1.`);
  return cart;
}

const DEBUG_DIR_NAME = 'debug';
const DEBUG_FILE = /^[A-Za-z0-9._-]{1,200}\.png$/;
const DEBUG_HTML_FILE = /^sns-[A-Za-z0-9]{1,20}-\d{1,16}\.html$/;

async function saveDebugScreenshot(page, notificationId, { fullPage = true } = {}) {
  try {
    if (page.isClosed() || /^about:blank$/.test(page.url())) return null;
    const dir = path.join(settings.dataDir, DEBUG_DIR_NAME);
    await mkdir(dir, { recursive: true });
    const name = `${String(notificationId).replace(/[^A-Za-z0-9._-]/g, '_')}.png`;
    // Solo la parte alta della pagina: una pagina prodotto intera è alta oltre 10.000 punti e, su una VPS piccola,
    // fotografarla tutta tiene fermo il bot (e gli avvisi in coda) per decine di secondi.
    const { width } = page.viewportSize() || { width: 1440 };
    const height = fullPage ? await page.evaluate(() => Math.min(3000, document.documentElement.scrollHeight)) : 0;
    await page.screenshot({ path: path.join(dir, name), timeout: 15000, ...(height ? { fullPage: true, clip: { x: 0, y: 0, width, height } } : {}) });
    // Cancellata dopo DEBUG_KEEP_DAYS giorni da cleanupDebugFiles.
    return name;
  } catch {
    return null;
  }
}

const debugDir = () => path.join(settings.dataDir, DEBUG_DIR_NAME);
const debugFileId = (id) => String(id).replace(/[^A-Za-z0-9._-]/g, '_');

// Video, schermate e pagine salvate per il debug si cancellano 20 giorni dopo l'acquisto (o dopo il giro, se il
// bot si è fermato), così sulla VPS non si accumulano. Per sicurezza, se in quei giorni superano 2 GB in tutto
// (es. moltissimi avvisi), si cancellano prima i più vecchi.
const DEBUG_KEEP_DAYS = 20;
const DEBUG_MAX_BYTES = 2 * 1024 ** 3;
const OFFER_DEBUG_FILE = /^offer-debug-[A-Za-z0-9]{1,20}\.(?:png|html)$/;
let debugCleanup = Promise.resolve();

function cleanupDebugFiles() {
  debugCleanup = debugCleanup.then(async () => {
    const files = [];
    const collect = async (dir, wanted) => {
      for (const name of await readdir(dir).catch(() => [])) {
        if (!wanted(name)) continue;
        const info = await stat(path.join(dir, name)).catch(() => null);
        if (info?.isFile()) files.push({ file: path.join(dir, name), name, time: info.mtimeMs, size: info.size });
      }
    };
    await collect(debugDir(), (name) => DEBUG_FILE.test(name) || DEBUG_HTML_FILE.test(name) || VIDEO_FILE.test(name));
    await collect(settings.dataDir, (name) => OFFER_DEBUG_FILE.test(name));
    const oldest = Date.now() - DEBUG_KEEP_DAYS * 24 * 60 * 60 * 1000;
    let total = 0;
    let expired = 0;
    let overLimit = 0;
    // Dal più recente al più vecchio: si tiene ciò che ha meno di 20 giorni finché si resta sotto i 2 GB.
    for (const entry of files.sort((a, b) => b.time - a.time)) {
      total += entry.size;
      if (entry.time >= oldest && total <= DEBUG_MAX_BYTES) continue;
      if (!(await unlink(entry.file).then(() => true, () => false))) continue;
      if (entry.time >= oldest) overLimit += 1;
      else expired += 1;
      // Sottotitoli insieme al loro video.
      if (entry.name.endsWith('.webm')) await unlink(entry.file.replace(/\.webm$/, '.vtt')).catch(() => {});
    }
    // Il pannello non mostra più "Guarda il video", "Vedi schermata" o "Scarica riquadro d'acquisto" per i file cancellati.
    let changed = false;
    for (const event of Object.values(journal)) {
      if (!event || typeof event !== 'object') continue;
      for (const key of ['video', 'debugImage', 'debugHtml']) {
        if (event[key] && !existsSync(path.join(debugDir(), String(event[key])))) {
          delete event[key];
          changed = true;
        }
      }
    }
    if (changed) await saveJournal().catch(() => {});
    if (expired) console.log(`Pulizia: cancellati ${expired} file di debug (video, schermate, pagine salvate) più vecchi di ${DEBUG_KEEP_DAYS} giorni.`);
    if (overLimit) logActivity('warning', `Video e schermate di debug oltre ${DEBUG_MAX_BYTES / 1024 ** 3} GB: cancellati i ${overLimit} file più vecchi prima dei ${DEBUG_KEEP_DAYS} giorni.`);
  }).catch(() => {});
  return debugCleanup;
}

// Video del giro d'acquisto (src/run-video.mjs): foto della scheda durante l'acquisto, montate dopo in un .webm
// con i passaggi del bot come sottotitoli. Si guarda dal pannello ("Guarda il video"); cancellato dopo 20 giorni.
let videoQueue = Promise.resolve();

async function startTriggerVideo(page, trigger) {
  if (!settings.recordVideo) return null;
  try {
    const recording = await startRunRecording(page, { framesDir: path.join(debugDir(), `frames-${debugFileId(trigger.notificationId)}-${Date.now()}`) });
    trigger.step = (text) => recording.step(text);
    trigger.video = recording;
    return recording;
  } catch (error) {
    logActivity('warning', `Video dell'acquisto di ${trigger.asin} non avviato: ${error.message}`);
    return null;
  }
}

// Il video si monta dopo l'acquisto, uno alla volta e senza bloccare gli avvisi successivi.
function queueTriggerVideo(trigger, recorded) {
  const id = trigger.notificationId;
  const name = `video-${debugFileId(id)}`;
  const logs = activityLog.filter((entry) => {
    const time = Date.parse(entry.time);
    return time >= recorded.startedAt && time <= recorded.endedAt;
  });
  if (journal[id]) journal[id].videoPending = true;
  videoQueue = videoQueue.then(async () => {
    let made = false;
    try {
      await encodeRunVideo(recorded, path.join(debugDir(), `${name}.webm`));
      await writeFile(path.join(debugDir(), `${name}.vtt`), buildCaptions(recorded, logs), 'utf8');
      made = true;
    } catch (error) {
      logActivity('warning', `Video dell'acquisto di ${trigger.asin} non creato: ${error.message}`);
    }
    await rm(recorded.framesDir, { recursive: true, force: true }).catch(() => {});
    if (journal[id]) {
      delete journal[id].videoPending;
      if (made) journal[id].video = `${name}.webm`;
    }
    await saveJournal().catch(() => {});
    // Controllo del limite di spazio anche subito dopo ogni nuovo video.
    await cleanupDebugFiles();
  }).catch(() => {});
}

// Video (.webm) e sottotitoli (.vtt) per il lettore del pannello. Il video risponde anche alle richieste
// "a pezzi" (Range), che il browser usa per spostarsi avanti e indietro.
async function serveVideoFile(request, response, name) {
  const file = path.join(debugDir(), name);
  let size;
  try {
    size = (await stat(file)).size;
  } catch {
    return sendJson(response, 404, { error: 'Video non disponibile.' });
  }
  const send = (status, headers, options) => {
    response.writeHead(status, headers);
    createReadStream(file, options).on('error', () => response.destroy()).pipe(response);
  };
  if (name.endsWith('.vtt')) {
    return send(200, { 'content-type': 'text/vtt; charset=utf-8', 'content-length': size, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  }
  const headers = { 'content-type': 'video/webm', 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(request.headers.range || '').trim());
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (!(start <= end && start < size)) {
      response.writeHead(416, { 'content-range': `bytes */${size}` });
      return response.end();
    }
    return send(206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 }, { start, end });
  }
  return send(200, { ...headers, 'content-length': size });
}

// Ultimo passaggio mostrato nel video, con l'esito del giro.
function outcomeStep(result) {
  return {
    ordered: `Ordine completato ✓${result.orderId ? ` (${result.orderId})` : ''}`,
    dry_run: 'Prova completata: offerta valida, nessun ordine inviato (acquisto automatico disattivato)',
    payment_declined: 'Ordine creato, ma il pagamento è stato rifiutato: da completare a mano su Amazon',
    order_unconfirmed: 'Clic su "Acquista ora" inviato, ma la conferma non è arrivata: controlla "I miei ordini"'
  }[result.status] || `Esito: ${result.status}`;
}

// "3 minuti", "1 minuto e 30 secondi", "45 secondi".
function durationText(ms) {
  const total = Math.round(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return [
    minutes ? `${minutes} ${minutes === 1 ? 'minuto' : 'minuti'}` : '',
    seconds || !minutes ? `${seconds} ${seconds === 1 ? 'secondo' : 'secondi'}` : ''
  ].filter(Boolean).join(' e ');
}

// Dopo la chiusura della scheda, attesa massima per un giro che non termina da solo.
const RUN_STOP_GRACE_MS = 3000;

// Tempo massimo di un giro d'acquisto (RUN_TIMEOUT_SECONDS). Molte letture della pagina (page.evaluate,
// locator.count, page.content, page.title) non hanno un tempo massimo: se la pagina smette di rispondere restano in
// sospeso, e con loro il giro e tutti gli avvisi in coda. Allo scadere si chiude la scheda: le chiamate in sospeso
// falliscono e il giro termina. Il video si monta dopo il giro e non rientra nel tempo.
function startRunLimit(page, trigger) {
  const startedAt = Date.now();
  let plannedMs = settings.runTimeoutMs;
  let timer = null;
  let lastStep = '';
  let abandon;
  const abandoned = new Promise((resolve) => { abandon = resolve; });
  // Il passaggio in corso finisce nel messaggio dello stop (anche quando il video è disattivato).
  const showStep = trigger.step;
  trigger.step = (text) => {
    lastStep = String(text);
    showStep?.(text);
  };
  const limit = {
    // Tempo scaduto: da questo momento il giro non può più iniziare il clic finale.
    expired: false,
    // Allo scadere la pagina rispondeva ancora: giro troppo lungo, non pagina bloccata.
    answering: false,
    // Passaggio in corso allo scadere.
    step: '',
    // Chiusura della scheda dopo lo scadere (già conclusa se il tempo non è scaduto).
    closing: Promise.resolve(),
    get duration() {
      return durationText(plannedMs);
    },
    // Attese previste dal bot che vanno oltre un giro normale (la verifica del pagamento della banca).
    extend(ms) {
      if (limit.expired) return;
      plannedMs += ms;
      arm();
    },
    // Attende una parte del giro; se dopo lo scadere non termina da sola, smette di aspettarla.
    race: (promise) => Promise.race([promise, abandoned.then(() => { throw new Error('Tempo massimo del giro scaduto.'); })]),
    clear() {
      clearTimeout(timer);
    }
  };
  const expire = async () => {
    limit.expired = true;
    limit.step = lastStep;
    try {
      // Serve solo a scegliere il messaggio: pagina che non risponde, oppure giro semplicemente troppo lungo.
      limit.answering = await within(page.evaluate(() => true), 2000, 'nessuna risposta').catch(() => false);
      await returnTab(page);
    } catch {}
    // Con la scheda chiusa le chiamate in sospeso falliscono e il giro termina da solo. Se entro pochi secondi non
    // succede lo si lascia perdere: il clic finale non può più iniziare.
    setTimeout(abandon, RUN_STOP_GRACE_MS).unref();
  };
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { limit.closing = expire(); }, Math.max(0, startedAt + plannedMs - Date.now()));
    timer.unref();
  };
  arm();
  trigger.limit = limit;
  return limit;
}

// Messaggio per registro e pannello quando il giro supera il tempo massimo: durata e passaggio del bot, senza testi
// letti dalla pagina (niente nome, indirizzo o dati della carta). "cleanup": il tempo è scaduto dopo uno stop già
// spiegato, durante lo spostamento in "Salva per dopo".
function limitMessage(trigger, limit, { cleanup = false } = {}) {
  const clicked = Boolean(trigger.finalClickStarted) && !cleanup;
  let where = '';
  let outcome = '';
  if (clicked) {
    where = `${trigger.finalClick ? 'dopo il' : 'durante il'} clic sul pulsante finale`;
    outcome = 'L\'ordine può essere partito: controlla "I miei ordini" su Amazon.';
  } else if (!cleanup) {
    if (limit.step) where = `al passaggio «${limit.step.slice(0, 160)}»`;
    outcome = 'Nessun ordine inviato.';
  }
  const stop = limit.answering
    ? `Il giro è durato più del tempo massimo (${limit.duration}, RUN_TIMEOUT_SECONDS): interrotto${where ? ` ${where}` : ''}.`
    : `La pagina di Amazon non rispondeva più: giro interrotto dopo ${limit.duration}${where ? `, ${where}` : ''}.`;
  const cart = !clicked && trigger.addedToCart ? 'L\'articolo può essere rimasto nel carrello.' : '';
  return [stop, outcome, cart].filter(Boolean).join(' ');
}

async function runTrigger(trigger) {
  const browserContext = await getContext();
  // Ogni avviso usa una scheda vuota, chiusa alla fine: il bot torna in attesa senza pagine Amazon aperte.
  const page = await takeTab(browserContext);
  const recording = await startTriggerVideo(page, trigger);
  // Da qui il giro ha un tempo massimo: allo scadere la scheda viene chiusa e la coda degli avvisi prosegue.
  const limit = startRunLimit(page, trigger);
  try {
    let result;
    try {
      result = await limit.race(runTriggerOnPage(page, trigger));
      trigger.mark?.('conferma ordine');
      trigger.reportTimings?.();
    } catch (error) {
      // Rilancia l'errore (evento "Fermato"), oppure dà "ordine da verificare" se il tempo è scaduto al clic finale.
      result = await stoppedRun(page, trigger, recording, limit, error);
    }
    if (trigger.snsFailed) {
      // Pagina salvata, se c'è, per capire perché: si scarica dal pannello.
      if (trigger.debugHtml) result.debugHtml = trigger.debugHtml;
      result.note = [result.note, '"Iscriviti e risparmia" non riuscito: acquistato con l\'acquisto singolo (motivo nel registro).'].filter(Boolean).join(' ');
    }
    if (trigger.usedSubscribe && ['ordered', 'payment_declined', 'order_unconfirmed'].includes(result.status)) {
      result.subscribeSave = true;
      if (settings.subscribeCancel) {
        const cancelled = await limit.race(cancelSubscription(page, trigger)).catch(() => false);
        result.subscriptionActive = !cancelled;
        if (cancelled) {
          result.note = [result.note, 'Ordinato con "Iscriviti e risparmia": abbonamento annullato subito dopo l\'ordine.'].filter(Boolean).join(' ');
          logActivity('success', `Abbonamento "Iscriviti e risparmia" di ${trigger.asin} annullato dopo l'ordine.`);
        } else {
          result.debugImage = result.debugImage || await limit.race(saveDebugScreenshot(page, trigger.notificationId)).catch(() => null);
          result.note = [result.note, 'Abbonamento "Iscriviti e risparmia" ancora attivo (frequenza 6 mesi): annullalo da Account > Iscriviti e risparmia.'].filter(Boolean).join(' ');
          logActivity('warning', `Abbonamento "Iscriviti e risparmia" di ${trigger.asin} NON annullato automaticamente: annullalo a mano da Iscriviti e risparmia.`);
        }
      } else {
        result.subscriptionActive = true;
        result.note = [result.note, 'Ordinato con "Iscriviti e risparmia": abbonamento attivo con frequenza 6 mesi, ricordati di annullarlo da Account > Iscriviti e risparmia.'].filter(Boolean).join(' ');
        logActivity('success', `Ordine di ${trigger.asin} con "Iscriviti e risparmia" (6 mesi): ricordati di annullare l'abbonamento.`);
      }
    }
    trigger.step?.(trigger.stoppedAtClick ? `Fermato: ${result.error}` : outcomeStep(result));
    return result;
  } finally {
    limit.clear();
    // Se il tempo è scaduto, la scheda è già in chiusura: si aspetta che abbia finito.
    await limit.closing;
    // Ultima foto prima di chiudere la scheda; il video si monta dopo, senza bloccare il prossimo avviso.
    const recorded = recording ? await within(recording.stop(), 45000, 'video non chiuso').catch(() => null) : null;
    await returnTab(page);
    if (recorded) queueTriggerVideo(trigger, recorded);
  }
}

// Giro non riuscito: prepara l'errore per l'evento "Fermato" (motivo, schermata, articolo spostato in "Salva per dopo")
// e lo rilancia. Se invece il tempo massimo è scaduto quando il clic finale era già iniziato, l'ordine può essere
// partito: restituisce "ordine da verificare", così il pannello invita a controllare e non parla di mancato acquisto.
async function stoppedRun(page, trigger, recording, limit, error) {
  let failure = error;
  // Tempo scaduto a clic finale già iniziato.
  let unconfirmed = false;
  if (limit.expired) {
    // L'errore ricevuto è quello delle chiamate interrotte dalla chiusura della scheda: il motivo è il tempo scaduto.
    await limit.closing;
    unconfirmed = Boolean(trigger.finalClickStarted);
    failure = new Error(limitMessage(trigger, limit));
    if (!unconfirmed) trigger.step?.(`Fermato: ${failure.message}`);
    trigger.mark?.('fino allo stop');
    trigger.reportTimings?.();
    if (trigger.debugHtml) failure.debugHtml = trigger.debugHtml;
  } else {
    // Nel video basta il motivo: il percorso della schermata di debug resta nel registro e nel pannello.
    trigger.step?.(`Fermato: ${error.message.replace(/\s*Schermata salvata in [\s\S]*$/, '')}`);
    trigger.mark?.('fino allo stop');
    trigger.reportTimings?.();
    if (trigger.debugHtml) error.debugHtml = trigger.debugHtml;
    // Anche questi passaggi leggono la pagina: se si blocca, il tempo massimo del giro li interrompe.
    let moved = 0;
    await limit.race((async () => {
      // Nel video deve restare la pagina in cui il bot si è fermato, prima che il carrello ne prenda il posto.
      if (trigger.addedToCart) await recording?.snap().catch(() => {});
      // Schermata della pagina in cui il bot si è fermato, visibile dal pannello ("Vedi schermata").
      // (non se della pagina prodotto è stata caricata solo l'intestazione: le offerte lette sono nel registro)
      if (!trigger.headerOnly) error.debugImage = await saveDebugScreenshot(page, trigger.notificationId);
      // Se il prodotto era già nel carrello, lo sposta in "Salva per dopo" per non bloccare gli avvisi successivi.
      if (trigger.addedToCart && !page.isClosed()) {
        trigger.step?.('Sposto l\'articolo dal carrello in "Salva per dopo"');
        try {
          const cart = await openCart(page, trigger, amazonBaseUrl(trigger.marketplaceHost));
          ({ moved } = await saveCartItemsForLater(page, trigger, cart, (line) => line.match));
          if (moved) error.message += ' Articolo spostato in "Salva per dopo".';
        } catch {}
      }
    })()).catch(() => {});
    // Tempo scaduto durante questi passaggi (se l'articolo è già stato spostato non c'è altro da dire).
    if (limit.expired && !moved) {
      await limit.closing;
      unconfirmed = Boolean(trigger.finalClickStarted);
      if (unconfirmed) {
        failure = new Error(limitMessage(trigger, limit));
        if (error.debugImage) failure.debugImage = error.debugImage;
        if (error.debugHtml) failure.debugHtml = error.debugHtml;
      } else {
        error.message += ` ${limitMessage(trigger, limit, { cleanup: true })}`;
      }
    }
  }
  if (!unconfirmed) throw failure;
  trigger.stoppedAtClick = true;
  return {
    status: 'order_unconfirmed',
    offerCents: trigger.offerCents,
    finalTotalCents: trigger.finalTotalCents,
    error: failure.message,
    ...(failure.debugImage ? { debugImage: failure.debugImage } : {}),
    ...(failure.debugHtml ? { debugHtml: failure.debugHtml } : {})
  };
}

// Pagina intermedia di Amazon "Fai clic sul pulsante qui sotto per continuare a fare acquisti"
// (controllo anti-bot senza CAPTCHA): si preme il pulsante e si riapre la pagina richiesta.
const CONTINUE_SHOPPING = /continua con gli acquisti|continue shopping|weiter einkaufen|weiter shoppen|continuer (?:les|vos) achats|seguir comprando|continuar comprando|doorgaan met winkelen|verder winkelen|fortsätt handla|kontynuuj zakupy/i;

async function passAmazonInterstitial(page, url, options) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const captchaForm = page.locator('form[action*="validateCaptcha"]').first();
    const hasForm = await captchaForm.count().catch(() => 0);
    const bodyText = hasForm ? '' : await page.locator('body').innerText({ timeout: 2000 }).catch(() => '');
    if (!hasForm && !(bodyText.length < 600 && CONTINUE_SHOPPING.test(bodyText))) return;
    if (await page.locator('#captchacharacters, input[name="field-keywords"][id="captchacharacters"]').count().catch(() => 0)) {
      throw new Error('Amazon chiede di risolvere un CAPTCHA: aprilo da noVNC e risolvilo, poi gli avvisi successivi ripartono.');
    }
    logActivity('info', 'Amazon ha mostrato la pagina "Continua con gli acquisti": pulsante premuto automaticamente.');
    const button = page.locator('form[action*="validateCaptcha"] button, form[action*="validateCaptcha"] input[type="submit"], button, input[type="submit"], a.a-button-text')
      .filter({ hasText: CONTINUE_SHOPPING }).first();
    const target = (await button.count().catch(() => 0)) ? button : page.locator('form[action*="validateCaptcha"] [type="submit"]').first();
    await Promise.all([
      page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {}),
      target.click({ timeout: 5000 })
    ]).catch(() => {});
    await page.waitForTimeout(800);
    await page.goto(url, options);
  }
}

async function gotoAmazon(page, url, options) {
  const response = await page.goto(url, options);
  await passAmazonInterstitial(page, url, options);
  return response;
}

const SIGN_IN_URL = /\/ap\/(?:signin|mfa|cvf)|\/signin/i;
const CHECKOUT_URL = /\/(?:checkout|gp\/buy)\//i;
const SIGNED_OUT = /^\s*(?:hello,?\s*sign in|ciao,?\s*accedi|hallo,?\s*anmelden|bonjour,?\s*identifiez-vous|hola,?\s*identif[ií]cate|sign in|accedi|anmelden)/i;

// Memoria del computer prima del giro, per il registro: su una VPS da 1 GB, dopo molte ore di attesa, il browser può
// essere finito nella memoria su disco (swap) e ripartire piano.
async function memoryNote() {
  if (process.platform !== 'linux') return '';
  const text = await readFile('/proc/meminfo', 'utf8').catch(() => '');
  const mb = (name) => Math.round(Number((text.match(new RegExp(`^${name}:\\s+(\\d+)`, 'm')) || [])[1] || 0) / 1024);
  return text ? ` Memoria prima del giro: ${mb('MemAvailable')} MB liberi, ${mb('SwapTotal') - mb('SwapFree')} MB su disco (swap).` : '';
}

async function runTriggerOnPage(page, trigger) {
  const marketplaceUrl = amazonBaseUrl(trigger.marketplaceHost);
  const affiliateTag = affiliateTagFor(settings.affiliateTags, trigger.marketplaceHost);
  const productUrl = `${marketplaceUrl}/dp/${trigger.asin}?psc=1${affiliateTag ? `&tag=${encodeURIComponent(affiliateTag)}` : ''}`;
  // Tempi di ogni fase, riportati nel registro per capire dove si perde tempo.
  const startedAt = Date.now();
  let lastMark = startedAt;
  const phases = [];
  const seconds = (from) => `${((Date.now() - from) / 1000).toFixed(1)}s`;
  const memory = memoryNote();
  trigger.mark = (label) => {
    phases.push(`${label} ${seconds(lastMark)}`);
    lastMark = Date.now();
  };
  trigger.reportTimings = async () => logActivity('info', `Tempi per ${trigger.asin}: ${phases.join(' · ')} · totale ${seconds(startedAt)}${trigger.finalClick ? ` (clic finale dopo ${trigger.finalClick})` : ''}.${await memory}`);
  trigger.step?.(`Avviso ${trigger.asin}: apro la pagina del prodotto`);
  let product = await openProduct(page, trigger, productUrl);

  if (SIGN_IN_URL.test(page.url())) throw new Error('Sessione Amazon non autenticata; esegui npm run login.');
  if (amazonMarketplaceFromUrl(page.url()) !== trigger.marketplaceHost) throw new Error('Navigazione fuori dal marketplace indicato dall’avviso Keepa; nessun acquisto eseguito.');

  // Prima di fermarsi perché non risulta l'accesso, si ricontrolla sulla pagina intera.
  if (SIGNED_OUT.test(product.account) && product.stopped && settings.autoBuy) product = await openProduct(page, trigger, productUrl, { wholePage: true });
  const signedOut = SIGNED_OUT.test(product.account);
  trigger.accountName = product.account.replace(/^(?:ciao|hello|hallo|bonjour|hola)\s*[,!:\-]?\s*/i, '');
  if (!signedOut && product.account) recordAmazonMarket(trigger.marketplaceHost, trigger.accountName).catch(() => {});
  if (signedOut) {
    await forgetAmazonMarket(trigger.marketplaceHost).catch(() => {});
    const message = `Non risulti collegato ad Amazon su ${trigger.marketplaceHost}: premi il pulsante ${AMAZON_MARKETPLACE_LABELS[trigger.marketplaceHost] || trigger.marketplaceHost} nella scheda Amazon del pannello e accedi.`;
    if (settings.autoBuy) throw new Error(message);
    console.warn(`[${trigger.notificationId}] ${message}`);
    trigger.step?.(`Attenzione: non collegato ad Amazon su ${trigger.marketplaceHost}, continuo solo come prova`);
  }

  let productTitle = product.title
    || product.pageTitle.replace(/\s*[:|-]\s*Amazon\.[a-z.]+.*$/i, '').replace(/^Amazon\.[a-z.]+\s*[:|-]\s*/i, '').trim();
  trigger.productTitle = productTitle.slice(0, 200);
  trigger.mark('pagina prodotto');
  trigger.step?.('Controllo condizione e prezzo dell\'offerta');
  let offer = await detectOffer(page, trigger, product, productUrl);
  // Dopo un tentativo non riuscito: pagina riaperta e offerta riletta, solo per l'acquisto singolo.
  const reopenProduct = async () => {
    const reopened = await openProduct(page, trigger, productUrl, { subscribe: false });
    const reread = await detectOffer(page, trigger, reopened, productUrl);
    trigger.offerCents = reread.cents;
    return { product: reopened, offer: reread };
  };
  trigger.offerCents = offer.cents;
  trigger.mark('offerte');
  console.log(`[${trigger.notificationId}] Offerta su ${trigger.marketplaceHost}: ${formatMarketplacePrice(offer.cents, trigger.currency)} entro il prezzo dell’avviso Keepa (condizione ${describeCondition(trigger.condition)}).`);

  if (!settings.autoBuy) return { status: 'dry_run', offerCents: offer.cents };

  let cart = null;
  let cartTitle = '';
  // Già al checkout con solo questo articolo, senza passare dal carrello.
  let direct = false;
  const inCart = (offerAdded) => Boolean(cart?.lines.some((line) => line.match
    && (!offerAdded.frequency || line.subscription || Math.abs(line.cents - offerAdded.cents) <= 2)));

  // "Iscriviti e risparmia", se costa meno: l'abbonamento (consegna ogni 6 mesi) va nel carrello come le altre offerte.
  const subscription = await subscriptionOffer(page, trigger, offer, product);
  if (subscription) {
    const price = (cents) => formatMarketplacePrice(cents, trigger.currency);
    trigger.step?.(`"Iscriviti e risparmia" costa meno (${price(subscription.cents)}): lo aggiungo al carrello con consegna ogni ${subscription.frequency}`);
    await addToCart(page, trigger, subscription);
    const answer = new URL(page.url()).pathname;
    if (!/^\/cart\b/i.test(answer)) {
      // Di solito Amazon risponde con il carrello. Un'altra pagina può essere già il checkout; altrimenti si salva, per
      // capire che cosa ha risposto.
      direct = await atCheckout(page);
      if (!direct) trigger.debugHtml = await saveDebugHtml(page, trigger, ['#a-page', 'body']);
    }
    if (!direct) {
      trigger.step?.('Apro il carrello e controllo che ci sia solo questo articolo');
      cart = await openCart(page, trigger, marketplaceUrl);
    }
    if (direct || inCart(subscription)) {
      logActivity('info', `Ordine di ${trigger.asin}: "Iscriviti e risparmia" a ${price(subscription.cents)} invece di ${price(offer.effectiveCents)}, consegna ogni ${subscription.frequency}.`);
      offer = subscription;
      trigger.offerCents = offer.cents;
      trigger.usedSubscribe = true;
    } else {
      trigger.snsFailed = true;
      logActivity('warning', `Iscriviti e risparmia per ${trigger.asin} non riuscito (Amazon ha risposto con la pagina ${answer} e l'abbonamento non è nel carrello): procedo con l'acquisto singolo a ${price(offer.effectiveCents)}.`);
      trigger.step?.('"Iscriviti e risparmia" non riuscito: riapro la pagina per l\'acquisto singolo');
      ({ product, offer } = await reopenProduct());
    }
    trigger.mark('iscriviti e risparmia');
  }

  if (!trigger.usedSubscribe && offer.coupon) {
    logActivity('info', `Coupon trovato per ${trigger.asin}: ${offer.coupon.text} (prezzo con coupon ${formatMarketplacePrice(offer.effectiveCents, trigger.currency)}).`);
    trigger.step?.('Attivo il coupon della pagina');
    trigger.couponUnsure = !(await applyCoupon(page, trigger, productUrl, product));
    trigger.mark('coupon');
  }

  // Percorso veloce: l'offerta scelta è quella in evidenza (Buy Box) → "Compra ora" porta direttamente
  // al checkout con solo questo articolo, senza passare dal carrello.
  if (!trigger.usedSubscribe && offer.featured && product.box?.buyNow && settings.buyNowFastPath) {
    const outcome = await tryBuyNow(page, trigger);
    direct = outcome === 'used';
    if (outcome === 'fallback') {
      // "Compra ora" premuto ma non utilizzabile: si ricarica la pagina e si rilegge l'offerta.
      trigger.step?.('"Compra ora" non utilizzabile: ricarico la pagina e uso il carrello');
      ({ product, offer } = await reopenProduct());
    }
  }
  const { totalCap, capText } = totalLimit(trigger, offer);
  if (!direct) {
    if (!trigger.usedSubscribe) {
      trigger.step?.('Aggiungo al carrello');
      await addToCart(page, trigger, offer);
      trigger.step?.('Apro il carrello e controllo che ci sia solo questo articolo');
      cart = await openCart(page, trigger, marketplaceUrl);
      if (offer.featured && !inCart(offer)) {
        logActivity('info', `Ordine di ${trigger.asin}: l'articolo non risulta nel carrello, riprovo con il pulsante della pagina.`);
        await openProduct(page, trigger, productUrl, { wholePage: true });
        await page.locator(ADD_TO_CART).filter({ visible: true }).first().click({ timeout: 10000 });
        // Attende la conferma "Aggiunto al carrello".
        await page.waitForSelector('[id*="added-to-cart"]:visible, #NATC_SMART_WAGON_CONF_MSG_SUCCESS, #sw-atc-details-single-container, #attachDisplayAddBaseAlert:visible, #huc-v2-order-row-confirm-text', { timeout: 8000 }).catch(() => {});
        cart = await openCart(page, trigger, marketplaceUrl);
      }
    }
    if (!cart.single) {
      // Altri articoli rimasti nel carrello (es. tentativi precedenti): spostati in "Salva per dopo". Resta solo la prima
      // riga di questo articolo, l'ultima aggiunta: lo stesso prodotto può avere più righe, per esempio con e senza abbonamento.
      const cleaned = await saveCartItemsForLater(page, trigger, cart, (line, position) => position > 0 || !line.match);
      cart = cleaned.cart;
      if (cleaned.moved) console.log(`[${trigger.notificationId}] ${cleaned.moved} altri articoli spostati dal carrello in "Salva per dopo".`);
      if (cart.lines.length !== 1) throw new Error(`Il carrello non contiene un solo articolo (rilevati ${cart.lines.length}); fermo prima del checkout.`);
      if (!cart.lines[0].match) throw new Error('Non riesco a verificare che l’unico articolo nel carrello sia l’ASIN richiesto.');
      if (cart.lines[0].quantity > 1) {
        trigger.step?.('Imposto la quantità a 1 e controllo il totale del carrello');
        cart = await setQuantityToOne(page, trigger, marketplaceUrl);
      }
    }
    // Titolo come appare nel carrello (appena verificato): serve per riconoscere l'articolo nel checkout.
    cartTitle = cart.lines[0]?.title || '';
    if (!productTitle && cartTitle) {
      productTitle = cartTitle;
      trigger.productTitle = cartTitle.slice(0, 200);
    }
    const cartTotal = firstAmount(cart.totals, trigger.currency);
    if (cartTotal === null) throw new Error('Totale carrello non riconoscibile; fermo prima del checkout.');
    if (cartTotal > totalCap) throw new Error(`Totale carrello ${capText(cartTotal)}.`);
    trigger.mark('carrello');

    trigger.step?.('Premo "Procedi all\'ordine"');
    const cartUrl = page.url();
    if (!(await submitCart(page).catch(submittedAnyway))) {
      const checkoutButton = page.locator('#sc-buy-box-ptc-button, button, input[type="submit"]').filter({ hasText: /procedi all.acquisto|procedi all.ordine|proceed to checkout|zur kasse|passer (?:la commande|à la caisse)|tramitar pedido|proceder al pago|afrekenen|przejdź do kasy|gå till kassan/i }).first();
      if (!(await checkoutButton.count().catch(() => 0))) throw new Error('Pulsante checkout non riconosciuto; articolo lasciato nel carrello.');
      await checkoutButton.click();
    }
    trigger.video?.release();
    await leavePage(page, cartUrl, 30000);
  }
  trigger.step?.('Attendo il riepilogo del checkout');
  trigger.video?.hold();
  // Pagine intermedie ("Ti serve altro?" / "Need anything else?", offerte aggiuntive): si prosegue al checkout.
  const CONTINUE_TEXT = /continue to checkout|proceed to checkout|procedi al checkout|continua (?:al|con il) checkout|procedi all.ordine|weiter zur kasse|zur kasse gehen|continuer vers (?:le paiement|la caisse)|passer (?:à la caisse|la commande)|continuar (?:con el pago|al pago)|tramitar pedido|doorgaan naar afrekenen|przejdź do kasy|fortsätt till kassan|no,? thanks|no,? grazie|nein,? danke|non,? merci|no,? gracias/i;
  const checkoutDeadline = Date.now() + 45000;
  let checkout;
  let submit;
  for (let pressed = 0, waited = false; ;) {
    checkout = await readCheckout(page, { asin: trigger.asin, placeOrder: PLACE_ORDER_SELECTOR, totalLabel: ORDER_TOTAL_LABEL,
      timeout: Math.max(0, checkoutDeadline - Date.now()), otherAfter: waited ? 12000 : 3000 });
    submit = await findFinalButton(page, checkout.button);
    if (submit || SIGN_IN_URL.test(page.url()) || Date.now() >= checkoutDeadline) break;
    const next = page.locator('input[type="submit"], button, a.a-button-text, span.a-button-inner, a').filter({ hasText: CONTINUE_TEXT }).first();
    const nextByRole = page.getByRole('button', { name: CONTINUE_TEXT }).first();
    const target = (await nextByRole.count().catch(() => 0)) ? nextByRole : next;
    if (pressed < 3 && await target.count().catch(() => 0)) {
      pressed += 1;
      waited = false;
      logActivity('info', `Checkout di ${trigger.asin}: pagina intermedia di Amazon, premo "Continua al checkout".`);
      const currentUrl = page.url();
      await target.click({ timeout: 10000 }).catch(() => {});
      await Promise.race([leavePage(page, currentUrl, 8000), page.waitForSelector(PLACE_ORDER_SELECTOR, { timeout: 8000 }).catch(() => {})]);
    } else if (waited) break;
    else waited = true;
  }
  // Gli script del checkout devono essere pronti prima del clic finale: si aspetta in parallelo ai controlli, al massimo 3 secondi.
  const scriptsReady = page.waitForLoadState('load', { timeout: 3000 }).catch(() => {});

  trigger.mark('checkout');
  trigger.step?.('Checkout: controllo articolo, totale e spedizione');
  if (SIGN_IN_URL.test(page.url())) {
    throw new Error(`Al checkout Amazon chiede di confermare la password; nessun ordine inviato. Premi il pulsante ${AMAZON_MARKETPLACE_LABELS[trigger.marketplaceHost] || trigger.marketplaceHost} nella scheda Amazon del pannello e conferma la password (spunta "Resta connesso").`);
  }
  if (amazonMarketplaceFromUrl(page.url()) !== trigger.marketplaceHost) throw new Error('Checkout fuori dal marketplace indicato dall’avviso Keepa; ordine non inviato.');
  if (!submit) throw new Error(direct
    ? 'Pulsante finale non riconosciuto; ordine non inviato.'
    : 'Dopo "Procedi all\'ordine" Amazon non ha mostrato il riepilogo del checkout (nessun pulsante finale); ordine non inviato.');
  // Il checkout attuale spesso mostra gli articoli senza link: verifica con link, titolo del prodotto o ASIN nell'HTML.
  const summaryText = normalizeText(checkout.summary);
  const titleMatches = (title) => {
    const key = normalizeText(title).slice(0, 25);
    return key.length >= 12 && summaryText.includes(key);
  };
  const recognized = checkout.hasLink || titleMatches(productTitle) || titleMatches(cartTitle)
    || (await page.content().catch(() => '')).includes(trigger.asin);
  if (!recognized) {
    // Sul vero riepilogo (c'è il pulsante finale) si procede con i controlli sul totale: il carrello appena verificato
    // contiene solo questo ASIN, e il percorso diretto acquista solo l'articolo della pagina prodotto.
    logActivity('warning', direct
      ? `Checkout di ${trigger.asin}: articolo non riconoscibile nel riepilogo, procedo perché il percorso diretto acquista solo l'articolo della pagina prodotto.`
      : `Checkout di ${trigger.asin}: articolo non riconoscibile nel riepilogo, procedo perché il carrello verificato contiene solo questo ASIN.`);
  }
  await scriptsReady;
  // Totale letto un istante prima del clic (se Amazon lo sta aggiornando si riprova per qualche secondo).
  let finalTotal = await readTotalCents(page, trigger.currency, ORDER_TOTAL_LABEL);
  for (let attempt = 0; finalTotal === null && attempt < 6; attempt += 1) {
    await page.waitForTimeout(500);
    finalTotal = await readTotalCents(page, trigger.currency, ORDER_TOTAL_LABEL);
  }
  if (finalTotal === null) throw new Error('Totale finale non riconoscibile; ordine non inviato.');
  if (finalTotal > totalCap) throw new Error(`Totale finale ${capText(finalTotal)}.`);
  // Coupon non confermato: se il prezzo intero supera quello dell'avviso, lo sconto deve vedersi nel totale (il margine
  // accettato per la spedizione non deve coprire un coupon mancante).
  if (trigger.couponUnsure && offer.cents > trigger.itemCapCents && finalTotal >= offer.cents) {
    throw new Error(`Il coupon non risulta applicato: totale ${formatMarketplacePrice(finalTotal, trigger.currency)} invece di circa ${formatMarketplacePrice(offer.effectiveCents, trigger.currency)}; ordine non inviato.`);
  }
  if (finalTotal > offer.cents) {
    console.log(`[${trigger.notificationId}] Totale ${formatMarketplacePrice(finalTotal, trigger.currency)}: articolo ${formatMarketplacePrice(offer.cents, trigger.currency)} + spedizione ${formatMarketplacePrice(finalTotal - offer.cents, trigger.currency)}, entro il tetto di ${formatMarketplacePrice(totalCap, trigger.currency)}.`);
  }

  trigger.step?.(`Totale ${formatMarketplacePrice(finalTotal, trigger.currency)} entro il limite: premo il pulsante finale per ordinare`);
  // Oltre il tempo massimo del giro il bot non ordina più. Da qui in poi, se il giro viene interrotto, l'ordine può
  // essere partito: l'evento lo dice (stoppedRun).
  if (trigger.limit?.expired) throw new Error('Tempo massimo del giro scaduto prima del clic finale; ordine non inviato.');
  trigger.finalTotalCents = finalTotal;
  trigger.finalClickStarted = true;
  // Senza aspettare la risposta di Amazon (noWaitAfter): nel video la foto del riepilogo si scatta subito dopo il clic.
  await submit.click({ noWaitAfter: true });
  trigger.finalClick = seconds(startedAt);
  trigger.mark('controlli e clic finale');
  trigger.video?.release();
  trigger.step?.('Attendo la conferma dell\'ordine');

  // Dopo il clic finale Amazon può impiegare parecchi secondi (soprattutto su una VPS lenta):
  // controlla la pagina ogni secondo, fino a 45 secondi, finché compare la conferma o il pagamento rifiutato.
  const CONFIRMED_TEXT = /ordine ricevuto|ordine effettuato|order placed|order received|thank you|grazie,? (?:il tuo )?ordine|bestellung (?:aufgegeben|abgeschlossen)|vielen dank|commande (?:passee|confirmee)|\bmerci\b|pedido (?:realizado|confirmado)|\bgracias\b|bestelling geplaatst|\bbedankt\b|zamowienie (?:zlozone|zrealizowane)|dziekujemy|bestallning (?:skickad|bekraftad)|\btack\b/i;
  const CONFIRMED_URL = /thankyou|thank-you|\/buy\/thankyou|purchase-?confirm|order-?confirm/i;
  // Pagina "Verify payment" (3-D Secure): la banca può chiedere l'approvazione nella sua app.
  const VERIFY_TEXT = /verify payment|verifica (?:il )?pagamento|please wait while we process|attendi mentre elaboriamo|zahlung (?:wird )?(?:verifiziert|bestatigen)|verifier (?:le )?paiement|verificar (?:el )?pago|betaling verifi|weryfikacja platnosci|verifiera betalning/i;
  let deadline = Date.now() + 45000;
  let verifyNotified = false;
  while (Date.now() < deadline) {
    await page.waitForTimeout(500);
    const body = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '');
    const declined = await handleDeclinedPayment(page, body);
    if (declined) {
      console.warn(`[${trigger.notificationId}] Ordine ${declined.orderId || ''} creato ma pagamento rifiutato dalla banca: ${declined.saved ? 'salvato con "completa più tardi"' : 'pulsante "completa più tardi" non trovato'}. Completa o annulla l’ordine su Amazon.`);
      return { status: 'payment_declined', orderId: declined.orderId, saved: declined.saved, offerCents: offer.cents, finalTotalCents: finalTotal };
    }
    const url = page.url();
    const text = normalizeText(body);
    if (!verifyNotified && (VERIFY_TEXT.test(text) || /\/(?:cpe|ap)\/.*(?:3ds|verif|challenge|authenticat)/i.test(url))) {
      verifyNotified = true;
      deadline = Math.max(deadline, Date.now() + 180000);
      // I minuti concessi per approvare il pagamento non devono far scattare il tempo massimo del giro.
      trigger.limit?.extend(180000);
      logActivity('warning', `Verifica del pagamento in corso per ${trigger.asin}: se la banca lo chiede, approva il pagamento nella sua app entro 3 minuti.`);
    }
    if (CONFIRMED_URL.test(url) || (!/\/(?:checkout|gp\/buy\/spc)\//i.test(url) && CONFIRMED_TEXT.test(text))) {
      const orderId = (url.match(/(?:orderId|purchaseId)=([\d-]+)/i) || text.match(/\b\d{3}-\d{7}-\d{7}\b/) || [])[1] || (text.match(/\b\d{3}-\d{7}-\d{7}\b/) || [''])[0];
      return { status: 'ordered', orderId: orderId || undefined, offerCents: offer.cents, finalTotalCents: finalTotal };
    }
  }
  // Il clic è stato inviato: l'ordine potrebbe esistere. Lo cerca in "I miei ordini" prima di decidere.
  trigger.step?.('Conferma non vista: cerco l\'ordine in "I miei ordini"');
  const unconfirmedShot = await saveDebugScreenshot(page, trigger.notificationId);
  if (await orderInHistory(page, trigger)) {
    logActivity('success', `Ordine di ${trigger.asin} trovato in "I miei ordini" su ${trigger.marketplaceHost.replace(/^www\./, '')}.`);
    return { status: 'ordered', offerCents: offer.cents, finalTotalCents: finalTotal, debugImage: unconfirmedShot,
      note: 'Conferma letta da "I miei ordini".' };
  }
  return { status: 'order_unconfirmed', debugImage: unconfirmedShot, offerCents: offer.cents, finalTotalCents: finalTotal,
    error: `Clic su "Acquista ora" inviato, ma la conferma non è comparsa in tempo${verifyNotified ? ' (verifica del pagamento della banca non completata)' : ''}: verifica in Amazon > I miei ordini.` };
}

// Cerca l'ASIN tra gli ordini più recenti dell'account (pagina "I miei ordini").
async function orderInHistory(page, trigger) {
  try {
    await gotoAmazon(page, `${amazonBaseUrl(trigger.marketplaceHost)}/gp/css/order-history?ref_=nav_orders_first`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('.order-card, .js-order-card, #ordersContainer, .your-orders-content-container', { timeout: 6000 }).catch(() => {});
    if (/\/ap\/signin/i.test(page.url())) return false;
    const links = await page.locator(`a[href*="/dp/${trigger.asin}"], a[href*="/gp/product/${trigger.asin}"], a[href*="${trigger.asin}"]`).count().catch(() => 0);
    if (links > 0) return true;
    const html = await page.content().catch(() => '');
    return html.includes(trigger.asin);
  } catch {
    return false;
  }
}

// Coupon "Applica coupon 2 €" / "Applica coupon 10%" nella pagina prodotto.
function parseCoupon(text, currency) {
  if (!text) return null;
  const percent = text.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/);
  if (percent) return { percent: Number(percent[1].replace(',', '.')), text: text.slice(0, 120) };
  const amount = extractMarketplaceMinor(text, currency);
  return amount ? { cents: amount, text: text.slice(0, 120) } : null;
}

function couponValueCents(coupon, priceCents) {
  if (!coupon) return 0;
  return coupon.cents ? coupon.cents : Math.floor(priceCents * coupon.percent / 100);
}

// Attiva il coupon, se non è già applicato. Restituisce true se Amazon lo conferma.
async function applyCoupon(page, trigger, productUrl, product) {
  let { coupon } = product;
  if (!coupon.applied && coupon.request) {
    coupon = { ...coupon, applied: await redeemCoupon(page, coupon.request) };
  } else if (!coupon.applied) {
    // Richiesta di Amazon non trovata nella pagina: si spunta la casella, a pagina completa perché servono i suoi script.
    coupon = (await openProduct(page, trigger, productUrl, { wholePage: true })).coupon;
    if (coupon && !coupon.applied) {
      await page.waitForLoadState('load', { timeout: 10000 }).catch(() => {});
      await page.locator(`[${COUPON_ATTR}] input[type="checkbox"]`).first().evaluate((checkbox) => checkbox.click(), undefined, { timeout: 5000 }).catch(() => {});
      // Amazon lo attiva con una richiesta a parte: si aspetta la conferma, al massimo 6 secondi.
      for (let wait = 0; !coupon?.applied && wait < 15; wait += 1) {
        await page.waitForTimeout(400);
        coupon = await readCoupon(page);
      }
    }
    // Se il clic ha portato altrove (es. alla pagina di accesso), si torna al prodotto.
    if (!page.url().includes(trigger.asin)) await openProduct(page, trigger, productUrl);
  }
  trigger.video?.release();
  const applied = Boolean(coupon?.applied);
  logActivity(applied ? 'success' : 'warning', applied
    ? `Coupon applicato per ${trigger.asin}.`
    : `Coupon per ${trigger.asin} non confermato: lo sconto si controlla sul totale del checkout.`);
  return applied;
}

// Zona del prodotto (foto, prezzo e riquadro d'acquisto), per capire perché il prezzo "Iscriviti e risparmia" non si legge.
function saveProductHtml(page, trigger) {
  return saveDebugHtml(page, trigger, ['#ppd', '#dp-container', '#desktop_buybox', '#buybox', '#rightCol']);
}

const SNS_LABEL = /iscriviti e risparmia|subscribe (?:&|and) save|spar-abo|prévoyez et économisez|suscríbete y ahorra|abonneer en bespaar|subskrybuj i oszczędzaj|prenumerera och spara/i;

// Salva in data/debug l'HTML della prima zona trovata tra i selettori, più le finestre di Amazon aperte fuori da
// essa, senza dati personali: niente menu di Amazon, script, indirizzo di consegna né valori dei campi nascosti
// (token di sessione), e il nome dell'account diventa [nome]. Restituisce il nome del file (null se non salvato).
async function saveDebugHtml(page, trigger, selectors) {
  try {
    let html = await page.evaluate((selectors) => {
      const box = selectors.map((selector) => document.querySelector(selector)).find(Boolean);
      if (!box) return '';
      // Anche le finestre di Amazon aperte in quel momento (es. elenco delle frequenze), che stanno fuori dalla zona.
      const popovers = [...document.querySelectorAll('.a-popover')].filter((el) => !box.contains(el) && el.getClientRects().length);
      const parts = [box, ...popovers].map((el) => {
        const clone = el.cloneNode(true);
        clone.querySelectorAll('script, style, noscript, svg, iframe, #navbar, #nav-main, header, footer, [id*="contextualingress" i], [id*="glow-ingress" i], [id*="location" i]').forEach((item) => item.remove());
        clone.querySelectorAll('input[type="hidden"]').forEach((item) => item.setAttribute('value', ''));
        return clone.outerHTML;
      });
      const panel = document.querySelector('#all-offers-display, #aod-container');
      return `<!-- ${location.pathname} · ${box.id ? `#${box.id}` : box.tagName.toLowerCase()} · pannello "Tutte le offerte": ${panel ? 'presente' : 'assente'} · finestre aperte: ${popovers.length} -->\n${parts.join('\n<!-- finestra aperta -->\n')}`;
    }, selectors);
    if (!html) return null;
    const name = String(trigger.accountName || '').trim();
    if (name.length >= 3) html = html.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[nome]');
    const dir = path.join(settings.dataDir, DEBUG_DIR_NAME);
    await mkdir(dir, { recursive: true });
    const file = `sns-${String(trigger.asin).replace(/[^A-Za-z0-9]/g, '')}-${Date.now()}.html`;
    await writeFile(path.join(dir, file), html, 'utf8');
    return file;
  } catch {
    return null;
  }
}

/**
 * "Iscriviti e risparmia": se per l'offerta in evidenza costa meno dell'acquisto singolo, restituisce l'offerta da mettere
 * nel carrello come abbonamento, con consegna ogni 6 mesi (o la frequenza più lunga). Null per l'acquisto singolo, con il
 * motivo nel registro. Si invia lo stesso modulo che Amazon prepara al clic su "Iscriviti": il clic non basta, perché con
 * le immagini spente Amazon non carica lo script di quel pulsante.
 */
async function subscriptionOffer(page, trigger, offer, product) {
  const name = `Iscriviti e risparmia per ${trigger.asin}`;
  const price = (cents) => formatMarketplacePrice(cents, trigger.currency);
  if (!settings.subscribeSave) logActivity('info', `${name}: disattivato nel pannello.`);
  else if (!offer.featured) logActivity('info', `${name}: non provato, l'offerta scelta non è quella in evidenza (Buy Box).`);
  if (!settings.subscribeSave || !offer.featured) return null;

  const { sns } = product;
  // La pagina salvata serve a capire perché un dato non è stato trovato.
  const saved = async () => {
    trigger.debugHtml = await saveProductHtml(page, trigger);
    return trigger.debugHtml ? ` (pagina salvata in data/debug/${trigger.debugHtml})` : '';
  };
  if (!sns.found) {
    if (sns.mentioned) logActivity('warning', `${name}: opzione presente nella pagina ma prezzo non riconosciuto${await saved()}; acquisto singolo.`);
    else logActivity('info', `${name}: opzione non presente nella pagina.`);
    return null;
  }
  const cents = extractMarketplaceMinor(sns.price, trigger.currency);
  if (cents === null) {
    logActivity('warning', `${name}: prezzo non leggibile${await saved()}; acquisto singolo.`);
    return null;
  }
  // Confronto con l'acquisto singolo al netto del coupon.
  logActivity('info', `${name}: prezzo ${price(cents)} contro acquisto singolo ${price(offer.effectiveCents)}${offer.couponCents ? ' con coupon' : ''}${cents < offer.effectiveCents ? '' : ', non conviene'}.`);
  if (cents >= offer.effectiveCents) return null;
  if (sns.form?.asin !== trigger.asin) {
    trigger.snsFailed = true;
    logActivity('warning', `${name}: costa meno, ma nella pagina mancano i dati per iscriversi${await saved()}; acquisto singolo.`);
    return null;
  }
  if (!sns.form.sixMonths) logActivity('warning', `${name}: consegna ogni 6 mesi non disponibile, scelta ogni ${sns.form.frequency}.`);
  return { ...offer, cents, effectiveCents: cents, couponCents: 0, coupon: null, form: sns.form, frequency: sns.form.frequency };
}

// Dopo l'ordine: annulla l'abbonamento "Iscriviti e risparmia" appena creato. Restituisce true se annullato.
async function cancelSubscription(page, trigger) {
  const base = amazonBaseUrl(trigger.marketplaceHost);
  const CANCEL = /annulla (?:l.)?(?:iscrizione|abbonamento)|cancel subscription|abonnement kündigen|kündigen|annuler (?:l.)?abonnement|cancelar (?:la )?suscripción|abonnement opzeggen|anuluj subskrypcję|avsluta prenumeration/i;
  try {
    await gotoAmazon(page, `${base}/auto-deliveries/subscriptionList?shipId=&ref_=mys_nav_op_D`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(2500);
    // Scheda dell'abbonamento con questo ASIN (link prodotto) o con il titolo.
    const key = normalizeText(trigger.productTitle || '').slice(0, 25);
    const cards = page.locator('[class*="subscription-card"], [data-asin], .a-box, .a-section').filter({ has: page.locator(`a[href*="${trigger.asin}"]`) });
    let card = cards.first();
    if (!(await card.count().catch(() => 0)) && key.length >= 12) {
      card = page.locator('[class*="subscription-card"], .a-box').filter({ hasText: new RegExp(key.slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }).first();
    }
    if (!(await card.count().catch(() => 0))) return false;
    await card.click().catch(() => {});
    await page.waitForTimeout(1500);
    const cancelLink = page.locator('a, button, span.a-button-inner, input[type="submit"]').filter({ hasText: CANCEL }).first();
    if (!(await cancelLink.count().catch(() => 0))) return false;
    await cancelLink.click().catch(() => {});
    await page.waitForTimeout(1500);
    // Conferma dell'annullamento (seconda richiesta di Amazon).
    const confirm = page.locator('input[type="submit"], button, span.a-button-inner').filter({ hasText: CANCEL }).first();
    if (await confirm.count().catch(() => 0)) {
      await confirm.click().catch(() => {});
      await page.waitForTimeout(2000);
    }
    const text = normalizeText(await page.locator('body').innerText().catch(() => ''));
    return /annullat|cancell?ed|gekündigt|annul[ée]|cancelad|opgezegd|anulowan|avslutad/i.test(text);
  } catch {
    return false;
  }
}

// L'invio di un modulo può cambiare pagina prima che arrivi la risposta del browser: il modulo è comunque partito.
function submittedAnyway(error) {
  if (/context was destroyed|cannot find context|navigat/i.test(error.message)) return true;
  throw error;
}

// "Compra ora" dalla pagina prodotto. Esito: 'used' (al checkout), 'skipped' (pulsante assente, pagina intatta),
// 'fallback' (premuto ma da ripiegare sul carrello).
async function tryBuyNow(page, trigger) {
  try {
    trigger.step?.('Premo "Compra ora"');
    if (!(await submitProductForm(page, BUY_NOW).catch(submittedAnyway))) return 'skipped';
    logActivity('info', `Ordine di ${trigger.asin}: uso "Compra ora" (Buy Box), senza passare dal carrello.`);
    trigger.video?.release();
    // Il checkout può aprirsi come pagina o come finestra sovrapposta ("turbo checkout").
    const never = () => new Promise(() => {});
    const outcome = await Promise.race([
      page.waitForURL((url) => CHECKOUT_URL.test(url.pathname) || SIGN_IN_URL.test(url.pathname), { waitUntil: 'commit', timeout: 25000 }).then(() => 'used', () => 'fallback'),
      page.waitForSelector(PLACE_ORDER_SELECTOR, { state: 'attached', timeout: 25000 }).then(() => 'used', never),
      page.waitForSelector('#turbo-checkout-iframe, #turbo-checkout-panel-container', { state: 'attached', timeout: 25000 }).then(() => 'turbo', never)
    ]);
    if (outcome !== 'turbo') return outcome;
    // Finestra sovrapposta: non la gestiamo, si ripiega sul carrello (con tutti i controlli).
    logActivity('info', `Ordine di ${trigger.asin}: "Compra ora" ha aperto il checkout rapido sovrapposto, uso il carrello.`);
    return 'fallback';
  } catch {
    return 'fallback';
  }
}

// Aggiunge al carrello l'offerta scelta e aspetta che Amazon risponda: da quel momento l'articolo è nel carrello.
async function addToCart(page, trigger, offer) {
  const productPath = new RegExp(`/(?:dp|gp/product)/${trigger.asin}`, 'i');
  const answered = page.waitForURL((url) => !productPath.test(url.pathname), { waitUntil: 'commit', timeout: 25000 }).catch(() => {});
  const sent = offer.form
    ? await submitOfferForm(page, offer.form).then(() => true, submittedAnyway)
    : await submitProductForm(page, ADD_TO_CART).catch(submittedAnyway);
  if (!sent) throw new Error('Nessun pulsante Aggiungi al carrello riconosciuto dentro l’offerta; nessun ordine eseguito.');
  trigger.addedToCart = true;
  trigger.video?.release();
  await answered;
}

// Riepilogo del checkout o accesso richiesto. Anche l'indirizzo del modulo degli abbonamenti contiene /checkout/
// (/auto-deliveries/checkout/…): lì conta solo se c'è il pulsante finale.
async function atCheckout(page) {
  const { pathname } = new URL(page.url());
  if (SIGN_IN_URL.test(pathname) || (CHECKOUT_URL.test(pathname) && !/^\/auto-deliveries\//i.test(pathname))) return true;
  await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
  return await page.locator(PLACE_ORDER_SELECTOR).filter({ visible: true }).count().catch(() => 0) > 0;
}

async function openCart(page, trigger, marketplaceUrl) {
  const url = `${marketplaceUrl}/cart`;
  trigger.video?.hold();
  await page.goto(url, { waitUntil: 'commit', timeout: 45000 });
  trigger.headerOnly = false;
  let cart = await readCartPage(page, trigger);
  if (!cart.lines.length) {
    await passAmazonInterstitial(page, url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    cart = await readCartPage(page, trigger);
  }
  return cart;
}

const readCartPage = (page, trigger) => readCart(page, trigger.asin, ORDER_TOTAL_LABEL);

// Aspetta che la scheda lasci la pagina indicata: finché Amazon non risponde, quella vecchia resta a schermo.
function leavePage(page, url, timeout) {
  return page.waitForURL((current) => current.href !== url, { waitUntil: 'commit', timeout }).then(() => true, () => false);
}

// Pulsante che invia l'ordine, solo nel riepilogo del checkout. Null se la pagina non ce l'ha.
async function findFinalButton(page, seen) {
  const known = page.locator(PLACE_ORDER_SELECTOR).filter({ visible: true }).first();
  if (seen) return known;
  // Ripiego per testo, solo dentro il checkout (sulla pagina prodotto "Compra ora" ha un altro significato).
  if (!CHECKOUT_URL.test(page.url())) return null;
  const byText = page.locator('input[type="submit"], button, span.a-button-inner').filter({ hasText: PLACE_ORDER_TEXT }).filter({ visible: true }).first();
  if (await byText.count().catch(() => 0)) return byText;
  const byRole = page.getByRole('button', { name: PLACE_ORDER_TEXT }).first();
  return (await byRole.count().catch(() => 0)) ? byRole : null;
}

// Tetto del totale: prezzo dell'offerta (scontato, se c'è un coupon) + spedizione accettata, mai meno del prezzo
// dell'avviso Keepa.
function totalLimit(trigger, offer) {
  const price = (cents) => formatMarketplacePrice(cents, trigger.currency);
  const { shippingAllowance, allowanceRule } = computeShippingAllowance(offer, trigger.currency);
  const totalCap = Math.max(trigger.maxTotalCents, (offer.effectiveCents ?? offer.cents) + shippingAllowance);
  const capText = (total) => `${price(total)} (articolo ${price(offer.cents)} + spedizione e altri costi ${price(Math.max(0, total - offer.cents))}) oltre il tetto di ${price(totalCap)} (spedizione accettata fino a ${price(shippingAllowance)}, ${allowanceRule})`;
  return { totalCap, capText };
}

// Spedizione accettata oltre il prezzo dell'articolo, secondo la modalità scelta nel pannello.
function computeShippingAllowance(offer, currency) {
  let allowance;
  let rule;
  const saving = offer.referenceCents && offer.referenceCents > offer.cents ? offer.referenceCents - offer.cents : 0;
  if (settings.shippingMode === 'fixed') {
    allowance = settings.shippingMaxFixedCents;
    rule = 'importo fisso';
  } else if (settings.shippingMode === 'saving' && saving > 0) {
    allowance = Math.floor(saving * settings.shippingSavingPercent / 100);
    rule = `${settings.shippingSavingPercent}% del risparmio di ${formatMarketplacePrice(saving, currency)} (prezzo di riferimento ${formatMarketplacePrice(offer.referenceCents, currency)})`;
  } else {
    allowance = Math.floor(offer.cents * settings.shippingMaxPercent / 100);
    rule = settings.shippingMode === 'saving'
      ? `prezzo di riferimento non trovato: ${settings.shippingMaxPercent}% dell'articolo`
      : `${settings.shippingMaxPercent}% dell'articolo`;
  }
  if (settings.shippingCapCents > 0 && allowance > settings.shippingCapCents) {
    allowance = settings.shippingCapCents;
    rule += `, limitato al tetto di ${formatMarketplacePrice(settings.shippingCapCents, currency)}`;
  }
  return { shippingAllowance: allowance, allowanceRule: rule };
}

const DECLINED_TEXT = /bank declined|payment (?:was )?declined|banca ha rifiutato|pagamento (?:è stato )?rifiutato|zahlung (?:wurde )?abgelehnt|bank hat .*abgelehnt|paiement (?:a été )?refus|banque a refus|pago (?:ha sido )?rechazado|banco ha rechazado|betaling (?:is )?geweigerd|płatność (?:została )?odrzucona|betalningen (?:har )?nekats/i;
const FINISH_LATER_TEXT = /save this order and finish later|finish later|salva (?:questo |l['’])?ordine e (?:completa|termina|finisci)|completa(?:lo)? più tardi|später abschließen|bestellung speichern|terminer plus tard|enregistrer (?:cette|la) commande|finalizar (?:más tarde|despu[eé]s)|guardar (?:este |el )?pedido|later afronden|dokończ później|slutför senare/i;

// Pagina "La banca ha rifiutato il pagamento": l'ordine esiste già. Salva e completa più tardi, senza ritentare.
async function handleDeclinedPayment(page, body) {
  const url = page.url();
  if (!/\/cpe\/revisepayments|revise.?payment/i.test(url) && !DECLINED_TEXT.test(body)) return null;
  const orderId = (() => {
    try { return new URL(url).searchParams.get('orderId') || ''; } catch { return ''; }
  })() || (body.match(/\b\d{3}-\d{7}-\d{7}\b/) || [''])[0];
  let button = page.getByRole('button', { name: FINISH_LATER_TEXT }).first();
  if (!(await button.count().catch(() => 0))) button = page.locator('input[type="submit"], button, a, span.a-button-inner').filter({ hasText: FINISH_LATER_TEXT }).first();
  let saved = false;
  if (await button.count().catch(() => 0)) {
    await button.click().catch(() => {});
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    await page.waitForTimeout(2000);
    saved = true;
  }
  return { orderId, saved };
}

async function amazonMarketplacesView() {
  const markets = await readAmazonMarkets();
  return [...EU_AMAZON_MARKETPLACES].map((domain) => {
    const host = `www.${domain}`;
    return { host, label: AMAZON_MARKETPLACE_LABELS[host] || domain, connected: Boolean(markets[host]), displayName: markets[host]?.displayName || '', confirmedAt: markets[host]?.confirmedAt || null };
  });
}

function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(payload));
}

async function readJson(request) {
  let data = '';
  for await (const chunk of request) {
    data += chunk;
    if (data.length > 32768) throw new Error('Richiesta troppo grande.');
  }
  return JSON.parse(data || '{}');
}

async function readOptionalJson(filename) {
  try {
    return JSON.parse(await readFile(filename, 'utf8'));
  } catch {
    return null;
  }
}

function configView() {
  return {
    notificationSource: settings.notificationSource,
    telegramApiIdSet: Boolean(settings.telegramApiId),
    telegramApiHashSet: Boolean(settings.telegramApiHash),
    keepaSenderId: settings.keepaSenderId,
    hookSecretSet: Boolean(settings.hookSecret && !settings.hookSecret.startsWith('replace-with-')),
    autoBuy: settings.autoBuy,
    amazonHost: settings.amazonHost,
    shippingMaxPercent: settings.shippingMaxPercent,
    shippingMode: settings.shippingMode,
    shippingMaxEur: settings.shippingMaxFixedCents / 100,
    shippingSavingPercent: settings.shippingSavingPercent,
    shippingCapEur: settings.shippingCapCents / 100,
    priceTolerancePercent: settings.priceTolerancePercent,
    subscribeSave: settings.subscribeSave,
    subscribeCancel: settings.subscribeCancel,
    recordVideo: settings.recordVideo
  };
}

function safeEnv(value, label, { required = false, maxLength = 256 } = {}) {
  const text = String(value ?? '').trim();
  if (required && !text) throw new Error(`${label} è obbligatorio.`);
  if (text.length > maxLength || /[\r\n\0]/.test(text)) throw new Error(`${label} non valido.`);
  return text;
}

async function persistConfig(input) {
  const notificationSource = safeEnv(input.notificationSource ?? settings.notificationSource, 'Fonte notifiche');
  if (!['telegram', 'keepa-web'].includes(notificationSource)) throw new Error('Scegli Telegram oppure Keepa tramite sito.');
  if (monitorChild && notificationSource !== settings.notificationSource) {
    throw new Error('Ferma il monitoraggio prima di cambiare la fonte delle notifiche.');
  }

  const apiIdInput = safeEnv(input.telegramApiId, 'TELEGRAM_API_ID');
  const apiHashInput = safeEnv(input.telegramApiHash, 'TELEGRAM_API_HASH');
  const telegramApiId = apiIdInput || String(settings.telegramApiId || '');
  const telegramApiHash = apiHashInput || settings.telegramApiHash;
  if (notificationSource === 'telegram') {
    if (!/^\d+$/.test(telegramApiId)) throw new Error('Inserisci il numero api_id di Telegram.');
    if (!/^[a-fA-F0-9]{32}$/.test(telegramApiHash)) throw new Error('Inserisci l’api_hash Telegram di 32 caratteri esadecimali.');
  }

  const senderId = safeEnv(input.keepaSenderId ?? settings.keepaSenderId, 'ID mittente Keepa', { maxLength: 80 });
  const sourceChanged = notificationSource !== settings.notificationSource;
  const autoBuy = sourceChanged ? false : Boolean(input.autoBuy ?? settings.autoBuy);

  const secret = settings.hookSecret && !settings.hookSecret.startsWith('replace-with-')
    ? settings.hookSecret
    : randomBytes(32).toString('hex');
  const envLines = [
    `PORT=${settings.port}`,
    `HOOK_SECRET=${JSON.stringify(secret)}`,
    'AMAZON_HOST=www.amazon.it',
    'PROFILE_DIR=./data/amazon-profile',
    'KEEPA_PROFILE_DIR=./data/keepa-profile',
    `NOTIFICATION_SOURCE=${notificationSource}`,
    `AUTO_BUY=${autoBuy}`,
    `TELEGRAM_API_ID=${telegramApiId}`,
    `TELEGRAM_API_HASH=${telegramApiHash}`,
    `KEEPA_SENDER_ID=${JSON.stringify(senderId)}`,
    `HEADLESS=${settings.headless}`,
    `AUTO_START_MONITOR=${settings.autoStartMonitor}`,
    `SHIPPING_MAX_PERCENT=${settings.shippingMaxPercent}`,
    `SHIPPING_MODE=${settings.shippingMode}`,
    `SHIPPING_MAX_EUR=${settings.shippingMaxFixedCents / 100}`,
    `SHIPPING_SAVING_PERCENT=${settings.shippingSavingPercent}`,
    `SHIPPING_MAX_CAP_EUR=${settings.shippingCapCents / 100}`,
    `PRICE_TOLERANCE_PERCENT=${settings.priceTolerancePercent}`,
    `SUBSCRIBE_SAVE=${settings.subscribeSave}`,
    `SUBSCRIBE_CANCEL=${settings.subscribeCancel}`,
    `RECORD_VIDEO=${settings.recordVideo}`,
    `RUN_TIMEOUT_SECONDS=${settings.runTimeoutMs / 1000}`,
    `AMAZON_AFFILIATE_TAGS=${Object.entries(settings.affiliateTags || {}).map(([host, tag]) => `${host}=${tag}`).join(',')}`,
    ''
  ];
  await writeFile(path.resolve(projectRoot, '.env'), envLines.join('\n'), 'utf8');
  reloadSettings();
  logActivity('success', sourceChanged
    ? `Configurazione salvata. Fonte notifiche: ${notificationSource === 'telegram' ? 'Telegram' : 'sito Keepa'}; acquisti automatici disattivati per la verifica della nuova sorgente.`
    : `Configurazione salvata localmente. Acquisto automatico ${settings.autoBuy ? 'attivo' : 'disattivato'}.`);
  return configView();
}

async function setAutoBuy(enabled) {
  if (enabled) {
    if (settings.notificationSource === 'telegram') {
      if (!settings.telegramApiId || !settings.telegramApiHash || !existsSync(path.join(settings.dataDir, 'telegram.session'))) {
        throw new Error('Collega prima Telegram e salva le credenziali nel pannello.');
      }
      if (!settings.keepaSenderId) throw new Error('Imposta l’ID mittente Keepa prima di attivare gli acquisti.');
      if (!existsSync(path.join(settings.dataDir, 'telegram-account.json'))) throw new Error('Verifica l’account Telegram dal pulsante Collega/Verifica.');
    } else if (!existsSync(path.join(settings.dataDir, 'keepa-login.ok')) || !existsSync(path.join(settings.dataDir, 'keepa-account.json'))) {
      throw new Error('Collega e verifica prima l’account dal sito Keepa.');
    }
    if (!existsSync(path.join(settings.dataDir, 'amazon-login.ok')) || !existsSync(path.join(settings.dataDir, 'amazon-account.json'))) {
      throw new Error('Accedi ad Amazon e verifica il nome account dal pannello.');
    }
  }
  const config = await persistConfig({ autoBuy: enabled });
  logActivity(enabled ? 'warning' : 'success', enabled
    ? 'Acquisto automatico abilitato: le nuove notifiche Keepa possono inviare ordini.'
    : 'Acquisto automatico disattivato.');
  return config;
}

function launchInteractive(kind, marketplace = '') {
  if (kind === 'keepa' && monitorChild && settings.notificationSource === 'keepa-web') {
    throw new Error('Ferma prima il monitoraggio Keepa: sta usando il profilo del browser.');
  }
  if (interactiveChild) {
    if (interactiveKind === kind) return { running: true, kind, alreadyRunning: true };
    throw new Error(`È già attivo il passaggio: ${interactiveKind}. Completa o annulla quello in corso.`);
  }
  if (kind === 'telegram' && (!settings.telegramApiId || !settings.telegramApiHash)) {
    throw new Error('Prima salva api_id e api_hash Telegram nella configurazione.');
  }
  const filename = kind === 'telegram' ? 'telegram-login.mjs' : kind === 'amazon' ? 'login.mjs' : kind === 'keepa' ? 'keepa-login.mjs' : null;
  if (!filename) throw new Error('Passaggio di accesso non riconosciuto.');
  const loginHost = kind === 'amazon' ? normalizeAmazonMarketplaceHost(marketplace) : null;
  if (kind === 'amazon' && marketplace && !loginHost) throw new Error('Marketplace Amazon non supportato.');
  const child = spawn(process.execPath, [path.join(projectRoot, 'src', filename), ...(loginHost ? [loginHost] : [])], {
    cwd: projectRoot,
    env: process.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true
  });
  interactiveChild = child;
  interactiveKind = kind;
  const label = kind === 'telegram' ? 'Telegram' : kind === 'amazon' ? `Amazon${loginHost ? ` ${AMAZON_MARKETPLACE_LABELS[loginHost] || loginHost}` : ''}` : 'Keepa';
  attachChild(child, label);
  logActivity('info', `Avviato accesso ${label}: segui le istruzioni nel browser e nel pannello.`);
  return { running: true, kind };
}

function startMonitoring() {
  if (monitorChild) return { running: true };
  if (!settings.hookSecret || settings.hookSecret.startsWith('replace-with-')) throw new Error('Salva prima la configurazione dal pannello.');
  let filename;
  let label;
  if (settings.notificationSource === 'telegram') {
    if (!settings.telegramApiId || !settings.telegramApiHash) throw new Error('Completa prima la configurazione Telegram.');
    if (!existsSync(path.join(settings.dataDir, 'telegram.session'))) throw new Error('Completa prima il collegamento Telegram.');
    filename = 'telegram-listener.mjs';
    label = 'Keepa Telegram';
  } else {
    if (!existsSync(path.join(settings.dataDir, 'keepa-login.ok')) || !existsSync(path.join(settings.dataDir, 'keepa-account.json'))) {
      throw new Error('Collega prima l’account dal sito Keepa.');
    }
    filename = 'keepa-web-listener.mjs';
    label = 'Keepa Web';
  }
  if (settings.autoBuy) {
    if (settings.notificationSource === 'telegram') {
      if (!settings.keepaSenderId) throw new Error('Imposta l’ID mittente Keepa prima di avviare gli acquisti.');
      if (!existsSync(path.join(settings.dataDir, 'telegram-account.json'))) throw new Error('Verifica l’account Telegram dal pannello.');
    } else if (!existsSync(path.join(settings.dataDir, 'keepa-account.json'))) {
      throw new Error('Verifica l’account Keepa dal pannello.');
    }
    if (!existsSync(path.join(settings.dataDir, 'amazon-login.ok')) || !existsSync(path.join(settings.dataDir, 'amazon-account.json'))) {
      throw new Error('Verifica l’account Amazon dal pannello.');
    }
  }
  const child = spawn(process.execPath, [path.join(projectRoot, 'src', filename)], {
    cwd: projectRoot,
    env: process.env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  monitorChild = child;
  attachChild(child, label);
  logActivity('success', `Monitoraggio ${settings.notificationSource === 'telegram' ? 'Telegram' : 'Keepa web'} avviato${settings.autoBuy ? ' con ordini automatici attivi.' : ' in modalità di prova.'}`);
  return { running: true };
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url || '/', 'http://127.0.0.1');
  const publicFiles = {
    '/': ['index.html', 'text/html; charset=utf-8'],
    '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
    '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
    '/favicon.svg': ['favicon.svg', 'image/svg+xml'],
    '/video': ['video.html', 'text/html; charset=utf-8']
  };
  if (request.method === 'GET' && publicFiles[url.pathname]) {
    const [filename, contentType] = publicFiles[url.pathname];
    const content = await readFile(path.join(projectRoot, 'public', filename));
    response.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
    response.end(content);
    return;
  }
  if (request.method === 'GET' && url.pathname === '/api/config') {
    return sendJson(response, 200, configView());
  }
  if (request.method === 'GET' && url.pathname === '/api/state') {
    const telegramAccount = await readOptionalJson(path.join(settings.dataDir, 'telegram-account.json'));
    const amazonAccount = await readOptionalJson(path.join(settings.dataDir, 'amazon-account.json'));
    const keepaAccount = await readOptionalJson(path.join(settings.dataDir, 'keepa-account.json'));
    return sendJson(response, 200, {
      status: 'ready',
      monitorRunning: Boolean(monitorChild),
      interactiveKind,
      autoBuy: settings.autoBuy,
      telegramSessionExists: existsSync(path.join(settings.dataDir, 'telegram.session')),
      keepaSessionConfirmed: existsSync(path.join(settings.dataDir, 'keepa-login.ok')),
      amazonSessionConfirmed: existsSync(path.join(settings.dataDir, 'amazon-login.ok')),
      telegramAccount,
      keepaAccount,
      amazonAccount,
      amazonMarketplaces: await amazonMarketplacesView(),
      config: configView(),
      activity: activityLog.slice(-60),
      events: Object.entries(journal).map(([id, event]) => ({ ...event, id })).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))).slice(0, 12)
    });
  }
  if (request.method === 'POST' && url.pathname === '/api/config') {
    try {
      const config = await persistConfig(await readJson(request));
      return sendJson(response, 200, { status: 'saved', config });
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }
  if (request.method === 'POST' && url.pathname === '/api/shipping') {
    try {
      const input = await readJson(request);
      const mode = ['fixed', 'percent', 'saving'].includes(input.mode) ? input.mode : 'saving';
      const toNumber = (value) => Number.parseFloat(String(value ?? '').replace(',', '.'));
      const percent = toNumber(input.percent ?? settings.shippingMaxPercent);
      const euros = toNumber(input.euros ?? settings.shippingMaxFixedCents / 100);
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('Inserisci una percentuale tra 0 e 100.');
      if (!Number.isFinite(euros) || euros < 0 || euros > 1000) throw new Error('Inserisci un importo tra 0 e 1000 €.');
      const savingPercent = toNumber(input.savingPercent ?? settings.shippingSavingPercent);
      const capEuros = toNumber(input.capEuros ?? settings.shippingCapCents / 100);
      if (!Number.isFinite(savingPercent) || savingPercent < 0 || savingPercent > 100) throw new Error('Inserisci una percentuale del risparmio tra 0 e 100.');
      if (!Number.isFinite(capEuros) || capEuros < 0 || capEuros > 1000) throw new Error('Inserisci un tetto tra 0 e 1000 € (0 = nessun tetto).');
      const tolerance = toNumber(input.tolerancePercent ?? settings.priceTolerancePercent);
      if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 20) throw new Error('Inserisci una tolleranza tra 0 e 20%.');
      await persistEnvValue('PRICE_TOLERANCE_PERCENT', Math.round(tolerance * 10) / 10);
      if (typeof input.subscribeSave === 'boolean') await persistEnvValue('SUBSCRIBE_SAVE', input.subscribeSave);
      if (typeof input.subscribeCancel === 'boolean') await persistEnvValue('SUBSCRIBE_CANCEL', input.subscribeCancel);
      if (typeof input.recordVideo === 'boolean') await persistEnvValue('RECORD_VIDEO', input.recordVideo);
      await persistEnvValue('SHIPPING_SAVING_PERCENT', Math.round(savingPercent * 10) / 10);
      await persistEnvValue('SHIPPING_MAX_CAP_EUR', Math.round(capEuros * 100) / 100);
      await persistEnvValue('SHIPPING_MODE', mode);
      await persistEnvValue('SHIPPING_MAX_PERCENT', Math.round(percent * 10) / 10);
      await persistEnvValue('SHIPPING_MAX_EUR', Math.round(euros * 100) / 100);
      reloadSettings();
      const capText = (settings.shippingCapCents > 0 ? `, mai oltre ${formatMarketplacePrice(settings.shippingCapCents, 'EUR')}` : '')
        + `; tolleranza sul prezzo dell'articolo ${settings.priceTolerancePercent}%`
        + `; Iscriviti e risparmia ${settings.subscribeSave ? `attivo${settings.subscribeCancel ? ' (abbonamento annullato dopo l\'ordine)' : ''}` : 'disattivato'}`
        + `; video degli acquisti ${settings.recordVideo ? 'attivo' : 'disattivato'}`;
      logActivity('success', settings.shippingMode === 'fixed'
        ? `Spedizione massima impostata a ${formatMarketplacePrice(settings.shippingMaxFixedCents, 'EUR')} fissi per ordine${capText}.`
        : settings.shippingMode === 'saving'
          ? `Spedizione massima impostata al ${settings.shippingSavingPercent}% del risparmio (senza prezzo di riferimento: ${settings.shippingMaxPercent}% dell'articolo)${capText}.`
          : `Spedizione massima impostata al ${settings.shippingMaxPercent}% del prezzo dell'articolo${capText}.`);
      return sendJson(response, 200, configView());
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }
  if (request.method === 'POST' && url.pathname === '/api/auto-buy') {
    try {
      const input = await readJson(request);
      if (typeof input.enabled !== 'boolean') throw new Error('Valore abilitazione non valido.');
      const config = await setAutoBuy(input.enabled);
      return sendJson(response, 200, { status: 'saved', config });
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }
  if (request.method === 'POST' && url.pathname === '/api/login/start') {
    try {
      const input = await readJson(request);
      return sendJson(response, 202, launchInteractive(String(input.kind || ''), String(input.marketplace || '')));
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }
  if (request.method === 'POST' && url.pathname === '/api/login/input') {
    if (!interactiveChild?.stdin?.writable) return sendJson(response, 409, { error: 'Nessun passaggio di accesso in attesa.' });
    try {
      const input = await readJson(request);
      const value = String(input.value ?? '');
      if (value.length > 1000 || /[\0]/.test(value)) throw new Error('Valore non valido.');
      interactiveChild.stdin.write(`${value}\n`);
      logActivity('info', 'Valore di accesso inviato al passaggio selezionato.');
      return sendJson(response, 200, { status: 'sent' });
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }
  if (request.method === 'POST' && url.pathname === '/api/login/stop') {
    if (!interactiveChild) return sendJson(response, 200, { status: 'idle' });
    interactiveChild.kill();
    return sendJson(response, 200, { status: 'stopping' });
  }
  if (request.method === 'POST' && url.pathname === '/api/monitor/start') {
    try {
      monitorStoppedByUser = false;
      monitorRestartDelay = 10000;
      return sendJson(response, 202, startMonitoring());
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  }
  if (request.method === 'POST' && url.pathname === '/api/monitor/stop') {
    monitorStoppedByUser = true;
    clearTimeout(monitorRestartTimer);
    monitorRestartTimer = null;
    if (!monitorChild) return sendJson(response, 200, { status: 'idle' });
    monitorChild.kill();
    return sendJson(response, 200, { status: 'stopping' });
  }
  const debugMatch = request.method === 'GET' && url.pathname.match(/^\/debug\/([^/]+)$/);
  if (debugMatch) {
    let name = '';
    try {
      name = decodeURIComponent(debugMatch[1]);
    } catch {}
    if (VIDEO_FILE.test(name)) return serveVideoFile(request, response, name);
    const isHtml = DEBUG_HTML_FILE.test(name);
    if (!isHtml && !DEBUG_FILE.test(name)) return sendJson(response, 400, { error: 'Nome file non valido.' });
    try {
      const content = await readFile(path.join(settings.dataDir, DEBUG_DIR_NAME, name));
      // Il riquadro d'acquisto salvato si scarica come file (non viene aperto nel pannello).
      response.writeHead(200, isHtml
        ? { 'content-type': 'text/html; charset=utf-8', 'content-disposition': `attachment; filename="${name}"`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }
        : { 'content-type': 'image/png', 'cache-control': 'no-store' });
      response.end(content);
    } catch {
      sendJson(response, 404, { error: 'Schermata non disponibile.' });
    }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/health') {
    return sendJson(response, 200, { status: 'ready', autoBuy: settings.autoBuy, marketplace: settings.amazonHost });
  }
  const markMatch = request.method === 'POST' && url.pathname.match(/^\/api\/events\/([A-Za-z0-9._:-]{1,200})\/mark-ordered$/);
  if (markMatch) {
    const event = journal[markMatch[1]];
    if (!event) return sendJson(response, 404, { error: 'Avviso non trovato.' });
    if (['ordered', 'payment_declined', 'queued', 'processing'].includes(event.status)) return sendJson(response, 409, { error: 'Questo avviso non si può modificare.' });
    journal[markMatch[1]] = { ...event, status: 'ordered', previousError: event.error, error: undefined, note: 'Segnato come ordinato a mano dal pannello.', markedAt: new Date().toISOString() };
    await saveJournal();
    logActivity('success', `Avviso ${event.asin || markMatch[1]} segnato come ordinato.`);
    return sendJson(response, 200, { status: 'ordered' });
  }
  const eventMatch = url.pathname.match(/^\/events\/([A-Za-z0-9._:-]{1,200})$/);
  if (request.method === 'GET' && eventMatch) {
    const event = journal[eventMatch[1]];
    return event ? sendJson(response, 200, event) : sendJson(response, 404, { error: 'Event not found' });
  }
  if (request.method !== 'POST' || url.pathname !== '/trigger') return sendJson(response, 404, { error: 'Not found' });
  if (!settings.hookSecret || settings.hookSecret.startsWith('replace-with-')) return sendJson(response, 503, { error: 'Salva prima la configurazione dal pannello.' });
  if (request.headers.authorization !== `Bearer ${settings.hookSecret}`) return sendJson(response, 401, { error: 'Unauthorized' });

  let trigger;
  try {
    trigger = validateTrigger(await readJson(request));
  } catch (error) {
    return sendJson(response, 400, { error: error.message });
  }

  if (journal[trigger.notificationId]) return sendJson(response, 200, { status: 'duplicate_ignored' });
  journal[trigger.notificationId] = {
    status: 'queued',
    createdAt: new Date().toISOString(),
    asin: trigger.asin,
    marketplaceHost: trigger.marketplaceHost,
    currency: trigger.currency,
    maxItemCents: trigger.maxItemCents,
    condition: describeCondition(trigger.condition),
    mode: settings.autoBuy ? 'buy' : 'test'
  };
  await saveJournal();
  sendJson(response, 202, { status: 'queued', autoBuy: settings.autoBuy });

  queue = queue.then(async () => {
    journal[trigger.notificationId].status = 'processing';
    journal[trigger.notificationId].startedAt = new Date().toISOString();
    await saveJournal();
    const market = trigger.marketplaceHost.replace(/^www\./, '');
    try {
      const result = await runTrigger(trigger);
      journal[trigger.notificationId] = { ...journal[trigger.notificationId], ...result, productTitle: trigger.productTitle || '', finishedAt: new Date().toISOString() };
      const price = result.offerCents ? formatMarketplacePrice(result.offerCents, trigger.currency) : '';
      const outcome = {
        dry_run: ['success', `Prova riuscita: ${trigger.asin} su ${market} disponibile a ${price}. Nessun ordine inviato (acquisto automatico disattivato).`],
        ordered: ['success', `Ordine completato: ${trigger.asin} su ${market} a ${price}.`],
        order_unconfirmed: ['warning', trigger.stoppedAtClick
          ? `Avviso ${trigger.asin} su ${market}: ${result.error}`
          : `Ordine ${trigger.asin} su ${market} probabilmente inviato, ma senza conferma: verifica in I miei ordini su Amazon.`],
        payment_declined: ['success', `Ordine ${result.orderId || ''} creato: ${trigger.asin} su ${market} a ${price}. Pagamento da completare a mano su Amazon.`]
      }[result.status];
      if (outcome) logActivity(outcome[0], outcome[1]);
      console.log(`[${trigger.notificationId}] ${result.status}`);
    } catch (error) {
      journal[trigger.notificationId] = { ...journal[trigger.notificationId], status: 'stopped', error: error.message, debugImage: error.debugImage || null, ...(error.debugHtml ? { debugHtml: error.debugHtml } : {}), productTitle: trigger.productTitle || '', ...(trigger.offerCents ? { offerCents: trigger.offerCents } : {}), finishedAt: new Date().toISOString() };
      logActivity('warning', `Avviso ${trigger.asin} su ${market} non acquistato: ${error.message}`);
      console.error(`[${trigger.notificationId}] Fermato: ${error.message}`);
    }
    await saveJournal();
  });
});

server.listen(settings.port, '127.0.0.1', () => {
  logActivity('success', `Pannello Keepa aperto su http://127.0.0.1:${settings.port}`);
  console.log(`Keepa Amazon buyer in ascolto su http://127.0.0.1:${settings.port}`);
  console.log('Pannello grafico, accessi Telegram/Amazon e monitoraggio disponibili dal browser.');
  if (settings.headless || (process.platform === 'linux' && !process.env.DISPLAY)) {
    logActivity('warning', 'Browser in modalità senza finestra (headless): Amazon può chiedere la password al checkout. '
      + 'Sulla VPS usa lo schermo virtuale (HEADLESS=false e DISPLAY=:99, vedi deploy/install-linux-service.sh).');
  }
  if (settings.autoStartMonitor) setTimeout(() => tryStartMonitoring('avvio automatico'), 1500);
  // Video e schermate di debug più vecchi di 20 giorni: cancellati all'avvio e poi controllati ogni ora.
  cleanupDebugFiles();
  setInterval(cleanupDebugFiles, 60 * 60 * 1000).unref();
  // Browser già avviato e pronto: al primo avviso non si attende l'avvio di Chromium.
  setTimeout(() => {
    getContext()
      .then(() => logActivity('info', 'Browser Amazon avviato e pronto per gli avvisi.'))
      .catch((error) => logActivity('warning', `Browser Amazon non avviato in anticipo: ${error.message}`));
  }, 4000);
});

function stopChildren() {
  monitorStoppedByUser = true;
  interactiveChild?.kill();
  monitorChild?.kill();
  amazonLoginContext?.close().catch(() => {});
  context?.close().catch(() => {});
  server.close();
  // Uscita garantita entro pochi secondi (systemd altrimenti attende 90 s e termina a forza).
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', stopChildren);
process.on('SIGTERM', stopChildren);
