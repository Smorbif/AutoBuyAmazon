// Lettura delle pagine di Amazon in un colpo solo e invio diretto dei suoi moduli.
//
// Su una VPS piccola il tempo se ne va nel browser, non in rete: mentre una pagina di Amazon si carica, i suoi script
// lo tengono occupato per molti secondi e ogni domanda del bot ("c'è questo elemento?", "che testo ha?") aspetta il
// proprio turno, anche diversi secondi l'una. Per questo:
//  - si fa una domanda sola, che risponde appena è arrivata la parte di pagina che serve;
//  - nello stesso istante si interrompe il caricamento del resto (window.stop, come il tasto × del browser), così il
//    passaggio successivo parte subito;
//  - "Compra ora", "Aggiungi al carrello", "Iscriviti" e "Procedi all'ordine" sono normali moduli HTML: si inviano con
//    gli stessi campi che manderebbe il clic, senza aspettare che gli script della pagina siano pronti.
import { extractMarketplaceMinor } from './common.mjs';

const POLL_MS = 100;

// Prezzo da pagare di un'offerta (mai quello barrato) e prezzo di riferimento barrato, dal più al meno affidabile.
const PRICE_SELECTORS = [
  '.priceToPay .a-offscreen', '.priceToPay .aok-offscreen', '.apexPriceToPay .a-offscreen',
  '[id^="aod-price-"] .a-offscreen', '[id^="aod-price-"] .aok-offscreen',
  '.a-price:not(.a-text-price) .a-offscreen', '.a-price:not(.a-text-price) .aok-offscreen', '.a-price:not(.a-text-price)'
];
// (.a-text-price da solo no: è anche il prezzo al chilo o al pezzo)
const REFERENCE_SELECTORS = ['.apex-basisprice-value .a-offscreen', '.a-text-price[data-a-strike="true"] .a-offscreen', '.basisPrice .a-offscreen'];
const BUY_BOX_PRICE_BOXES = ['#corePrice_feature_div', '#corePriceDisplay_desktop_feature_div', '#apex_desktop', '#desktop_buybox', '#buybox'];
const BUY_BOX_SELLER = '#merchantInfoFeature_feature_div #sellerProfileTriggerId, #merchantInfoFeature_feature_div .offer-display-feature-text-message, #merchant-info, #usedbuyBox #sellerProfileTriggerId';
const SNS_PRICE_SELECTOR = [
  '#sns-base-price .a-offscreen', '#snsAccordionRowMiddle .a-price:not(.a-text-price) .a-offscreen',
  '[id*="snsAccordionRow"] .a-price:not(.a-text-price) .a-offscreen', '[id*="sns" i][id*="price" i] .a-offscreen',
  '[id*="subscri" i] .a-price:not(.a-text-price) .a-offscreen', '#sns-base-price', '#subscriptionPrice'
].join(', ');
// Pulsanti del riquadro d'acquisto.
export const BUY_NOW = '#buy-now-button, input[name="submit.buy-now"]';
export const ADD_TO_CART = '#add-to-cart-button, #add-to-cart-button-ubb, input[name="submit.add-to-cart"]';
// Riquadri dei coupon, dal più preciso: contano quelli del primo gruppo presente nella pagina.
const COUPON_BOXES = ['[id^="couponText"]', '#vpcButton, [id*="coupon" i]'];
const COUPON_APPLIED = /applicato|applied|angewendet|appliqué|aplicado|toegepast|zastosowan|tillämpad/i;
const SUBSCRIPTION_WORDS = /abbonati|iscriviti|subscribe|spar-?abo|abonn|suscr[ií]b|subskry|prenumer/i;
export const COUPON_ATTR = 'data-keepa-coupon';

/** Primo importo leggibile tra i testi, in centesimi (null se nessuno). */
export function firstAmount(texts, currency) {
  for (const text of texts) {
    const cents = extractMarketplaceMinor(text, currency);
    if (cents !== null) return cents;
  }
  return null;
}

// Le funzioni "InPage" girano dentro la pagina: ricevono tutto dai parametri, perché lì il codice del bot non esiste.
const inPageCall = (fn, ...parts) => `(${fn})(${parts.join(', ')})`;

// Mentre la pagina arriva: un elemento c'è per intero quando dopo di lui (o dopo un suo contenitore) c'è già altro.
// Si guarda solo dentro #a-page, perché gli script di Amazon aggiungono altri riquadri in fondo alla pagina.
function arrivedInPage(element) {
  for (let node = element; node && node.id !== 'a-page' && node !== document.body; node = node.parentElement) {
    if (node.nextElementSibling) return true;
  }
  return false;
}

