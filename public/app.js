const $ = (selector) => document.querySelector(selector);
const translations = {
  it: {
    documentTitle: 'Keepa Buyer — Pannello', brandSubtitle: 'Amazon Europa · Resale', mainNavigation: 'Navigazione principale',
    navOverview: 'Panoramica', navSetup: 'Configurazione', navActivity: 'Attività', navAccounts: 'Account', navControl: 'Controllo', sectionSetup: 'Configurazione', sectionSetupDesc: 'Fonte degli avvisi Keepa, prezzi, spedizione e protezioni applicate a ogni ordine.', sectionAccounts: 'Account collegati', sectionAccountsDesc: 'Telegram o sito Keepa per ricevere gli avvisi, Amazon per acquistare.', sectionControl: 'Controllo', sectionControlDesc: 'Avvia o ferma il monitoraggio e abilita gli acquisti automatici.', sectionActivity: 'Attività', sectionActivityDesc: 'Gli avvisi ricevuti, l’esito di ogni ordine e il registro del sistema.', localProcessing: 'Elaborazione locale',
    breadcrumbAutomation: 'Automazioni', breadcrumbKeepa: 'Acquisto Keepa', refreshStatus: 'Aggiorna stato', refreshDone: 'Stato aggiornato alle {time}.',
    heroEyebrow: 'MONITORAGGIO PREZZI', heroTitle: 'Pronto a cogliere<br>un’offerta <em>Resale</em>.',
    heroDescription: 'Scegli Telegram oppure il sito Keepa come fonte degli avvisi e collega il tuo account Amazon. Il programma segue il marketplace indicato dal link dell’avviso e applica i limiti impostati.',
    serviceStatus: 'Stato servizi', amazonEuropeLabel: 'AMAZON EUROPA', monitorStatusHint: 'Attiva gli acquisti automatici con il pulsante qui sotto',
    preferencesEyebrow: 'PREFERENZE', purchaseRules: 'Regole d’acquisto', savedOnDevice: 'Salvate sul dispositivo',
    configIntro: 'Keepa decide quando avvisarti in base al prezzo e alla tipologia che hai tracciato. Qui imposti la sorgente e i collegamenti necessari.',
    notificationSource: 'Fonte degli avvisi Keepa', telegramSource: 'Telegram · messaggi Keepa', keepaWebSource: 'Sito Keepa · Notifiche recenti',
    keepaSourceHelp: 'Usa il tuo accesso al sito Keepa nel browser. Non serve l’API Keepa; la sessione viene salvata in locale.',
    telegramApiIdLabel: 'api_id Telegram', telegramApiHashLabel: 'api_hash Telegram', configuredLeaveBlank: 'Già configurato, lascia vuoto per mantenerlo',
    senderIdLabel: 'ID mittente Keepa su Telegram', autoDetected: 'rilevato automaticamente', senderPlaceholder: 'Verrà rilevato dalla cronologia o dal prossimo avviso',
    senderAutoHelp: 'Legge fino a 50 messaggi nelle chat Keepa e usa la ricerca Telegram come ripiego. Se trova più mittenti non ne sceglie uno; senza corrispondenze apprende il primo avviso valido in modalità prova.',
    privacyNote: 'Sessioni e configurazione restano sul PC o server che ospita il programma.', saveConfiguration: 'Salva configurazione',
    protectionEyebrow: 'PROTEZIONI', activeLimits: 'Limiti attivi', marketplaceLimit: 'Marketplace europeo',
    marketplaceLimitDetail: 'Segue il link dell’avviso; Regno Unito escluso', maxPrice: 'Prezzo massimo', maxPriceDetail: 'L’articolo non supera il prezzo nell’avviso Keepa', toleranceTitle: 'Tolleranza sul prezzo dell’articolo', snsTitle: 'Iscriviti e risparmia se costa meno', snsDetail: 'Solo per l’offerta in evidenza; frequenza 6 mesi. L’abbonamento resta attivo: annullalo tu da Account › Iscriviti e risparmia. I coupon della pagina vengono sempre attivati e confrontati.', videoTitle: 'Registra un video di ogni acquisto', videoDetail: 'Una foto della pagina al secondo, dall’avviso alla fine dell’ordine, con i passaggi del bot: “Guarda il video” sotto l’avviso. Rallenta un po’ gli acquisti. Video e schermate si cancellano 10 giorni dopo l’acquisto.', shippingTitle: 'Spedizione massima accettata', shippingSaving: '% del risparmio (sconto)', ofSaving: '% risparmio', ofItem: '% articolo', shippingCap: 'Mai oltre', shippingPercent: '% del prezzo dell’articolo', shippingFixed: 'Importo fisso', save: 'Salva',
    keepaCondition: 'Tipologia Keepa', keepaConditionDetail: 'Stessa condizione dell’avviso (nuovo, usato, Warehouse…)', checkedCart: 'Carrello controllato',
    checkedCartDetail: 'Un solo articolo per ordine',
    orderNotice: 'Ogni avviso Keepa valido avvia il controllo dell’ASIN sul marketplace indicato dal link. Il totale non può superare il prezzo dell’articolo più la spedizione massima impostata; viene scelta solo un’offerta nella condizione indicata dall’avviso Keepa (nuovo, Amazon, usato e grado, Warehouse, ricondizionato).',
    connectionsEyebrow: 'COLLEGAMENTI', connectAccounts: 'Accedi ai tuoi account', initialAccess: 'Accesso iniziale e verifica',
    telegramCardTitle: 'Collega Telegram', telegramConnectedTitle: 'Account Telegram', telegramCardDescription: 'Accedi una volta per permettere al programma di leggere gli avvisi Keepa.',
    keepaCardTitle: 'Collega il sito Keepa', keepaConnectedTitle: 'Account Keepa', keepaCardDescription: 'Accedi nel browser che si apre, poi conferma nel pannello. Il programma controlla “Notifiche recenti”.',
    amazonCardTitle: 'Accedi ad Amazon Europa', amazonConnectedTitle: 'Account Amazon', amazonCardDescription: 'La sessione Amazon viene rilevata automaticamente; accedi solo se richiesto. Ogni ordine segue il marketplace del link Keepa.',
    interactiveValuePlaceholder: 'Inserisci il valore richiesto', send: 'Invia', enter: 'Invio', cancel: 'Annulla',
    controlEyebrow: 'CONTROLLO', startMonitoring: 'Avvia il monitoraggio', startMonitoringButton: 'Avvia monitoraggio', stopMonitoring: 'Ferma',
    enableAutoBuy: 'Abilita acquisto automatico', disableAutoBuy: 'Disattiva acquisto', latestEvents: 'ULTIMI EVENTI',
    processedAlerts: 'Avvisi elaborati', noAlerts: 'Nessun avviso elaborato', alertsWillAppear: 'Gli eventi appariranno qui quando arriva una notifica Keepa.',
    systemStatus: 'STATO DEL SISTEMA', activityLog: 'Registro attività', clear: 'Pulisci', waitingActivity: 'In attesa di attività…',
    footerProduct: 'Keepa Buyer · Amazon Europa', footerPrivacy: 'Password e dati carta non vengono inviati al webhook.', warning: 'ATTENZIONE',
    confirmAutoBuyTitle: 'Abilitare gli acquisti automatici?',
    confirmAutoBuyDescription: 'Ogni nuova notifica Keepa valida può inviare un ordine usando indirizzo e pagamento selezionati su Amazon. Il programma sceglie solo offerte nella condizione indicata dall’avviso Keepa e non ripete gli avvisi già elaborati.',
    confirmAutoBuyNote: 'Prima di attivare, controlla offerta, account Amazon, prezzo massimo e metodo di pagamento.',
    confirmEnablePurchases: 'Abilita acquisti', switchToEnglish: 'Passa all’inglese', switchToItalian: 'Passa all’italiano',
    credentialsReady: 'Credenziali Telegram configurate', credentialsMissing: 'Credenziali Telegram da inserire',
    credentialsDetailReady: 'api_id e api_hash sono salvati in locale.', credentialsDetailMissing: 'Inserisci api_id e api_hash per collegare Telegram.',
    edit: 'Modifica', insert: 'Inserisci', undo: 'Annulla', connected: 'Connesso', notConnected: 'Non connesso',
    accessRequired: 'Accesso richiesto', verificationRequired: 'Verifica richiesta', setupRequired: 'Da configurare', accountNotVerified: 'Account non verificato',
    verifyAccount: 'Verifica account', linkTelegram: 'Collega Telegram', loginKeepa: 'Accedi al sito Keepa', loginAmazon: 'Accedi ad Amazon', marketConnected: '{market}: collegato come {account}. Premi per verificare di nuovo.', marketNotConnected: '{market}: non collegato. Premi per accedere.',
    sourceTelegramLabel: 'TELEGRAM', sourceKeepaLabel: 'SITO KEEPA', sourceTelegramName: 'Telegram', sourceKeepaName: 'il sito Keepa',
    telegramSessionNotConnected: 'Sessione non collegata', telegramSessionNeedsVerification: 'Sessione presente · identità da verificare',
    telegramConnected: '✓ Connesso: {account}', amazonConnected: '✓ Connesso: {account}', keepaConnected: '✓ Connesso: {account}',
    sessionFoundVerify: 'Sessione trovata · premi Verifica account', amazonCheckingBadge: 'Verifica automatica in corso…', amazonCheckingDescription: 'Completa l’accesso nella finestra Amazon; il pannello riconosce e salva l’account automaticamente.', monitorStopped: 'Fermo',
    monitorRunningOrders: 'In funzione · ordini attivi', monitorRunningTest: 'In funzione · prova',
    monitorBadgeRunning: 'IN FUNZIONE', monitorBadgeStopped: 'FERMO', autoBuyActive: 'Acquisto automatico attivo',
    autoBuyInactive: 'Acquisto automatico disattivato',
    monitorOrdersDescription: 'Il monitoraggio legge gli avvisi tramite {source} e può inviare ordini entro i limiti configurati. Eventi e risultati appariranno qui.',
    monitorTestDescription: 'Il monitoraggio legge gli avvisi tramite {source} e controlla le offerte senza inviare ordini. Eventi e risultati appariranno qui.',
    telegramInProgress: 'Telegram in corso…', keepaInProgress: 'Keepa in corso…', amazonInProgress: 'Verifica Amazon…', retryAmazon: 'Riprova verifica', amazonRetryStarted: 'Verifica Amazon riavviata.',
    telegramLoginTitle: 'Collegamento Telegram', keepaLoginTitle: 'Accesso al sito Keepa', amazonLoginTitle: 'Accesso ad Amazon',
    accountLoginTitle: 'Collegamento account', followInstructions: 'Segui il passaggio di accesso e invia qui il valore richiesto.',
    confirmWithoutValue: 'Non serve scrivere nulla: premi “Conferma”', localValueNotice: 'Il valore viene inviato solo al processo locale', confirm: 'Conferma',
    savedConfiguration: 'Configurazione salvata sul dispositivo.',
    loginAlreadyRunning: '{source} è già in corso: completa il passaggio nel browser e premi Conferma.', telegramLoginStarted: 'Accesso Telegram avviato.',
    loginWindowOpened: 'Finestra di accesso {source} aperta.', loginWaiting: '{source} è già in attesa: completa il login e premi Conferma, oppure Annulla per ripartire.',
    panelUnavailable: 'Pannello non raggiungibile: {message}', monitoringStarted: 'Monitoraggio Keepa avviato.',
    monitoringStopRequested: 'Arresto del monitoraggio richiesto.', autoBuyEnabled: 'Acquisto automatico abilitato.', autoBuyDisabled: 'Acquisto automatico disattivato.',
    eventProduct: 'Prodotto', eventWaiting: 'in attesa', eventQueued: 'In coda', eventProcessing: 'In elaborazione', eventDryRun: 'Prova', eventOrdered: 'Ordinato', eventPaymentDeclined: 'Ordine creato · da pagare', eventOrderUnconfirmed: 'Ordine inviato · da verificare', eventStopped: 'Fermato'
  },
  en: {
    documentTitle: 'Keepa Buyer — Dashboard', brandSubtitle: 'Amazon Europe · Resale', mainNavigation: 'Main navigation',
    navOverview: 'Overview', navSetup: 'Setup', navActivity: 'Activity', navAccounts: 'Accounts', navControl: 'Control', sectionSetup: 'Setup', sectionSetupDesc: 'Keepa alert source, prices, shipping and the safeguards applied to every order.', sectionAccounts: 'Connected accounts', sectionAccountsDesc: 'Telegram or the Keepa website to receive alerts, Amazon to buy.', sectionControl: 'Control', sectionControlDesc: 'Start or stop monitoring and enable automatic purchases.', sectionActivity: 'Activity', sectionActivityDesc: 'Received alerts, the outcome of each order and the system log.', localProcessing: 'Local processing',
    breadcrumbAutomation: 'Automations', breadcrumbKeepa: 'Keepa purchasing', refreshStatus: 'Refresh status', refreshDone: 'Status refreshed at {time}.',
    heroEyebrow: 'PRICE MONITORING', heroTitle: 'Ready to catch<br>a <em>Resale</em> deal.',
    heroDescription: 'Choose Telegram or the Keepa website for alerts and connect your Amazon account. The program follows the marketplace in the alert link and applies your limits.',
    serviceStatus: 'Service status', amazonEuropeLabel: 'AMAZON EUROPE', monitorStatusHint: 'Enable automatic purchases with the button below',
    preferencesEyebrow: 'PREFERENCES', purchaseRules: 'Purchase rules', savedOnDevice: 'Saved on this device',
    configIntro: 'Keepa decides when to alert you based on the price and condition you track. Choose the alert source and configure the required connections here.',
    notificationSource: 'Keepa alert source', telegramSource: 'Telegram · Keepa messages', keepaWebSource: 'Keepa website · Recent notifications',
    keepaSourceHelp: 'Use your Keepa website login in the browser. No Keepa API is needed; the session is stored locally.',
    telegramApiIdLabel: 'Telegram api_id', telegramApiHashLabel: 'Telegram api_hash', configuredLeaveBlank: 'Already configured; leave blank to keep it',
    senderIdLabel: 'Keepa sender ID on Telegram', autoDetected: 'detected automatically', senderPlaceholder: 'Detected from message history or the next alert',
    senderAutoHelp: 'Checks up to 50 messages in Keepa chats, then falls back to Telegram search. It will not choose if multiple senders match; otherwise it learns from the first valid alert in test mode.',
    privacyNote: 'Sessions and settings stay on the PC or server running the program.', saveConfiguration: 'Save settings',
    protectionEyebrow: 'SAFEGUARDS', activeLimits: 'Active limits', marketplaceLimit: 'European marketplace',
    marketplaceLimitDetail: 'Follows the alert link; United Kingdom excluded', maxPrice: 'Maximum price', maxPriceDetail: 'The item never exceeds the Keepa alert price', toleranceTitle: 'Tolerance on the item price', snsTitle: 'Subscribe & Save when cheaper', snsDetail: 'Featured offer only; every 6 months. The subscription stays active: cancel it yourself from Account › Subscribe & Save.', videoTitle: 'Record a video of every purchase', videoDetail: 'One snapshot of the page per second, from the alert to the end of the order, with the bot’s steps: “Watch the video” under the alert. Slows purchases down a little. Videos and screenshots are deleted 10 days after the purchase.', shippingTitle: 'Maximum shipping accepted', shippingSaving: '% of the saving (discount)', ofSaving: '% saving', ofItem: '% item', shippingCap: 'Never above', shippingPercent: '% of the item price', shippingFixed: 'Fixed amount', save: 'Save',
    keepaCondition: 'Keepa condition', keepaConditionDetail: 'Same condition as the alert (new, used, Warehouse…)', checkedCart: 'Cart verification', checkedCartDetail: 'One item per order',
    orderNotice: 'Each valid Keepa alert starts an ASIN check on the marketplace in its link. The order total cannot exceed the item price plus the maximum shipping set above; only an offer in the condition stated by the Keepa alert is chosen (new, Amazon, used and grade, Warehouse, refurbished).',
    connectionsEyebrow: 'CONNECTIONS', connectAccounts: 'Connect your accounts', initialAccess: 'Initial sign-in and verification',
    telegramCardTitle: 'Connect Telegram', telegramConnectedTitle: 'Telegram account', telegramCardDescription: 'Sign in once to let the program read Keepa alerts.',
    keepaCardTitle: 'Connect the Keepa website', keepaConnectedTitle: 'Keepa account', keepaCardDescription: 'Sign in in the browser that opens, then confirm in the dashboard. The program checks “Recent notifications”.',
    amazonCardTitle: 'Sign in to Amazon Europe', amazonConnectedTitle: 'Amazon account', amazonCardDescription: 'Amazon sessions are detected automatically; sign in only if asked. Each order follows the marketplace in its Keepa link.',
    interactiveValuePlaceholder: 'Enter the requested value', send: 'Send', enter: 'Enter', cancel: 'Cancel',
    controlEyebrow: 'CONTROL', startMonitoring: 'Start monitoring', startMonitoringButton: 'Start monitoring', stopMonitoring: 'Stop',
    enableAutoBuy: 'Enable automatic purchasing', disableAutoBuy: 'Disable purchasing', latestEvents: 'LATEST EVENTS',
    processedAlerts: 'Processed alerts', noAlerts: 'No alerts processed', alertsWillAppear: 'Events will appear here when a Keepa notification arrives.',
    systemStatus: 'SYSTEM STATUS', activityLog: 'Activity log', clear: 'Clear', waitingActivity: 'Waiting for activity…',
    footerProduct: 'Keepa Buyer · Amazon Europe', footerPrivacy: 'Passwords and card details are not sent to the webhook.', warning: 'WARNING',
    confirmAutoBuyTitle: 'Enable automatic purchases?',
    confirmAutoBuyDescription: 'Each new valid Keepa alert can submit an order using the address and payment method selected on Amazon. The program only picks offers in the condition stated by the Keepa alert, and it does not repeat alerts already processed.',
    confirmAutoBuyNote: 'Before enabling, check the offer, Amazon account, maximum price and payment method.',
    confirmEnablePurchases: 'Enable purchases', switchToEnglish: 'Switch to English', switchToItalian: 'Switch to Italian',
    credentialsReady: 'Telegram credentials configured', credentialsMissing: 'Telegram credentials required',
    credentialsDetailReady: 'api_id and api_hash are stored locally.', credentialsDetailMissing: 'Enter api_id and api_hash to connect Telegram.',
    edit: 'Edit', insert: 'Add', undo: 'Cancel', connected: 'Connected', notConnected: 'Not connected',
    accessRequired: 'Sign-in required', verificationRequired: 'Verification required', setupRequired: 'Setup required', accountNotVerified: 'Account not verified',
    verifyAccount: 'Verify account', linkTelegram: 'Connect Telegram', loginKeepa: 'Sign in to Keepa', loginAmazon: 'Sign in to Amazon', marketConnected: '{market}: connected as {account}. Press to verify again.', marketNotConnected: '{market}: not connected. Press to sign in.',
    sourceTelegramLabel: 'TELEGRAM', sourceKeepaLabel: 'KEEPA WEBSITE', sourceTelegramName: 'Telegram', sourceKeepaName: 'the Keepa website',
    telegramSessionNotConnected: 'Session not connected', telegramSessionNeedsVerification: 'Session found · identity not verified',
    telegramConnected: '✓ Connected: {account}', amazonConnected: '✓ Connected: {account}', keepaConnected: '✓ Connected: {account}',
    sessionFoundVerify: 'Session found · press Verify account', amazonCheckingBadge: 'Automatic verification in progress…', amazonCheckingDescription: 'Finish signing in in the Amazon window; the dashboard will detect and save the account automatically.', monitorStopped: 'Stopped',
    monitorRunningOrders: 'Running · orders enabled', monitorRunningTest: 'Running · test mode',
    monitorBadgeRunning: 'RUNNING', monitorBadgeStopped: 'STOPPED', autoBuyActive: 'Automatic purchasing enabled',
    autoBuyInactive: 'Automatic purchasing disabled',
    monitorOrdersDescription: 'Monitoring reads alerts from {source} and can submit orders within your configured limits. Events and results will appear here.',
    monitorTestDescription: 'Monitoring reads alerts from {source} and checks offers without submitting orders. Events and results will appear here.',
    telegramInProgress: 'Telegram in progress…', keepaInProgress: 'Keepa in progress…', amazonInProgress: 'Checking Amazon…', retryAmazon: 'Retry verification', amazonRetryStarted: 'Amazon verification restarted.',
    telegramLoginTitle: 'Telegram sign-in', keepaLoginTitle: 'Keepa website sign-in', amazonLoginTitle: 'Amazon sign-in',
    accountLoginTitle: 'Account connection', followInstructions: 'Follow the sign-in step and enter the requested value here.',
    confirmWithoutValue: 'Nothing to type: press “Confirm”', localValueNotice: 'This value is sent only to the local process', confirm: 'Confirm',
    savedConfiguration: 'Settings saved on this device.', loginAlreadyRunning: '{source} is already in progress: finish the step in the browser and press Confirm.',
    telegramLoginStarted: 'Telegram sign-in started.', loginWindowOpened: '{source} sign-in window opened.',
    loginWaiting: '{source} is already waiting: finish sign-in and press Confirm, or Cancel to start over.',
    panelUnavailable: 'Dashboard unavailable: {message}', monitoringStarted: 'Keepa monitoring started.',
    monitoringStopRequested: 'Monitoring stop requested.', autoBuyEnabled: 'Automatic purchasing enabled.', autoBuyDisabled: 'Automatic purchasing disabled.',
    eventProduct: 'Product', eventWaiting: 'waiting', eventQueued: 'Queued', eventProcessing: 'Processing', eventDryRun: 'Test', eventOrdered: 'Ordered', eventPaymentDeclined: 'Order created · to be paid', eventOrderUnconfirmed: 'Order sent · to verify', eventStopped: 'Stopped'
  }
};
let currentLanguage = localStorage.getItem('keepa-buyer-language') === 'en' ? 'en' : 'it';
const tr = (key, values = {}) => (translations[currentLanguage][key] || translations.it[key] || key)
  .replace(/\{(\w+)\}/g, (_, name) => values[name] ?? '');

