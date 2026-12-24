---
title: 'Die Effektbibliothek'
description: 'Einen Clip öffnen, darauf zeichnen und das Ergebnis als Video exportieren.'
---

<!-- TODO(screenshot): Video frame with an arrow, a halo and a zone drawn on it -->

Im Telestration-Fenster zeichnest du auf Clips deines Projekts. Unter macOS öffnest du es im
Menü **Telestration**, unter Windows und Linux mit seiner Schaltfläche in der Titelleiste.

1. Erstelle im Hauptfenster einen Clip mit
   [**Clip erstellen**](/DataballPro/de/annotation/annotating/#einen-videoclip-erstellen).
2. Wähle ihn links im Telestration-Fenster aus. War das Fenster schon offen, klicke zuerst
   auf **Clips neu laden**.
3. Wähle rechts einen Effekt, dann klicke oder ziehe auf dem Video.
4. Klicke auf das Häkchen über der Zeichnung, wenn sie stimmt.

Zeichnest du bei angehaltenem Video, bleibt die Wiedergabe später
[bei diesem Bild stehen](/DataballPro/de/telestration/freeze-frame/), um die Zeichnung zu
zeigen. Zeichnest du während der Wiedergabe, ist die Zeichnung im ganzen Clip zu sehen.

Um eine Zeichnung zu verschieben, zu ändern oder zu löschen, wähle oben **Auswählen** und
klicke sie an. Darüber änderst du mit **Eigenschaften** Farbe, Stärke oder Text und legst mit
**Anzeigezeit** fest, wann sie erscheint und verschwindet. **Löschen** oben entfernt alle
Zeichnungen des Clips.

## Effekte

<!-- TODO(screenshot): Effect library panel again, now with the Player tag -->

![Die Effektbibliothek mit den Abschnitten Basic, Common und Tactics](../../../../assets/effect_library.png)

| Effekt                  | So zeichnest du ihn                                       | Ergebnis                                                                                      |
| ----------------------- | --------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Pfeil**               | Ziehen                                                    | Eine Linie, die du am mittleren Griff biegen kannst                                           |
| **Dribbling**           | Ziehen                                                    | Eine Wellenlinie für einen Lauf mit Ball                                                      |
| **Bogenpfeil (3D)**     | Ziehen                                                    | Ein Bogen durch die Luft                                                                      |
| **Freihand**            | Ziehen                                                    | Eine Freihandlinie                                                                            |
| **Halo**                | Spieler anklicken                                         | Ein Ring auf dem Boden                                                                        |
| **Spotlight**           | Spieler anklicken                                         | Ein Ring mit Lichtstrahl                                                                      |
| **Lupe**                | Klicken                                                   | Diese Stelle, 1,5-, 2- oder 3-mal so groß                                                     |
| **Verbundene Ringe**    | Zwei oder mehr Spieler anklicken, `Enter` drücken         | Ringe, durch Linien verbunden                                                                 |
| **Namensschild**        | Spieler anklicken                                         | [Nummer, Name und Tempo](/DataballPro/de/telestration/player-tracking/#namensschilder)        |
| **Zone**                | Drei oder mehr Ecken anklicken, `Enter` drücken           | Eine Fläche, einfarbig oder gestreift                                                         |
| **Formationsfläche**    | Drei oder mehr Spieler anklicken, `Enter` drücken         | Die Fläche zwischen ihnen                                                                     |
| **Manndeckung**         | Erst den Verteidiger, dann den Angreifer anklicken        | Beide Spieler und die Linie zwischen ihnen                                                    |
| **Spieler verschieben** | Einen Spieler ziehen                                      | [Eine bessere Position](/DataballPro/de/telestration/freeze-frame/#einen-spieler-verschieben) |
| **Sichtfeld**           | Erst den Spieler, dann die beiden äußeren Ecken anklicken | Was der Spieler sehen kann                                                                    |
| **Geländelinie**        | Ziehen                                                    | Eine Linie auf dem Rasen, hinter der das Spielfeld dunkler ist                                |
| **Text**                | Klicken, tippen, `Enter` drücken                          | Dein Text                                                                                     |
| **Timer**               | Klicken                                                   | Eine Stoppuhr. Die Schaltfläche darüber startet und hält sie an                               |

Die Einstellungen im rechten Bereich, etwa die Farbe, gelten für alles, was du danach
zeichnest.

- **Distanz anzeigen** beschriftet Pfeile, Zonen und die Linien zwischen Spielern, **Fläche
  anzeigen** eine Zone. Beides braucht einen
  [kalibrierten Clip](/DataballPro/de/telestration/player-tracking/#das-spielfeld-kalibrieren).
- In einem kalibrierten Clip bleiben Zeichnungen auf dem Rasen, wenn sich die Kamera bewegt.
  **Text** bleibt auf dem Bildschirm, solange du nicht in seinen **Eigenschaften** **Am
  Spielfeld fixieren** einschaltest. Eine Lupe und ein Timer lassen sich nicht fixieren.
- **Namensschild**, **Manndeckung** und **Spieler verschieben** brauchen einen Clip mit
  [verfolgten Spielern](/DataballPro/de/telestration/player-tracking/#die-spieler-verfolgen).

## Export

Wähle **Schnell**, **Ausgewogen** oder **Hoch** und klicke daneben auf **Burn-in
exportieren**. Das Video sieht aus wie die Vorschau, in der Auflösung und Bildrate des Clips.
**Schnell** halbiert eine Bildrate von 50 oder 60.

Es zeigt auch die Linien des Spielfelds, solange **Spielfeld-Überlagerung anzeigen**
eingeschaltet ist, und Rahmen um die Spieler, solange der Reiter **KI-Tracking** der
Zeitleiste offen ist.

## Große Videos und HDR-Videos

Ist ein Clip breiter als 1920 Pixel oder in HDR, wie viele Smartphones ihn aufnehmen, bereitet
die App eine leichtere Kopie vor, damit er flüssig läuft, und zeigt oben den Fortschritt. Ab
der nächsten Pause spielt sie die Kopie ab. Der Export verwendet das Original.

Was du aus einem HDR-Video schneidest oder exportierst, ist ein normales Video, das jeder
Bildschirm richtig zeigt. Das Original bleibt in HDR.