async function pollInPage(read, options, left, pause) {
  const end = Date.now() + left;
  for (;;) {
    const expired = Date.now() >= end;
    const result = read(options, expired);
    if (result || expired) return result || null;
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

// Ripete la lettura dentro la pagina finché dà un risultato (null a tempo scaduto). Se nel frattempo Amazon passa a
// un'altra pagina la lettura si interrompe e si riparte da quella nuova.
async function readWhenReady(page, readerSource, options, { timeout, pause = POLL_MS }) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return await page.evaluate(inPageCall(pollInPage, readerSource, JSON.stringify(options), String(Math.max(0, deadline - Date.now())), String(pause)));
    } catch (error) {
      if (page.isClosed() || Date.now() >= deadline || !/context was destroyed|cannot find context|navigat|detached/i.test(error.message)) throw error;
      await page.waitForTimeout(POLL_MS);
    }
  }
}

// --- Pagina prodotto ------------------------------------------------------------------------------------

function productInPage(options, expired, arrived, findCoupon, findButton) {
  const find = (selector) => document.querySelector(selector);
  const area = find('#ppd');
  const account = find('#nav-link-accountList-nav-line-1');
  const holder = find('#desktop_buybox, #buybox, #addToCart_feature_div');
  if (document.readyState === 'loading') {
    if (options.wholePage || !arrived(account)) return null;
    if (!options.offersOnly && !(arrived(area) && arrived(holder) && find('#productTitle'))) return null;
  }

  const raw = (element) => String(element?.textContent || '');
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  // Testi di un elemento, senza script e stili.
  const pieces = (element) => {
    const list = [];
    if (!element) return list;
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (clean(node.nodeValue) && !node.parentElement?.closest('script, style, noscript, template')) list.push(node);
    }
    return list;
  };

  let box = null;
  if (holder) {
    // Riquadro d'acquisto con solo l'usato, oppure con la riga dell'usato già scelta.
    const openRow = [...document.querySelectorAll('#buyBoxAccordion [id*="accordionrow" i]')].find((row) => row.closest('.a-accordion-active'));
    const used = find('#usedOnlyBuybox') || (/used/i.test(openRow?.id || '') ? openRow : null);
    const priceBox = used || options.priceBoxes.map(find).find(Boolean);
    const prices = priceBox ? options.prices.map((selector) => raw(priceBox.querySelector(selector))) : [];
    if (priceBox && !prices.some((value) => /\d/.test(value))) prices.push(String(priceBox.innerText || ''));
    box = {
      used: Boolean(used),
      // "Usato: Buone condizioni"
      condition: used ? clean(pieces(find('#usedbuyBox') || used).map((node) => node.nodeValue).find((value) => /^\s*\p{L}[^:]{1,30}(?::|\s[-–])\s*\p{L}/u.test(value))).slice(0, 80) : '',
      seller: raw(find(options.seller)).trim().split('\n')[0].trim().slice(0, 160),
      prices,
      // Il prezzo barrato può stare solo accanto al titolo e non nel riquadro d'acquisto.
      references: [priceBox, find('#corePriceDisplay_desktop_feature_div')].filter(Boolean)
        .flatMap((element) => options.references.map((selector) => raw(element.querySelector(selector)))),
      buyNow: Boolean(findButton(options.buyNow)),
      addToCart: Boolean(findButton(options.addToCart))
    };
  }

  // Modulo che gli script di Amazon preparano al clic su "Iscriviti", con la frequenza di 6 mesi (o la più lunga).
  // Null se nella pagina manca qualche dato.
  const subscriptionForm = () => {
    const value = (name) => find(`[name="${name}"]`)?.value;
    const parse = (text) => {
      try { return JSON.parse(text); } catch { return null; }
    };
    const state = parse(find('script[data-a-state*="sns-frequency-params"]')?.textContent) || {};
    const read = (key) => (typeof state[key] === 'string' ? parse(state[key]) : state[key]);
    // onml = prima consegna subito; altrimenti nel giorno di consegna mensile dell'account (snsDate).
    const popover = find('#replenishment-onml-frequency-popover, #replenishment-onml-frequency-info-popover, #replenishment-onml-frequency-bottomsheet') || find('#rcxOrdFreqOnmlWrapper');
    const onml = !popover?.classList.contains('aok-hidden');
    const list = read(onml ? 'onmlFrequencyParamsMap' : 'snsFrequencyParamsMap');
    const choices = (Array.isArray(list) ? list : []).map((choice, index) => {
      const [, count, unit] = /^(\d+)([MW])\|/.exec(choice?.value || '') || [];
      return { index, code: `${count}${unit}`, label: clean(choice?.label), days: count ? count * (unit === 'M' ? 30 : 7) : 0 };
    }).filter((choice) => choice.days);
    const choice = choices.find(({ code }) => code === '6M') || choices.sort((a, b) => b.days - a.days)[0];
    const date = onml ? '' : read('deliveryInfoParamsMap')?.snsDates;
    if (!choice || !value('snsAsin') || !value('snsOfferListingId') || (!onml && (date?.length !== list.length || !date[choice.index]))) return null;
    const reference = `sns-subscribe-btn-dp-vmf-${onml ? 'onml' : 'sns'}`;
    const copied = ['snsAntiCsrfToken', 'isSubSameDayDeliveryEligible', 'isOnmlPriceLesserThanFreeShippingThreshold', 'snsAddToCartEnabled', 'snsGroceryFreqRecEnabled'];
    return {
      action: `/auto-deliveries/checkout/subscribe/ref=${reference}`,
      asin: value('snsAsin'),
      frequency: choice.label || choice.code,
      sixMonths: choice.code === '6M',
      fields: [
        ['snsAsin', value('snsAsin')], ['rcxOrdFreqOnml', `${choice.code}|onml`], ['rcxOrdFreqSns', `${choice.code}|sns`], ['offerListingID', value('snsOfferListingId')],
        ...copied.map((name) => [name, value(name)]).filter(([, content]) => content !== undefined),
        ...(onml ? [] : [['snsDate', date[choice.index]]]),
        ['onmlSelected', String(onml)], ['vmfEnabled', 'true'], ['quantity', '1'], ['ref', reference], ['submit.subscribe', '1']
      ]
    };
  };

  // "Iscriviti e risparmia": il prezzo, oppure solo la scritta nella zona del prodotto (mai nel menu di Amazon in alto,
  // che ha sempre quel link, anche sulle pagine dei prodotti senza questa opzione).
  const snsNode = find(options.snsPrice);
  const snsRe = new RegExp(options.snsLabel, 'i');
  const sns = {
    found: Boolean(snsNode),
    price: clean(pieces(snsNode).map((node) => node.nodeValue).join(' ')).slice(0, 200),
    form: snsNode && options.subscribe ? subscriptionForm() : null,
    mentioned: !snsNode && options.subscribe && pieces(area || find('#dp-container') || find('#rightCol'))
      .some((node) => snsRe.test(node.nodeValue) && node.parentElement.getClientRects().length > 0)
  };

  const recognized = Boolean(options.offersOnly ? account : area);
  const stopped = recognized && !options.wholePage;
  if (stopped) window.stop();

  return { recognized, stopped, account: clean(raw(account)), title: clean(raw(find('#productTitle'))), pageTitle: document.title, box, coupon: findCoupon(options.coupon), sns };
}

