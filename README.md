# PulseDeck

DJ-App als installierbare Web-App für PC, iPad und iPhone. Keine Abhängigkeiten, kein Build-Schritt.

## Starten am PC

`PulseDeck starten.cmd` doppelklicken (benötigt Node.js) und die App in Chrome oder Edge nutzen.
Über das Installieren-Symbol in der Adresszeile wird sie zur eigenen App.

## iPad und iPhone

Safari verlangt eine `https://`-Adresse. Den Ordner deshalb bei einem Webhoster (z. B. Netlify) hochladen,
die Adresse in Safari öffnen und „Teilen → Zum Home-Bildschirm“ wählen. Musik wird pro Gerät hinzugefügt.

## DJ-Pult

| Gerät | MIDI |
| --- | --- |
| PC, Mac (Chrome, Edge) | ja |
| iPad, iPhone (Safari) | nein, Apple bietet dort kein Web MIDI. Möglicher Umweg: App „Web MIDI Browser“ (ungetestet) |

DDJ-400 und DDJ-FLX4 sind vorbelegt, alle anderen MIDI-Controller über „Lernen“ in den Einstellungen.

## Spotify

Einrichtung in den Einstellungen der App. Benötigt Premium und eine eigene, kostenlose Client-ID.
Für jede Adresse (lokal und online) muss die angezeigte Redirect URI im Spotify-Dashboard stehen.
Ohne weitere Freigabe durch Spotify können der Inhaber und bis zu fünf eingetragene Personen die App nutzen.

Spotify-Titel laufen im Spotify-Player und nie zusammen mit den Decks: Spotify gibt keinen Rohton heraus,
und die Developer Policy untersagt Mixen und Überblenden.

## Aufbau

- `js/deck-processor.js` Player im Audio-Thread (Tempo, Keylock, Scratch, Loop, Sync)
- `js/engine.js` Decks, Mixer, Effekte, Kopfhörer, Aufnahme
- `js/analysis.js` BPM, Beatgrid, Tonart, Wellenform
- `js/actions.js` alle Bedienelemente, gemeinsam für Oberfläche, Tastatur und Pult
- `js/midi.js`, `js/spotify.js`, `js/library.js`, `js/sampler.js`, `js/ui.js`, `js/app.js`

Tests: `npm test`
