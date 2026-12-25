# Datenschutz

Diese Seite beschreibt, was die App Lotsman mit deinen Daten macht. Sie ist eine Desktop-App mit Kommandozeile, kein Online-Dienst. Beschrieben ist Version 0.8.1. Die App ist Open Source, deshalb verlinken wichtige Aussagen auf die Quelldatei, auf der sie beruhen, und lassen sich nachprüfen, statt geglaubt werden zu müssen.

Die Angaben zum Anbieter stehen im [Impressum](../legal-notice/). Kontakt bei Datenschutzfragen: Pascal Garber, JumpLink, pascal@jumplink.eu.

## 1. Der Entwickler erhält keine Daten

Der Entwickler betreibt keinen Server für diese App. Im Quelltext gibt es keine Analyse, keine Absturzberichte, keine Telemetrie und keine Suche nach Updates. Lotsman aktualisiert sich nicht selbst.

## 2. Der Agent und sein Anbieter sind eigenständig

Lotsman zeigt eine Unterhaltung zwischen dir und einem Coding-Agenten. Der Agent ist ein eigenes Programm von jemand anderem: OpenCode, Claude Code oder Pi. Lotsman startet ihn auf deinem Rechner und gibt ihm, was du schreibst, die Bilder, die du anhängst, und den Ordner, den du gewählt hast. Dort kann der Agent Dateien lesen und ändern und Befehle ausführen.

Der Agent sendet, was er für eine Antwort braucht, an den Anbieter des Modells, das du gewählt hast, mit deinem eigenen Konto. Das kann den Inhalt deiner Dateien einschließen. Agenten können auch eigene Verbindungen aufbauen, etwa um nach Updates zu suchen. Was der Agent und der Anbieter mit den Daten tun, richtet sich nach deren Bedingungen und Datenschutzerklärungen, nicht nach dieser Seite. Lotsman hat darauf keinen Einfluss.

Manche kostenlosen Modelle dürfen speichern, was du sendest, und es zum Training verwenden. Lotsman zeigt eine Warnung, solange ein solches Modell benutzt wird ([free-models.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/free-models.ts)).

## 3. Was auf deinem Rechner gespeichert wird

- Deine Unterhaltungen, mit kleinen Vorschauen angehängter Bilder: `~/.local/share/lotsman/sessions.json`. Nur dein Benutzerkonto kann die Datei lesen ([store.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/session/src/store.ts)).
- Deine Einstellungen: `~/.config/lotsman/settings.json` ([settings.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/core/settings.ts)).
- Offene Fragen, die Liste gekoppelter Geräte, der Schlüssel dieses Geräts, Dateien von gekoppelten Geräten und ein Protokoll, das Kennungen und keinen Text aus Unterhaltungen enthält: `~/.local/state/lotsman` ([paths.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/core/paths.ts), [action-log.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/core/action-log.ts)).
- Die Optionen, die ein Agent zuletzt angeboten hat: `~/.cache/lotsman` ([config-cache.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/core/config-cache.ts)).
- Sprachmodelle, sobald du Sprache benutzt hast.

Das sind die Pfade unter Linux. Lotsman verschlüsselt die Dateien nicht. Agenten führen eigene Aufzeichnungen in ihren eigenen Ordnern.

