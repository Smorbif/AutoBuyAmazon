import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { classifyAmazonOffer, offerMatchesCondition, describeCondition } from './offer-condition.mjs';
import { startRunRecording, encodeRunVideo, buildCaptions, VIDEO_FILE } from './run-video.mjs';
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
    context = await chromium.launchPersistentContext(settings.profileDir, {
      // Su Linux senza schermo (es. VPS senza Xvfb) la finestra non può aprirsi: si ripiega su headless.
      headless: settings.headless || (process.platform === 'linux' && !process.env.DISPLAY),
      viewport: { width: 1440, height: 1000 }
    });
    context.on('close', () => { context = null; });
    // Pagine più leggere: niente immagini, video e font (prezzi, testi e pulsanti restano).
    if (settings.blockImages) {
      await context.route('**/*', (route) => {
        const type = route.request().resourceType();
        return ['image', 'media', 'font'].includes(type) ? route.abort() : route.continue();
      }).catch(() => {});
    }
  }
  return context;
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
const OFFER_READY_SELECTOR = '#aod-pinned-offer, #aod-offer, .olpOffer, #add-to-cart-button, #outOfStock, #availability';
const ADD_TO_CART_NAME = /aggiungi al carrello|add to (?:cart|basket)|in den einkaufswagen|ajouter au panier|añadir a (?:la )?cesta|in winkelwagen|do koszyka|kundvagnen/i;

// Testo del primo elemento di ogni selettore dentro root, letto in un colpo solo e senza attese:
// la pagina è già pronta, quindi un selettore assente non deve costare un secondo di timeout.
async function quickTexts(root, selectors, { inner = false } = {}) {
  return root.evaluate((element, { selectors, inner }) => selectors.map((selector) => {
    const node = element.querySelector(selector);
    return node ? String((inner ? node.innerText : node.textContent) || '') : '';
  }), { selectors, inner }, { timeout: 3000 }).catch(() => selectors.map(() => ''));
}

const CARD_PRICE_SELECTORS = [
  '.priceToPay .a-offscreen', '.priceToPay .aok-offscreen', '.apexPriceToPay .a-offscreen',
  '[id^="aod-price-"] .a-offscreen', '[id^="aod-price-"] .aok-offscreen',
  '.a-price:not(.a-text-price) .a-offscreen', '.a-price:not(.a-text-price) .aok-offscreen', '.a-price:not(.a-text-price)'
];

async function cardPriceCents(card, currency) {
  // Prima il prezzo da pagare, poi qualsiasi prezzo non barrato.
  for (const value of await quickTexts(card, CARD_PRICE_SELECTORS)) {
    const cents = extractMarketplaceMinor(value, currency);
    if (cents !== null) return cents;
  }
  const text = await card.innerText({ timeout: 3000 }).catch(() => '');
  return extractMarketplaceMinor(text, currency);
}

const CARD_REFERENCE_SELECTORS = ['.apex-basisprice-value .a-offscreen', '.a-text-price[data-a-strike="true"] .a-offscreen', '.basisPrice .a-offscreen', '.a-text-price .a-offscreen'];

// Prezzo di riferimento barrato ("Prezzo consigliato", "Prezzo più basso degli ultimi 30 giorni", "Was").
async function cardReferenceCents(card, currency) {
  for (const value of await quickTexts(card, CARD_REFERENCE_SELECTORS)) {
    const cents = extractMarketplaceMinor(value, currency);
    if (cents !== null) return cents;
  }
  return null;
}

async function offerCards(page) {
  const cards = [];
  // Pannello "Tutte le offerte" (AOD): offerta in evidenza + altre offerte.
  const pinned = page.locator('#aod-pinned-offer').first();
  if (await pinned.count().catch(() => 0)) {
    // Il prezzo dell'offerta in evidenza può stare fuori dal suo contenitore (#aod-price-0).
    const pinnedPrice = page.locator('#aod-price-0').first();
    cards.push({ priceCard: pinned, sellerCard: pinned, featured: true, fallbackPriceCard: (await pinnedPrice.count().catch(() => 0)) ? pinnedPrice : null, actionCard: pinned });
  }
  for (const card of await page.locator('#aod-offer').all().catch(() => [])) cards.push({ priceCard: card, sellerCard: card, actionCard: card });
  if (!cards.length) {
    for (const card of await page.locator('.olpOffer, [data-csa-c-offer-id]').all().catch(() => [])) cards.push({ priceCard: card, actionCard: card });
  }
  // Buy box della pagina prodotto: sempre come candidato aggiuntivo.
  for (const selector of ['#corePrice_feature_div', '#corePriceDisplay_desktop_feature_div', '#apex_desktop', '#desktop_buybox', '#buybox']) {
    const box = page.locator(selector).first();
    if (await box.count().catch(() => 0)) {
      const buyBox = page.locator('#desktop_buybox, #buybox, #addToCart_feature_div').first();
      if (await buyBox.count().catch(() => 0)) cards.push({ priceCard: box, actionCard: buyBox, buyBox: true });
      break;
    }
  }
  return cards;
}

async function waitForOfferPrices(page) {
  await page.waitForFunction(() => {
    const nodes = document.querySelectorAll('#aod-pinned-offer .a-price, #aod-price-0 .a-price, #aod-offer .a-price, #corePrice_feature_div .a-price, #corePriceDisplay_desktop_feature_div .a-price, #apex_desktop .a-price');
    return [...nodes].some((node) => /\d/.test(node.textContent || ''));
  }, null, { timeout: 15000 }).catch(() => {});
}

async function saveOfferDebug(page, trigger) {
  try {
    const base = path.join(settings.dataDir, `offer-debug-${trigger.asin}`);
    await page.screenshot({ path: `${base}.png`, fullPage: false });
    await writeFile(`${base}.html`, await page.content(), 'utf8');
    return `${base}.png`;
  } catch {
    return null;
  }
}

async function detectOffer(page, trigger) {
  await page.waitForSelector(OFFER_READY_SELECTOR, { timeout: 20000 }).catch(() => {});
  // Il pannello AOD si carica in modo asincrono dopo la pagina prodotto.
  if (!(await page.locator('#aod-pinned-offer, #aod-offer').count().catch(() => 0))) {
    await page.waitForSelector('#aod-pinned-offer, #aod-offer', { timeout: 4000 }).catch(() => {});
  }
  await waitForOfferPrices(page);
  const cards = await offerCards(page);
  if (cards.length === 0) {
    const debug = await saveOfferDebug(page, trigger);
    throw new Error(`Amazon non ha mostrato offerte riconoscibili; nessun acquisto eseguito.${debug ? ` Schermata salvata in ${debug}.` : ''}`);
  }

  // Tolleranza: piccole differenze di prezzo (arrotondamenti, pochi centesimi) non fanno perdere l'offerta.
  const itemCap = trigger.maxItemCents + Math.floor(trigger.maxItemCents * settings.priceTolerancePercent / 100);
  trigger.itemCapCents = itemCap;
  // Coupon della pagina prodotto: vale per l'offerta in evidenza (Buy Box).
  const coupon = settings.applyCoupons ? await readCoupon(page, trigger.currency) : null;
  const matches = [];
  let cheapest = null;
  let skippedByCondition = 0;
  for (const item of cards) {
    const { priceCard, actionCard, fallbackPriceCard } = item;
    const [heading] = item.buyBox ? [''] : await quickTexts(priceCard, ['#aod-offer-heading'], { inner: true });
    let seller;
    if (item.buyBox) {
      [seller] = await quickTexts(page.locator('html'), ['#merchantInfoFeature_feature_div #sellerProfileTriggerId, #merchantInfoFeature_feature_div .offer-display-feature-text-message, #merchant-info'], { inner: true });
    } else {
      const [soldByLink, soldByBox] = await quickTexts(item.sellerCard || priceCard, ['#aod-offer-soldBy a, #aod-offer-soldBy .a-col-right', '#aod-offer-soldBy'], { inner: true });
      seller = soldByLink.trim() ? soldByLink : soldByBox;
    }
    const offerCondition = { ...classifyAmazonOffer(heading, seller), featured: Boolean(item.featured || item.buyBox) };
    if (!offerMatchesCondition(offerCondition, trigger.condition)) {
      skippedByCondition += 1;
      continue;
    }
    let cents = await cardPriceCents(priceCard, trigger.currency);
    if (cents === null && fallbackPriceCard) cents = await cardPriceCents(fallbackPriceCard, trigger.currency);
    if (cents === null) continue;
    // Prezzo effettivo: con il coupon (solo offerta in evidenza) il confronto con l'avviso usa il prezzo scontato.
    const couponCents = coupon && offerCondition.featured ? Math.min(cents - 1, couponValueCents(coupon, cents)) : 0;
    const effective = cents - Math.max(0, couponCents);
    if (cheapest === null || effective < cheapest) cheapest = effective;
    if (effective > itemCap) continue;
    const referenceCents = await cardReferenceCents(priceCard, trigger.currency)
      ?? (fallbackPriceCard ? await cardReferenceCents(fallbackPriceCard, trigger.currency) : null);
    matches.push({ card: actionCard, cents, referenceCents, featured: offerCondition.featured,
      couponCents: Math.max(0, couponCents), effectiveCents: effective, coupon: couponCents > 0 ? coupon : null });
  }

  matches.sort((a, b) => a.effectiveCents - b.effectiveCents);
  if (matches.length === 0) {
    const wanted = trigger.condition?.kind && trigger.condition.kind !== 'any' ? `, condizione ${describeCondition(trigger.condition)}` : '';
    if (cheapest === null && skippedByCondition) {
      throw new Error(`Nessuna offerta nella condizione tracciata su Keepa (${describeCondition(trigger.condition)}); ${skippedByCondition === 1 ? '1 offerta di altra condizione ignorata' : `${skippedByCondition} offerte di altra condizione ignorate`}.`);
    }
    const seen = cheapest === null ? `nessun prezzo leggibile${wanted}` : `migliore offerta vista ${formatMarketplacePrice(cheapest, trigger.currency)}${wanted}`;
    const debug = cheapest === null ? await saveOfferDebug(page, trigger) : null;
    throw new Error(`Nessuna offerta del prodotto è disponibile entro il prezzo indicato da Keepa${settings.priceTolerancePercent ? ` più ${settings.priceTolerancePercent}% di tolleranza (${formatMarketplacePrice(itemCap, trigger.currency)})` : ''} (${seen}).${debug ? ` Schermata salvata in ${debug}.` : ''}`);
  }
  return matches[0];
}