function applyLanguage(language) {
  currentLanguage = language === 'en' ? 'en' : 'it';
  localStorage.setItem('keepa-buyer-language', currentLanguage);
  document.documentElement.lang = currentLanguage;
  for (const element of document.querySelectorAll('[data-i18n]')) element.textContent = tr(element.dataset.i18n);
  for (const element of document.querySelectorAll('[data-i18n-html]')) element.innerHTML = tr(element.dataset.i18nHtml);
  for (const element of document.querySelectorAll('[data-i18n-placeholder]')) element.placeholder = tr(element.dataset.i18nPlaceholder);
  for (const element of document.querySelectorAll('[data-i18n-aria]')) element.setAttribute('aria-label', tr(element.dataset.i18nAria));
  for (const element of document.querySelectorAll('[data-i18n-title]')) element.title = tr(element.dataset.i18nTitle);
  const flag = currentLanguage === 'it' ? '🇬🇧' : '🇮🇹';
  $('#languageToggle').innerHTML = `<span class="language-flag" aria-hidden="true">${flag}</span><span id="languageToggleLabel">${currentLanguage === 'it' ? 'EN' : 'IT'}</span>`;
  $('#languageToggle').setAttribute('aria-label', tr(currentLanguage === 'it' ? 'switchToEnglish' : 'switchToItalian'));
  document.title = tr('documentTitle');
  updateSourceChoice();
  updateTelegramCredentials(latestConfig);
}

