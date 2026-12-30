---
title: 'Das Code Window'
description: 'Schaltflächen benutzen, anordnen und als Vorlage laden, und Annotationen Zusatzmerkmale und ein Team geben.'
---

![Das Code Window im Bearbeitungsmodus](../../../../assets/code_window_edit.png)

<!-- TODO(screenshot): Code Window in Coding mode during playback -->

Das Code Window enthält die Schaltflächen, mit denen du annotierst. Unter macOS öffnest du
es im Menü **Code**, unter Windows und Linux mit seiner Schaltfläche in der Titelleiste.
Die erste Schaltfläche seiner Werkzeugleiste wechselt zwischen **Verwenden**, zum
Annotieren, und **Bearbeiten**, zum Ändern der Schaltflächen.

Im Modus **Verwenden** holt **In Pitch-Panel einbetten** die Schaltflächen ins
Hauptfenster, **In separates Fenster lösen** wieder heraus. **Fenster anheften** hält das
eigene Fenster im Vordergrund.

## Die Schaltflächen verwenden

| Schaltfläche      | Ein Klick                                      | Ein zweiter Klick |
| ----------------- | ---------------------------------------------- | ----------------- |
| **Tag**           | Beginnt eine Annotation und beendet die vorige | Beendet sie       |
| **Zusatzmerkmal** | Ergänzt eine Angabe, etwa das Ergebnis         | Entfernt sie      |
| **Team**          | Gibt der Annotation ein Team                   | Entfernt es       |

Zusatzmerkmal- und Team-Schaltflächen wirken auf die Annotation, die du gerade aufzeichnest.
Gibt es keine, wirken sie auf die auf der Zeitleiste ausgewählte, sonst auf die zuletzt
aufgezeichnete. Sie leuchten, solange diese ihr Zusatzmerkmal oder Team hat.

Die Taste einer Schaltfläche bewirkt dasselbe wie ein Klick. Diese Tasten, `Leertaste`, `←` und
`→` gelten im Hauptfenster und im eigenen Fenster des Code Window.

## Die Schaltflächen anordnen

Im Modus **Bearbeiten**:

- **Hinzufügen** legt einen Tag, ein Zusatzmerkmal, ein Paar Team-Schaltflächen oder eine
  Gruppenüberschrift an.
- Ziehe eine Schaltfläche, um sie zu verschieben, oder ihren rechten oder unteren Rand, um
  ihre Größe zu ändern.
- Um mehrere auszuwählen, klicke mit gedrückter `Umschalttaste` oder ziehe einen Rahmen.
  **Ausrichten / Anordnen** bringt sie in Reihe.

Siehe auch die
[Tasten im Bearbeitungsmodus](/DataballPro/de/reference/keyboard-shortcuts/#code-window).

Wähle eine Schaltfläche aus, um ihre Eigenschaften zu sehen:

![Die Eigenschaften einer Schaltfläche](../../../../assets/button_properties.png)

| Eigenschaft                                  | Bedeutung                                                      |
| -------------------------------------------- | -------------------------------------------------------------- |
| **Schaltflächentyp**                         | **Tag**, **Zusatzmerkmal**, **Team** oder **Textüberschrift**  |
| **Label**, **Kategorie**, **Unterkategorie** | Was ein Tag aufzeichnet                                        |
| **Farbe**                                    | Die Farbe der Schaltfläche und ihrer Clips auf der Zeitleiste  |
| **Tastenkürzel**                             | Eine Taste. Meide `J`, `K` und `L`, die auch das Video steuern |
| **Team**                                     | Das [Team](#teams) von allem, was der Tag aufzeichnet          |

Verwende in Tags und Zusatzmerkmalen kein `;`, in Zusatzmerkmalen auch kein `|`. Solange sie
darin vorkommen, wird das Layout nicht gespeichert.

Die App speichert das Layout als `code-window.json` im Projektordner. Um es in einem anderen
Projekt zu nutzen, wähle diese Datei, wenn du das
[Projekt anlegst](/DataballPro/de/fundamentals/getting-started/#ein-projekt-anlegen). In einem
vorhandenen Projekt klicke auf **Import Code Window Layout**, das Dateisymbol oben in den
Details. Das ersetzt die Schaltflächen dort.

## Zusatzmerkmale

**Gruppe** fasst Zusatzmerkmale zusammen, etwa Gewonnen und Verloren unter Ergebnis. Mit
**Einfachauswahl in dieser Gruppe** ersetzt ein neuer Wert den alten.

**Nur bei diesen Codes zeigen** verbirgt eine Zusatzmerkmal-Schaltfläche oder die Überschrift
ihrer Gruppe, bis die Annotation einen der eingegebenen Codes als Kategorie, Unterkategorie oder
Label hat. Drücke nach jedem Code `Enter`. Mit dem Code Tor erscheinen die Torschützen zum
Beispiel nur bei einem Tor. Die Taste einer verborgenen Schaltfläche bewirkt nichts.

Wähle im Modus **Bearbeiten** einen Tag aus, um die Zusatzmerkmale zu sehen, die bei ihm
erscheinen.

## Teams

Eine Annotation gehört zum Heimteam, zum Auswärtsteam oder zu keinem. Welcher Verein Heim
ist, sagen die Tracking-Daten. Du legst das Team fest:

- in den Eigenschaften eines Tags, für alles, was er aufzeichnet. Ein roter Punkt auf der
  Schaltfläche heißt Heim, ein blauer Auswärts
- mit einer Team-Schaltfläche, beim Aufzeichnen oder danach
- in den Details unter **Team**

## Vorlagen

**Vorlage** ersetzt im Modus **Bearbeiten** deine Schaltflächen durch ein fertiges Layout:

| Vorlage                     | Schaltflächen                                                         |
| --------------------------- | --------------------------------------------------------------------- |
| **Ereignisvorlage**         | Spielereignisse mit Tasten, etwa Short Pass oder Corner Kick          |
| **Taktische Phasen-Layout** | Spielphasen mit Unterphasen und Formationen                           |
| **FIFA-Phasen**             | Die zehn Spielphasen der FIFA mit ihren Zusatzmerkmalen               |
| **FIFA-Ereignisse**         | Ereignisse der FIFA, etwa CORNER oder GOAL, mit ihren Zusatzmerkmalen |
| **FIFA-Spieler**            | Die Spieler beider Teams nach Rückennummer                            |

`Cmd/Strg + Z` bringt deine Schaltflächen zurück. Nach einer FIFA-Vorlage geht das auch später
noch mit **Mein Layout wiederherstellen** im selben Menü.

### FIFA-Vorlagen

Ihre Schaltflächen zeichnen dieselben Kategorien, Labels und Teams auf wie eine importierte
[FIFA-Zeitleiste](/DataballPro/de/tracking/importing/#fifa-zeitleisten). Damit kannst du sie
korrigieren oder ergänzen.

- Die Spieler stammen aus den Tracking-Daten des Projekts. Ohne sie heißen die
  Schaltflächen `home1` bis `away12`.
- Hat das Projekt eine FIFA-Zeitleiste, kommen Ereignisse und Zusatzmerkmale aus ihr. Lade
  die Vorlage neu, nachdem du eine andere importiert hast.
- Für Pässe gibt es keine Schaltfläche. Die FIFA erfasst sie in der Zeile des Spielers, mit
  dem Zusatzmerkmal `DISTRIBUTION - TYPE: Pass`.
