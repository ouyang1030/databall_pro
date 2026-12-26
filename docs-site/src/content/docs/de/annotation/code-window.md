---
title: 'Das Code Window'
description: 'Deine Schaltflächen benutzen, anordnen und als Vorlage laden, und Annotationen Zusatzmerkmale und ein Team geben.'
---

![Das Code Window im Bearbeitungsmodus mit angeordneten Phasen-Schaltflächen, Zusatzmerkmalen, Team-Schaltflächen und dem Eigenschaftenbereich](../../../../assets/code_window_edit.png)

<!-- TODO(screenshot): Code Window in Coding mode during playback -->

Das Code Window enthält die Schaltflächen, mit denen du annotierst. Unter macOS öffnest du
es im Menü **Code**, unter Windows und Linux mit seiner Schaltfläche in der Titelleiste.
Die erste Schaltfläche seiner Werkzeugleiste wechselt zwischen **Verwenden**, zum
Annotieren, und **Bearbeiten**, zum Ändern der Schaltflächen.

Im Modus **Verwenden** holt **In Pitch-Panel einbetten** die Schaltflächen ins
Hauptfenster, **In separates Fenster lösen** wieder heraus. Die App merkt sich deine Wahl.
**Fenster anheften** hält das eigene Fenster im Vordergrund.

## Die Schaltflächen verwenden

| Schaltfläche      | Ein Klick                                      | Ein zweiter Klick |
| ----------------- | ---------------------------------------------- | ----------------- |
| **Tag**           | Beginnt eine Annotation und beendet die vorige | Beendet sie       |
| **Zusatzmerkmal** | Ergänzt eine Angabe, etwa das Ergebnis         | Entfernt sie      |
| **Team**          | Gibt der Annotation ein Team                   | Entfernt es       |

Zusatzmerkmal- und Team-Schaltflächen wirken auf die Annotation, die du gerade aufzeichnest,
sonst auf die auf der Zeitleiste ausgewählte, sonst auf die zuletzt aufgezeichnete. Sie
leuchten, solange diese ihr Zusatzmerkmal oder Team hat.

Die Taste einer Schaltfläche bewirkt dasselbe wie ein Klick, im Hauptfenster und im
eigenen Fenster des Code Window. `Leertaste`, `←` und `→` steuern das Video von beiden
aus.