const toast = $('#toast');
let toastTimer;
let configDirty = false;
let latestActivity = [];
let latestInteractiveKind = null;
let hiddenThrough = '';
let telegramCredentialsEditorOpen = false;
let latestConfig = { notificationSource: 'telegram', telegramApiIdSet: false, telegramApiHashSet: false, keepaSenderId: '' };

function showToast(message, error = false) {
  toast.textContent = message;
  toast.style.background = error ? '#8d413a' : '#1c2e39';
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3200);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) }
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `${currentLanguage === 'it' ? 'Errore' : 'Error'} ${response.status}`);
  return result;
}

function setDot(selector, connected) {
  $(selector).classList.toggle('online', Boolean(connected));
}

function setValueUnlessEditing(selector, value) {
  const input = $(selector);
  if (document.activeElement !== input) input.value = value;
}

function updateConfigDirty() {
  configDirty = $('#notificationSource').value !== (latestConfig.notificationSource || 'telegram') ||
    $('#senderId').value.trim() !== (latestConfig.keepaSenderId || '') ||
    Boolean($('#telegramApiId').value.trim()) || Boolean($('#telegramApiHash').value.trim());
}

function telegramAccountText(account) {
  if (!account) return '';
  const name = [account.firstName, account.lastName].filter(Boolean).join(' ');
  const handle = account.username ? `@${account.username}` : `ID ${account.id}`;
  return [name, handle].filter(Boolean).join(' · ');
}