Lotsman läuft ohne Sandbox. Das Flatpak bittet um Zugriff auf alle deine Dateien, weil ein Agent mit ihnen arbeiten muss ([Flatpak-Manifest](https://github.com/JumpLink/lotsman/blob/v0.8.1/eu.jumplink.Lotsman.json)).

## 4. Passwörter und Schlüssel

Der Schlüssel für einen Sprachdienst im Netz sowie Token und geheime Header von MCP-Servern liegen im Schlüsselbund deines Desktops, nicht in einer Datei ([speech-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/frontends/gui/speech-keyring.ts), [mcp-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/frontends/gui/mcp-keyring.ts)). Meldest du dich bei einem Modellanbieter an, speichert der Agent die Anmeldung. Lotsman reicht einen API-Schlüssel an den Agenten weiter und behält ihn nicht.

## 5. Verbindungen, die Lotsman von sich aus aufbaut

**Suche nach gekoppelten Geräten in deinem Netz.** Solange das Fenster offen ist oder `lotsman listen` läuft, sendet Lotsman alle paar Sekunden ein kurzes Signal ins lokale Netz und wartet auf Verbindungen anderer Geräte, auch wenn du keines gekoppelt hast. Das Signal enthält weder deinen Namen noch den Namen deines Rechners. Eine Verbindung ist verschlüsselt, und nur Geräte, die du gekoppelt hast, werden angenommen ([window-node.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/core/window-node.ts), [device-node.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/questions/device-node.ts)). Es gibt keinen Server dazwischen. Startest du das Fenster mit der Umgebungsvariable `LOTSMAN_DEVICES=0`, tut das Fenster das nicht.

Ohne etwas, das du einrichtest oder startest, baut Lotsman keine weitere Verbindung ins Netz auf.

## 6. Verbindungen für Funktionen, die du benutzt

- **Gekoppelte Geräte.** Ein Gerät, das du koppelst, sieht den Namen deines Rechners und deine Sitzungen, kann für dich antworten, auch wenn ein Agent um Erlaubnis fragt, und kann Sitzungen starten und dir Dateien senden. Du kannst jedes dieser Rechte wegnehmen oder das Gerät entfernen ([device-manager.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/device-manager.ts)).
- **Sprechen und Diktieren** (Linux). Die Sprache wird auf deinem Rechner erkannt, Aufnahmen verlassen ihn nicht. Beim ersten Mal wird ein Sprachmodell von `huggingface.co` geladen, mehrere hundert Megabyte. Bei einer getakteten Verbindung fragt Lotsman vorher ([model-download.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/model-download.ts)).
- **Vorlesen** (Linux). Die Stimme läuft auf deinem Rechner. Beim ersten Mal wird eine Stimme von `huggingface.co` geladen, wenn dein System keine mitbringt. In den Einstellungen kannst du einen Sprachserver unter einer Adresse wählen, die du einträgst, oder den Dienst von Mistral (`api.mistral.ai`) mit deinem eigenen Schlüssel. Dann gehen die vorzulesenden Sätze dorthin ([hosted-speech.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/hosted-speech.ts)).
- **MCP-Server.** Das sind Werkzeuge, die du für den Agenten hinzufügst. Lotsman gibt sie an den Agenten weiter, verbindet sich für die Seite mit den Sitzungsinfos selbst mit ihnen und übernimmt die Anmeldung, wenn ein Server eine braucht. Bei einer Anmeldung nennt Lotsman als Kennung die Adresse einer öffentlichen Datei, `https://jumplink.github.io/lotsman/oauth/client.json`. Der Server, bei dem du dich anmeldest, kann sie von GitHub abrufen. Die Datei enthält nichts über dich ([mcp-oauth.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/app/src/core/mcp-oauth.ts)).
- **Messenger.** Hast du für `lotsman listen` einen Messenger eingerichtet, gehen Fragen und Antworten durch das Programm, das du dort angegeben hast ([source.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/messenger/source.ts)).
- **Eigene Modellserver.** Fügst du ein lokales Modell oder einen anderen Endpunkt hinzu, fragt Lotsman diese Adresse, welche Modelle sie hat ([api.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/custom/api.ts)).
- **Anmeldung.** Für die Anmeldung bei einem Anbieter startet Lotsman einen kleinen Server von OpenCode, den nur dein eigener Rechner erreicht. Die Anmeldeseite öffnet sich in deinem Browser ([server.ts](https://github.com/JumpLink/lotsman/blob/v0.8.1/packages/core/src/agents/server.ts)).

## 7. Installation

Die Pakete werden von GitHub geladen. Installierst du das Flatpak, wird OpenCode von `registry.npmjs.org` geladen und mit einer festen Prüfsumme verglichen ([Flatpak-Manifest](https://github.com/JumpLink/lotsman/blob/v0.8.1/eu.jumplink.Lotsman.json)). `lotsman agents --install` macht dasselbe, nachdem es dich gefragt hat. Wie bei jedem Download sieht der Server deine IP-Adresse.

## 8. Deine Rechte

Der Entwickler hat aus der App keine personenbezogenen Daten von dir, es gibt dort also nichts zu beauskunften oder zu löschen. Deine Daten liegen auf deinem Rechner und, soweit du sie benutzt, bei den oben genannten Diensten; wende dich dafür an deren eigene Kanäle. Löschst du die Ordner aus Abschnitt 3, sind die Daten weg, die Lotsman in Dateien gespeichert hat. Fragen zu dieser Seite: pascal@jumplink.eu.

## 9. Änderungen

Diese Seite beschreibt die Version, die man herunterladen kann. Sie wird mit jeder Version erneuert, die etwas hier Beschriebenes ändert.