// Pulsante del riquadro d'acquisto da usare: quello che si vede. I pulsanti delle righe chiuse sono nella pagina ma
// nascosti e non contano, tranne quelli dell'acquisto singolo quando Amazon apre per prima "Iscriviti e risparmia".
function buttonInPage(selector) {
  const buttons = [...document.querySelectorAll(selector)].filter((button) => button.form && !button.disabled);
  const subscriptionOpen = [...document.querySelectorAll('#buyBoxAccordion [id*="snsAccordionRow" i]')].some((row) => row.closest('.a-accordion-active'));
  return buttons.find((button) => button.getClientRects().length > 0) || (subscriptionOpen && buttons.find((button) => button.closest('[id^="newAccordionRow"]'))) || null;
}

// Coupon dell'acquisto singolo: { text, applied, request }, null se non c'è. Ogni promozione ha un riquadro suo: contano
// solo i coupon visibili con la casella da spuntare o già applicati, non le altre promozioni ("Risparmia 10% al
// check-out") né i coupon che valgono solo per "Iscriviti e risparmia". request è l'indirizzo che lo script di Amazon
// chiama quando si spunta la casella; il riquadro viene marcato, per poterla spuntare se l'indirizzo manca.
function couponInPage(options) {
  const visible = (element) => Boolean(element) && element.getClientRects().length > 0;
  const labels = options.boxes.map((selector) => [...document.querySelectorAll(selector)]).find((list) => list.length) || [];
  document.querySelectorAll(`[${options.mark}]`).forEach((element) => element.removeAttribute(options.mark));
  for (const label of labels) {
    const item = label.closest('[data-csa-c-type="item"]') || label;
    const text = String(item.innerText || '').replace(/\s+/g, ' ').trim();
    if (!visible(item) || item.closest('[id*="snsAccordionRow" i]') || new RegExp(options.subscription, 'i').test(text)) continue;
    const checkbox = item.querySelector('input[type="checkbox"]');
    const toCheck = checkbox && !checkbox.checked && visible(checkbox.closest('.a-checkbox') || checkbox);
    const applied = !toCheck && (visible(item.querySelector('[id^="done"]')) || new RegExp(options.applied, 'i').test(text));
    if (!checkbox && !applied) continue;
    item.setAttribute(options.mark, '1');
    // A.ajax('/promotion/…/redeem', { …, params: '&asin=…' + '&source=…' + … })
    const code = [...item.querySelectorAll('script')].map((script) => script.textContent).join('\n');
    const [, path, params] = /\.ajax\(\s*'(\/promotion\/[^']+)'\s*,[^]*?params:\s*((?:'[^']*'\s*\+?\s*)+)/.exec(code) || [];
    return { text: text.slice(0, 200), applied, request: path ? `${path}?${params.replace(/'\s*\+\s*'/g, '').replace(/^'&?|'\s*$/g, '')}` : '' };
  }
  return null;
}
const COUPON_OPTIONS = { boxes: COUPON_BOXES, applied: COUPON_APPLIED.source, subscription: SUBSCRIPTION_WORDS.source, mark: COUPON_ATTR };