function eventCurrency(event) {
  if (event.currency) return event.currency;
  const host = String(event.marketplaceHost || '');
  return host.endsWith('.pl') ? 'PLN' : host.endsWith('.se') ? 'SEK' : 'EUR';
}

function formatMoney(cents, event) {
  if (!cents) return '';
  const locale = currentLanguage === 'it' ? 'it-IT' : 'en-GB';
  return new Intl.NumberFormat(locale, { style: 'currency', currency: eventCurrency(event) }).format(cents / 100);
}

function formatWhen(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const locale = currentLanguage === 'it' ? 'it-IT' : 'en-GB';
  const today = new Date().toDateString() === date.toDateString();
  const time = date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return today ? `${currentLanguage === 'it' ? 'Oggi' : 'Today'} ${time}` : `${date.toLocaleDateString(locale, { day: '2-digit', month: '2-digit' })} ${time}`;
}

function eventStatus(status) {
  const labels = {
    queued: tr('eventQueued'), processing: tr('eventProcessing'), dry_run: tr('eventDryRun'), ordered: tr('eventOrdered'), payment_declined: tr('eventPaymentDeclined'), order_unconfirmed: tr('eventOrderUnconfirmed'), stopped: tr('eventStopped')
  };
  return labels[status] || status || tr('eventQueued');
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderEvents(events) {
  const list = $('#eventsList');
  $('#eventCount').textContent = String(events.length);
  if (!events.length) {
    list.innerHTML = `<div class="empty-state"><span>◷</span><strong>${tr('noAlerts')}</strong><small>${tr('alertsWillAppear')}</small></div>`;
    return;
  }
  const it = currentLanguage === 'it';
  list.replaceChildren(...events.map((event) => {
    const card = element('div', `event-card status-${event.status || 'queued'}`);
    const head = element('div', 'event-head');
    const title = element('div', 'event-title', event.productTitle || event.asin || tr('eventProduct'));
    title.title = event.productTitle || '';
    head.append(title, element('span', 'event-state', eventStatus(event.status)));

    const meta = element('div', 'event-meta');
    const when = event.finishedAt || event.startedAt || event.createdAt;
    const market = String(event.marketplaceHost || '').replace(/^www\./, '');
    for (const part of [
      `🕒 ${formatWhen(when)}`,
      market,
      event.asin,
      event.condition,
      event.mode ? (event.mode === 'buy' ? (it ? 'acquisto attivo' : 'auto-buy on') : (it ? 'prova' : 'test')) : ''
    ].filter(Boolean)) meta.append(element('span', '', part));

    const prices = element('div', 'event-prices');
    const priceParts = [
      [it ? 'Prezzo massimo' : 'Max price', formatMoney(event.maxItemCents, event)],
      [it ? 'Offerta trovata' : 'Offer found', formatMoney(event.offerCents, event)],
      [it ? 'Totale ordine' : 'Order total', formatMoney(event.finalTotalCents, event)],
      [it ? 'Ordine' : 'Order', event.orderId || '']
    ].filter(([, value]) => value);
    for (const [label, value] of priceParts) {
      const item = element('span', 'price-item');
      item.append(element('small', '', label), element('b', '', value));
      prices.append(item);
    }

    card.append(head, meta);
    if (priceParts.length) card.append(prices);
    if (event.note) card.append(element('div', event.subscriptionActive ? 'event-note event-note-warn' : 'event-note', event.note));
    if (event.status === 'payment_declined') {
      card.append(element('div', 'event-note', it
        ? 'Ordine creato su Amazon. Il pagamento automatico è stato rifiutato: completalo a mano da Resi e ordini.'
        : 'Order created on Amazon. The automatic payment was declined: complete it manually from Returns & Orders.'));
    }
    if (event.error) card.append(element('div', 'event-reason', event.error));
    const links = element('div', 'event-links');
    if (event.video && event.id) {
      // Video del giro d'acquisto con i passaggi del bot (pagina /video).
      const watch = element('a', 'event-link event-video', it ? 'Guarda il video ▶' : 'Watch the video ▶');
      watch.href = `/video?id=${encodeURIComponent(event.id)}`;
      watch.target = '_blank';
      watch.rel = 'noopener';
      links.append(watch);
    } else if (event.videoPending) {
      links.append(element('span', 'event-link event-video-pending', it ? 'Video in preparazione…' : 'Preparing video…'));
    }
    if (event.debugImage) {
      const shot = element('a', 'event-link', it ? 'Vedi schermata ↗' : 'View screenshot ↗');
      shot.href = `/debug/${encodeURIComponent(event.debugImage)}`;
      shot.target = '_blank';
      shot.rel = 'noopener';
      links.append(shot);
    }
    if (event.debugHtml) {
      // Riquadro d'acquisto salvato quando "Iscriviti e risparmia" non riesce (senza nome, indirizzo e token).
      const saved = element('a', 'event-link', it ? 'Scarica riquadro d’acquisto ↓' : 'Download buy box ↓');
      saved.href = `/debug/${encodeURIComponent(event.debugHtml)}`;
      saved.setAttribute('download', event.debugHtml);
      links.append(saved);
    }
    if (event.asin && event.marketplaceHost) {
      const link = element('a', 'event-link', it ? 'Apri su Amazon ↗' : 'Open on Amazon ↗');
      link.href = `https://${event.marketplaceHost}/dp/${event.asin}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      links.append(link);
    }
    if (event.id && ['stopped', 'order_unconfirmed'].includes(event.status)) {
      const mark = element('button', 'event-link event-mark', it ? '✓ Segna come ordinato' : '✓ Mark as ordered');
      mark.type = 'button';
      mark.addEventListener('click', async () => {
        if (!confirm(it ? 'Confermi che questo ordine è stato creato su Amazon?' : 'Confirm this order was created on Amazon?')) return;
        try {
          await api(`/api/events/${encodeURIComponent(event.id)}/mark-ordered`, { method: 'POST', body: '{}' });
          await refresh();
        } catch (error) {
          showToast(error.message, true);
        }
      });
      links.append(mark);
    }
    if (links.childElementCount) card.append(links);
    return card;
  }));
}

function renderActivity(activity) {
  const list = $('#activityList');
  if (!activity.length) {
    list.innerHTML = `<div class="empty-log">${tr('waitingActivity')}</div>`;
    return;
  }
  const icons = { success: '✓', warning: '!', error: '✕', info: '•' };
  list.replaceChildren(...activity.slice().reverse().map((entry) => {
    const level = entry.level || 'info';
    const row = element('div', `log-row ${level}`);
    row.append(
      element('span', 'log-icon', icons[level] || '•'),
      element('span', 'log-message', entry.message),
      element('span', 'log-time', formatWhen(entry.time))
    );
    return row;
  }));
}

function updateInteractive(state) {
  const area = $('#interactiveArea');
  if (!state.interactiveKind || state.interactiveKind === 'amazon') {
    area.classList.add('hidden');
    return;
  }
  const recent = state.activity.slice().reverse();
  const promptEntry = recent.find((entry) => /Numero Telegram|Codice ricevuto|Password Telegram|premi (?:Invio|Conferma)/i.test(entry.message));
  let promptText = promptEntry?.message.replace(/^(Telegram|Amazon|Keepa):\s*/, '') || tr('followInstructions');
  if (currentLanguage === 'en') {
    const promptTranslations = [
      [/Numero Telegram con prefisso internazionale/i, 'Enter your Telegram phone number with country code:'],
      [/Codice ricevuto da Telegram/i, 'Enter the login code sent by Telegram:'],
      [/Password Telegram di verifica in due passaggi \(se attiva\)/i, 'Enter your Telegram two-step verification password (if enabled):'],
      [/Accedi ad Amazon, poi premi Conferma per verificare l.account\. Se sei già connesso, il rilevamento avviene automaticamente/i, 'Sign in to Amazon, then press Confirm to verify the account. If you are already signed in, it will be detected automatically.'],
      [/premi Invio|premi Conferma/i, 'Sign in in the browser, then press Confirm here.']
    ];
    for (const [pattern, replacement] of promptTranslations) {
      if (pattern.test(promptText)) { promptText = promptText.replace(pattern, replacement); break; }
    }
  }
  const titles = { telegram: tr('telegramLoginTitle'), amazon: tr('amazonLoginTitle'), keepa: tr('keepaLoginTitle') };
  $('#interactiveTitle').textContent = titles[state.interactiveKind] || tr('accountLoginTitle');
  $('#interactivePrompt').textContent = promptText;
  const confirmPrompt = /premi (?:Invio|Conferma)|press (?:Enter|Confirm)/i.test(promptText);
  const amazonFlow = state.interactiveKind === 'amazon';
  $('#interactiveInput').classList.toggle('hidden', amazonFlow);
  $('#interactiveSend').classList.toggle('hidden', amazonFlow);
  $('#interactiveInput').placeholder = confirmPrompt ? tr('confirmWithoutValue') : tr('localValueNotice');
  $('#interactiveInput').type = /Password|password/i.test(promptText) ? 'password' : 'text';
  $('#interactiveEnter').textContent = confirmPrompt ? tr('confirm') : tr('enter');
  area.classList.remove('hidden');
}

function updateSourceChoice() {
  const source = $('#notificationSource').value;
  const isKeepaWeb = source === 'keepa-web';
  $('#telegramFields').classList.toggle('hidden', isKeepaWeb);
  $('#keepaSourceHelp').classList.toggle('hidden', !isKeepaWeb);
  $('#telegramConnectionCard').classList.toggle('hidden', isKeepaWeb);
  $('#keepaConnectionCard').classList.toggle('hidden', !isKeepaWeb);
  $('#sourceStatusLabel').textContent = isKeepaWeb ? tr('sourceKeepaLabel') : tr('sourceTelegramLabel');
  $('#sourceStatusIcon').textContent = isKeepaWeb ? 'K' : '✈';
  $('#sourceStatusIcon').classList.toggle('telegram-icon', !isKeepaWeb);
  $('#sourceStatusIcon').classList.toggle('keepa-brand', isKeepaWeb);
}

function updateTelegramCredentials(config) {
  const ready = Boolean(config.telegramApiIdSet && config.telegramApiHashSet);
  const dot = $('#telegramCredentialsDot');
  dot.classList.toggle('online', ready);
  dot.classList.toggle('offline', !ready);
  $('#telegramCredentialsLabel').textContent = ready ? tr('credentialsReady') : tr('credentialsMissing');
  $('#telegramCredentialsDetail').textContent = ready
    ? tr('credentialsDetailReady')
    : tr('credentialsDetailMissing');
  $('#telegramCredentialsEditor').classList.toggle('hidden', !telegramCredentialsEditorOpen);
  $('#telegramCredentialsToggle').textContent = telegramCredentialsEditorOpen ? tr('undo') : ready ? tr('edit') : tr('insert');
  $('#telegramCredentialsToggle').setAttribute('aria-expanded', String(telegramCredentialsEditorOpen));
}

function renderAmazonMarkets(markets, accessInProgress) {
  const container = $('#amazonMarkets');
  if (!container) return;
  container.replaceChildren(...markets.map((market) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `market-button${market.connected ? ' connected' : ''}`;
    button.textContent = market.label;
    button.disabled = Boolean(accessInProgress);
    button.title = market.connected
      ? tr('marketConnected', { market: market.host.replace(/^www\./, ''), account: market.displayName || '—' })
      : tr('marketNotConnected', { market: market.host.replace(/^www\./, '') });
    button.addEventListener('click', () => startLogin('amazon', market.host));
    return button;
  }));
}

let shippingDirty = false;
function shippingExample() {
  const it = currentLanguage === 'it';
  const mode = document.querySelector('input[name="shippingMode"]:checked')?.value || 'saving';
  const num = (selector) => Number.parseFloat(($(selector).value || '0').replace(',', '.')) || 0;
  $('#shippingSavingBox').classList.toggle('hidden', mode !== 'saving');
  $('#shippingPercentBox').classList.toggle('hidden', mode === 'fixed');
  $('#shippingEurosBox').classList.toggle('hidden', mode !== 'fixed');
  const cap = num('#shippingCap');
  const limit = (value) => (cap > 0 ? Math.min(value, cap) : value);
  const fmt = (n) => new Intl.NumberFormat(it ? 'it-IT' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(n);
  let text;
  if (mode === 'fixed') {
    text = it ? `Ogni ordine accetta fino a ${fmt(limit(num('#shippingEuros')))} di spedizione.` : `Each order accepts up to ${fmt(limit(num('#shippingEuros')))} shipping.`;
  } else if (mode === 'saving') {
    const s = num('#shippingSaving'); const p = num('#shippingPercent');
    text = it
      ? `Esempio: da 100 € scontato a 10 € (risparmio 90 €) → spedizione fino a ${fmt(limit(90 * s / 100))}. Se Amazon non mostra il prezzo di riferimento: ${p}% dell’articolo.`
      : `Example: 100 € discounted to 10 € (saving 90 €) → shipping up to ${fmt(limit(90 * s / 100))}. Without a reference price: ${p}% of the item.`;
  } else {
    const p = num('#shippingPercent');
    text = it
      ? `Esempio: articolo 10 € → spedizione fino a ${fmt(limit(10 * p / 100))}; articolo 200 € → fino a ${fmt(limit(200 * p / 100))}.`
      : `Example: 10 € item → shipping up to ${fmt(limit(10 * p / 100))}; 200 € item → up to ${fmt(limit(200 * p / 100))}.`;
  }
  $('#shippingExample').textContent = text;
  const tol = num('#priceTolerance');
  $('#toleranceExample').textContent = it
    ? `Avviso a 6,90 € → accetta fino a ${fmt(6.9 + Math.floor(690 * tol / 100) / 100)}; 100 € → fino a ${fmt(100 + Math.floor(10000 * tol / 100) / 100)}.`
    : `Alert at 6.90 € → accepts up to ${fmt(6.9 + Math.floor(690 * tol / 100) / 100)}; 100 € → up to ${fmt(100 + Math.floor(10000 * tol / 100) / 100)}.`;
}

function renderShipping(config) {
  if (shippingDirty || document.activeElement?.closest?.('#shippingForm')) return;
  const mode = ['fixed', 'percent', 'saving'].includes(config.shippingMode) ? config.shippingMode : 'saving';
  const radio = document.querySelector(`input[name="shippingMode"][value="${mode}"]`);
  if (radio) radio.checked = true;
  $('#shippingPercent').value = String(config.shippingMaxPercent ?? 10).replace('.', ',');
  $('#shippingEuros').value = String(config.shippingMaxEur ?? 0).replace('.', ',');
  $('#shippingSaving').value = String(config.shippingSavingPercent ?? 20).replace('.', ',');
  $('#shippingCap').value = String(config.shippingCapEur ?? 25).replace('.', ',');
  $('#priceTolerance').value = String(config.priceTolerancePercent ?? 2).replace('.', ',');
  $('#subscribeSave').checked = config.subscribeSave !== false;
  $('#recordVideo').checked = config.recordVideo !== false;
  shippingExample();
}

async function refresh() {
  try {
    const state = await api('/api/state');
    latestInteractiveKind = state.interactiveKind || null;
    const config = state.config;
    latestConfig = config;
    const telegramAccount = state.telegramAccount;
    const keepaAccount = state.keepaAccount;
    const amazonAccount = state.amazonAccount;
    const notificationSource = config.notificationSource || 'telegram';
    if (!configDirty) $('#notificationSource').value = notificationSource;
    const displayedSource = $('#notificationSource').value || notificationSource;
    const telegramReady = state.telegramSessionExists && Boolean(telegramAccount?.id);
    const keepaReady = state.keepaSessionConfirmed && Boolean(keepaAccount?.displayName);
    const amazonReady = state.amazonSessionConfirmed && Boolean(amazonAccount?.displayName);
    $('#telegramConnectionCard h3').textContent = telegramReady ? tr('telegramConnectedTitle') : tr('telegramCardTitle');
    $('#keepaConnectionCard h3').textContent = keepaReady ? tr('keepaConnectedTitle') : tr('keepaCardTitle');
    $('#amazonConnectionCard h3').textContent = amazonReady ? tr('amazonConnectedTitle') : tr('amazonCardTitle');
    $('#autoBuyStatus').innerHTML = `<span class="tiny-dot"></span>${state.autoBuy ? tr('autoBuyActive') : tr('autoBuyInactive')}`;
    $('#autoBuyStatus').classList.toggle('active', Boolean(state.autoBuy));
    const sourceName = displayedSource === 'keepa-web' ? tr('sourceKeepaName') : tr('sourceTelegramName');
    $('#monitorDescription').textContent = state.autoBuy
      ? tr('monitorOrdersDescription', { source: sourceName })
      : tr('monitorTestDescription', { source: sourceName });
    const sourceReady = displayedSource === 'keepa-web' ? keepaReady : telegramReady;
    $('#sourceStatus').textContent = sourceReady ? tr('connected') : displayedSource === 'keepa-web'
      ? (state.keepaSessionConfirmed ? tr('verificationRequired') : tr('accessRequired'))
      : (state.telegramSessionExists ? tr('verificationRequired') : (config.telegramApiIdSet && config.telegramApiHashSet ? tr('accessRequired') : tr('setupRequired')));
    $('#amazonStatus').textContent = amazonReady ? tr('connected') : state.amazonSessionConfirmed ? tr('verificationRequired') : tr('accessRequired');
    $('#amazonCardDescription').textContent = state.interactiveKind === 'amazon' ? tr('amazonCheckingDescription') : tr('amazonCardDescription');
    $('#monitorStatus').textContent = state.monitorRunning ? (state.autoBuy ? tr('monitorRunningOrders') : tr('monitorRunningTest')) : tr('monitorStopped');
    $('#monitorBadge').innerHTML = state.monitorRunning ? `<span class="tiny-dot"></span>${tr('monitorBadgeRunning')}` : `<span class="tiny-dot"></span>${tr('monitorBadgeStopped')}`;
    $('#monitorBadge').classList.toggle('running', state.monitorRunning);
    $('#monitorStartButton').classList.toggle('hidden', state.monitorRunning);
    $('#monitorStopButton').classList.toggle('hidden', !state.monitorRunning);
    $('#autoBuyEnableButton').classList.toggle('hidden', state.autoBuy);
    $('#autoBuyDisableButton').classList.toggle('hidden', !state.autoBuy);
    setDot('#sourceStatusDot', sourceReady);
    setDot('#amazonStatusDot', amazonReady);
    setDot('#monitorStatusDot', state.monitorRunning);
    $('#sourceAccountDetail').textContent = displayedSource === 'keepa-web'
      ? (keepaReady ? keepaAccount.displayName : state.keepaSessionConfirmed ? tr('sessionFoundVerify') : tr('accountNotVerified'))
      : (telegramReady ? telegramAccountText(telegramAccount) : state.telegramSessionExists ? tr('sessionFoundVerify') : tr('accountNotVerified'));
    $('#amazonAccountDetail').textContent = amazonReady ? amazonAccount.displayName : state.interactiveKind === 'amazon' ? tr('amazonCheckingBadge') : state.amazonSessionConfirmed ? tr('sessionFoundVerify') : tr('accountNotVerified');
    $('#telegramSessionBadge').textContent = telegramReady ? tr('telegramConnected', { account: telegramAccountText(telegramAccount) }) : state.telegramSessionExists ? tr('telegramSessionNeedsVerification') : tr('telegramSessionNotConnected');
    $('#telegramSessionBadge').classList.toggle('connected', telegramReady);
    $('#amazonSessionBadge').textContent = amazonReady ? tr('amazonConnected', { account: amazonAccount.displayName }) : state.interactiveKind === 'amazon' ? tr('amazonCheckingBadge') : state.amazonSessionConfirmed ? tr('sessionFoundVerify') : tr('notConnected');
    $('#amazonSessionBadge').classList.toggle('connected', amazonReady);
    $('#keepaSessionBadge').textContent = keepaReady ? tr('keepaConnected', { account: keepaAccount.displayName }) : state.keepaSessionConfirmed ? tr('sessionFoundVerify') : tr('notConnected');
    $('#keepaSessionBadge').classList.toggle('connected', keepaReady);
    if (!configDirty) {
      setValueUnlessEditing('#senderId', config.keepaSenderId || '');
    }
    updateSourceChoice();
    updateTelegramCredentials(config);
    renderShipping(config);
    $('#telegramApiId').placeholder = config.telegramApiIdSet ? tr('configuredLeaveBlank') : currentLanguage === 'it' ? 'Inserisci api_id' : 'Enter api_id';
    $('#telegramApiHash').placeholder = config.telegramApiHashSet ? tr('configuredLeaveBlank') : currentLanguage === 'it' ? 'Inserisci api_hash' : 'Enter api_hash';
    const accessInProgress = Boolean(state.interactiveKind);
    $('#telegramLoginButton').disabled = accessInProgress;
    $('#keepaLoginButton').disabled = accessInProgress;
    const amazonFlow = state.interactiveKind === 'amazon';
    $('#amazonLoginButton').disabled = accessInProgress && !amazonFlow;
    $('#monitorStartButton').disabled = configDirty || accessInProgress;
    $('#autoBuyEnableButton').disabled = configDirty || accessInProgress;
    $('#telegramLoginButton').textContent = state.interactiveKind === 'telegram' ? tr('telegramInProgress') : state.telegramSessionExists ? tr('verifyAccount') : tr('linkTelegram');
    $('#keepaLoginButton').textContent = state.interactiveKind === 'keepa' ? tr('keepaInProgress') : state.keepaSessionConfirmed ? tr('verifyAccount') : tr('loginKeepa');
    renderAmazonMarkets(state.amazonMarketplaces || [], accessInProgress);
    $('#amazonLoginButton').textContent = state.interactiveKind === 'amazon' ? tr('retryAmazon') : state.amazonSessionConfirmed ? tr('verifyAccount') : tr('loginAmazon');
    renderEvents(state.events || []);
    latestActivity = state.activity || [];
    renderActivity(latestActivity.filter((entry) => entry.time > hiddenThrough));
    updateInteractive(state);
    return true;
  } catch (error) {
    showToast(tr('panelUnavailable', { message: error.message }), true);
    return false;
  }
}

// Pulsante "Aggiorna stato": i dati si aggiornano già ogni 2,5 secondi, quindi qui serve un riscontro visibile
// (icona che gira e messaggio con l'ora), altrimenti sembra che il pulsante non faccia nulla.
async function manualRefresh() {
  const button = $('#refreshButton');
  if (button.classList.contains('spinning')) return;
  button.classList.add('spinning');
  button.setAttribute('aria-busy', 'true');
  const started = Date.now();
  const ok = await refresh();
  // Messaggio subito, con l'ora in cui i dati sono stati letti: se poco dopo il controllo automatico
  // trova il pannello irraggiungibile, il suo messaggio di errore non viene coperto da questo.
  if (ok) showToast(tr('refreshDone', { time: new Date().toLocaleTimeString(currentLanguage === 'en' ? 'en-GB' : 'it-IT') }));
  // L'icona si ferma solo a giro completo (0,7 s per giro), così non torna indietro di scatto.
  const elapsed = Date.now() - started;
  await new Promise((resolve) => setTimeout(resolve, Math.ceil(Math.max(elapsed, 1) / 700) * 700 - elapsed));
  button.classList.remove('spinning');
  button.removeAttribute('aria-busy');
}

$('#configForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/api/config', {
      method: 'POST',
      body: JSON.stringify({
        telegramApiId: $('#telegramApiId').value,
        telegramApiHash: $('#telegramApiHash').value,
        notificationSource: $('#notificationSource').value,
        keepaSenderId: $('#senderId').value
      })
    });
    configDirty = false;
    telegramCredentialsEditorOpen = false;
    $('#telegramApiId').value = '';
    $('#telegramApiHash').value = '';
    showToast(tr('savedConfiguration'));
    await refresh();
  } catch (error) {
    showToast(error.message, true);
  }
});

$('#configForm').addEventListener('input', updateConfigDirty);
$('#notificationSource').addEventListener('change', () => {
  updateConfigDirty();
  updateSourceChoice();
});

$('#telegramCredentialsToggle').addEventListener('click', () => {
  const closing = telegramCredentialsEditorOpen;
  telegramCredentialsEditorOpen = !telegramCredentialsEditorOpen;
  if (closing) {
    $('#telegramApiId').value = '';
    $('#telegramApiHash').value = '';
    updateConfigDirty();
  }
  updateTelegramCredentials(latestConfig);
});

async function startLogin(kind, marketplace = '') {
  try {
    const retryAmazon = kind === 'amazon' && latestInteractiveKind === 'amazon';
    if (retryAmazon) {
      await api('/api/login/stop', { method: 'POST', body: '{}' });
      let stopped = false;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const state = await api('/api/state');
        latestInteractiveKind = state.interactiveKind || null;
        if (!latestInteractiveKind) { stopped = true; break; }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      if (!stopped) throw new Error(currentLanguage === 'it' ? 'Il controllo Amazon è ancora in chiusura. Riprova tra qualche secondo.' : 'Amazon verification is still stopping. Try again in a few seconds.');
      await new Promise((resolve) => setTimeout(resolve, 350));
    }
    const result = await api('/api/login/start', { method: 'POST', body: JSON.stringify({ kind, marketplace }) });
    const sourceName = kind === 'telegram' ? tr('sourceTelegramName') : kind === 'amazon' ? 'Amazon' : tr('sourceKeepaName');
    if (result.alreadyRunning) {
      showToast(tr('loginAlreadyRunning', { source: sourceName }));
    } else {
      showToast(retryAmazon ? tr('amazonRetryStarted') : kind === 'telegram' ? tr('telegramLoginStarted') : tr('loginWindowOpened', { source: sourceName }));
    }
    await refresh();
  } catch (error) {
    if (/già attivo il passaggio/i.test(error.message)) {
      const sourceName = kind === 'telegram' ? tr('sourceTelegramName') : kind === 'amazon' ? 'Amazon' : tr('sourceKeepaName');
      showToast(tr('loginWaiting', { source: sourceName }));
      await refresh();
      return;
    }
    showToast(error.message, true);
  }
}

$('#telegramLoginButton').addEventListener('click', () => startLogin('telegram'));
$('#shippingForm').addEventListener('input', () => { shippingDirty = true; shippingExample(); });
$('#shippingForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await api('/api/shipping', { method: 'POST', body: JSON.stringify({
      mode: document.querySelector('input[name="shippingMode"]:checked')?.value || 'saving',
      percent: $('#shippingPercent').value,
      euros: $('#shippingEuros').value,
      savingPercent: $('#shippingSaving').value,
      capEuros: $('#shippingCap').value,
      tolerancePercent: $('#priceTolerance').value,
      subscribeSave: $('#subscribeSave').checked,
      recordVideo: $('#recordVideo').checked
    }) });
    shippingDirty = false;
    showToast(currentLanguage === 'it' ? 'Impostazioni salvate.' : 'Settings saved.');
    await refresh();
  } catch (error) {
    showToast(error.message, true);
  }
});
$('#keepaLoginButton').addEventListener('click', () => startLogin('keepa'));
$('#amazonLoginButton').addEventListener('click', () => startLogin('amazon'));
$('#interactiveSend').addEventListener('click', async () => {
  try {
    await api('/api/login/input', { method: 'POST', body: JSON.stringify({ value: $('#interactiveInput').value }) });
    $('#interactiveInput').value = '';
    await refresh();
  } catch (error) { showToast(error.message, true); }
});
$('#interactiveEnter').addEventListener('click', async () => {
  const isConfirmPrompt = /premi (?:Invio|Conferma)|press (?:Enter|Confirm)/i.test($('#interactivePrompt').textContent);
  try {
    await api('/api/login/input', { method: 'POST', body: JSON.stringify({ value: isConfirmPrompt ? '' : $('#interactiveInput').value }) });
    $('#interactiveInput').value = '';
    await refresh();
  } catch (error) { showToast(error.message, true); }
});
$('#interactiveStop').addEventListener('click', async () => {
  await api('/api/login/stop', { method: 'POST', body: '{}' }).catch((error) => showToast(error.message, true));
  await refresh();
});
$('#monitorStartButton').addEventListener('click', async () => {
  try {
    await api('/api/monitor/start', { method: 'POST', body: '{}' });
    showToast(tr('monitoringStarted'));
    await refresh();
  } catch (error) { showToast(error.message, true); }
});
$('#monitorStopButton').addEventListener('click', async () => {
  await api('/api/monitor/stop', { method: 'POST', body: '{}' }).catch((error) => showToast(error.message, true));
  showToast(tr('monitoringStopRequested'));
  await refresh();
});

const autoBuyConfirmDialog = $('#autoBuyConfirmDialog');
$('#cancelAutoBuyConfirm').addEventListener('click', () => autoBuyConfirmDialog.close('cancel'));
$('#acceptAutoBuyConfirm').addEventListener('click', () => autoBuyConfirmDialog.close('confirm'));
autoBuyConfirmDialog.addEventListener('click', (event) => {
  if (event.target === autoBuyConfirmDialog) autoBuyConfirmDialog.close('cancel');
});

function confirmAutoBuyInPanel() {
  return new Promise((resolve) => {
    autoBuyConfirmDialog.addEventListener('close', () => resolve(autoBuyConfirmDialog.returnValue === 'confirm'), { once: true });
    autoBuyConfirmDialog.showModal();
  });
}

$('#autoBuyEnableButton').addEventListener('click', async () => {
  const accepted = await confirmAutoBuyInPanel();
  if (!accepted) return;
  try {
    await api('/api/auto-buy', { method: 'POST', body: JSON.stringify({ enabled: true }) });
    showToast(tr('autoBuyEnabled'));
    await refresh();
  } catch (error) { showToast(error.message, true); }
});
$('#autoBuyDisableButton').addEventListener('click', async () => {
  try {
    await api('/api/auto-buy', { method: 'POST', body: JSON.stringify({ enabled: false }) });
    showToast(tr('autoBuyDisabled'));
    await refresh();
  } catch (error) { showToast(error.message, true); }
});
$('#refreshButton').addEventListener('click', manualRefresh);
$('#clearLogButton').addEventListener('click', () => {
  hiddenThrough = latestActivity.at(-1)?.time || new Date().toISOString();
  renderActivity([]);
});

$('#languageToggle').addEventListener('click', async () => {
  applyLanguage(currentLanguage === 'it' ? 'en' : 'it');
  await refresh();
});

applyLanguage(currentLanguage);
updateSourceChoice();
refresh();
setInterval(refresh, 2500);

// Evidenzia nella barra laterale la sezione visibile
(() => {
  const links = [...document.querySelectorAll('.sidebar .nav-item')];
  const targets = links.map((link) => document.querySelector(link.getAttribute('href'))).filter(Boolean);
  if (!('IntersectionObserver' in window) || !targets.length) return;
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const link of links) link.classList.toggle('active', link.getAttribute('href') === `#${entry.target.id}`);
    }
  }, { rootMargin: '-35% 0px -55% 0px' });
  targets.forEach((target) => observer.observe(target));
})();
