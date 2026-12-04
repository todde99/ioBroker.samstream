# Installationsanleitung für `ioBroker.samstream`

Diese Anleitung beschreibt, wie du den Adapter von deinem Windows-PC auf deinen Linux-ioBroker-Host überträgst, baust und in ioBroker installierst.

---

## 1. Projektordner auf den ioBroker-Host kopieren

Kopiere den gesamten Ordner:
`C:\Users\thrie\.gemini\antigravity\scratch\ioBroker.samstream`

auf deinen ioBroker-Rechner (z. B. nach `/tmp/ioBroker.samstream` oder `/home/<dein-user>/ioBroker.samstream`).

**Beispiel per PowerShell (`scp`):**
```powershell
scp -r C:\Users\thrie\.gemini\antigravity\scratch\ioBroker.samstream <user>@<iobroker-ip>:/tmp/ioBroker.samstream
```
*(Alternativ kannst du auch WinSCP oder FileZilla per SFTP verwenden.)*

---

## 2. Auf dem ioBroker-Host bauen (`npm install` & `npm run build`)

Verbinde dich per SSH mit deinem ioBroker-Host und kompiliere den TypeScript-Code:

```bash
cd /tmp/ioBroker.samstream
npm install
npm run build
```

Danach sollte der Ordner `build/` mit `build/main.js` existieren. Prüfe das kurz mit:
```bash
ls -la build/main.js
```

---

## 3. Adapter in ioBroker installieren

Wechsle in das ioBroker-Stammverzeichnis (standardmäßig `/opt/iobroker`):

```bash
cd /opt/iobroker
npm install /tmp/ioBroker.samstream
iobroker upload samstream
iobroker add samstream
```

> **Hinweis zu Rechten:** Falls dein ioBroker unter dem Benutzer `iobroker` läuft und du nicht als `root` eingeloggt bist, stelle ggf. `sudo -u iobroker` vor die Befehle (oder nutze `iobroker fix`, falls Dateirechte angepasst werden müssen).

Prüfe anschließend, ob die Instanz läuft:
```bash
iobroker list instances | grep samstream
```

---

## 4. Einrichtung in der ioBroker Admin-UI

Öffne in ioBroker **Instanzen → `samstream.0` → Schraubenschlüssel (Konfiguration)**.

### A) TV-Verbindung (Basis-Steuerung)
1. Im Tab **TV-Verbindung** die **TV IP-Adresse** eintragen.
2. Oben auf **Speichern** klicken (damit die Instanz mit der IP startet).
3. Auf **„TV koppeln“** klicken und die Anfrage auf dem Fernseher mit **Zulassen** bestätigen.
   - Das Pairing-Token wird automatisch gespeichert.

### B) Lokales OCF (optional — Echtzeit-Status ohne Cloud)
> **Wichtig:** Wenn der TV noch in der Samsung SmartThings-App verknüpft ist, entferne ihn dort zuerst, da der TV nur einen OCF-Owner gleichzeitig akzeptiert.

1. Im Tab **Lokales OCF** den Haken bei **„Lokalen OCF-Cloud-Server aktivieren“** setzen und **Speichern**.
2. **„1. PIN auf TV anzeigen“** klicken → den PIN vom TV-Bildschirm ablesen.
3. PIN im Feld **„2. PIN vom TV eingeben“** eintragen.
4. **„3. TV für lokales OCF einrichten (Onboard)“** klicken.
   - Der TV verbindet sich danach lokal per TLS (Port `5684`) mit ioBroker und liefert Power, Lautstärke, Mute, aktive App, Eingang, Bild-/Ton-Modi und Sensoren in Echtzeit.
   - Mit **„TV wieder an SmartThings freigeben (Release)“** kannst du ihn jederzeit wieder zurückgeben.

### C) TV-App & Benachrichtigungen (optional — für `notify.*`)
1. **Developer Mode am TV aktivieren:**
   - Am TV **Apps** öffnen → auf der Fernbedienung **`1` `2` `3` `4` `5`** eingeben.
   - **Developer Mode** auf **ON** stellen und als **Host PC IP** die **IP-Adresse deines ioBroker-Hosts** eintragen.
   - TV einmal neu starten (Stecker ziehen oder Power-Taste gedrückt halten, bis er komplett neu bootet).
2. In der ioBroker-Config im Tab **TV-App (SDB & Signierung)**:
   - Auf **„1. Samsung-Login starten (Port 4794)“** klicken und die angezeigte URL im Browser öffnen.
   - *Falls dein Browser auf dem Windows-PC läuft und nicht direkt auf dem ioBroker-Host:* Baue vorher in einer zweiten PowerShell einen SSH-Tunnel auf, damit `localhost:4794` beim ioBroker ankommt:
     ```powershell
     ssh -L 4794:localhost:4794 <user>@<iobroker-ip>
     ```
   - Nach dem Samsung-Login auf **„2. Signieren & Samstream-Apps auf TV installieren“** klicken.
   - Der Adapter holt automatisch die Zertifikate, erzeugt das `notifierSecret`, signiert `samstream.wgt` & `notifier.tpk` und installiert beide Apps auf dem TV.
3. Danach kannst du im Tab **Benachrichtigungen** auf **„Test-Benachrichtigung an TV senden“** klicken oder in Blockly/JS nutzen:
   ```js
   sendTo('samstream.0', 'send', {
       title: 'ioBroker',
       message: 'Hallo vom Smart Home!'
   });
   ```

---

## 5. Adapter später aktualisieren

Falls du Änderungen am Code vornimmst:
```bash
cd /tmp/ioBroker.samstream
npm run build
cd /opt/iobroker
npm install /tmp/ioBroker.samstream
iobroker upload samstream
iobroker restart samstream.0
```