/** Coupon della pagina aperta (vedi couponInPage), marcato con COUPON_ATTR. */
export async function readCoupon(page) {
  return page.evaluate(couponInPage, COUPON_OPTIONS).catch(() => null);
}

/** Attiva un coupon con la stessa richiesta della sua casella. Restituisce true se Amazon la accetta. */
export async function redeemCoupon(page, request) {
  return page.evaluate(async (path) => {
    const response = await fetch(path, { credentials: 'same-origin', headers: { accept: 'text/html,*/*', 'x-requested-with': 'XMLHttpRequest' } });
    // Stesso controllo dello script di Amazon; se serve rifare l'accesso, la risposta è la pagina /ap/signin.
    return response.ok && !/^\/ap\//.test(new URL(response.url).pathname) && !/FAILURE|EXCEEDED/.test(await response.text());
  }, request).catch(() => false);
}

/**
 * Legge la pagina prodotto appena è arrivata la parte che serve: account, titolo, offerta in evidenza, coupon e
 * "Iscriviti e risparmia" (con il modulo da inviare). Poi interrompe il caricamento.
 * - offersOnly: basta l'intestazione della pagina (le offerte si chiedono con readOffers);
 * - wholePage: aspetta tutta la pagina e non la interrompe.
 */
export async function readProduct(page, { wholePage = false, offersOnly = false, subscribe = false, snsLabel, timeout = 45000 }) {
  const reader = `(options, expired) => (${productInPage})(options, expired, ${arrivedInPage}, ${couponInPage}, ${buttonInPage})`;
  const product = await readWhenReady(page, reader, {
    wholePage, offersOnly, subscribe, coupon: COUPON_OPTIONS,
    prices: PRICE_SELECTORS, references: REFERENCE_SELECTORS, priceBoxes: BUY_BOX_PRICE_BOXES, seller: BUY_BOX_SELLER,
    buyNow: BUY_NOW, addToCart: ADD_TO_CART, snsPrice: SNS_PRICE_SELECTOR, snsLabel: snsLabel.source
  }, { timeout });
  if (!product) throw new Error('La pagina del prodotto non si è caricata in tempo; nessun acquisto eseguito.');
  return product;
}

function submitInPage(selector, findButton) {
  const button = findButton(selector);
  if (!button) return false;
  const form = button.form;
  window.stop();
  // Indirizzo di consegna scelto in alto nella pagina: Amazon lo copia nel modulo con i suoi script, che qui possono
  // non essere ancora partiti. Senza, varrebbe l'indirizzo predefinito dell'account.
  for (const [name, id] of [['dropdown-selection', 'unifiedLocation1ClickAddress'], ['dropdown-selection-ubb', 'ubbShipTo']]) {
    const source = document.getElementById(id);
    if (!source || [...form.elements].some((field) => field.name === name)) continue;
    const field = document.createElement('input');
    field.type = 'hidden';
    field.name = name;
    field.value = source.value;
    form.append(field);
  }
  HTMLFormElement.prototype.requestSubmit.call(form, button);
  return true;
}

/**
 * Invia il modulo del riquadro d'acquisto con il pulsante indicato (BUY_NOW o ADD_TO_CART), come farebbe il clic.
 * Restituisce false se il pulsante non c'è (vedi buttonInPage).
 */
export async function submitProductForm(page, selector) {
  return page.evaluate(inPageCall(submitInPage, JSON.stringify(selector), buttonInPage));
}

// --- Tutte le offerte -----------------------------------------------------------------------------------

const USED_FILTERS = { like_new: 'usedLikeNew', very_good: 'usedVeryGood', good: 'usedGood', acceptable: 'usedAcceptable' };
export const OFFERS_PER_PAGE = 10;

