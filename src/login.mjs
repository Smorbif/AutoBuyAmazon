import { chromium } from 'playwright';
import { settings, amazonBaseUrl, normalizeAmazonMarketplaceHost, recordAmazonMarket } from './common.mjs';

// Marketplace su cui fare l'accesso: argomento da riga di comando, altrimenti quello principale.
const loginHost = normalizeAmazonMarketplaceHost(process.argv[2]) || settings.amazonHost;
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import readline from 'node:readline/promises';

await mkdir(settings.profileDir, { recursive: true });
await mkdir(settings.dataDir, { recursive: true });
const context = await chromium.launchPersistentContext(settings.profileDir, {
  headless: false,
  viewport: { width: 1440, height: 1000 }
});

const page = context.pages()[0] || await context.newPage();
const prompt = readline.createInterface({ input: process.stdin, output: process.stdout });
let done = false;
let checking = false;
let browserClosed = false;
let pollTimer;
let resolveClosed;
const contextClosed = new Promise((resolve) => { resolveClosed = resolve; });
context.once('close', () => {
  browserClosed = true;
  resolveClosed();
});

// Per rinnovare anche l'accesso valido per il checkout si apre la pagina "Accesso e sicurezza":
// Amazon chiede la password se l'ultima conferma è troppo vecchia. La finestra si chiude solo
// quando quella pagina è stata raggiunta, non appena compare il saluto in alto.
const SECURITY_URL = `${amazonBaseUrl(loginHost)}/gp/css/account/info/view.html?ie=UTF8`;
const AUTH_PATH = /\/ap\/(?:signin|mfa|cvf|challenge|accountfixup|forgotpassword|dcq)|\/ax\/claim|\/ap\/uedata|\/errors\/validateCaptcha/i;
const SECURITY_PATH = /\/ap\/cnep|\/gp\/css\/account\/info|\/ax\/account\/manage|\/account\/(?:info|security)/i;
let securityRedirects = 0;

async function readStoredName() {
  try {
    return JSON.parse(await readFile(`${settings.dataDir}/amazon-account.json`, 'utf8')).displayName || '';
  } catch {
    return '';
  }
}

async function detectAmazonAccount() {
  if (done || checking || browserClosed || page.isClosed()) return false;
  checking = true;
  try {
    const url = page.url();
    let host = '';
    try { host = new URL(url).hostname; } catch {}
    if (host !== loginHost || AUTH_PATH.test(url)) return false; // accesso o verifica in corso

    if (!SECURITY_PATH.test(url)) {
      // L'utente è altrove (es. home dopo il login): torna alla pagina di sicurezza, al massimo qualche volta.
      if (securityRedirects < 3 && !/^about:blank$/.test(url)) {
        securityRedirects += 1;
        await page.goto(SECURITY_URL, { waitUntil: 'domcontentloaded' }).catch(() => {});
      }
      return false;
    }

    const greeting = await page.locator('#nav-link-accountList-nav-line-1').first().innerText({ timeout: 1500 }).catch(() => '');
    let displayName = greeting.trim().replace(/^(?:ciao|hello|hallo|bonjour|hola)\s*[,!:\-]?\s*/i, '').trim();
    if (!displayName || /^(?:accedi|sign\s*in|account|anmelden|se\s*connecter|iniciar\s*sesi[oó]n)/i.test(displayName)) {
      displayName = await readStoredName() || 'account Amazon';
    }

    const confirmedAt = new Date().toISOString();
    await writeFile(`${settings.dataDir}/amazon-account.json`, JSON.stringify({ displayName, confirmedAt }, null, 2), 'utf8');
    await writeFile(`${settings.dataDir}/amazon-login.ok`, confirmedAt, 'utf8');
    await recordAmazonMarket(loginHost, displayName);
    done = true;
    clearInterval(pollTimer);
    prompt.close();
    console.log(`Amazon (${loginHost.replace(/^www\./, '')}) collegato all’account ${displayName}, accesso confermato anche per gli acquisti.`);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await context.close().catch(() => {});
    return true;
  } finally {
    checking = false;
  }
}

try {
  await page.goto(SECURITY_URL, { waitUntil: 'domcontentloaded' });
} catch (error) {
  if (!browserClosed) throw error;
}

if (!browserClosed) {
  console.log(`Amazon ${loginHost.replace(/^www\./, '')}: se richiesto, inserisci la password (e il codice di verifica) e spunta "Resta connesso". La finestra si chiude da sola quando compare la pagina "Accesso e sicurezza".`);
  pollTimer = setInterval(() => {
    detectAmazonAccount().catch((error) => console.error(`Verifica Amazon: ${error.message}`));
  }, 1500);
  await detectAmazonAccount();
}

async function waitForManualVerification() {
  while (!done && !browserClosed) {
    await prompt.question('Premi Conferma nel pannello per controllare subito, oppure completa l’accesso nella finestra Amazon.\n');
    if (done || browserClosed) break;
    const detected = await detectAmazonAccount();
    if (!detected && !done && !browserClosed) {
      console.log('Amazon non mostra ancora un account connesso. Completa l’accesso; il controllo automatico continua.');
    }
  }
}

if (!done && !browserClosed) {
  const inputTask = waitForManualVerification().catch((error) => {
    if (!browserClosed && !done) console.error(`Verifica Amazon: ${error.message}`);
  });
  await Promise.race([contextClosed, inputTask]);
}

clearInterval(pollTimer);
prompt.close();
if (browserClosed && !done) {
  console.log('Finestra Amazon chiusa prima della verifica. Premi di nuovo Verifica account per controllare la sessione salvata.');
  process.exitCode = 1;
}
