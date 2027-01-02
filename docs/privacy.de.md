# Datenschutz

Diese Seite beschreibt, was die App Lotsman mit deinen Daten macht. Sie ist eine Desktop-App mit Kommandozeile, kein Online-Dienst. Beschrieben ist Version 0.12.0. Die App ist Open Source, deshalb verlinken wichtige Aussagen auf die Quelldatei, auf der sie beruhen, und lassen sich nachprüfen, statt geglaubt werden zu müssen.

Die Angaben zum Anbieter stehen im [Impressum](../legal-notice/). Kontakt bei Datenschutzfragen: Pascal Garber, JumpLink, pascal@jumplink.eu.

## 1. Der Entwickler erhält keine Daten

Der Entwickler betreibt keinen Server für diese App. Im Quelltext gibt es keine Analyse, keine Absturzberichte und keine Telemetrie. Lotsman sucht nicht nach neuen Versionen von sich und aktualisiert sich nicht selbst. Nach neuen Versionen deiner Agenten sucht es, siehe Abschnitt 5.

## 2. Der Agent und sein Anbieter sind eigenständig

Lotsman zeigt eine Unterhaltung zwischen dir und einem Coding-Agenten. Der Agent ist ein eigenes Programm von jemand anderem: OpenCode, Claude Code oder Pi. Lotsman startet ihn auf deinem Rechner und gibt ihm, was du schreibst, die Bilder, die du anhängst, und den Ordner, den du gewählt hast. Dort kann der Agent Dateien lesen und ändern und Befehle ausführen.

Der Agent sendet, was er für eine Antwort braucht, an den Anbieter des Modells, das du gewählt hast, mit deinem eigenen Konto. Das kann den Inhalt deiner Dateien einschließen. Agenten können auch eigene Verbindungen aufbauen, etwa um nach Updates zu suchen. Was der Agent und der Anbieter mit den Daten tun, richtet sich nach deren Bedingungen und Datenschutzerklärungen, nicht nach dieser Seite. Lotsman hat darauf keinen Einfluss.

In diesen Fällen startet Lotsman einen Agenten oder gibt ihm Arbeit, ohne dass du etwas schreibst:

- Nachdem das Fenster offen ist, startet es kurz deine installierten Agenten, um zu erfahren, welche Modelle sie anbieten. Es wird keine Nachricht gesendet.
- Gibt ein Agent einer neuen Unterhaltung keinen eigenen Titel, fragt Lotsman nach einem, mit dem Anfang der ersten Nachricht und Antwort. Gefragt werden von sich aus derselbe Agent und dasselbe Modell. In den Einstellungen kannst du ein anderes wählen oder es abschalten ([session-naming.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/session-naming.ts)).
- Arbeit, die ein Neustart oder ein Absturz unterbrochen hat, geht von selbst weiter ([continue-sessions.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/continue-sessions.ts)).
- Wenn du es einschaltest, sucht ein Agent nach der Ursache, sobald der Arbeitsspeicher knapp wird ([memory-agent.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/memory-agent.ts)).

Agenten können deine anderen Unterhaltungen in Lotsman lesen und dorthin schreiben. Text aus einer Unterhaltung kann so zum Anbieter einer anderen gelangen. Ein Agent mit einem kostenlosen oder unbekannten Modell bekommt diesen Text nicht. Begrenzen kannst du das mit `agentCalls` in der Einstellungsdatei ([agent-calls.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/agent-calls.ts)).

Manche kostenlosen Modelle dürfen speichern, was du sendest, und es zum Training verwenden. Lotsman zeigt eine Warnung, solange ein solches Modell benutzt wird ([free-models.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/free-models.ts)).

## 3. Was auf deinem Rechner gespeichert wird