// Indirizzo da cui il pannello "Tutte le offerte" di Amazon prende l'elenco, con il filtro della condizione dell'avviso:
// ogni pagina ha al massimo 10 offerte e, senza filtro, quelle che interessano potrebbero restare fuori.
function offersPath(asin, condition, pageNumber) {
  const kind = condition?.kind;
  let filters = null;
  if (['used', 'warehouse', 'buybox_used'].includes(kind)) {
    const grades = Object.keys(USED_FILTERS);
    const wanted = condition.grade ? grades.slice(0, grades.indexOf(condition.grade) + 1) : grades;
    filters = Object.fromEntries([['all', true], ...wanted.map((grade) => [USED_FILTERS[grade], true])]);
  } else if (['new', 'amazon', 'buybox'].includes(kind)) {
    filters = { all: true, new: true };
  }
  const reference = pageNumber > 1 ? `aod_page_${pageNumber}` : filters ? `aod_f_${filters.new ? 'new' : 'used'}` : 'auto_load_aod';
  return `/gp/product/ajax/aodAjaxMain/ref=${reference}?asin=${asin}&pc=dp`
    + (pageNumber > 1 ? `&isonlyrenderofferlist=true&pageno=${pageNumber}` : '')
    // Amazon codifica il filtro due volte.
    + (filters ? `&filters=${encodeURIComponent(encodeURIComponent(JSON.stringify(filters)))}` : '');
}

/**
 * Offerte del prodotto (al massimo OFFERS_PER_PAGE per pagina, più quella in evidenza), chieste direttamente ad Amazon
 * con la stessa richiesta del suo pannello. Con fromPanel si leggono dal pannello già aperto nella pagina.
 * Restituisce { valid, offers }: ogni offerta ha i testi mostrati da Amazon e il modulo "Aggiungi al carrello".
 */
export async function readOffers(page, { asin, condition, pageNumber = 1, fromPanel = false }) {
  return page.evaluate(async ({ path, prices, references }) => {
    let root = document;
    if (path) {
      const response = await fetch(path, { credentials: 'same-origin', headers: { accept: 'text/html,*/*', 'x-requested-with': 'XMLHttpRequest' } });
      if (!response.ok) return { valid: false, offers: [] };
      root = new DOMParser().parseFromString(await response.text(), 'text/html');
    }
    const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const text = (element, selector) => String(element?.querySelector(selector)?.textContent || '');
    const cards = [...root.querySelectorAll('#aod-pinned-offer, #aod-offer')];
    const offers = cards.map((card) => {
      const featured = card.id === 'aod-pinned-offer';
      const button = card.querySelector('input[name="submit.addToCart"]');
      const form = button?.form;
      // Il prezzo dell'offerta in evidenza può stare fuori dal suo contenitore (#aod-price-0).
      const boxes = [card, featured ? root.querySelector('#aod-price-0') : null].filter(Boolean);
      const seller = ['#aod-offer-soldBy a', '#aod-offer-soldBy .a-col-right', '#aod-offer-soldBy'].map((selector) => text(card, selector).trim()).find(Boolean) || '';
      return {
        featured,
        heading: clean(text(card, '#aod-offer-heading')),
        seller: seller.split('\n')[0].trim().slice(0, 160),
        // Ultimo tentativo: il testo del pulsante, "Aggiungi al carrello dal venditore … con prezzo 243,60 €".
        prices: [...boxes.flatMap((box) => prices.map((selector) => text(box, selector))), button?.getAttribute('aria-label') || ''],
        references: boxes.flatMap((box) => references.map((selector) => text(box, selector))),
        form: form ? { action: form.getAttribute('action'), fields: [...new FormData(form, button).entries()].map(([name, value]) => [name, String(value)]) } : null
      };
    });
    return { valid: cards.length > 0 || Boolean(root.querySelector('#aod-container, #aod-offer-list, #aod-filter')), offers };
  }, { path: fromPanel ? null : offersPath(asin, condition, pageNumber), prices: PRICE_SELECTORS, references: REFERENCE_SELECTORS });
}

/** Invia un modulo letto con readOffers ("Aggiungi al carrello") o readProduct ("Iscriviti"): l'articolo va nel carrello. */
export async function submitOfferForm(page, offerForm) {
  await page.evaluate((data) => {
    window.stop();
    const form = document.createElement('form');
    form.method = 'post';
    form.action = data.action;
    for (const [name, value] of data.fields) {
      const field = document.createElement('input');
      field.type = 'hidden';
      field.name = name;
      field.value = value;
      form.append(field);
    }
    document.body.append(form);
    HTMLFormElement.prototype.submit.call(form);
  }, offerForm);
}

// --- Carrello -------------------------------------------------------------------------------------------

const CART_BUTTON = '[name="proceedToRetailCheckout"]';

