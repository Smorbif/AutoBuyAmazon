import { extractMarketplaceMinor } from './common.mjs';

// "Ottime notizie: il prezzo Nuovo su amazon.it per '…' è cambiato": Keepa lo invia quando il prezzo
// cambia di nuovo restando sotto la soglia desiderata.
const CHANGED = /^\s*(?:ottime notizie|great news|gute nachrichten|bonne nouvelle|buenas noticias|goed nieuws|goda nyheter|dobra wiadomo)[\s\S]*(?:è cambiato|has changed|hat sich ge[aä]ndert|a chang[eé]|ha cambiado|is gewijzigd|har [aä]ndrats|zmieni)/i;
// Anche le varianti "ha raggiunto nuovamente il prezzo che desideri", "has reached your desired price again", ecc.
const REACHED = /raggiunto(?:\s+\S+){0,3}?\s+il prezzo che desideri|reached(?:\s+\S+){0,3}?\s+your desired price|gew[uü]nschten preis(?:\s+\S+){0,2}?\s+erreicht|atteint(?:\s+\S+){0,3}?\s+le prix souhait[eé]|alcanza(?:do|r)(?:\s+\S+){0,3}?\s+el precio deseado|gewenste prijs(?:\s+\S+){0,2}?\s+bereikt|n[aå]tt ditt [oö]nskade pris/i;

export function keepaAlertKind(text) {
  if (REACHED.test(text)) return 'reached';
  if (CHANGED.test(text)) return 'changed';
  return null;
}

export function parseKeepaAlert(text, expectedCurrency = null) {
  if (!keepaAlertKind(text)) return null;
  const label = text.match(/(?:prezzo attuale|current price|aktueller preis|prix actuel|precio actual|huidige prijs|aktuellt pris|aktuell pris|aktualna cena)\s*:?\s*/i);
  if (!label) return null;
  const tail = text.slice(label.index + label[0].length, label.index + label[0].length + 70);
  const priceMatch = tail.match(/(?:€|zł|PLN|kr|SEK)\s*[\d][\d\s.,]*|[\d][\d\s.,]*\s*(?:€|zł|PLN|kr|SEK)/i);
  if (!priceMatch) return null;
  const symbol = priceMatch[0].match(/€|zł|PLN|kr|SEK/i)?.[0] || '';
  const currency = /zł|PLN/i.test(symbol) ? 'PLN' : /kr|SEK/i.test(symbol) ? 'SEK' : 'EUR';
  if (expectedCurrency && currency !== expectedCurrency) return null;
  const cents = extractMarketplaceMinor(priceMatch[0], currency);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export function isKeepaAlertMessage(message) {
  return Boolean(message && !message.out && !message.fwdFrom && message.senderId &&
    parseKeepaAlert(String(message.message || '')) !== null);
}