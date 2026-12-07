<div align="center">

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-light.png" />
  <img src="docs/assets/banner-dark.png" alt="Wardarr: ein ruhiger Ort für deinen ganzen Medien-Stack. Selbst gehostete Zentrale für die *arr-Apps, Download-Clients, Medienserver, Seerr und Tdarr." width="100%" />
</picture>

<a href="https://mki002.github.io/wardarr-app/"><b>Live-Demo ausprobieren</b></a> ·
<a href="#installation">Installation</a> ·
<a href="#ein-rundgang">Rundgang</a> ·
<a href="#einstellungen">Einstellungen</a> ·
<a href="#anleitungen">Anleitungen</a> ·
<a href="README.md">English</a>

[![CI](https://github.com/MKI002/wardarr-app/actions/workflows/ci.yml/badge.svg)](https://github.com/MKI002/wardarr-app/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/MKI002/wardarr-app?color=5b45e0&label=release)](https://github.com/MKI002/wardarr-app/releases)
[![Container-Image](https://img.shields.io/badge/image-ghcr.io-5b45e0)](https://github.com/MKI002/wardarr-app/pkgs/container/wardarr-app)
[![Live-Demo](https://img.shields.io/badge/demo-live-5b45e0)](https://mki002.github.io/wardarr-app/)
[![Lizenz: MIT](https://img.shields.io/badge/license-MIT-5b45e0.svg)](LICENSE)

</div>

Wardarr hält Wache über deine \*arr-Apps, Download-Clients, Medienserver, Seerr und Tdarr,
damit du es nicht musst. Es fasst Probleme nach ihrer Ursache zusammen, befreit hängende
Downloads mit Bedacht, sucht fehlende Titel in ruhigem Tempo und lässt alle zu Hause etwas zum
Anschauen anfragen. Es zeigt auch, wer gerade schaut, von wo, und ob dein Upload das trägt.

<p align="center">
  <img src="docs/assets/tour.gif" alt="Ein kurzer Rundgang durch Wardarr: Übersicht, Probleme, Dienstekarte, Stöbern, Statistik, Kalender, Dateibewertung, hängende Downloads, Indexer-Vergleich und die Befehlspalette" width="100%" />
</p>

<p align="center"><sub>Alle Bilder zeigen die erfundene Demo-Umgebung. Titel, Benutzer und Zahlen sind ausgedacht; die Filme sind gemeinfrei. Die Oberfläche gibt es auch auf Deutsch.</sub></p>

## Warum Wardarr

Ein Medien-Stack besteht aus einem Dutzend Apps, die jede ein bisschen wissen. Fällt ein
Indexer aus, beschweren sich drei von ihnen an drei verschiedenen Stellen. Wardarr liest sie
alle, findet heraus, was wirklich passiert ist, und sagt es dir in einem Satz, die Lösung einen
Klick entfernt. Alles andere folgt derselben Idee: **auf einen Blick zeigen, was zählt, den
Rest auf Nachfrage erklären und nie hinter deinem Rücken handeln.**

- **Ruhig von Haus aus.** Was sich innerhalb einer Minute selbst erledigt, bleibt still.
  Hängende Downloads starten in der Vorschau, die Auto-Suche hat ein Budget, und jeder
  Profilabgleich zeigt vorher eine Vorschau.
- **Für dein Setup gemacht.** Zwei Sonarr, ein 4K-Radarr, drei Medienserver: Jedes Produkt
  lässt sich beliebig oft verbinden. Wardarr erkennt Version und API jedes Dienstes und zieht
  nach einem Update mit.
- **Deins.** Ein Container, eine SQLite-Datei, kein Cloud-Konto, keine Telemetrie, kein
  Nach-Hause-Telefonieren.
- **Privat von Grund auf.** Karte und Ortssuche laufen auf deinem eigenen Server, mit Dateien
  von dort; Wardarr schickt nie eine Adresse an einen Suchdienst und lädt nie selbst eine
  Datenbank herunter. Adressen von Abspielgeräten bleiben standardmäßig nur als Fingerabdruck
  gespeichert (auf Wunsch verkürzt, vollständig oder gar nicht), und nur Admins sehen Adressen
  oder Orte.

## Was es kann

- **Probleme nach Ursache**, die Lösung einen Klick entfernt, und eine Karte, wie dein Stack zusammenhängt.
- **Stöbern und anfragen** über Seerr, mit einem Kalender für alle \*arr-Apps.
- **Wiedergabe:** jeder laufende Stream mit sicherer Stream-Steuerung, eine Karte, woher Wiedergaben
  kamen, und eine Prüfung, ob dein Upload deine Streams trägt. Neue Streams erscheinen binnen
  Sekunden, und sofort, wenn dein Medienserver Wardarr ruft.
- **Personen:** Zuschauer über alle Server hinweg und das eine Gerät, das einen Server zum Umwandeln zwingt.
- **Statistik und Speicher** mit Prognose für jede Platte.
- **Dateibewertung, Auto-Suche in ruhigem Tempo, Profilabgleich mit den TRaSH Guides** und Tdarr.
- **Hängende Downloads** mit Bedacht behandelt, gefährliche Dateitypen draußen, Indexer im Vergleich.
- **Benachrichtigungen und Backups**, auf Deutsch und Englisch.

## Ein Rundgang

Wardarr hat acht Orte in der Seitenleiste, einen für jede Frage, mit der du es öffnest.

### Start: Ist alles in Ordnung?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/issues.png" alt="Probleme: ein Eintrag je Ursache, der Verlauf der letzten 14 Tage und die am stärksten betroffenen Dienste" /></td>
    <td width="50%"><img src="docs/screenshots/map.png" alt="Dienstekarte: alle Dienste, wie sie verbunden sind und welche Platten sie teilen" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Probleme nach Ursache, nicht nach Meldung.</b> Ein ausgefallener Indexer wird zu einem Problem mit den betroffenen Instanzen, der Lösung und einem Link zur passenden Einstellungsseite. Bekanntes lässt sich stummschalten, gelöste Probleme bleiben im Verlauf.</td>
    <td valign="top"><b>Eine Karte deines Stacks</b>, gezeichnet aus dem, was die Dienste übereinander melden: welche App an welchen Download-Client schickt, welche Platte sie teilen und wo es hakt.</td>
  </tr>
</table>

Die **Übersicht** beantwortet die Frage auf einem Bildschirm: was dich braucht, was gerade gestreamt und was gerade geladen wird.

### Entdecken: Was kann ich mir wünschen, und wann kommt es?

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/discover.png" alt="Stöbern: angesagte Filme und Serien, markiert, wenn sie schon da, unterwegs oder angefragt sind" /></td>
    <td width="33%"><img src="docs/screenshots/requests.png" alt="Anfragen, die auf Freigabe warten, freigegeben, unterwegs oder verfügbar sind" /></td>
    <td width="33%"><img src="docs/screenshots/calendar.png" alt="Kalender: Termine der nächsten Tage aus allen Sonarr, Radarr, Lidarr und Readarr" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Stöbern und anfragen.</b> Trends, Beliebtes und Suche. Anfragen laufen über Seerr als der richtige Seerr-Benutzer, damit Rechte, Kontingente und Freigaben dort bleiben. Standard oder 4K.</td>
    <td valign="top"><b>Anfragen</b> freigeben, ablehnen, anpassen oder neu senden, mit jedem Schritt von „wartet“ bis „verfügbar“.</td>
    <td valign="top"><b>Kalender: Was kommt.</b> Ein Kalender für alle Sonarr, Radarr, Lidarr und Readarr; derselbe Termin aus zwei Instanzen erscheint einmal. Dazu ein privater iCal-Link für deine Kalender-App.</td>
  </tr>
</table>

### Wiedergabe: Wer schaut, und wie kommt es bei ihm an?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/now.png" alt="Läuft gerade: die Streams auf den Medienservern, wie jeder beim Abspielgerät ankommt, mit Schaltflächen zum Senden einer Nachricht oder Beenden eines Streams" /></td>
    <td width="50%"><img src="docs/screenshots/origins.png" alt="Herkunft: der Anteil der Wiedergaben von außerhalb des Heimnetzes, eine Karte der Orte, aus denen Wiedergaben kamen, und ein Paar zum Hinschauen" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Läuft gerade.</b> Jeder Stream auf Jellyfin, Plex und Emby, wie er beim Abspielgerät ankommt, und zuerst die, auf die jemand wartet. Admins können eine Nachricht senden (Jellyfin, Emby) oder einen Stream beenden (alle drei); nichts passiert ohne deine Bestätigung, und jede Aktion wird protokolliert. <a href="docs/guide/watching.md">Anleitung</a> (englisch)</td>
    <td valign="top"><b>Herkunft.</b> Woher Wiedergaben kamen, auf einer Karte, die mit Wardarr mitkommt, damit kein Kartendienst etwas erfährt. Sie braucht eine Standort-Datenbank, die du bereitstellst; ohne sie zeigt sie trotzdem, wie viel von außerhalb deines Heimnetzes kam. Zwei weit entfernte Orte gleichzeitig sind ein Grund zum Hinschauen, kein Urteil. <a href="docs/guide/origins.md">Anleitung</a> (englisch)</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/delivery.png" alt="Übertragung: wie viele Streams zur Hauptzeit zusätzlich in den Upload gepasst hätten, und die Auslastung des Uploads über 30 Tage" /></td>
    <td width="50%"><img src="docs/screenshots/stream-pause.png" alt="Pause beim Streamen: was zurückgehalten wird, während jemand schaut, welche Streams zählen und die letzten Pausen" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Übertragung: Trägt mein Upload meine Streams?</b> Du sagst Wardarr deine Upload-Geschwindigkeit; es sagt, wie viele Streams zur Hauptzeit noch gepasst hätten und wann der Upload fast voll war. Abspielgeräte zu Hause zählen nie dagegen. Eine weitere Ansicht zeigt die Datenmenge pro Person. <a href="docs/guide/delivery.md">Anleitung</a> (englisch)</td>
    <td valign="top"><b>Pause beim Streamen</b>, ebenfalls unter Übertragung. Während jemand schaut, pausiert SABnzbd oder wird gedrosselt und Tdarr-Knoten warten, jeweils mit eigener Regel (jeder Stream oder nur umgewandelte, zu Hause oder unterwegs, wie viele). Wardarr gibt nur zurück, was es selbst pausiert hat.</td>
  </tr>
</table>

### Personen: Wer schaut, und womit?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/people.png" alt="Personen: eine Zeile je Zuschauer mit einem Punkt je Medienserver und ein Vorschlag, Konten zusammenzulegen, die nach einer Person aussehen" /></td>
    <td width="50%"><img src="docs/screenshots/devices.png" alt="Geräte: die Geräte, die den größten Teil der Umwandlungslast verursachen, mit dem Grund je Gerät" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Personen.</b> Eine Zeile je Zuschauer, ein Punkt je Medienserver. Sehen Konten auf zwei Servern nach einer Person aus, schlägt Wardarr eine Zusammenlegung vor und zeigt seine Belege; nichts wird ohne deine Wahl zusammengelegt, und jede Änderung lässt sich rückgängig machen. <a href="docs/guide/people.md">Anleitung</a> (englisch)</td>
    <td valign="top"><b>Geräte.</b> Welches Gerät einen Server am meisten zum Umwandeln bringt, meist wegen was, und was es stoppen würde. Die Last ist eine ausgewiesene Schätzung des relativen Aufwands, keine Messung der Prozessorauslastung. <a href="docs/guide/devices.md">Anleitung</a> (englisch)</td>
  </tr>
</table>

Läuft gerade, Herkunft, Personen und Geräte sind nur für Admins und erscheinen, sobald ein Medienserver verbunden ist.

### Bibliothek: Was habe ich, und ist noch Platz?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/library.png" alt="Statistik: geschaute Stunden, Wiedergaben pro Tag, wann geschaut wird und die meistgesehenen Titel" /></td>
    <td width="50%"><img src="docs/screenshots/storage.png" alt="Speicher: die knappste Platte mit Prognose, Wachstum pro Tag und den Apps, die sie nutzen" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Statistik.</b> Größe und Anzahl je Medienserver, Wiedergaben pro Tag, wann geschaut wird und die meistgesehenen Titel.</td>
    <td valign="top"><b>Speicher mit Prognose.</b> Jede Platte deiner Apps, einmal gezählt, auch wenn mehrere Apps sie teilen, mit dem Tag, an dem sie im jetzigen Tempo voll ist. Läuft eine Platte bald voll, wird sie zum Problem, bevor Downloads stehen bleiben.</td>
  </tr>
</table>

### Qualität: Wie gut sind meine Dateien, und was tut Wardarr?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/quality.png" alt="Dateibewertung: wie viele Dateien ihr Upgrade-Ziel erreicht haben und was die übrigen zurückhält" /></td>
    <td width="50%"><img src="docs/screenshots/hunting.png" alt="Auto-Suche: verbleibende Aufrufe dieser Stunde, die nächsten geplanten Suchen und die Ergebnisse" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Dateibewertung.</b> Wie nah jede Datei an die beste Datei kommt, die deine Qualitätsprofile erlauben, und welche Formate sie zurückhalten. Die schlechtesten sind einen Klick von einer Suche entfernt.</td>
    <td valign="top"><b>Auto-Suche in ruhigem Tempo.</b> Fehlende Titel und Upgrades werden in kleinen Portionen gesucht, mit einem Budget für API-Aufrufe, einer Pause, wenn Indexer ausfallen, und einer Liste, was als Nächstes kommt und warum.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/trash.png" alt="Profilabgleich: Instanzen im Einklang mit den TRaSH Guides, Vorlagen und der Wächter" /></td>
    <td width="50%"><img src="docs/screenshots/tdarr.png" alt="Transkodierung: gesparter Platz, Nodes mit ihren Jobs und fehlgeschlagene Dateien" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Profilabgleich mit den TRaSH Guides.</b> Qualitätsprofile, Custom Formats, Größen und Benennung für beliebig viele Sonarr und Radarr. Jeder Abgleich zeigt vorher jede Änderung Feld für Feld und legt ein Backup zum Zurückrollen an; ein Wächter meldet Abweichungen oder behebt sie.</td>
    <td valign="top"><b>Transkodierung.</b> Was Tdarr gespart hat, seine Nodes und ihre Worker und die fehlgeschlagenen Dateien. Ein Node, der offline geht, oder ein Job, der sich nicht mehr bewegt, wird zum Problem.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/converted-streams.png" alt="Umgewandelte Streams: der Anteil der Streamzeit, den die Medienserver umgewandelt haben, pro Tag, mit der Ursache" /></td>
    <td width="50%" valign="top"><br /><b>Umgewandelte Streams.</b> Welche Formate und Abspielgeräte Plex, Jellyfin und Emby beim Schauen zum Umwandeln bringen, wie viel Zeit das kostet und was es stoppen würde. Es geht um Streams, nicht um Tdarr, das Dateien auf der Platte umwandelt. <a href="docs/guide/converted-streams.md">Anleitung</a> (englisch)</td>
  </tr>
</table>

**Jeder automatische Schritt beginnt vorsichtig.** Erst kommt die Vorschau, Budgets begrenzen die Last auf deinen Indexern, und der Wechsel von Vorschau zu Ausführen ist immer dein Klick.

### Downloads: Was hängt, und was wurde abgewehrt?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/cleaner.png" alt="Hängende Downloads im Vorschaumodus mit den beobachteten Downloads und ihren Verwarnungen" /></td>
    <td width="50%"><img src="docs/screenshots/gatekeeper.png" alt="Gesperrte Dateien: Downloads mit gefährlichen Dateitypen, die Indexer, von denen sie kamen, und was zuletzt gesperrt wurde" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Hängende Downloads, mit Bedacht.</b> Wardarr startet in der Vorschau und zeigt, was es tun würde. Hängende, fehlgeschlagene und stockende Downloads sammeln Verwarnungen, bevor etwas entfernt wird, und saubere Importe warten auf deine Prüfung.</td>
    <td valign="top"><b>Gesperrte Dateien.</b> Dateitypen, die nie in ein Release gehören (<code>.exe</code>, <code>.scr</code>, <code>.lnk</code>), bleiben aus deinen Downloads draußen, und jeder gesperrte Download zählt gegen den Indexer, der ihn geschickt hat.</td>
  </tr>
</table>

### Indexer: Welche lohnen sich?

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/indexers.png" alt="Indexer-Status aus Prowlarr mit Abfragen, Grabs, Fehlern und Antwortzeiten" /></td>
    <td width="50%"><img src="docs/screenshots/indexer-insights.png" alt="Vergleich: erfolgreiche Suchen, woher jede App ihre Indexer bezieht und was einen Blick wert ist" /></td>
  </tr>
  <tr>
    <td valign="top"><b>Status.</b> Abfragen, Grabs, Fehler und Antwortzeiten je Indexer aus Prowlarr, und welche Apps ohne funktionierenden Indexer dastehen.</td>
    <td valign="top"><b>Vergleich.</b> Ob jede App ihre Indexer aus Prowlarr bezieht, eigene hat oder beides, welche Einträge fehlen oder doppelt sind und wie jeder Indexer abschneidet, vom letzten Tag bis zu 90 Tagen.</td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/screenshots/indexer-priorities.png" alt="Prioritäten: die Bewertung jedes Indexers und die Priorität, die Wardarr beim nächsten Lauf setzen würde" /></td>
    <td width="50%" valign="top"><br />In den <b>Einstellungen</b> liegen die Verbindungen, Benutzer, <b>Benachrichtigungen</b> (E-Mail, ntfy, Discord, Gotify, Telegram oder jeder Webhook) und <b>Backups</b> mit Smart Retention, einem Backup vor jedem Datenbank-Update und Wiederherstellen mit einem Klick.</td>
  </tr>
  <tr>
    <td valign="top"><b>Prioritäten.</b> Ein optionaler täglicher Lauf macht aus den Bewertungen Indexer-Prioritäten in Prowlarr und in den Apps, die Prowlarr nicht abgleicht. Nur Vorschau, bis du es anders willst.</td>
  </tr>
</table>

### Überall

<table>
  <tr>
    <td width="64%"><img src="docs/screenshots/palette.png" alt="Befehlspalette, mit Strg K geöffnet, Suche nach Radarr" /></td>
    <td width="18%"><img src="docs/screenshots/phone-dark.png" alt="Wardarr-Übersicht auf dem Handy im dunklen Design" /></td>
    <td width="18%"><img src="docs/screenshots/phone-light.png" alt="Wardarr-Übersicht auf dem Handy im hellen Design" /></td>
  </tr>
</table>

Mit <kbd>Strg</kbd> <kbd>K</kbd> (oder <kbd>⌘</kbd> <kbd>K</kbd> oder <kbd>/</kbd>) springst du
zu jeder Seite, Einstellung und jedem Dienst. Dunkles und helles Design folgen deinem System,
die App lässt sich aufs Handy installieren und vollständig mit der Tastatur bedienen, auf
Deutsch und Englisch.

## Unterstützte Dienste

| Art              | Dienste                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Medienverwaltung | <img src="apps/web/src/assets/logos/sonarr.svg" height="16" alt="" /> Sonarr · <img src="apps/web/src/assets/logos/radarr.svg" height="16" alt="" /> Radarr · <img src="apps/web/src/assets/logos/lidarr.svg" height="16" alt="" /> Lidarr · <img src="apps/web/src/assets/logos/whisparr.svg" height="16" alt="" /> Whisparr · <img src="apps/web/src/assets/logos/readarr.svg" height="16" alt="" /> Readarr (upstream eingestellt) · <img src="apps/web/src/assets/logos/bazarr.png" height="16" alt="" /> Bazarr |
| Indexer          | <img src="apps/web/src/assets/logos/prowlarr.svg" height="16" alt="" /> Prowlarr                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Download-Clients | <img src="apps/web/src/assets/logos/sabnzbd.svg" height="16" alt="" /> SABnzbd · <img src="apps/web/src/assets/logos/nzbget.svg" height="16" alt="" /> NZBGet · <img src="apps/web/src/assets/logos/qbittorrent.svg" height="16" alt="" /> qBittorrent · <img src="apps/web/src/assets/logos/transmission.svg" height="16" alt="" /> Transmission · <img src="apps/web/src/assets/logos/deluge.png" height="16" alt="" /> Deluge                                                                                     |
| Medienserver     | <img src="apps/web/src/assets/logos/jellyfin.svg" height="16" alt="" /> Jellyfin · <img src="apps/web/src/assets/logos/plex.svg" height="16" alt="" /> Plex · <img src="apps/web/src/assets/logos/emby.png" height="16" alt="" /> Emby                                                                                                                                                                                                                                                                               |
| Anfragen         | <img src="apps/web/src/assets/logos/seerr.svg" height="16" alt="" /> Seerr                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Transkodierung   | Tdarr                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

Fehlt einer? Adapter sind klein und in sich geschlossen, siehe den
[Adapter-Leitfaden](docs/guide/adapters.md) (englisch).

## Installation

Wardarr läuft als ein Container. Images für `linux/amd64` und `linux/arm64` liegen in der
GitHub Container Registry.

### Docker Compose

```yaml
services:
  wardarr:
    image: ghcr.io/mki002/wardarr-app:latest
    container_name: wardarr
    restart: unless-stopped
    ports:
      - '8484:8484'
    volumes:
      - ./wardarr:/data
    environment:
      TZ: Europe/Berlin
```

```sh
docker compose up -d
```

Ein kommentiertes Beispiel mit allen Optionen liegt in [deploy/docker-compose.yml](deploy/docker-compose.yml).

### docker run

```sh
docker run -d --name wardarr --restart unless-stopped \
  -p 8484:8484 -v "$PWD/wardarr:/data" \
  ghcr.io/mki002/wardarr-app:latest
```

### Unraid

Die Vorlage [deploy/unraid/wardarr.xml](deploy/unraid/wardarr.xml) unter
**Docker → Template repositories** hinzufügen oder nach
`/boot/config/plugins/dockerMan/templates-user/` kopieren. Der Appdata-Ordner wird zu `/data`; die Vorlage startet Wardarr als `99:100`, dem üblichen Unraid-Besitzer von Appdata.
Lege den Ordner vor dem ersten Start mit diesem Besitzer an, denn Docker legt einen fehlenden Ordner als `root` an:

```sh
mkdir -p /mnt/user/appdata/wardarr && chown 99:100 /mnt/user/appdata/wardarr
```

Felder, die du in der Vorlage leer lässt, gelten als nicht gesetzt.

### Erster Start

`http://<dein-server>:8484` öffnen. Der Einrichtungsassistent legt den ersten Admin an und
führt durch das Hinzufügen der Dienste. Nur Admins fügen Dienste hinzu; alle anderen können
entdecken, anfragen und die Bibliothek ansehen.

Der Datenordner muss für Benutzer `1000:1000` beschreibbar sein. Er enthält die
SQLite-Datenbank und den erzeugten Schlüssel, gehört also ins Backup.

## Einstellungen

Alles Weitere wird in der Weboberfläche eingestellt. Diese Umgebungsvariablen sind optional:

| Variable                  | Standard  | Wirkung                                                                                                                                                      |
| ------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `WARDARR_PORT`            | `8484`    | Port, auf dem Wardarr lauscht.                                                                                                                               |
| `WARDARR_HOST`            | `0.0.0.0` | Adresse, auf der Wardarr lauscht.                                                                                                                            |
| `WARDARR_DATA_DIR`        | `/data`   | Datenbank und erzeugter Schlüssel.                                                                                                                           |
| `WARDARR_BACKUP_DIR`      | `backups` | Ordner für die eigenen Backups von Wardarr; ohne Angabe `backups` im Datenordner. Lege ihn wenn möglich auf ein anderes Laufwerk.                            |
| `WARDARR_SECRET_KEY`      | erzeugt   | 32-Byte-Schlüssel (Base64 oder Hex), der gespeicherte Zugangsdaten verschlüsselt. Ohne Angabe wird er beim ersten Start erzeugt und im Datenordner abgelegt. |
| `WARDARR_PUBLIC_URL`      | keine     | Adresse, unter der du Wardarr öffnest, für Links in Benachrichtigungen und Webhooks.                                                                         |
| `WARDARR_TRUST_PROXY`     | `false`   | `X-Forwarded-*`-Headern vertrauen. Hinter einem Reverse Proxy einschalten.                                                                                   |
| `WARDARR_COOKIE_SECURE`   | `auto`    | Secure-Flag am Sitzungs-Cookie; `auto` setzt es bei HTTPS.                                                                                                   |
| `WARDARR_HTTP_TIMEOUT_MS` | `10000`   | Zeitlimit für Aufrufe an deine Dienste.                                                                                                                      |
| `WARDARR_LOG_LEVEL`       | `info`    | `fatal`, `error`, `warn`, `info`, `debug`, `trace` oder `silent`.                                                                                            |
| `WARDARR_TRASH_DIR`       | keiner    | Lokale Kopie der TRaSH Guides, die statt des Downloads von GitHub verwendet wird.                                                                            |
| `WARDARR_GEOIP_CITY`      | keine     | Standort-Datenbank (`.mmdb`, z. B. GeoLite2 City) statt einer in den Einstellungen hochgeladenen. Wardarr lädt nie selbst eine herunter.                     |
| `WARDARR_GEOIP_ASN`       | keine     | Netz-Datenbank (`.mmdb`, z. B. GeoLite2 ASN) statt einer in den Einstellungen hochgeladenen.                                                                 |

### Hinter einem Reverse Proxy

Wardarr auf einer eigenen (Sub-)Domain ausliefern, `WARDARR_TRUST_PROXY=true` setzen und für
Links in Benachrichtigungen `WARDARR_PUBLIC_URL`. WebSockets braucht Wardarr nicht; Live-Updates
laufen über Server-Sent Events, also für `/api/events` das Puffern im Proxy abschalten.

## Sicherheit und Datenschutz

- Jede Seite und jeder API-Aufruf braucht eine Anmeldung, außer Anmeldung, Einrichtung und
  `/healthz`.
- Passwörter werden mit Argon2id gehasht. API-Schlüssel und Tokens werden mit AES-256-GCM
  verschlüsselt, nie an den Browser zurückgegeben und in Logs maskiert.
- Nur Admins fügen Dienste hinzu. Wardarr lehnt Adressen ab, die auf Cloud-Metadaten oder
  Link-Local-Bereiche zeigen, und gibt Zugangsdaten bei Weiterleitungen nie weiter. Dein LAN
  ist erlaubt.
- Der Container läuft als unprivilegierter Benutzer.
- Keine Telemetrie, keine Analyse, kein Nach-Hause-Telefonieren. Poster laden über Wardarr,
  der Poster-Server sieht also nicht, wer zuschaut.
- Orte kommen aus einer Datenbankdatei auf deinem eigenen Server, und die Karte ist eine Datei,
  die mit Wardarr kommt. Keine Adresse, kein Titel und kein Name geht an einen Orts- oder
  Kartendienst; Wardarr lädt nie selbst eine Datenbank herunter.
- Nur Admins sehen Adressen, Orte und Geräte. Standardmäßig behält Wardarr eine Adresse nur
  als Fingerabdruck, erzeugt mit dem geheimen Schlüssel deines Servers; du kannst nur das Netz,
  die ganze Adresse oder nichts wählen, und wie lange (standardmäßig 90 Tage), unter
  Einstellungen → Datenschutz. Siehe [Orte und Adressen](docs/guide/locations.md) (englisch).

Eine Schwachstelle gefunden? Bitte [SECURITY.md](SECURITY.md) lesen.

## Anleitungen

Die Anleitungen sind auf Englisch:

- [Queue Cleaner](docs/guide/queue-cleaner.md)
- [Hunting](docs/guide/hunting.md)
- [Entdecken und Anfragen](docs/guide/discover-and-requests.md)
- [TRaSH Guides](docs/guide/trash-guides.md)
- [Speicher](docs/guide/storage.md)
- [Qualitäts-Score](docs/guide/quality-score.md)
- [Bibliothek und Indexer](docs/guide/library.md)
- [Stack-Map](docs/guide/stack-map.md) (englisch)
- [Backups](docs/guide/backups.md)
- [Kalender](docs/guide/calendar.md)
- [Tdarr](docs/guide/tdarr.md)
- [Läuft gerade](docs/guide/watching.md) (englisch): was ein laufender Stream zeigt und wie Nachricht senden und Stream beenden funktionieren
- [Herkunft](docs/guide/origins.md) (englisch): die Karte, woher Wiedergaben kamen, und ihre Grenzen
- [Übertragung](docs/guide/delivery.md) (englisch): Upload-Auslastung, Datenmenge pro Person und Pause beim Streamen
- [Personen](docs/guide/people.md) (englisch): Zuschauer über Server hinweg, Vorschläge, Zusammenlegen und Rückgängigmachen
- [Geräte](docs/guide/devices.md) (englisch): wie die Umwandlungslast eines Geräts gezählt wird
- [Umgewandelte Streams](docs/guide/converted-streams.md) (englisch): welche Formate und Abspielgeräte einen Server zum Umwandeln bringen
- [Sofort-Meldungen](docs/guide/instant-updates.md)
- [Was Wardarr über eine Wiedergabe merkt](docs/guide/session-capture.md)
- [Orte und Adressen](docs/guide/locations.md) (englisch)
- [Download-Clients prüfen](docs/guide/download-clients.md)
- [Benachrichtigungen](docs/guide/notifications.md)
- [Einen Adapter schreiben](docs/guide/adapters.md)
- [Live-Demo](docs/demo.md): wie die Demo entsteht und warum ihre Filme gemeinfrei sind
- [Entscheidungen](docs/decisions/)

## Entwicklung

Siehe [README.md](README.md#development), [CONTRIBUTING.md](CONTRIBUTING.md) und den
[Design-Leitfaden](docs/DESIGN.md) (englisch).

## Lizenz

[MIT](LICENSE). Copyright The Wardarr Authors.

Wardarr gehört zu keinem der Projekte, mit denen es sich verbindet, und wird von ihnen nicht
unterstützt. Ihre Logos gehören diesen Projekten und stehen unter deren eigenen Lizenzen, siehe
[NOTICE.md](NOTICE.md).