function cartInPage({ asin, checkoutButton, totalLabel, subscription }, expired, arrived, readTotals) {
  const button = document.querySelector(checkoutButton);
  if (document.readyState === 'loading' && !expired && !(arrived(document.querySelector('#sc-active-cart')) && button)) return null;
  const lines = [...document.querySelectorAll('#sc-active-cart .sc-list-item')].map((line) => ({
    match: line.dataset.asin ? line.dataset.asin.toUpperCase() === asin : Boolean(line.querySelector(`a[href*="${asin}"]`)),
    quantity: Number(line.dataset.quantity) || 0,
    cents: Math.round(Number(line.dataset.price) * 100) || 0,
    // "Sconto … Iscriviti e risparmia … Consegna ogni 6 mesi"
    subscription: new RegExp(subscription, 'i').test(line.innerText),
    title: String(line.querySelector('.sc-product-title, .a-truncate-full, a[href*="/dp/"] span')?.textContent || '').replace(/\s+/g, ' ').trim()
  }));
  const single = lines.length === 1 && lines[0].match && lines[0].quantity === 1 && Boolean(button?.form);
  if (single) window.stop();
  return { lines, single, totals: readTotals(totalLabel) };
}

/**
 * Legge il carrello (articoli e totale) appena sono arrivati gli articoli e il pulsante per procedere. Se contiene solo
 * l'articolo cercato, in un pezzo (single), il resto della pagina non serve e il caricamento si interrompe.
 */
export async function readCart(page, asin, totalLabel, { timeout = 45000 } = {}) {
  const reader = `(options, expired) => (${cartInPage})(options, expired, ${arrivedInPage}, ${totalsInPage})`;
  return readWhenReady(page, reader, { asin, checkoutButton: CART_BUTTON, totalLabel: totalLabel.source, subscription: SUBSCRIPTION_WORDS.source }, { timeout });
}

// Preme un pulsante del carrello inviando il suo modulo; con line solo dentro quella riga (0 = la prima).
async function pressInCart(page, selector, line) {
  return page.evaluate(([buttonSelector, index]) => {
    const area = index === undefined || index === null ? document : document.querySelectorAll('#sc-active-cart .sc-list-item')[index];
    const button = area?.querySelector(buttonSelector);
    if (!button?.form) return false;
    window.stop();
    HTMLFormElement.prototype.requestSubmit.call(button.form, button);
    return true;
  }, [selector, line]);
}

/** Preme "Procedi all'ordine" nel carrello. Restituisce false se il pulsante non c'è. */
export const submitCart = (page) => pressInCart(page, CART_BUTTON);

/** Sposta una riga del carrello in "Salva per dopo": Amazon ricarica il carrello aggiornato. False se il pulsante non c'è. */
export const saveLineForLater = (page, line) => pressInCart(page, '[name^="submit.save-for-later"], [data-action="save-for-later"] [type="submit"]', line);

/**
 * Scrive 1 nella quantità della prima riga del carrello e preme "Aggiorna". I due comandi sono nascosti nella pagina: la
 * modifica la manda lo script di Amazon, quindi serve la pagina completa. Restituisce false se non ci sono.
 */
export async function setLineQuantityToOne(page) {
  return page.evaluate(() => {
    const line = document.querySelector('#sc-active-cart .sc-list-item');
    const box = line?.querySelector('[name="quantityBox"], select[name^="quantity"]');
    if (!box) return false;
    box.value = '1';
    for (const type of ['input', 'change']) box.dispatchEvent(new Event(type, { bubbles: true }));
    line.querySelector('[data-action="update"]')?.click();
    return true;
  });
}

// --- Totale e checkout ----------------------------------------------------------------------------------

// Testi da cui leggere il totale dell'ordine, dal più al meno affidabile.
function totalsInPage(labelSource) {
  const texts = ['#subtotals-marketplace-table .grand-total-price', '#sc-subtotal-amount-activecart', '#sc-subtotal-amount-buybox', '[data-testid="grand-total"]']
    .map((selector) => document.querySelector(selector)).filter(Boolean).map((element) => String(element.innerText || ''));
  // Importo che segue l'etichetta "Totale ordine"/"Order Total" nell'elemento più piccolo che la contiene. Si scende solo
  // negli elementi che contengono l'etichetta: leggere il testo della pagina elemento per elemento richiede secondi.
  const label = new RegExp(labelSource, 'i');
  let best = null;
  const visit = (parent) => {
    for (const element of parent.children) {
      if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(element.tagName) || !label.test(String(element.textContent || '').replace(/\s+/g, ' '))) continue;
      const text = String(element.innerText || '').trim();
      const match = text && text.length <= 200 ? text.match(label) : null;
      const rest = match ? text.slice(match.index + match[0].length) : '';
      if (/\d/.test(rest) && (!best || text.length < best.length)) best = { length: text.length, rest };
      visit(element);
    }
  };
  if (document.body) visit(document.body);
  if (best) texts.push(best.rest);
  if (texts.some((text) => /\d/.test(text))) return texts;
  // Ultimo tentativo: riga che contiene solo "Totale:"/"Total:" seguita da un importo.
  let bare = '';
  for (const element of document.querySelectorAll('tr, li, .a-row, div')) {
    if (String(element.textContent || '').length > 400) continue;
    const text = String(element.innerText || '').trim();
    if (text.length > 60) continue;
    const match = text.match(/^(?:totale|total|gesamt|totaal|razem|summa)\s*:?\s*\n?\s*(.+)$/i);
    if (match && /\d/.test(match[1])) bare = match[1];
  }
  return bare ? [...texts, bare] : texts;
}