- Deine Unterhaltungen, mit kleinen Vorschauen angehängter Bilder und den Seiten, die ein Agent für dich gebaut hat: `~/.local/share/lotsman/sessions.d`. Nur dein Benutzerkonto kann sie lesen. Beim Archivieren bleiben sie, *Löschen …* entfernt sie. Hat Lotsman die Unterhaltungen einer älteren Version dorthin übernommen, liegt die alte Datei noch als `sessions.v1-backup.json` daneben ([store.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/session/src/store.ts)).
- Deine Einstellungen: `~/.config/lotsman/settings.json` ([settings.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/settings.ts)).
- Arbeitsordner, die Lotsman für eine Unterhaltung angelegt hat: `~/.local/share/lotsman/worktrees`. Nachdem du die Unterhaltung archiviert hast, entfernt Lotsman den Ordner und sichert seine Commits, Änderungen und neuen Dateien in `~/.local/share/lotsman/worktrees.d`. Eine solche Sicherung kann alles enthalten, was im Ordner war. Sie verschwindet, wenn du die Unterhaltung löschst ([own-folders.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/own-folders.ts)).
- Text, den du geschrieben und nicht gesendet hast, offene Fragen, was unterbrochen wurde, die Liste gekoppelter Geräte, der Schlüssel dieses Geräts, die Adresse deines Relays und die Schlüssel dafür, Dateien von gekoppelten Geräten, wie viel von deinem Kontingent übrig ist, wann Arbeitsspeicher oder Speicherplatz knapp war und welche Programme am meisten brauchten, und ein Protokoll, das Kennungen und keinen Text aus Unterhaltungen enthält: `~/.local/state/lotsman` ([paths.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/paths.ts), [action-log.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/action-log.ts)).
- Ein temporärer Ordner für jede Unterhaltung, in den Agenten bei der Arbeit Dateien legen: `~/.cache/lotsman/tmp`. Er wird einen Tag nach dem Archivieren oder Löschen der Unterhaltung entfernt, außer er wird noch benutzt oder enthält Arbeit, die es sonst nirgends gibt ([session-tmp.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/session-tmp.ts)).
- Die Optionen, die ein Agent zuletzt angeboten hat, und die neuesten Versionen deiner Agenten: `~/.cache/lotsman` ([config-cache-file.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/config-cache-file.ts)).
- Sprachmodelle, sobald du Sprache benutzt hast. Was du sagst, wird nicht als Aufnahme gespeichert, nur als Text deiner Nachricht.

Das sind die Pfade unter Linux. Das Flatpak legt die meisten unter `~/.var/app/eu.jumplink.Lotsman` ab. Lotsman verschlüsselt die Dateien nicht. Agenten führen eigene Aufzeichnungen in ihren eigenen Ordnern.