async function getCheckoutTotalCents(page, currency) {
  const selectors = [
    '#subtotals-marketplace-table .grand-total-price',
    '#sc-subtotal-amount-activecart',
    '#sc-subtotal-amount-buybox',
    '[data-testid="grand-total"]'
  ];
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if (await locator.count().catch(() => 0)) {
      const value = await locator.innerText().catch(() => '');
      const cents = extractMarketplaceMinor(value, currency);
      if (cents !== null) return cents;
    }
  }
  // Checkout nuovo: l'importo che segue l'etichetta "Order Total"/"Totale ordine" nell'elemento più piccolo che la contiene.
  const afterLabel = await page.evaluate((labelSource) => {
    const label = new RegExp(labelSource, 'i');
    let best = null;
    for (const element of document.querySelectorAll('body *')) {
      const text = (element.innerText || '').trim();
      if (!text || text.length > 200) continue;
      const match = text.match(label);
      if (!match) continue;
      const rest = text.slice(match.index + match[0].length);
      if (!/\d/.test(rest)) continue;
      if (!best || text.length < best.length) best = { length: text.length, rest };
    }
    return best ? best.rest : '';
  }, ORDER_TOTAL_LABEL.source).catch(() => '');
  if (afterLabel) return extractMarketplaceMinor(afterLabel, currency);
  // Ultimo tentativo: riga che contiene solo "Totale:"/"Total:" seguita da un importo.
  const bareTotal = await page.evaluate(() => {
    let best = '';
    for (const element of document.querySelectorAll('tr, li, .a-row, div')) {
      const text = (element.innerText || '').trim();
      if (text.length > 60) continue;
      const match = text.match(/^(?:totale|total|gesamt|totaal|razem|summa)\s*:?\s*\n?\s*(.+)$/i);
      if (match && /\d/.test(match[1])) best = match[1];
    }
    return best;
  }).catch(() => '');
  return bareTotal ? extractMarketplaceMinor(bareTotal, currency) : null;
}

const SAVE_FOR_LATER_SELECTOR = [
  'input[name^="submit.save-for-later"]', '[data-action="save-for-later"] input', '[data-action="save-for-later"] button',
  '[data-feature-id="save-for-later"] input', 'input[value*="per dopo" i]', 'input[value*="for later" i]',
  'input[value*="später" i]', 'input[value*="plus tard" i]', 'input[value*="más tarde" i]', 'input[value*="voor later" i]'
].join(', ');

async function lineHasAsin(line, asin) {
  const lineAsin = String(await line.getAttribute('data-asin').catch(() => '') || '').toUpperCase();
  if (lineAsin) return lineAsin === asin;
  return (await line.locator(`a[href*="${asin}"]`).count().catch(() => 0)) > 0;
}

// Sposta in "Salva per dopo" gli articoli del carrello per cui shouldMove è vero (nessun articolo viene eliminato).
async function saveCartItemsForLater(page, shouldMove) {
  let moved = 0;
  for (let attempt = 0; attempt < 15; attempt += 1) {
    const lines = page.locator('#sc-active-cart .sc-list-item');
    const count = await lines.count().catch(() => 0);
    let target = null;
    for (let index = 0; index < count; index += 1) {
      if (await shouldMove(lines.nth(index))) { target = lines.nth(index); break; }
    }
    if (!target) break;
    const button = target.locator(SAVE_FOR_LATER_SELECTOR).first();
    if (!(await button.count().catch(() => 0))) break;
    const before = count;
    await button.click().catch(() => {});
    await page.waitForLoadState('domcontentloaded').catch(() => {});
    // Attende che la riga sparisca dal carrello attivo (al massimo 4 s) invece di un'attesa fissa.
    await page.waitForFunction((n) => document.querySelectorAll('#sc-active-cart .sc-list-item').length < n, before, { timeout: 4000 }).catch(() => {});
    moved += 1;
  }
  return moved;
}

// Riporta a 1 la quantità dell'articolo nel carrello (es. se era già presente da un tentativo precedente).
async function readLineQuantity(line) {
  const select = line.locator('select[name="quantity"], select[name^="quantity"]').first();
  if (await select.count().catch(() => 0)) return Number(await select.inputValue().catch(() => '1')) || 1;
  const box = line.locator('input[name="quantityBox"], input[name^="quantity"]').first();
  if (await box.count().catch(() => 0)) return Number(await box.inputValue().catch(() => '1')) || 1;
  const stepper = line.locator('[data-a-selector="value"], .sc-quantity-stepper [aria-valuenow], [data-a-selector="inner-value"]').first();
  if (await stepper.count().catch(() => 0)) {
    const value = await stepper.getAttribute('aria-valuenow').catch(() => null) || await stepper.innerText().catch(() => '1');
    return Number(String(value).replace(/\D/g, '')) || 1;
  }
  return 1;
}

async function setTargetQuantityToOne(page, trigger) {
  const line = page.locator('#sc-active-cart .sc-list-item').first();
  let quantity = await readLineQuantity(line);
  if (quantity <= 1) return false;
  const select = line.locator('select[name="quantity"], select[name^="quantity"]').first();
  if (await select.count().catch(() => 0)) {
    await select.selectOption('1').catch(() => {});
  } else {
    const box = line.locator('input[name="quantityBox"]').first();
    if (await box.count().catch(() => 0)) {
      await box.fill('1').catch(() => {});
      await line.locator('[data-action="update"] input, input[value*="aggiorna" i], input[value*="update" i]').first().click().catch(() => {});
    } else {
      const decrement = line.locator('[data-a-selector="decrement"], [data-action="a-stepper-decrement"], button[aria-label*="diminuisci" i], button[aria-label*="decrease" i]').first();
      for (let step = 0; step < quantity - 1 && (await decrement.count().catch(() => 0)); step += 1) {
        await decrement.click().catch(() => {});
        await page.waitForTimeout(800);
      }
    }
  }
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  quantity = await readLineQuantity(page.locator('#sc-active-cart .sc-list-item').first());
  if (quantity > 1) throw new Error(`Nel carrello ci sono ${quantity} pezzi dell'articolo e non riesco a riportarli a 1; fermo prima del checkout.`);
  console.log(`[${trigger.notificationId}] Quantità nel carrello riportata a 1.`);
  return true;
}