/** Totale mostrato nella pagina (carrello o checkout) in centesimi, null se non riconoscibile. */
export async function readTotalCents(page, currency, label) {
  const texts = await page.evaluate(inPageCall(totalsInPage, JSON.stringify(label.source))).catch(() => []);
  return firstAmount(texts, currency);
}

// options.seen tiene lo stato tra una lettura e l'altra della stessa pagina.
// Frase con cui Amazon dice che la quantità richiesta non è più disponibile, cercata in un testo della pagina. Di un
// avviso breve (whole) si riporta tutto il testo; altrimenti solo la frase trovata e la successiva, senza ciò che la
// precede: accanto, nel checkout, ci sono il nome e l'indirizzo del destinatario.
function goneNoteInPage(text, source, whole) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  const match = source ? flat.match(new RegExp(source, 'i')) : null;
  if (!match) return '';
  return (whole && flat.length <= 220 ? flat : flat.slice(match.index).split(/(?<=[.!?])\s/).slice(0, 2).join(' ')).slice(0, 220);
}

// Avvisi di errore e di avvertimento di Amazon (riquadri e messaggi accanto ai campi).
const PROBLEM_ALERTS = '.a-alert-error, .a-alert-warning, .a-alert-inline-error, .a-alert-inline-warning';

function checkoutInPage(options, expired, readTotals, goneNote) {
  const seen = options.seen;
  const now = Date.now();
  const loaded = document.readyState !== 'loading';
  if (loaded && !seen.loadedAt) seen.loadedAt = now;
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const button = loaded && [...document.querySelectorAll(options.placeOrder)].some(visible);
  const totals = button ? readTotals(options.totalLabel) : [];
  const key = JSON.stringify(totals);
  if (key !== seen.key) {
    seen.key = key;
    seen.since = now;
  }
  const steady = now - seen.since;
  // Pulsante finale presente e totale fermo da mezzo secondo; senza un importo leggibile si aspetta di più.
  const ready = button && steady >= (totals.some((text) => /\d/.test(text)) ? options.settle : options.patience);
  const signIn = /\/ap\/(?:signin|mfa|cvf)|\/signin/i.test(location.pathname);
  // Nel riepilogo (…/spc) il pulsante può comparire dopo qualche secondo; le pagine intermedie hanno già tutto.
  const other = loaded && !button && (signIn || now - seen.loadedAt >= (/\/spc\b/i.test(location.pathname) ? options.patience : options.otherAfter));
  // "La quantità richiesta non è più disponibile": l'articolo è stato venduto nel frattempo e il pulsante finale non
  // arriverà, quindi si risponde subito.
  let gone = '';
  if (loaded && !button && options.gone) {
    for (const element of document.querySelectorAll(options.alerts)) {
      gone = visible(element) ? goneNote(element.innerText, options.gone, true) : '';
      if (gone) break;
    }
  }
  if (!ready && !other && !gone && !expired) return null;
  return {
    button,
    summary: String(document.body?.innerText || ''),
    hasLink: Boolean(document.querySelector(`a[href*="${options.asin}"], [data-asin="${options.asin}"]`)),
    gone
  };
}

/**
 * Aspetta il riepilogo del checkout e lo legge in un colpo solo: pulsante finale visibile (button) e totale fermo da
 * mezzo secondo, cioè che non sta ancora cambiando. Senza pulsante finale risponde dopo qualche secondo a pagina
 * caricata (pagina intermedia, accesso richiesto…) o, al massimo, a tempo scaduto; subito, con il testo in gone, se un
 * avviso di Amazon dice che la quantità richiesta non è più disponibile (gone è l'espressione che riconosce la frase).
 * Se la lettura in pagina dà errore (error), il pulsante finale si aspetta con i comandi normali di Playwright, uno
 * alla volta, per 15 secondi al massimo.
 */
