# ioBroker.samstream

Nativer **Node.js / TypeScript ioBroker-Adapter** für Samsung Tizen TVs (inkl. Tizen 9+), portiert aus [Mrslimon/samstream](https://github.com/Mrslimon/samstream) — komplett ohne Home Assistant und ohne Python.

## Features

- **TV-Steuerung (WebSocket + REST + UPnP + WoL)**:
  - Ein-/Ausschalten (inkl. Wake-on-LAN)
  - Exakte Lautstärke (0–100) & Mute über UPnP `RenderingControl` (Port 9197)
  - Fernbedienungstasten (`KEY_HOME`, `KEY_VOLUP`, …), Texteingabe, App-Start & App-Schließen, Eingänge/Quellen
- **Lokales OCF (SmartThings-Protokoll ohne Cloud)**:
  - Eingebauter CoAP-over-TCP/TLS-Server (`OcfCloud`, Port 5684) + DTLS 1.2 ECDHE-PSK Onboarding direkt in Node.js
  - Echtzeit-Push für Power, Lautstärke, Mute, aktive App, Kanal, HDMI-Eingang, Bild-/Ton-Modus, Sound-Ausgabe, Umgebungslicht, Bewegung, Fernbedienungs-Akku u. v. m.
  - Jederzeit per Knopfdruck wieder an die offizielle SmartThings-App freigebbar (`Release`).
- **Native TV-Benachrichtigungen (über Samstream Notifier-App auf dem TV, Port 8181)**:
  - HMAC-SHA256-signierte Benachrichtigungen (Titel, Text, optionales Icon oder Bild-URL) direkt über laufende Apps/HDMI hinweg.
  - Auslösbar über die Datenpunkte `notify.message` / `notify.send` oder per `sendTo('samstream.0', 'send', { title, message, icon, image })` in Blockly / JS.
- **Integrierter Tizen-App-Installer (SDB Port 26101 & W3C-Signierung)**:
  - Beinhaltet die gebündelte `samstream.wgt` & `notifier.tpk` inkl. Samsung-Zertifikatsabruf (Author + Distributor) und `vd_appinstall` direkt aus der Admin-UI (Developer Mode auf dem TV erforderlich).

## Installation & Build (auf dem ioBroker-Host)

```bash
# 1. Projektordner auf den ioBroker-Host kopieren (z. B. nach /opt/iobroker/ioBroker.samstream)
cd /opt/iobroker/ioBroker.samstream
npm install
npm run build

# 2. In ioBroker installieren
cd /opt/iobroker
iobroker add samstream --port 0
# bzw. lokal installieren:
npm install /opt/iobroker/ioBroker.samstream
iobroker upload samstream
```

## Einrichtung in der Admin-UI

1. **Tab „TV-Verbindung“**: IP-Adresse des TVs eintragen, speichern und auf **„TV koppeln“** klicken (Dialog am Fernseher mit *Zulassen* bestätigen).
2. **Tab „Lokales OCF“ (optional, für Echtzeit-Status ohne Cloud)**:
   - Hinweis: Solange lokales OCF aktiv ist, kann die SmartThings-App den TV nicht steuern (falls der TV noch in SmartThings ist, vorher dort entfernen).
   - **„Lokalen OCF-Cloud-Server aktivieren“** anhaken & speichern.
   - **„1. PIN auf TV anzeigen“** klicken → PIN vom TV ablesen → eintragen → **„3. TV für lokales OCF einrichten (Onboard)“** klicken.