Wie du einer vorhandenen Annotation einen anderen Tag gibst, steht unter
[Den Tag einer Annotation ändern](/DataballPro/de/annotation/timeline/#den-tag-einer-annotation-ändern).

## Die Schaltflächen anordnen

Im Modus **Bearbeiten**:

- **Hinzufügen** legt einen Tag, ein Zusatzmerkmal, ein Paar Team-Schaltflächen oder eine
  Gruppenüberschrift an.
- Ziehe eine Schaltfläche, um sie zu verschieben, oder ihren rechten oder unteren Rand, um
  ihre Größe zu ändern.
- Klicke mit gedrückter `Umschalttaste` oder ziehe einen Rahmen, um mehrere auszuwählen.
  **Ausrichten / Anordnen** bringt sie in Reihe.
- `Cmd/Strg + Z` nimmt eine Änderung zurück. Siehe auch die
  [Tasten im Bearbeitungsmodus](/DataballPro/de/reference/keyboard-shortcuts/#code-window).

Wähle eine Schaltfläche aus, um ihre Eigenschaften zu sehen:

![Der Eigenschaftenbereich mit Schaltflächentyp, Farbe, Kategorie, Unterkategorie und Tastenkürzel sowie den Schaltflächen Duplizieren und Löschen](../../../../assets/button_properties.png)

| Eigenschaft                                  | Bedeutung                                                          |
| -------------------------------------------- | ------------------------------------------------------------------ |
| **Schaltflächentyp**                         | **Tag**, **Zusatzmerkmal**, **Team** oder **Textüberschrift**      |
| **Label**, **Kategorie**, **Unterkategorie** | Was ein Tag aufzeichnet                                            |
| **Farbe**                                    | Die Farbe der Schaltfläche und ihrer Clips auf der Zeitleiste      |
| **Tastenkürzel**                             | Eine Taste. Meide `J`, `K` und `L`: Sie steuern zugleich das Video |
| **Team**                                     | Das [Team](#teams) von allem, was der Tag aufzeichnet              |

Verwende in Tags und Zusatzmerkmalen kein `;`, in Zusatzmerkmalen auch kein `|`. Exporte
trennen damit Einträge, deshalb wird das Layout erst gespeichert, wenn du sie entfernst.

Die App speichert das Layout von selbst, als `code-window.json` im Projektordner. Um es in
einem anderen Projekt zu nutzen, wähle diese Datei, wenn du das
[Projekt anlegst](/DataballPro/de/fundamentals/getting-started/#ein-projekt-anlegen), oder
später mit **Import Code Window Layout**, dem Dateisymbol oben in den Details. Das ersetzt
die Schaltflächen dort.

## Zusatzmerkmale

**Gruppe** fasst Zusatzmerkmale zusammen, etwa Gewonnen und Verloren unter Ergebnis. Mit
**Einfachauswahl in dieser Gruppe** ersetzt ein neuer Wert den alten.

**Nur bei diesen Codes zeigen** verbirgt eine Zusatzmerkmal-Schaltfläche oder die Überschrift
ihrer Gruppe, bis du sie brauchst. Wähle oder tippe Codes und drücke nach jedem `Enter`. Die
Schaltfläche erscheint dann nur, solange die Annotation, auf die sie wirkt, einen davon als
Kategorie, Unterkategorie oder Label hat. Die Torschützen etwa können auf ein Tor warten.

Die Taste einer verborgenen Schaltfläche bewirkt nichts. Wähle im Modus **Bearbeiten** einen
Tag aus, um die Zusatzmerkmale zu sehen, die bei ihm erscheinen.

## Teams

Eine Annotation gehört zum Heimteam, zum Auswärtsteam oder zu keinem. Welcher Verein Heim
ist, sagen die Tracking-Daten. Du kannst das Team auf drei Wegen festlegen:

- **In den Eigenschaften eines Tags.** Dann gehört alles, was er aufzeichnet, zu diesem Team.
  Ein roter Punkt auf der Schaltfläche heißt Heim, ein blauer Auswärts.
- **Mit einer Team-Schaltfläche**, beim Aufzeichnen oder danach.
- **In den Details** unter **Team**.

Gibst du einer Annotation einen Tag mit Team, übernimmt sie dieses Team.

## Vorlagen

**Vorlage** ersetzt im Modus **Bearbeiten** deine Schaltflächen durch ein fertiges Layout:

| Vorlage                     | Schaltflächen                                                         |
| --------------------------- | --------------------------------------------------------------------- |
| **Ereignisvorlage**         | Spielereignisse mit Tasten, etwa Short Pass oder Corner Kick          |
| **Taktische Phasen-Layout** | Spielphasen mit Unterphasen und Formationen                           |
| **FIFA-Phasen**             | Die zehn Spielphasen der FIFA mit ihren Zusatzmerkmalen               |
| **FIFA-Ereignisse**         | Ereignisse der FIFA, etwa CORNER oder GOAL, mit ihren Zusatzmerkmalen |
| **FIFA-Spieler**            | Die Spieler beider Teams nach Rückennummer                            |

`Cmd/Strg + Z` bringt deine Schaltflächen zurück. Nach einer FIFA-Vorlage tut das auch
später noch **Mein Layout wiederherstellen** im selben Menü.

### FIFA-Vorlagen

Ihre Schaltflächen zeichnen dieselben Kategorien, Labels und Teams auf wie eine importierte
[FIFA-Zeitleiste](/DataballPro/de/tracking/importing/#fifa-ereignisse-und-ereignisdaten). So
kannst du eine damit korrigieren oder ergänzen.

- Die Spieler stammen aus den Tracking-Daten des Projekts. Ohne sie heißen die
  Schaltflächen `home1` bis `away12`.
- Hat das Projekt eine FIFA-Zeitleiste, kommen Ereignisse und Zusatzmerkmale aus ihr. Lade
  die Vorlage neu, nachdem du eine andere importiert hast.
- Die Zusatzmerkmale eines Ereignisses und die der Torhüter erscheinen nur, wenn sie
  passen.
- Für Pässe gibt es keine Schaltfläche. Die FIFA erfasst sie in der Zeile des Spielers, mit
  dem Zusatzmerkmal `DISTRIBUTION - TYPE: Pass`.