Lotsman läuft ohne Sandbox. Das Flatpak bittet um Zugriff auf alle deine Dateien, weil ein Agent mit ihnen arbeiten muss ([Flatpak-Manifest](https://github.com/JumpLink/lotsman/blob/v0.12.0/eu.jumplink.Lotsman.json)).

## 4. Passwörter und Schlüssel

Der Schlüssel für einen Sprachdienst im Netz sowie Token und geheime Header von MCP-Servern liegen im Schlüsselbund deines Desktops, nicht in einer Datei ([speech-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/frontends/gui/speech-keyring.ts), [mcp-keyring.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/frontends/gui/mcp-keyring.ts)). Meldest du dich bei einem Modellanbieter an, speichert der Agent die Anmeldung. Lotsman reicht einen API-Schlüssel an den Agenten weiter und behält ihn nicht. Speicherst du einen Schlüssel für einen Sprachdienst, fragt Lotsman diesen Dienst einmal, ob er ihn annimmt; gesendet wird nur der Schlüssel ([speech-key.ts](https://github.com/JumpLink/lotsman/blob/main/packages/core/src/speech-key.ts)).

## 5. Verbindungen, die Lotsman von sich aus aufbaut

**Suche nach gekoppelten Geräten in deinem Netz.** Solange das Fenster offen ist oder `lotsman listen` läuft, sendet Lotsman alle paar Sekunden ein kurzes Signal ins lokale Netz und wartet auf Verbindungen anderer Geräte, auch wenn du keines gekoppelt hast. Das Signal enthält weder deinen Namen noch den Namen deines Rechners. Eine Verbindung ist verschlüsselt, und nur Geräte, die du gekoppelt hast, werden angenommen ([window-node.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/window-node.ts), [device-node.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/questions/device-node.ts)). Es gibt keinen Server dazwischen. Startest du das Fenster mit der Umgebungsvariable `LOTSMAN_DEVICES=0`, tut das Fenster das nicht.

**Suche nach neuen Versionen deiner Agenten.** Einmal am Tag, solange das Fenster offen ist, fragt Lotsman nach der neuesten Version der Agenten, die auf deinem Rechner installiert sind: bei `downloads.claude.ai` für Claude Code, `opencode.ai` für OpenCode, `pi.dev` für Pi und bei der npm-Registry (`registry.npmjs.org` oder die, die du eingerichtet hast) für die von dort installierten. Gesendet wird nur der Name des Programms, nicht deine Version. Wie bei jeder Verbindung sieht der Server deine IP-Adresse. *Agenten und Updates* in den Einstellungen schaltet das ab. Wählst du dort *Von selbst*, lädt und installiert Lotsman die Updates auch ([latest-versions.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/latest-versions.ts)).

Ohne etwas, das du einrichtest oder startest, baut Lotsman keine weitere Verbindung ins Netz auf.

## 6. Verbindungen für Funktionen, die du benutzt

- **Gekoppelte Geräte.** Ein Gerät, das du koppelst, sieht den Namen deines Rechners und deine Sitzungen, kann für dich antworten, auch wenn ein Agent um Erlaubnis fragt, kann Sitzungen starten, verschieben, archivieren und löschen und kann dir Dateien senden. Verschiebst du eine Unterhaltung auf ein Gerät, geht ihr Text dorthin. Um einen Kopplungscode zu scannen, benutzt Lotsman die Kamera; das Bild bleibt auf deinem Rechner. Du kannst jedes dieser Rechte wegnehmen oder das Gerät entfernen ([device-manager.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/device-manager.ts)).
- **Gekoppelte Geräte über das Internet.** Aus, bis du ein Relay einträgst und es für ein Gerät einschaltest. Ein Relay ist ein kleines Programm auf einem Server, das du betreibst oder jemand, dem du vertraust; der Entwickler betreibt keines. Solange es eingeschaltet ist, bleibt Lotsman damit verbunden. Was darüber läuft, ist zwischen deinen Geräten verschlüsselt, und das Relay kann es nicht lesen. Wer es betreibt, sieht den Namen, unter dem ein Gerät dort eingetragen wurde, von welcher IP-Adresse und wann sich jedes Gerät verbindet, welche zwei Verbindungen zusammengehören und wie viele Daten durchgehen ([devices-internet.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/devices-internet.ts)).
- **Sprechen und Diktieren** (Linux). Die Sprache wird auf deinem Rechner erkannt, Aufnahmen verlassen ihn nicht, außer du wählst in den Einstellungen einen Dienst zum Zuhören: Dann hört er dich, solange ein Gespräch zuhört, und bekommt die Aufnahme dessen, was du diktierst, wenn du die Taste loslässt, mit deinem eigenen Schlüssel. Bevor das erste Diktat an einen Dienst geht, fragt Lotsman dich. elbic (`api.eu.elbic.com`) hört auf Servern in der EU und löscht das Gehörte, Mistral (`api.mistral.ai`) behält es 30 Tage, ElevenLabs (`api.elevenlabs.io`) kann es in den USA speichern. Kein anderer Dienst als der gewählte wird gefragt. Die Eingabezeile und die Sprechansicht zeigen das an, während du sprichst, und ein Profil mit local-only nutzt es nie ([hosted-hearing.ts](https://github.com/JumpLink/lotsman/blob/main/packages/core/src/hosted-hearing.ts), [hosted-dictation.ts](https://github.com/JumpLink/lotsman/blob/main/packages/core/src/hosted-dictation.ts)). Ohne einen Dienst wird beim ersten Mal ein Sprachmodell von `huggingface.co` geladen, mehrere hundert Megabyte. Bei einer getakteten Verbindung fragt Lotsman vorher ([model-download.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/model-download.ts)).
- **Vorlesen** (Linux). Die Stimme läuft auf deinem Rechner. Beim ersten Mal wird eine Stimme von `huggingface.co` geladen, wenn dein System keine mitbringt. In den Einstellungen kannst du einen Sprachserver unter einer Adresse wählen, die du einträgst, oder den Dienst von Mistral (`api.mistral.ai`) oder ElevenLabs (`api.elevenlabs.io`) mit deinem eigenen Schlüssel. Dann gehen die vorzulesenden Sätze dorthin ([hosted-speech.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/hosted-speech.ts)).
- **Seiten, die ein Agent baut.** Eine Seite öffnet sich, wenn du auf *Seite öffnen* drückst, in einem Prozess ohne Zugriff auf das Netz und deine Dateien ([page-process.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/page/src/page-process.ts)). Was sie schreiben will, kommt in deine Nachricht, und du entscheidest, ob du sie sendest. Ein Link öffnet sich in deinem Browser, nachdem du der Adresse zugestimmt hast.
- **MCP-Server.** Das sind Werkzeuge, die du für den Agenten hinzufügst. Lotsman gibt sie an den Agenten weiter, verbindet sich für die Seite mit den Sitzungsinfos selbst mit ihnen und übernimmt die Anmeldung, wenn ein Server eine braucht. Bei einer Anmeldung nennt Lotsman als Kennung die Adresse einer öffentlichen Datei, `https://jumplink.github.io/lotsman/oauth/client.json`. Der Server, bei dem du dich anmeldest, kann sie von GitHub abrufen. Die Datei enthält nichts über dich ([mcp-oauth.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/mcp-oauth.ts)).
- **Ein eigener Arbeitsordner für eine Unterhaltung.** Schaltest du das für eine neue Unterhaltung in einem Git-Projekt ein, holt git den neuesten Stand von dem Server, von dem das Projekt stammt, mit deiner eigenen Anmeldung dort ([own-folders.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/app/src/core/own-folders.ts)).
- **Agenten installieren und aktualisieren.** Drückst du *Aktualisieren…* oder lässt Lotsman einen Agenten oder seinen Adapter installieren, kommt der Download vom Hersteller des Agenten oder von der npm-Registry ([install.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/install.ts)).
- **Eigene Modellserver.** Fügst du ein lokales Modell oder einen anderen Endpunkt hinzu, fragt Lotsman diese Adresse, welche Modelle sie hat ([api.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/custom/api.ts)).
- **Anmeldung.** Für die Anmeldung bei einem Anbieter startet Lotsman einen kleinen Server von OpenCode, den nur dein eigener Rechner erreicht. Die Anmeldeseite öffnet sich in deinem Browser ([server.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/server.ts)).

## 7. Installation

Die Pakete werden von GitHub geladen. Das Flatpak von dort enthält OpenCode ([check-flatpak.sh](https://github.com/JumpLink/lotsman/blob/v0.12.0/scripts/check-flatpak.sh)). Die anderen Pakete enthalten keinen Agenten. Ist auf deinem Rechner keiner, bietet Lotsman an, OpenCode einzurichten. Erst wenn du *Herunterladen und starten* drückst oder `lotsman agents --install` aufrufst und zustimmst, lädt es OpenCode von `registry.npmjs.org` und vergleicht es mit einer festen Prüfsumme ([install.ts](https://github.com/JumpLink/lotsman/blob/v0.12.0/packages/core/src/agents/install.ts)). Wie bei jedem Download sieht der Server deine IP-Adresse.

## 8. Deine Rechte

Der Entwickler hat aus der App keine personenbezogenen Daten von dir, es gibt dort also nichts zu beauskunften oder zu löschen. Deine Daten liegen auf deinem Rechner und, soweit du sie benutzt, bei den oben genannten Diensten; wende dich dafür an deren eigene Kanäle. Löschst du die Ordner aus Abschnitt 3, sind die Daten weg, die Lotsman in Dateien gespeichert hat. Fragen zu dieser Seite: pascal@jumplink.eu.

## 9. Änderungen

Diese Seite beschreibt die Version, die man herunterladen kann. Sie wird mit jeder Version erneuert, die etwas hier Beschriebenes ändert.
