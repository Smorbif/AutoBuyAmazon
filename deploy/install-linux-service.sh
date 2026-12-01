#!/usr/bin/env bash
# Installa Keepa Buyer come servizio systemd sulla VPS Linux:
# parte all'avvio del server, riparte se si chiude e avvia da solo il monitoraggio.
#
# Il browser NON gira in modalità headless: Amazon riconosce Chromium "senza finestra"
# e al checkout chiede di nuovo la password. Usa invece uno schermo virtuale (Xvfb :99),
# visibile da remoto con noVNC (porta 6080, solo localhost: aprila con un tunnel SSH).
#
# Uso (dalla cartella del progetto):  sudo bash deploy/install-linux-service.sh
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="${SUDO_USER:-$(whoami)}"
DISPLAY_NUM="${KEEPA_DISPLAY:-99}"
NODE_BIN="$(sudo -u "$RUN_USER" bash -lc 'command -v node' || true)"
[ -n "$NODE_BIN" ] || { echo "Node.js non trovato per l'utente $RUN_USER: installalo prima (versione 20 o superiore)."; exit 1; }

echo "Installo Xvfb, x11vnc e noVNC (schermo virtuale per il browser)…"
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq xvfb x11vnc novnc websockify >/dev/null

# Browser con finestra sullo schermo virtuale; monitoraggio automatico.
if [ -f "$PROJECT_DIR/.env" ]; then
  if grep -q '^HEADLESS=' "$PROJECT_DIR/.env"; then sed -i 's/^HEADLESS=.*/HEADLESS=false/' "$PROJECT_DIR/.env"; else echo 'HEADLESS=false' >> "$PROJECT_DIR/.env"; fi
  grep -q '^AUTO_START_MONITOR=' "$PROJECT_DIR/.env" || echo 'AUTO_START_MONITOR=true' >> "$PROJECT_DIR/.env"
fi

# Schermo virtuale, server VNC e noVNC: creati solo se lo schermo non è già gestito da un altro servizio.
if pgrep -f "Xvfb :$DISPLAY_NUM" >/dev/null && ! systemctl is-enabled --quiet keepa-xvfb 2>/dev/null; then
  echo "Xvfb :$DISPLAY_NUM è già attivo (gestito da un altro servizio): non creo keepa-xvfb/keepa-vnc."
  XVFB_UNIT=""
else
  cat > /etc/systemd/system/keepa-xvfb.service <<UNIT
[Unit]
Description=Keepa Buyer - schermo virtuale Xvfb :$DISPLAY_NUM

[Service]
User=$RUN_USER
ExecStart=/usr/bin/Xvfb :$DISPLAY_NUM -screen 0 1440x1000x24 -nolisten tcp
Restart=always

[Install]
WantedBy=multi-user.target
UNIT
  cat > /etc/systemd/system/keepa-vnc.service <<UNIT
[Unit]
Description=Keepa Buyer - VNC e noVNC per lo schermo :$DISPLAY_NUM (solo localhost)
After=keepa-xvfb.service
Requires=keepa-xvfb.service

[Service]
User=$RUN_USER
ExecStartPre=/bin/sleep 2
ExecStart=/bin/bash -c '/usr/bin/x11vnc -display :$DISPLAY_NUM -rfbport 5900 -localhost -forever -shared -nopw -quiet & exec /usr/bin/websockify --web=/usr/share/novnc 127.0.0.1:6080 127.0.0.1:5900'
Restart=always

[Install]
WantedBy=multi-user.target
UNIT
  XVFB_UNIT="keepa-xvfb.service"
fi

cat > /etc/systemd/system/keepa-buyer.service <<UNIT
[Unit]
Description=Keepa Buyer (avvisi Keepa -> acquisti Amazon)
After=network-online.target ${XVFB_UNIT}
Wants=network-online.target ${XVFB_UNIT}

[Service]
Type=simple
User=$RUN_USER
WorkingDirectory=$PROJECT_DIR
Environment=KEEP_BUY_NO_OPEN=1
Environment=KEEP_BUY_PORT=8788
Environment=DISPLAY=:$DISPLAY_NUM
ExecStart=$NODE_BIN $PROJECT_DIR/src/server.mjs
Restart=always
RestartSec=15

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
[ -n "$XVFB_UNIT" ] && systemctl enable --now keepa-xvfb.service keepa-vnc.service
systemctl enable keepa-buyer.service
systemctl restart keepa-buyer.service
echo "Servizio installato e avviato. Stato:   systemctl status keepa-buyer"
echo "Log in tempo reale:                      journalctl -u keepa-buyer -f"
echo "Dal PC apri il tunnel:  ssh -N -L 18788:127.0.0.1:8788 -L 6080:127.0.0.1:6080 $RUN_USER@IP_DELLA_VPS"
echo "Pannello: http://127.0.0.1:18788   ·   Schermo del browser (noVNC): http://127.0.0.1:6080/vnc.html"