export async function readCheckout(page, { asin, placeOrder, totalLabel, gone, timeout, otherAfter = 3000 }) {
  const reader = `(options, expired) => (${checkoutInPage})(options, expired, ${totalsInPage}, ${goneNoteInPage})`;
  const options = { asin, placeOrder, totalLabel: totalLabel.source, gone: gone?.source || '', alerts: PROBLEM_ALERTS, settle: 500, patience: 10000, otherAfter,
    seen: { loadedAt: 0, key: '', since: 0 } };
  try {
    return (await readWhenReady(page, reader, options, { timeout, pause: 200 })) || { button: false, summary: '', hasLink: false, gone: '' };
  } catch (error) {
    // Senza questo ripiego la risposta sarebbe un "nessun pulsante" immediato, a pagina non ancora arrivata.
    const count = (selector) => page.locator(selector).count().catch(() => 0);
    const button = await page.locator(placeOrder).filter({ visible: true }).first().waitFor({ state: 'visible', timeout: Math.min(timeout, 15000) }).then(() => true, () => false);
    // Il totale può cambiare ancora per un istante dopo la comparsa del pulsante.
    if (button) await page.waitForTimeout(500).catch(() => {});
    return {
      button,
      summary: await page.locator('body').innerText({ timeout: 5000 }).catch(() => ''),
      hasLink: await count(`a[href*="${asin}"], [data-asin="${asin}"]`) > 0,
      gone: '',
      error: String(error.message).split('\n')[0].slice(0, 160)
    };
  }
}

// --- Pagina inattesa ------------------------------------------------------------------------------------

// Solo testi dell'interfaccia di Amazon (titolo, intestazione, avvisi, pulsanti): il resto di una pagina del checkout
// contiene nome, indirizzo e carta, che nel registro non devono finire.
function shownInPage({ placeOrder, robot, gone, alerts }, goneNote) {
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const clean = (value, length) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, length);
  const all = (selector) => [...document.querySelectorAll(selector)];
  const collect = (elements, most, read) => {
    const list = [];
    for (const element of elements) {
      const text = list.length < most && visible(element) ? read(element) : '';
      if (text && !list.includes(text)) list.push(text);
    }
    return list;
  };
  // Ogni pulsante una volta sola (quelli di Amazon hanno il comando vero dentro un contenitore), prima i principali.
  const buttons = all('.a-button, button, input[type="submit"], input[type="button"], a.a-button-text')
    .filter((element) => !element.parentElement?.closest('.a-button, button'));
  const label = (element) => {
    const text = clean(element.matches('input') ? element.value || element.getAttribute('aria-label') : element.innerText || element.getAttribute('aria-label'), 40);
    return text && element.matches('.a-button-disabled, :disabled') ? `${text} (disattivato)` : text;
  };
  const finals = all(placeOrder);
  const body = String(document.body?.innerText || '');
  const cart = Boolean(document.querySelector('#sc-active-cart'));
  // Fuori dal carrello solo errori e avvertimenti: un avviso informativo del checkout può riportare l'indirizzo.
  const serious = all(alerts);
  const goneAlert = serious.filter(visible).map((element) => goneNote(element.innerText, gone, true)).find(Boolean);
  return {
    path: location.pathname,
    title: clean(document.title, 80),
    heading: collect(all('h1'), 1, (element) => clean(element.innerText, 80))[0] || '',
    alerts: collect(cart ? [...serious, ...all('.a-alert')] : serious, 2, (element) => clean(element.innerText, 160)),
    buttons: collect([...buttons.filter((element) => element.matches('.a-button-primary')), ...buttons], 6, label),
    cart,
    captcha: Boolean(document.querySelector('#captchacharacters')),
    robot: Boolean(document.querySelector('form[action*="validateCaptcha"]')) || (body.length < 600 && new RegExp(robot, 'i').test(body)),
    hiddenFinal: finals.length > 0 && !finals.some(visible),
    loading: document.readyState !== 'complete',
    gone: goneAlert || goneNote(body, gone, false)
  };
}

/**
 * Che cosa mostra la pagina aperta, per spiegare nel registro perché il bot si è fermato: indirizzo, titolo, intestazione,
 * avvisi e pulsanti visibili (heading, alerts, buttons), più i casi già noti: carrello (cart), controllo anti-robot
 * (robot, captcha), pulsante finale presente ma non visibile (hiddenFinal), pagina non ancora arrivata per intero
 * (loading), frase di Amazon sulla quantità non più disponibile (gone). Null se la pagina non si lascia leggere.
 */
export async function readShownPage(page, { placeOrder, robot, gone }) {
  // Serve solo al messaggio dello stop: se la pagina non risponde entro 5 secondi si rinuncia alla descrizione.
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(resolve, 5000, null); });
  const options = { placeOrder, robot: robot.source, gone: gone?.source || '', alerts: PROBLEM_ALERTS };
  const read = page.evaluate(inPageCall(shownInPage, JSON.stringify(options), goneNoteInPage)).catch(() => null);
  return Promise.race([read, late]).finally(() => clearTimeout(timer));
}