async function ensureSingleTargetInCart(page, trigger) {
  const lines = page.locator('#sc-active-cart .sc-list-item');
  const count = await lines.count().catch(() => 0);
  if (count !== 1) throw new Error(`Il carrello non contiene un solo articolo (rilevati ${count}); fermo prima del checkout.`);
  const targetLink = page.locator(`#sc-active-cart a[href*="${trigger.asin}"]`).first();
  if (!(await targetLink.count().catch(() => 0))) throw new Error('Non riesco a verificare che l’unico articolo nel carrello sia l’ASIN richiesto.');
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
    await page.screenshot({ path: path.join(dir, name), fullPage, timeout: 15000 });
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

async function runTrigger(trigger) {
  const browserContext = await getContext();
  // Ogni avviso usa una scheda nuova, chiusa alla fine: il bot torna in attesa senza pagine Amazon aperte.
  const page = await browserContext.newPage();
  const recording = await startTriggerVideo(page, trigger);
  try {
    const result = await runTriggerOnPage(page, trigger);
    trigger.mark?.('conferma ordine');
    trigger.reportTimings?.();
    if (trigger.snsFailure) {
      // "Iscriviti e risparmia" non riuscito: schermata e riquadro d'acquisto restano collegati all'avviso.
      result.debugImage = result.debugImage || trigger.snsFailure.image || undefined;
      if (trigger.snsFailure.html) result.debugHtml = trigger.snsFailure.html;
      result.note = [result.note, '"Iscriviti e risparmia" non riuscito: acquistato con l\'acquisto singolo (motivo nel registro).'].filter(Boolean).join(' ');
    }
    if (trigger.usedSubscribe && ['ordered', 'payment_declined', 'order_unconfirmed'].includes(result.status)) {
      result.subscribeSave = true;
      if (settings.subscribeCancel) {
        const cancelled = await cancelSubscription(page, trigger);
        result.subscriptionActive = !cancelled;
        if (cancelled) {
          result.note = [result.note, 'Ordinato con "Iscriviti e risparmia": abbonamento annullato subito dopo l\'ordine.'].filter(Boolean).join(' ');
          logActivity('success', `Abbonamento "Iscriviti e risparmia" di ${trigger.asin} annullato dopo l'ordine.`);
        } else {
          result.debugImage = result.debugImage || await saveDebugScreenshot(page, trigger.notificationId);
          result.note = [result.note, 'Abbonamento "Iscriviti e risparmia" ancora attivo (frequenza 6 mesi): annullalo da Account > Iscriviti e risparmia.'].filter(Boolean).join(' ');
          logActivity('warning', `Abbonamento "Iscriviti e risparmia" di ${trigger.asin} NON annullato automaticamente: annullalo a mano da Iscriviti e risparmia.`);
        }
      } else {
        result.subscriptionActive = true;
        result.note = [result.note, 'Ordinato con "Iscriviti e risparmia": abbonamento attivo con frequenza 6 mesi, ricordati di annullarlo da Account > Iscriviti e risparmia.'].filter(Boolean).join(' ');
        logActivity('success', `Ordine di ${trigger.asin} con "Iscriviti e risparmia" (6 mesi): ricordati di annullare l'abbonamento.`);
      }
    }
    trigger.step?.(outcomeStep(result));
    return result;
  } catch (error) {
    // Nel video basta il motivo: il percorso della schermata di debug resta nel registro e nel pannello.
    trigger.step?.(`Fermato: ${error.message.replace(/\s*Schermata salvata in [\s\S]*$/, '')}`);
    trigger.mark?.('fino allo stop');
    trigger.reportTimings?.();
    // Schermata della pagina in cui il bot si è fermato, visibile dal pannello ("Vedi schermata").
    error.debugImage = await saveDebugScreenshot(page, trigger.notificationId);
    if (trigger.snsFailure?.html) error.debugHtml = trigger.snsFailure.html;
    // Se il prodotto era già nel carrello, lo sposta in "Salva per dopo" per non bloccare gli avvisi successivi.
    if (trigger.addedToCart && !page.isClosed()) {
      trigger.step?.('Sposto l\'articolo dal carrello in "Salva per dopo"');
      try {
        await gotoAmazon(page, `${amazonBaseUrl(trigger.marketplaceHost)}/cart`, { waitUntil: 'domcontentloaded', timeout: 30000 });
        const cleaned = await saveCartItemsForLater(page, (line) => lineHasAsin(line, trigger.asin));
        if (cleaned) error.message += ' Articolo spostato in "Salva per dopo".';
      } catch {}
    }
    throw error;
  } finally {
    // Ultima foto prima di chiudere la scheda; il video si monta dopo, senza bloccare il prossimo avviso.
    const recorded = recording ? await recording.stop().catch(() => null) : null;
    await page.close().catch(() => {});
    if (recorded) queueTriggerVideo(trigger, recorded);
  }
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

async function runTriggerOnPage(page, trigger) {
  const marketplaceUrl = amazonBaseUrl(trigger.marketplaceHost);
  const affiliateTag = affiliateTagFor(settings.affiliateTags, trigger.marketplaceHost);
  const offersUrl = `${marketplaceUrl}/dp/${trigger.asin}?aod=1&psc=1${affiliateTag ? `&tag=${encodeURIComponent(affiliateTag)}` : ''}`;
  // Tempi di ogni fase, riportati nel registro per capire dove si perde tempo.
  const startedAt = Date.now();
  let lastMark = startedAt;
  const phases = [];
  trigger.mark = (label) => {
    const now = Date.now();
    phases.push(`${label} ${((now - lastMark) / 1000).toFixed(1)}s`);
    lastMark = now;
  };
  trigger.reportTimings = () => logActivity('info', `Tempi per ${trigger.asin}: ${phases.join(' · ')} · totale ${((Date.now() - startedAt) / 1000).toFixed(1)}s.`);
  trigger.step?.(`Avviso ${trigger.asin}: apro la pagina del prodotto con tutte le offerte`);
  await gotoAmazon(page, offersUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  trigger.mark('apertura pagina');
  trigger.step?.('Controllo l\'account Amazon e leggo il titolo del prodotto');

  if (/\/ap\/signin|\/signin/i.test(page.url())) throw new Error('Sessione Amazon non autenticata; esegui npm run login.');
  if (amazonMarketplaceFromUrl(page.url()) !== trigger.marketplaceHost) throw new Error('Navigazione fuori dal marketplace indicato dall’avviso Keepa; nessun acquisto eseguito.');

  const accountLabel = await page.locator('#nav-link-accountList-nav-line-1').first().innerText({ timeout: 3000 }).catch(() => '');
  const signedOut = /^\s*(?:hello,?\s*sign in|ciao,?\s*accedi|hallo,?\s*anmelden|bonjour,?\s*identifiez-vous|hola,?\s*identif[ií]cate|sign in|accedi|anmelden)/i.test(accountLabel);
  trigger.accountName = accountLabel.trim().replace(/^(?:ciao|hello|hallo|bonjour|hola)\s*[,!:\-]?\s*/i, '');
  if (!signedOut && accountLabel.trim()) {
    await recordAmazonMarket(trigger.marketplaceHost, accountLabel.trim().replace(/^(?:ciao|hello|hallo|bonjour|hola)\s*[,!:\-]?\s*/i, '')).catch(() => {});
  }
  if (signedOut) {
    await forgetAmazonMarket(trigger.marketplaceHost).catch(() => {});
    const message = `Non risulti collegato ad Amazon su ${trigger.marketplaceHost}: premi il pulsante ${AMAZON_MARKETPLACE_LABELS[trigger.marketplaceHost] || trigger.marketplaceHost} nella scheda Amazon del pannello e accedi.`;
    if (settings.autoBuy) throw new Error(message);
    console.warn(`[${trigger.notificationId}] ${message}`);
    trigger.step?.(`Attenzione: non collegato ad Amazon su ${trigger.marketplaceHost}, continuo solo come prova`);
  }

  // Su una VPS lenta il titolo può comparire dopo qualche secondo.
  let productTitle = (await page.locator('#productTitle').first().innerText({ timeout: 10000 }).catch(() => '')).trim()
    || (await page.title().catch(() => '')).replace(/\s*[:|-]\s*Amazon\.[a-z.]+.*$/i, '').replace(/^Amazon\.[a-z.]+\s*[:|-]\s*/i, '').trim();
  trigger.productTitle = productTitle.slice(0, 200);
  trigger.mark('account e titolo');
  trigger.step?.('Leggo le offerte: condizione, prezzo e spedizione');
  const offer = await detectOffer(page, trigger);
  trigger.offerCents = offer.cents;
  trigger.mark('lettura offerte');
  console.log(`[${trigger.notificationId}] Offerta su ${trigger.marketplaceHost}: ${formatMarketplacePrice(offer.cents, trigger.currency)} entro il prezzo dell’avviso Keepa (condizione ${describeCondition(trigger.condition)}).`);

  if (!settings.autoBuy) return { status: 'dry_run', offerCents: offer.cents };

  // "Iscriviti e risparmia": se per l'offerta in evidenza costa meno dell'acquisto singolo (ed è entro i limiti),
  // si sceglie l'abbonamento con frequenza 6 mesi (annullato dopo l'ordine solo se SUBSCRIBE_CANCEL=true).
  if (offer.coupon && offer.featured) {
    logActivity('info', `Coupon trovato per ${trigger.asin}: ${offer.coupon.text} (prezzo con coupon ${formatMarketplacePrice(offer.effectiveCents, trigger.currency)}).`);
    trigger.step?.('Attivo il coupon della pagina');
    await applyCoupon(page, trigger);
  }
  let usedSubscribe = false;
  trigger.mark?.('coupon');
  if (settings.subscribeSave && !offer.featured) {
    logActivity('info', `Iscriviti e risparmia per ${trigger.asin}: non provato, l'offerta scelta non è quella in evidenza (Buy Box).`);
  }
  if (!settings.subscribeSave) logActivity('info', `Iscriviti e risparmia per ${trigger.asin}: disattivato nel pannello.`);
  if (settings.subscribeSave && offer.featured) {
    trigger.step?.('Confronto il prezzo di "Iscriviti e risparmia" con l\'acquisto singolo');
    const sns = await trySubscribeAndSave(page, trigger, offer, offersUrl);
    if (sns === 'used') {
      usedSubscribe = true;
      trigger.usedSubscribe = true;
    } else if (sns === 'fallback') {
      trigger.step?.('"Iscriviti e risparmia" non riuscito: ricarico la pagina per l\'acquisto singolo');
      await gotoAmazon(page, offersUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
      const again = await detectOffer(page, trigger);
      Object.assign(offer, { card: again.card, cents: again.cents, effectiveCents: again.effectiveCents, couponCents: again.couponCents });
    }
  }

  trigger.mark('iscriviti e risparmia');
  // Tetto del totale: prezzo dell'offerta + spedizione accettata (mai meno del prezzo dell'avviso Keepa).
  const { shippingAllowance, allowanceRule } = computeShippingAllowance(offer, trigger.currency);
  // Con il coupon il tetto usa il prezzo scontato: se il coupon non viene applicato, il totale lo supera e ci si ferma.
  const totalCap = Math.max(trigger.maxTotalCents, (offer.effectiveCents ?? offer.cents) + shippingAllowance);
  const capText = (total) => `${formatMarketplacePrice(total, trigger.currency)} (articolo ${formatMarketplacePrice(offer.cents, trigger.currency)} + spedizione e altri costi ${formatMarketplacePrice(Math.max(0, total - offer.cents), trigger.currency)}) oltre il tetto di ${formatMarketplacePrice(totalCap, trigger.currency)} (spedizione accettata fino a ${formatMarketplacePrice(shippingAllowance, trigger.currency)}, ${allowanceRule})`;
  let cartTitle = '';

  // Percorso veloce: l'offerta scelta è quella in evidenza (Buy Box) → "Compra ora" porta direttamente
  // al checkout con solo questo articolo, senza passare dal carrello.
  const buyNowResult = !usedSubscribe && offer.featured && settings.buyNowFastPath ? await tryBuyNow(page, trigger) : 'skipped';
  const usedBuyNow = buyNowResult === 'used';
  if (!usedBuyNow && buyNowResult === 'fallback') {
    // "Compra ora" premuto ma non utilizzabile: si ricarica la pagina offerte e si rilegge l'offerta.
    trigger.step?.('"Compra ora" non utilizzabile: ricarico la pagina offerte');
    await gotoAmazon(page, offersUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    const again = await detectOffer(page, trigger);
    offer.card = again.card;
  }
  if (!usedBuyNow && !usedSubscribe) {
    let addButton = offer.card.getByRole('button', { name: ADD_TO_CART_NAME }).first();
    if (!(await addButton.count().catch(() => 0))) addButton = offer.card.locator('input[name="submit.addToCart"], #add-to-cart-button').first();
    if (offer.featured && !(await addButton.isVisible().catch(() => false))) {
      // Pannello offerte chiuso (coupon / Compra ora): si usa il pulsante principale della pagina prodotto.
      const main = page.locator('#add-to-cart-button, input[name="submit.add-to-cart"]').first();
      if (await main.isVisible().catch(() => false)) addButton = main;
    }
    if (!(await addButton.count().catch(() => 0))) throw new Error('Nessun pulsante Aggiungi al carrello riconosciuto dentro l’offerta; nessun ordine eseguito.');
    trigger.step?.('Aggiungo al carrello');
    await addButton.click();
    trigger.addedToCart = true;
    // Attende la conferma "Aggiunto al carrello" (al massimo 5 s) invece di un'attesa fissa.
    await page.waitForSelector('[id*="added-to-cart"]:visible, #NATC_SMART_WAGON_CONF_MSG_SUCCESS, #sw-atc-details-single-container, #attachDisplayAddBaseAlert:visible, #huc-v2-order-row-confirm-text', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    trigger.step?.('Apro il carrello e controllo che ci sia solo questo articolo');
    await gotoAmazon(page, `${marketplaceUrl}/cart`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    // Altri articoli rimasti nel carrello (es. tentativi precedenti): spostati in "Salva per dopo".
    const movedAway = await saveCartItemsForLater(page, async (line) => !(await lineHasAsin(line, trigger.asin)));
    if (movedAway) {
      console.log(`[${trigger.notificationId}] ${movedAway} altri articoli spostati dal carrello in "Salva per dopo".`);
      await gotoAmazon(page, `${marketplaceUrl}/cart`, { waitUntil: 'domcontentloaded', timeout: 45000 });
    }
    await ensureSingleTargetInCart(page, trigger);
    // Titolo come appare nel carrello (appena verificato): serve per riconoscere l'articolo nel checkout.
    cartTitle = (await page.locator('#sc-active-cart .sc-list-item .sc-product-title, #sc-active-cart .sc-list-item .a-truncate-full, #sc-active-cart .sc-list-item a[href*="/dp/"] span').first()
      .textContent({ timeout: 3000 }).catch(() => '') || '').trim();
    if (!productTitle && cartTitle) {
      productTitle = cartTitle;
      trigger.productTitle = cartTitle.slice(0, 200);
    }
    trigger.step?.('Imposto la quantità a 1 e controllo il totale del carrello');
    await setTargetQuantityToOne(page, trigger);

    const cartTotal = await getCheckoutTotalCents(page, trigger.currency);
    if (cartTotal === null) throw new Error('Totale carrello non riconoscibile; fermo prima del checkout.');
    if (cartTotal > totalCap) throw new Error(`Totale carrello ${capText(cartTotal)}.`);

    const checkoutButton = page.locator('input[name="proceedToRetailCheckout"], #sc-buy-box-ptc-button, button').filter({ hasText: /procedi all.acquisto|procedi all.ordine|proceed to checkout|zur kasse|passer (?:la commande|à la caisse)|tramitar pedido|proceder al pago|afrekenen|przejdź do kasy|gå till kassan/i }).first();
    if (!(await checkoutButton.count().catch(() => 0))) throw new Error('Pulsante checkout non riconosciuto; articolo lasciato nel carrello.');
    trigger.step?.('Premo "Procedi all\'ordine"');
    await checkoutButton.click();
  }
  trigger.step?.('Attendo il riepilogo del checkout');
  await page.waitForLoadState('domcontentloaded').catch(() => {});
  // Pagine intermedie ("Ti serve altro?" / "Need anything else?", offerte aggiuntive): si prosegue al checkout.
  const CONTINUE_TEXT = /continue to checkout|proceed to checkout|procedi al checkout|continua (?:al|con il) checkout|procedi all.ordine|weiter zur kasse|zur kasse gehen|continuer vers (?:le paiement|la caisse)|passer (?:à la caisse|la commande)|continuar (?:con el pago|al pago)|tramitar pedido|doorgaan naar afrekenen|przejdź do kasy|fortsätt till kassan|no,? thanks|no,? grazie|nein,? danke|non,? merci|no,? gracias/i;
  for (let step = 0; step < 3; step += 1) {
    await page.waitForSelector(PLACE_ORDER_SELECTOR, { timeout: step === 0 ? 15000 : 20000 }).catch(() => {});
    if (await page.locator(PLACE_ORDER_SELECTOR).count().catch(() => 0)) break;
    const next = page.locator('input[type="submit"], button, a.a-button-text, span.a-button-inner, a').filter({ hasText: CONTINUE_TEXT }).first();
    const nextByRole = page.getByRole('button', { name: CONTINUE_TEXT }).first();
    const target = (await nextByRole.count().catch(() => 0)) ? nextByRole : next;
    if (!(await target.count().catch(() => 0))) break;
    logActivity('info', `Checkout di ${trigger.asin}: pagina intermedia di Amazon, premo "Continua al checkout".`);
    await target.click().catch(() => {});
    await page.waitForLoadState('domcontentloaded').catch(() => {});
  }
  await page.waitForTimeout(500);

  trigger.mark(usedBuyNow ? 'compra ora → checkout' : usedSubscribe ? 'iscriviti → checkout' : 'carrello → checkout');
  trigger.step?.('Checkout: controllo articolo, totale e spedizione');
  if (/\/ap\/signin|\/signin|\/ap\/mfa|\/ap\/cvf/i.test(page.url())) {
    throw new Error(`Al checkout Amazon chiede di confermare la password; nessun ordine inviato. Premi il pulsante ${AMAZON_MARKETPLACE_LABELS[trigger.marketplaceHost] || trigger.marketplaceHost} nella scheda Amazon del pannello e conferma la password (spunta "Resta connesso").`);
  }
  if (amazonMarketplaceFromUrl(page.url()) !== trigger.marketplaceHost) throw new Error('Checkout fuori dal marketplace indicato dall’avviso Keepa; ordine non inviato.');
  const summaryText = normalizeText(await page.locator('body').innerText().catch(() => ''));
  // Il checkout attuale spesso mostra gli articoli senza link: verifica con link, ASIN nell'HTML o titolo del prodotto.
  const hasLink = await page.locator(`a[href*="${trigger.asin}"], [data-asin="${trigger.asin}"]`).count().catch(() => 0);
  const hasAsin = hasLink || (await page.content().catch(() => '')).includes(trigger.asin);
  const titleMatches = (title) => {
    const key = normalizeText(title).slice(0, 25);
    return key.length >= 12 && summaryText.includes(key);
  };
  const hasTitle = titleMatches(productTitle) || titleMatches(cartTitle);
  if (!hasAsin && !hasTitle) {
    // Solo sul vero riepilogo (c'è il pulsante finale): il carrello appena verificato contiene solo questo ASIN,
    // quindi si procede con i controlli sul totale. Su qualsiasi altra pagina ci si ferma.
    if (!(await page.locator(PLACE_ORDER_SELECTOR).count().catch(() => 0))) {
      throw new Error('Dopo "Procedi all\'ordine" Amazon non ha mostrato il riepilogo del checkout (nessun pulsante finale); ordine non inviato.');
    }
    logActivity('warning', usedBuyNow || usedSubscribe
      ? `Checkout di ${trigger.asin}: articolo non riconoscibile nel riepilogo, procedo perché il percorso diretto acquista solo l'articolo della pagina prodotto.`
      : `Checkout di ${trigger.asin}: articolo non riconoscibile nel riepilogo, procedo perché il carrello verificato contiene solo questo ASIN.`);
  }
  const finalTotal = await getCheckoutTotalCents(page, trigger.currency);
  if (finalTotal === null) throw new Error('Totale finale non riconoscibile; ordine non inviato.');
  if (finalTotal > totalCap) throw new Error(`Totale finale ${capText(finalTotal)}.`);
  if (finalTotal > offer.cents) {
    console.log(`[${trigger.notificationId}] Totale ${formatMarketplacePrice(finalTotal, trigger.currency)}: articolo ${formatMarketplacePrice(offer.cents, trigger.currency)} + spedizione ${formatMarketplacePrice(finalTotal - offer.cents, trigger.currency)}, entro il tetto di ${formatMarketplacePrice(totalCap, trigger.currency)}.`);
  }

  let submit = page.locator(PLACE_ORDER_SELECTOR).first();
  if (!(await submit.count().catch(() => 0)) && /\/(?:checkout|gp\/buy)\//i.test(page.url())) {
    // Ripiego per testo, solo dentro il checkout (sulla pagina prodotto "Compra ora" ha un altro significato).
    submit = page.locator('input[type="submit"], button, span.a-button-inner').filter({ hasText: PLACE_ORDER_TEXT }).first();
    if (!(await submit.count().catch(() => 0))) submit = page.getByRole('button', { name: PLACE_ORDER_TEXT }).first();
  }
  if (!(await submit.count().catch(() => 0))) throw new Error('Pulsante finale non riconosciuto; ordine non inviato.');
  trigger.step?.(`Totale ${formatMarketplacePrice(finalTotal, trigger.currency)} entro il limite: premo il pulsante finale per ordinare`);
  await submit.click();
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
    await page.waitForTimeout(700);
    const declined = await handleDeclinedPayment(page);
    if (declined) {
      console.warn(`[${trigger.notificationId}] Ordine ${declined.orderId || ''} creato ma pagamento rifiutato dalla banca: ${declined.saved ? 'salvato con "completa più tardi"' : 'pulsante "completa più tardi" non trovato'}. Completa o annulla l’ordine su Amazon.`);
      return { status: 'payment_declined', orderId: declined.orderId, saved: declined.saved, offerCents: offer.cents, finalTotalCents: finalTotal };
    }
    const url = page.url();
    const text = normalizeText(await page.locator('body').innerText({ timeout: 2000 }).catch(() => ''));
    if (!verifyNotified && (VERIFY_TEXT.test(text) || /\/(?:cpe|ap)\/.*(?:3ds|verif|challenge|authenticat)/i.test(url))) {
      verifyNotified = true;
      deadline = Math.max(deadline, Date.now() + 180000);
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

// Coupon "Applica coupon da 2 €" / "Risparmia il 10% con coupon" nella pagina prodotto.
const COUPON_TEXT = /coupon|cupón|cupon|gutschein|bon de réduction/i;
async function readCoupon(page, currency) {
  const box = page.locator('#promoPriceBlockMessage_feature_div, #vpcButton, [id*="couponText"], [id*="coupon" i]').filter({ hasText: COUPON_TEXT }).first();
  if (!(await box.count().catch(() => 0))) return null;
  const text = (await box.innerText({ timeout: 1000 }).catch(() => '')).replace(/\s+/g, ' ');
  const percent = text.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%/);
  if (percent) return { percent: Number(percent[1].replace(',', '.')), text: text.slice(0, 120) };
  const amount = extractMarketplaceMinor(text, currency);
  return amount ? { cents: amount, text: text.slice(0, 120) } : null;
}

function couponValueCents(coupon, priceCents) {
  if (!coupon) return 0;
  return coupon.cents ? coupon.cents : Math.floor(priceCents * coupon.percent / 100);
}

// Spunta la casella del coupon (se non è già applicato). Restituisce true se risulta applicato.
async function applyCoupon(page, trigger) {
  const box = page.locator('#promoPriceBlockMessage_feature_div, #vpcButton, [id*="couponText"], [id*="coupon" i]').filter({ hasText: COUPON_TEXT }).first();
  if (!(await box.count().catch(() => 0))) return false;
  const already = /applicato|applied|angewendet|appliqué|aplicado|toegepast|zastosowan|tillämpad/i.test(await box.innerText({ timeout: 1000 }).catch(() => ''));
  if (already) return true;
  const checkbox = box.locator('input[type="checkbox"], label, .a-checkbox, a').first();
  await page.locator('#aod-close, .aod-close-button, [data-action="aod-close"]').first().click({ timeout: 1500 }).catch(() => {});
  await page.keyboard.press('Escape').catch(() => {});
  await (await checkbox.count().catch(() => 0) ? checkbox : box).click({ timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const applied = /applicato|applied|angewendet|appliqué|aplicado|toegepast|zastosowan|tillämpad/i.test(await box.innerText({ timeout: 1000 }).catch(() => ''))
    || await box.locator('input[type="checkbox"]:checked').count().catch(() => 0) > 0;
  logActivity(applied ? 'success' : 'warning', applied
    ? `Coupon applicato per ${trigger.asin}.`
    : `Coupon per ${trigger.asin} non confermato: il controllo sul totale del checkout verificherà lo sconto.`);
  return applied;
}

// Zona del prodotto (foto, prezzo e riquadro d'acquisto), per capire perché il prezzo "Iscriviti e risparmia" non si legge.
function saveProductHtml(page, trigger) {
  return saveDebugHtml(page, trigger, ['#ppd', '#dp-container', '#desktop_buybox', '#buybox', '#rightCol']);
}

const SNS_LABEL = /iscriviti e risparmia|subscribe (?:&|and) save|spar-abo|prévoyez et économisez|suscríbete y ahorra|abonneer en bespaar|subskrybuj i oszczędzaj|prenumerera och spara/i;
// Testo del pulsante che conferma l'iscrizione: "Iscriviti ora", "Subscribe now"… oppure la sola parola
// ("Subscribe", "Iscriviti"), mai frasi più lunghe come "Iscriviti e risparmia".
const SNS_SUBMIT = /iscriviti (?:ora|adesso)|abbonati ora|subscribe now|set up now|configura ora|imposta ora|jetzt abonnieren|abonnieren|s.abonner maintenant|suscribirse ahora|suscríbete ahora|nu abonneren|subskrybuj teraz|prenumerera nu|^(?:subscribe|iscriviti|abbonati|s.abonner|suscribirse|suscríbete|abonneren|subskrybuj|prenumerera)$/i;
// Lo stesso pulsante riconosciuto dall'id di Amazon, in qualsiasi lingua (<button> o <input> dentro il riquadro del pulsante).
const SNS_SUBMIT_BUTTONS = '[id="rcx-subscribe-submit-button"] button, [id="rcx-subscribe-submit-button"] input, [data-action="sns-submit-btn-declarative"] button, [data-action="sns-submit-btn-declarative"] input';
// "6 mesi" in un'opzione di frequenza ("Ogni 6 mesi", "Every 6 months", "Alle 6 Monate"…), ma non "16 mesi".
const SIX_MONTHS = /(?:^|\D)6\s*(?::e\s*)?(?:mesi|months?|monate?|mois|meses|maanden|miesi\w*|månad\w*)/i;
// Durata di un'opzione di frequenza: numero (facoltativo) + settimane o mesi.
const FREQUENCY_STEP = /(\d+)?\s*(?::e\s*)?(settiman\w*|weeks?|wochen?|semaines?|semanas?|weken|tygod\w*|veck\w*|mes[ei]|months?|monate?|mois|meses|maanden|maand|miesi\w*|miesiąc\w*|månad\w*)/i;
// Pulsanti da non premere mai al posto di "Iscriviti ora" (anche "Aggiungi l'iscrizione al carrello").
const SNS_EXCLUDE = new RegExp(`${ADD_TO_CART_NAME.source}|carrello|cart|basket|warenkorb|einkaufswagen|panier|cesta|carrito|winkelwagen|koszyk|kundvagn|compra ora|buy now|jetzt kaufen|acheter maintenant|comprar ahora|nu kopen|kup teraz|köp nu|prime|lista|list`, 'i');
const SNS_ROW_ATTR = 'data-keepa-sns-row';
const SNS_SUBMIT_ATTR = 'data-keepa-sns-submit';
const SNS_FREQUENCY_ATTR = 'data-keepa-sns-frequency';

// Trova la riga "Iscriviti e risparmia" visibile del riquadro d'acquisto (accordion di Amazon) e la marca con
// SNS_ROW_ATTR. Restituisce { id, active } oppure null; active = riga già scelta o comandi già visibili.
async function markSubscribeRow(page) {
  return page.evaluate(({ label, submit, step, attr, buttons }) => {
    // (definite qui dentro: le funzioni passate a evaluate non vedono il codice del bot)
    const shown = (el) => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    // Testo accessibile di un pulsante Amazon: <input aria-labelledby="…-announce"> con il testo in uno <span> accanto
    // (cercato prima nello stesso pulsante: Amazon ripete gli stessi id in righe diverse); per <button> il suo testo.
    const labelOf = (el) => {
      const near = el.closest('.a-button');
      const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
      const byIds = ids.map((id) => ((near && [...near.querySelectorAll('[id]')].find((item) => item.id === id)) || document.getElementById(id) || {}).textContent || '').join(' ');
      const own = el.tagName === 'BUTTON' ? el.textContent : el.value;
      return String(el.getAttribute('aria-label') || byIds || own || el.textContent || '').replace(/\s+/g, ' ').trim();
    };
    const snsRe = new RegExp(label, 'i');
    const submitRe = new RegExp(submit, 'i');
    const stepRe = new RegExp(step, 'i');
    document.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr));
    // Intestazione della riga: mai un elemento del suo contenuto (es. le righe dell'elenco delle frequenze).
    const header = (el) => [...el.querySelectorAll('[data-action="a-accordion"], .a-accordion-row, [role="radio"], h5')].find((item) => {
      const content = item.closest('.a-accordion-inner');
      return !item.closest('.a-popover, .a-popover-preload') && !(content && el.contains(content));
    });
    // Righe dell'accordion del riquadro d'acquisto (non le righe "frequenza" delle finestre di Amazon).
    const rows = [...document.querySelectorAll('#buyBoxAccordion [id*="accordionrow" i], [id*="accordionrow" i][id*="sns" i], [id*="snsaccordion" i]')]
      .filter((el) => shown(el) && !/frequency/i.test(el.id) && !el.closest('.a-popover, .a-popover-preload'));
    let row = rows.find((el) => /sns|subscri/i.test(el.id)) || rows.find((el) => snsRe.test((header(el) || el).innerText || ''));
    if (!row) {
      // Senza id riconoscibile: dal prezzo "Iscriviti e risparmia" si risale al contenitore con il pulsante di scelta.
      let el = [...document.querySelectorAll('#sns-base-price, [id*="sns" i][id*="price" i]')].find(shown) || null;
      for (; el && el !== document.body; el = el.parentElement) {
        if (/accordionrow/i.test(el.id || '') || el.querySelector('[role="radio"], .a-accordion-radio, input[type="radio"]')) { row = el; break; }
      }
    }
    if (!row) return null;
    row.setAttribute(attr, '1');
    const id = row.id || String(row.className || '').split(/\s+/)[0] || 'senza id';
    const head = header(row);
    // L'intestazione dell'accordion di Amazon dice da sola se la riga è aperta (aria-expanded).
    const expanded = head ? head.getAttribute('aria-expanded') : null;
    if (expanded === 'true' || expanded === 'false') return { id, active: expanded === 'true' };
    // Altrimenti contano solo i segnali della riga e della sua intestazione: mai le caselle nascoste nel contenuto
    // (le finestre precaricate di Amazon hanno caselle già spuntate anche a riga chiusa).
    const box = row.closest('.a-accordion-active');
    const ownBox = Boolean(box) && ![...box.querySelectorAll('[data-action="a-accordion"]')]
      .some((item) => !row.contains(item) && !item.closest('.a-popover, .a-popover-preload'));
    const ring = head && head.closest('[role="radio"]');
    const radio = row.matches('[role="radio"]') ? row : (ring && row.contains(ring) ? ring : head && head.querySelector('[role="radio"]'));
    const chosen = ownBox
      || Boolean(radio && radio.getAttribute('aria-checked') === 'true')
      || Boolean(head && (head.querySelector('.a-icon-radio-active') || head.querySelector('input[type="radio"]:checked')));
    const visible = (el) => shown(el) && !el.closest('.a-popover-preload');
    const controls = [...row.querySelectorAll(buttons)].some(visible)
      || [...row.querySelectorAll('select, input[type="submit"], button')].filter(visible).some((el) => (el.tagName === 'SELECT'
        ? [...el.options].some((option) => stepRe.test(option.textContent || ''))
        : submitRe.test(labelOf(el))));
    return { id, active: chosen || controls };
  }, { label: SNS_LABEL.source, submit: SNS_SUBMIT.source, step: FREQUENCY_STEP.source, attr: SNS_ROW_ATTR, buttons: SNS_SUBMIT_BUTTONS }).catch(() => null);
}

async function waitForSubscribeRow(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let row = await markSubscribeRow(page);
  while (!row?.active && Date.now() < deadline) {
    await page.waitForTimeout(400);
    row = await markSubscribeRow(page);
  }
  return row;
}

// Clic sull'intestazione della riga (non al centro del contenitore, che a riga aperta contiene altri comandi).
async function clickSubscribeRow(page) {
  const row = page.locator(`[${SNS_ROW_ATTR}]`).first();
  for (const selector of ['[data-action="a-accordion"]', 'a.a-accordion-row', '.a-accordion-radio', '[role="radio"]', 'input[type="radio"]', 'h5']) {
    const target = row.locator(selector).filter({ visible: true }).first();
    if (await target.count().catch(() => 0)) return target.click({ timeout: 6000 });
  }
  return row.click({ timeout: 6000, position: { x: 18, y: 18 } });
}

// Marca il pulsante che conferma l'iscrizione e ne restituisce il testo (null se assente): prima il pulsante
// "Iscriviti" di Amazon riconosciuto dall'id, poi per testo, dentro la riga e poi in un contenitore
// "Iscriviti e risparmia" (id rcx/sns, mai Prime). Mai altri pulsanti della riga, come "Aggiungi al carrello".
async function markSubscribeSubmit(page) {
  return page.evaluate(({ attr, mark, submit, exclude, buttons }) => {
    // (definite qui dentro: le funzioni passate a evaluate non vedono il codice del bot)
    const shown = (el) => Boolean(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    // Testo accessibile di un pulsante Amazon: <input aria-labelledby="…-announce"> con il testo in uno <span> accanto
    // (cercato prima nello stesso pulsante: Amazon ripete gli stessi id in righe diverse); per <button> il suo testo.
    const labelOf = (el) => {
      const near = el.closest('.a-button');
      const ids = (el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean);
      const byIds = ids.map((id) => ((near && [...near.querySelectorAll('[id]')].find((item) => item.id === id)) || document.getElementById(id) || {}).textContent || '').join(' ');
      const own = el.tagName === 'BUTTON' ? el.textContent : el.value;
      return String(el.getAttribute('aria-label') || byIds || own || el.textContent || '').replace(/\s+/g, ' ').trim();
    };
    const submitRe = new RegExp(submit, 'i');
    const excludeRe = new RegExp(exclude, 'i');
    document.querySelectorAll(`[${mark}]`).forEach((el) => el.removeAttribute(mark));
    const visible = (el) => shown(el) && !el.closest('.a-popover-preload');
    const clickable = (root) => [...root.querySelectorAll('input[type="submit"], input[type="button"], button, [role="button"]')].filter(visible);
    const byId = (root) => [...root.querySelectorAll(buttons)].filter((el) => visible(el) && !excludeRe.test(labelOf(el)));
    const outsidePrime = (el) => !el.closest('[id*="prime" i]');
    const row = document.querySelector(`[${attr}]`);
    const pick = (row && byId(row)[0])
      || (row && clickable(row).find((el) => submitRe.test(labelOf(el))))
      || byId(document).find(outsidePrime)
      || clickable(document).find((el) => submitRe.test(labelOf(el)) && el.closest('[id*="rcx" i], [id*="sns" i]') && outsidePrime(el));
    if (!pick) return null;
    pick.setAttribute(mark, '1');
    return labelOf(pick).slice(0, 80) || 'Iscriviti';
  }, { attr: SNS_ROW_ATTR, mark: SNS_SUBMIT_ATTR, submit: SNS_SUBMIT.source, exclude: SNS_EXCLUDE.source, buttons: SNS_SUBMIT_BUTTONS }).catch(() => null);
}

// Giorni di un'opzione di frequenza ("3 mesi" = 90, "2 settimane" = 14), per scegliere la più lunga.
function frequencyDays(text) {
  const match = String(text || '').match(FREQUENCY_STEP);
  if (!match) return 0;
  return Number(match[1] || 1) * (/settiman|week|woch|semain|semana|weken|tygod|veck/i.test(match[2]) ? 7 : 30);
}

// Frequenza di consegna: 6 mesi, altrimenti la più lunga disponibile. Restituisce il testo della scelta mostrato
// da Amazon. Tre forme del riquadro: <select> nativo, link "Consegna ogni: …" che apre l'elenco delle frequenze
// in una finestra, menu a tendina grafico. Il menu della quantità non viene mai toccato.
async function chooseSubscribeFrequency(page) {
  const clean = (text) => String(text || '').replace(/\s+/g, ' ').trim();
  const options = await page.evaluate(({ attr, mark, step }) => {
    const stepRe = new RegExp(step, 'i');
    document.querySelectorAll(`[${mark}]`).forEach((el) => el.removeAttribute(mark));
    const row = document.querySelector(`[${attr}]`);
    const selects = [...(row ? row.querySelectorAll('select') : []),
      ...document.querySelectorAll('select[name*="requency" i], select[id*="requency" i], select[id*="rcx" i], select[name*="subscri" i]')];
    const select = selects.find((item) => [...item.options].some((option) => stepRe.test(option.textContent || '')));
    if (!select) return null;
    select.setAttribute(mark, '1');
    return [...select.options].map((option) => ({ value: option.value, text: String(option.textContent || '').replace(/\s+/g, ' ').trim() }));
  }, { attr: SNS_ROW_ATTR, mark: SNS_FREQUENCY_ATTR, step: FREQUENCY_STEP.source }).catch(() => null);
  let chosen = '';
  if (options?.length) {
    const pick = options.find((option) => SIX_MONTHS.test(option.text)) || [...options].sort((a, b) => frequencyDays(b.text) - frequencyDays(a.text))[0];
    const select = page.locator(`[${SNS_FREQUENCY_ATTR}]`).first();
    // Il <select> nativo di Amazon è spesso nascosto dietro il menu grafico: si imposta comunque (force).
    await select.selectOption(pick.value, { force: true, timeout: 3000 }).catch(() => {});
    const state = await select.evaluate((element) => ({
      chosen: element.options[element.selectedIndex]?.textContent || '',
      prompt: element.closest('.a-dropdown-container')?.querySelector('.a-dropdown-prompt')?.textContent ?? null
    })).catch(() => ({ chosen: '', prompt: null }));
    chosen = clean(state.chosen);
    // Se il menu grafico mostra ancora un'altra frequenza, si sceglie "6 mesi" anche lì (sotto).
    if (state.prompt === null || SIX_MONTHS.test(state.prompt) || !SIX_MONTHS.test(chosen)) return chosen;
  }

  // "Consegna ogni: 3 mesi" (riquadro attuale di Amazon): il link apre una finestra con l'elenco delle frequenze.
  const triggerSelector = `[${SNS_ROW_ATTR}] [id*="frequency-trigger" i], [${SNS_ROW_ATTR}] .replenishment-frequency-popover a`;
  const trigger = page.locator(triggerSelector).filter({ visible: true }).first();
  if (await trigger.count().catch(() => 0)) {
    const current = clean(await trigger.innerText({ timeout: 1000 }).catch(() => ''));
    if (SIX_MONTHS.test(current)) return current;
    await trigger.click({ timeout: 3000 }).catch(() => {});
    const choices = page.locator('[id*="frequencyaccordionrow" i]').filter({ visible: true });
    await page.locator('[id*="frequencyaccordionrow" i], .a-popover').filter({ visible: true }).first().waitFor({ state: 'visible', timeout: 4000 }).catch(() => {});
    if ((await choices.count().catch(() => 0)) && !(await choices.filter({ hasText: SIX_MONTHS }).count().catch(() => 0))) {
      // "Altre opzioni" mostra anche le frequenze nascoste.
      await page.locator('[id*="show-more-frequency" i], .show-more-frequency-options-class').filter({ visible: true }).first().click({ timeout: 2000 }).catch(() => {});
      await page.waitForTimeout(300);
    }
    const texts = (await choices.allInnerTexts().catch(() => [])).map(clean);
    let index = texts.findIndex((text) => SIX_MONTHS.test(text));
    if (index < 0) index = texts.reduce((best, text, i) => (best < 0 || frequencyDays(text) > frequencyDays(texts[best]) ? i : best), -1);
    if (index >= 0) {
      const choice = choices.nth(index);
      const link = choice.locator('[data-action="a-accordion"], a').first();
      await ((await link.count().catch(() => 0)) ? link : choice).click({ timeout: 3000 }).catch(() => {});
    } else {
      // Elenco in un'altra forma: la voce "6 mesi" della finestra aperta, se c'è.
      await page.locator('.a-popover a, .a-popover li').filter({ visible: true }).filter({ hasText: SIX_MONTHS }).first().click({ timeout: 2000 }).catch(() => {});
    }
    await page.waitForTimeout(600);
    // Finestra ancora aperta: si chiude con la sua × (o Esc), perché non copra il pulsante "Iscriviti".
    if (await page.locator('.a-popover').filter({ visible: true }).count().catch(() => 0)) {
      const close = page.locator('.a-popover [data-action="a-popover-close"], .a-popover .a-button-close').filter({ visible: true }).first();
      if (await close.count().catch(() => 0)) await close.click({ timeout: 2000 }).catch(() => {});
      else await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(300);
    }
    return clean(await page.locator(triggerSelector).filter({ visible: true }).first().innerText({ timeout: 1500 }).catch(() => current));
  }

  // Menu a tendina grafico senza <select> nativo (o non aggiornato): solo quello che mostra una frequenza.
  const prompt = page.locator(`[${SNS_ROW_ATTR}] .a-dropdown-prompt`).filter({ visible: true }).filter({ hasText: FREQUENCY_STEP }).first();
  if (!(await prompt.count().catch(() => 0))) return chosen;
  await prompt.click({ timeout: 3000 }).catch(() => {});
  await page.locator('.a-popover a, .a-popover li, .a-dropdown-link').filter({ visible: true }).filter({ hasText: SIX_MONTHS }).first().click({ timeout: 3000 }).catch(() => {});
  return clean(await prompt.innerText({ timeout: 1000 }).catch(() => chosen));
}

// Dopo "Iscriviti ora": 'checkout' (riepilogo dell'ordine o accesso richiesto), 'product' (ancora sulla pagina
// prodotto: nessun ordine possibile), 'turbo' (checkout rapido sovrapposto, chiuso) o 'elsewhere' (pagina inattesa).
async function waitForSubscribeCheckout(page, trigger, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.locator(PLACE_ORDER_SELECTOR).count().catch(() => 0)) return 'checkout';
    if (/\/(?:checkout|gp\/buy)\/|\/ap\/(?:signin|mfa|cvf)/i.test(page.url())) return 'checkout';
    // Checkout rapido sovrapposto (come per "Compra ora"): non gestito, si chiude e si usa l'acquisto singolo.
    if (await page.locator('#turbo-checkout-iframe, #turbo-checkout-panel-container').count().catch(() => 0)) {
      await page.keyboard.press('Escape').catch(() => {});
      return 'turbo';
    }
    await page.waitForTimeout(400);
  }
  return new RegExp(`/(?:dp|gp/product)/${trigger.asin}`, 'i').test(page.url()) ? 'product' : 'elsewhere';
}

// Motivo leggibile di un errore di Playwright (prima riga, o l'elemento che copre il clic).
function playwrightReason(error) {
  const text = String(error?.message || error || '');
  const covering = text.match(/(<[a-z][^>]{0,140}>)[^\n]*intercepts pointer events/i);
  if (covering) return `il clic è coperto da ${covering[1]}`;
  if (/element is not visible/i.test(text)) return 'elemento non visibile';
  if (/element is not stable/i.test(text)) return 'elemento in movimento';
  if (/element is not enabled|element is disabled/i.test(text)) return 'elemento disattivato';
  if (/outside of the viewport/i.test(text)) return 'elemento fuori dallo schermo';
  return text.split('\n')[0].replace(/^[\w.]+:\s*/, '').trim().slice(0, 160);
}

// Riquadro d'acquisto, per capire perché "Iscriviti e risparmia" non è riuscito.
function saveBuyBoxHtml(page, trigger) {
  return saveDebugHtml(page, trigger, ['#desktop_buybox', '#buybox', '#rightCol']);
}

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

// Un tentativo di "Iscriviti e risparmia" sulla pagina aperta. Restituisce 'used' (al checkout con
// l'abbonamento) oppure lancia un errore; state.step dice dove si è fermato, state.submitted se il clic
// su "Iscriviti ora" è partito.
async function subscribeAttempt(page, trigger, offer, { snsCents, oneTimeCents, plainUrl, state }) {
  // Il passaggio in corso finisce nel motivo dell'eventuale errore e nei sottotitoli del video.
  const at = (step) => {
    state.step = step;
    trigger.step?.(`Iscriviti e risparmia: ${step}`);
  };
  if (plainUrl) {
    at('riapertura della pagina prodotto senza il pannello offerte');
    await gotoAmazon(page, plainUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('#sns-base-price, [id*="snsaccordion" i], #buyBoxAccordion', { timeout: 15000 }).catch(() => {});
  }
  // Pannello "Tutte le offerte" (aperto da ?aod=1): copre il riquadro d'acquisto.
  const close = page.locator('#aod-close, .aod-close-button, [data-action="aod-close"]').filter({ visible: true }).first();
  if (await close.count().catch(() => 0)) {
    await close.click({ timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(500);
  }
  await page.keyboard.press('Escape').catch(() => {});

  at('ricerca della riga "Iscriviti e risparmia"');
  let row = await markSubscribeRow(page);
  if (!row) throw new Error('riga non trovata nel riquadro d\'acquisto');
  if (!row.active) {
    at(`selezione della riga ${row.id}`);
    state.retry = true;
    await clickSubscribeRow(page);
    row = await waitForSubscribeRow(page, 8000);
    if (!row?.active) throw new Error('dopo il clic la riga non risulta selezionata');
    state.retry = false;
  }

  // Il contenuto della riga (frequenza, pulsante) può arrivare qualche secondo dopo la selezione (VPS lenta).
  const waitForSubmit = async () => {
    let found = await markSubscribeSubmit(page);
    for (let wait = 0; !found && wait < 25; wait += 1) {
      await page.waitForTimeout(400);
      found = await markSubscribeSubmit(page);
    }
    if (!found) throw new Error('pulsante per confermare l\'iscrizione non trovato');
    return found;
  };
  at('pulsante "Iscriviti ora"');
  await waitForSubmit();
  at('scelta della frequenza');
  const frequency = await chooseSubscribeFrequency(page);
  if (!SIX_MONTHS.test(frequency)) logActivity('warning', `Iscriviti e risparmia per ${trigger.asin}: frequenza di 6 mesi non confermata${frequency ? ` (scelta: ${frequency})` : ''}, controlla l'abbonamento.`);
  // Dopo la scelta della frequenza Amazon può ridisegnare la riga: il pulsante si cerca di nuovo.
  at('pulsante "Iscriviti ora"');
  const label = await waitForSubmit();

  logActivity('info', `Ordine di ${trigger.asin}: "Iscriviti e risparmia" a ${formatMarketplacePrice(snsCents, trigger.currency)} invece di ${formatMarketplacePrice(oneTimeCents, trigger.currency)}, frequenza ${frequency || 'non letta'} (pulsante "${label}").`);
  at(`clic su "${label}"`);
  state.submitted = true;
  await page.locator(`[${SNS_SUBMIT_ATTR}]`).first().click({ timeout: 10000 });
  at('apertura del checkout');
  const outcome = await waitForSubscribeCheckout(page, trigger, 45000);
  if (outcome === 'elsewhere') {
    const stop = new Error(`Dopo "${label}" Amazon ha aperto una pagina inattesa (${new URL(page.url()).pathname}); nessun ordine inviato per evitare un doppio acquisto: controlla "Iscriviti e risparmia" e "I miei ordini" su Amazon.`);
    stop.snsStop = true;
    throw stop;
  }
  if (outcome === 'turbo') throw new Error('Amazon ha aperto il checkout rapido sovrapposto, non gestito');
  if (outcome !== 'checkout') throw new Error('il checkout non si è aperto');
  offer.cents = snsCents;
  offer.effectiveCents = snsCents;
  trigger.offerCents = snsCents;
  return 'used';
}

// Prova "Iscriviti e risparmia" sulla pagina prodotto. Esito: 'used' (al checkout con l'abbonamento),
// 'skipped' (non disponibile o non conveniente, pagina intatta), 'fallback' (interazione iniziata ma non riuscita:
// motivo nel registro, schermata e riquadro d'acquisto salvati).
async function trySubscribeAndSave(page, trigger, offer, offersUrl) {
  const priceNode = page.locator([
    '#sns-base-price .a-offscreen', '#snsAccordionRowMiddle .a-price:not(.a-text-price) .a-offscreen',
    '[id*="snsAccordionRow"] .a-price:not(.a-text-price) .a-offscreen', '[id*="sns" i][id*="price" i] .a-offscreen',
    '[id*="subscri" i] .a-price:not(.a-text-price) .a-offscreen', '#sns-base-price', '#subscriptionPrice'
  ].join(', ')).first();
  // "Iscriviti e risparmia" scritto nella zona del prodotto (prezzo e riquadro d'acquisto). Mai nel menu di Amazon in
  // alto, che ha sempre il link "Iscriviti e risparmia", anche sulle pagine dei prodotti senza questa opzione.
  const mentionsSns = await page.evaluate((label) => {
    const area = document.querySelector('#ppd') || document.querySelector('#dp-container') || document.querySelector('#rightCol');
    return Boolean(area) && new RegExp(label, 'i').test(area.innerText || '');
  }, SNS_LABEL.source).catch(() => false);
  if (!(await priceNode.count().catch(() => 0))) {
    if (mentionsSns) {
      // La pagina offre "Iscriviti e risparmia" ma il prezzo non è stato trovato: si salva l'HTML per analizzarla.
      const file = await saveProductHtml(page, trigger);
      logActivity('warning', `Iscriviti e risparmia per ${trigger.asin}: opzione presente nella pagina ma prezzo non riconosciuto${file ? ` (pagina salvata in data/debug/${file})` : ''}; acquisto singolo.`);
    } else {
      logActivity('info', `Iscriviti e risparmia per ${trigger.asin}: opzione non presente nella pagina.`);
    }
    return 'skipped';
  }
  const snsCents = extractMarketplaceMinor(await priceNode.textContent().catch(() => ''), trigger.currency);
  logActivity('info', `Iscriviti e risparmia per ${trigger.asin}: prezzo ${snsCents === null ? 'non leggibile' : formatMarketplacePrice(snsCents, trigger.currency)} contro acquisto singolo ${formatMarketplacePrice(offer.effectiveCents ?? offer.cents, trigger.currency)}.`);
  if (snsCents === null) await saveProductHtml(page, trigger);
  // Confronto con l'acquisto singolo al netto del coupon: se il coupon lo rende più conveniente, niente abbonamento.
  const oneTimeCents = offer.effectiveCents ?? offer.cents;
  if (snsCents === null || snsCents >= oneTimeCents) {
    if (snsCents !== null && offer.couponCents) logActivity('info', `Iscriviti e risparmia (${formatMarketplacePrice(snsCents, trigger.currency)}) non conviene: l'acquisto singolo con coupon costa ${formatMarketplacePrice(oneTimeCents, trigger.currency)}.`);
    return 'skipped';
  }

  // Se il clic sulla riga non riesce con il pannello offerte aperto, si riprova una volta sulla pagina prodotto semplice.
  const plainUrl = offersUrl.replace(/([?&])aod=1(?:&|$)/, '$1').replace(/[?&]$/, '');
  const reasons = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const state = { step: '', submitted: false, retry: false };
    try {
      return await subscribeAttempt(page, trigger, offer, { snsCents, oneTimeCents, plainUrl: attempt === 2 ? plainUrl : '', state });
    } catch (error) {
      if (error.snsStop) throw error;
      reasons.push(`${attempt === 2 ? '2° tentativo, ' : ''}${state.step}: ${playwrightReason(error)}`);
      if (!state.retry || state.submitted || attempt === 2) break;
      logActivity('info', `Iscriviti e risparmia per ${trigger.asin}: ${playwrightReason(error)}; riprovo sulla pagina prodotto senza il pannello "Tutte le offerte".`);
    }
  }
  await page.locator(`[${SNS_ROW_ATTR}]`).first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
  const image = await saveDebugScreenshot(page, `sns-${trigger.notificationId}`, { fullPage: false });
  const html = await saveBuyBoxHtml(page, trigger);
  trigger.snsFailure = { image, html };
  logActivity('warning', `Iscriviti e risparmia per ${trigger.asin} non riuscito (${reasons.join('; ')}): procedo con l'acquisto singolo a ${formatMarketplacePrice(oneTimeCents, trigger.currency)}.${html ? ` Riquadro d'acquisto salvato in data/debug/${html}.` : ''}`);
  return 'fallback';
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

// "Compra ora" dalla pagina prodotto. Restituisce true se si è arrivati al checkout; false per ripiegare sul carrello.
async function tryBuyNow(page, trigger) {
  // Esito: 'used' (al checkout), 'skipped' (pulsante assente, pagina intatta), 'fallback' (premuto ma da ripiegare).
  try {
    const buyNow = page.locator('#buy-now-button, input[name="submit.buy-now"]').first();
    // Pagina senza "Compra ora" (es. solo "Aggiungi al carrello" e "Aggiungi alla consegna"): la pagina resta
    // com'è, con il pannello offerte aperto, e si passa subito al carrello senza ricaricarla.
    if (!(await buyNow.count().catch(() => 0))) return 'skipped';
    // Chiude il pannello "Tutte le offerte" che copre il pulsante.
    trigger.step?.('Chiudo il pannello offerte per usare "Compra ora"');
    await page.locator('#aod-close, .aod-close-button, [data-action="aod-close"]').first().click({ timeout: 1500 }).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
    if (!(await buyNow.isVisible().catch(() => false))) return 'fallback';
    logActivity('info', `Ordine di ${trigger.asin}: uso "Compra ora" (Buy Box), senza passare dal carrello.`);
    trigger.step?.('Premo "Compra ora"');
    await buyNow.click({ timeout: 10000 });
    // Il checkout può aprirsi come pagina o come finestra sovrapposta ("turbo checkout").
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      if (await page.locator(PLACE_ORDER_SELECTOR).count().catch(() => 0)) return 'used';
      if (/\/(?:checkout|gp\/buy)\//i.test(page.url()) || /\/ap\/(?:signin|mfa|cvf)/i.test(page.url())) return 'used';
      if (await page.locator('#turbo-checkout-iframe, #turbo-checkout-panel-container').count().catch(() => 0)) {
        // Finestra sovrapposta: non la gestiamo, si ripiega sul carrello (con tutti i controlli).
        logActivity('info', `Ordine di ${trigger.asin}: "Compra ora" ha aperto il checkout rapido sovrapposto, uso il carrello.`);
        await page.keyboard.press('Escape').catch(() => {});
        return 'fallback';
      }
      await page.waitForTimeout(400);
    }
    return /\/(?:checkout|gp\/buy)\//i.test(page.url()) ? 'used' : 'fallback';
  } catch {
    return 'fallback';
  }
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
async function handleDeclinedPayment(page) {
  const url = page.url();
  const body = await page.locator('body').innerText().catch(() => '');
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
        order_unconfirmed: ['warning', `Ordine ${trigger.asin} su ${market} probabilmente inviato, ma senza conferma: verifica in I miei ordini su Amazon.`],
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
