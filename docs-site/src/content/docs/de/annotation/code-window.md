---
title: 'Das Code Window'
description: 'Annotationen und Tags ändern, Zusatzmerkmale vergeben, Layouts bearbeiten und Vorlagen laden, und die Einbettung des Code Windows speichern.'
---

<!-- TODO(screenshot): Code Window in Edit mode with buttons being arranged -->
<!-- TODO(screenshot): Code Window in Coding mode during playback -->
<!-- TODO(screenshot): Coding scheme import dialog -->

Das Code Window bietet eine schaltflächenbasierte Annotationsoberfläche als
**eigenständiges Fenster** oder eingebettet im **Pitch-Panel**. Seine Schaltflächen
definieren Kategorien, Unterkategorien, Beschriftungen und Tastenkürzel für Annotationen.

## Das Code Window öffnen

Klicke auf die Schaltfläche **Code Window** in der App-Kopfzeile, um das eigenständige Fenster zu öffnen.

Wähle im Modus **Verwenden (Use)** das Symbol **In Pitch-Panel einbetten**
(Embed into Pitch Panel), um das Code Window in den
Arbeitsbereich einzubetten. Die App merkt sich diese Auswahl und stellt sie
beim Öffnen eines Projekts in der nächsten Sitzung wieder her.
**In separates Fenster lösen** (Detach to Separate Window) öffnet wieder das eigenständige Fenster und
aktualisiert die gespeicherte Auswahl.

Die Auswahl gilt projektübergreifend. Nach dem Neustart öffnest du ein Projekt,
um das eingebettete Code Window weiterzuverwenden. Ein eigenständiges Fenster
öffnest du bei Bedarf über die App-Kopfzeile.

### Das eigenständige Fenster schließen

Klicke auf die Schließen-Schaltfläche des Betriebssystems, um das Code Window
zu schließen. Das Hauptprojekt und gespeicherte Annotationen bleiben geöffnet.
Über die App-Kopfzeile öffnest du es erneut. Beim Schließen während einer
Tag-Änderung wird die ungespeicherte Auswahl verworfen.

## Zwei Modi

### Edit Mode

Dient zum Erstellen und Konfigurieren von Schaltflächenlayouts:

- **Schaltfläche hinzufügen**: Klicke in der Symbolleiste auf `Add`, um eine neue Schaltfläche zu erstellen
- **Zusatzmerkmal hinzufügen**: Klicke auf **Zusatzmerkmal hinzufügen**, siehe
  „Zusatzmerkmal-Schaltflächen“ unten
- **Team-Schaltflächen hinzufügen**: Klicke auf **Team-Schaltflächen
  hinzufügen** für eine Heim- und eine Auswärts-Schaltfläche, siehe „Teams“
  unten
- **Vorlage laden**: Klicke auf **Vorlage**, um das Layout durch ein fertiges zu ersetzen:
  - **Taktische Phasen-Layout**: ein dreistufiges Fußball-Layout von der Kernphase über die Unterphase bis zur Formation (z. B. Build up, Progression, Counterpressing, Low Block, Mid Block, High Block).
  - **Ereignisvorlage**: allgemeine Spielereignisse (z. B. Short Pass, Dribble, Tackle, Corner Kick) mit vordefinierten Tastenkürzeln, jedes einer Phase als Kategorie und Unterkategorie zugeordnet. Der Ballbesitz ist wie bei der FIFA geschrieben: In Possession und Out of Possession. Annotationen aus einer früheren Version behalten die Schreibweise In-Possession, in einer eigenen Zeile.
  - **FIFA-Phasen**, **FIFA-Ereignisse** und **FIFA-Spieler**: das Kodierschema der FIFA mit seinen Zusatzmerkmalen, siehe „FIFA-Vorlagen“ unten.
- **Schaltflächeneigenschaften bearbeiten**: Wähle eine Schaltfläche aus, um sie im Eigenschaftenbereich zu bearbeiten:
  - **Schaltflächentyp**: **Tag** zeichnet eine Annotation auf, **Textüberschrift** ist eine Überschrift, **Zusatzmerkmal** fügt einer Annotation ein Zusatzmerkmal hinzu, **Team** gibt einer Annotation ein Team
  - **Label**: Anzeigetext (entspricht auch dem `label` der Annotation)
  - **Category**: Klassifikation (entspricht der `category` der Annotation, z. B. „Attack“, „Defense“)
  - **Subcategory**: Unterklassifikation (optional)
  - **Color**: Schaltflächenfarbe
  - **Shortcut**: Tastenkürzel (einzelner Buchstabe oder Ziffer)
  - **Team**: Das Team, zu dem die Annotationen einer Tag-Schaltfläche gehören (optional), oder das Team, das eine Team-Schaltfläche vergibt; siehe „Teams“ unten
  - **Size & Position**: Größe und Position der Schaltfläche (prozentual, auflösungsunabhängig)
- **Schaltflächen löschen/duplizieren**
- **Schaltflächen per Drag & Drop verschieben** oder auswählen und mit den
  Pfeiltasten fein verschieben (mit `Shift` in größeren Schritten)

Der untere Teil des Eigenschaftenbereichs, unterhalb von **Label**:

![Der Eigenschaftenbereich mit Schaltflächentyp, Farbe, Kategorie, Unterkategorie und Tastenkürzel sowie den Schaltflächen Duplicate und Delete](../../../../assets/button_properties.png)

Im Modus **Bearbeiten (Edit)** löschen `Delete` oder `Backspace` nur ausgewählte
Tag-Schaltflächen oder Gruppenüberschriften. Eine weiterhin ausgewählte
Annotation in der Zeitleiste bleibt erhalten. Rückgängig/Wiederholen betrifft in diesem
Modus das Layout. Hat ein Textfeld den Fokus, bearbeiten die Tasten dessen Text.
Wechsle zurück zu **Verwenden (Use)**, um Annotationskürzel wieder zu verwenden.

### Use Mode

Dient zur Durchführung von Annotationsvorgängen:

- **Klicke auf eine Schaltfläche**, um eine Annotation zu starten — die Schaltfläche wird als „aufnehmend“ hervorgehoben
- **Klicke erneut auf dieselbe Schaltfläche**, um die Annotation zu beenden
- **Klicke auf eine andere Schaltfläche**, um die aktuelle Annotation automatisch zu beenden und eine neue zu starten
- Annotationen benachrichtigen automatisch das Hauptfenster, um die Zeitleiste zu aktualisieren

### Den Tag einer vorhandenen Annotation ändern

Wähle eine abgeschlossene Annotation in der Zeitleiste und klicke auf **Tag ändern**
(das Tauschsymbol links neben den Zoomtasten). Tag-Klicks oder Tastenkürzel im
Code Window wählen nun einen Ersatz. Du kannst mehrfach auswählen; die letzte
Auswahl erscheint als ungespeicherte Vorschau. Klicke erneut auf das Tauschsymbol
oder drücke **Enter** zum Speichern; **Esc** bricht ab. Bildbereich und Notizen
bleiben erhalten. Die gespeicherte Änderung lässt sich in einem Schritt rückgängig machen.

Zeigt das eigenständige Fenster **Verbindung zum Hauptfenster wird hergestellt…**,
warte auf die Verbindung oder klicke auf **Erneut versuchen**, bevor du einen Tag wählst.

Die benachbarte **Überlappungserkennung** prüft, wo sich gespeicherte
Annotationen eines Codierers in den Zeitleistenzeilen überlappen. Eine Tag-Änderung aktualisiert den Pfad in der Liste, ohne
den Überlappungsbereich zu ändern. Einschränkungen beim Ersetzen und das
Auswählen verdeckter Annotationen erläutert der
[Zeitleisten-Leitfaden](/DataballPro/de/annotation/timeline/).

## Zusatzmerkmal-Schaltflächen

Ein Zusatzmerkmal beschreibt eine Annotation genauer, etwa ihr Ergebnis, den
beteiligten Spieler oder die Zone, ohne ihren Tag zu ändern. Eine Annotation
kann beliebig viele Zusatzmerkmale tragen, jedes ein Text mit optionaler Gruppe,
etwa `Ergebnis: Gewonnen`.

Klicke im Bearbeitungsmodus auf **Zusatzmerkmal hinzufügen** oder setze den
**Schaltflächentyp** einer Schaltfläche auf **Zusatzmerkmal**. Ihr Label ist der
Text des Zusatzmerkmals, **Gruppe** nennt seine Gruppe, falls es eine hat. Setze
**Einfachauswahl in dieser Gruppe**, wenn eine Annotation nur einen Wert der
Gruppe behalten soll: Ein neuer Wert ersetzt dann den alten. Das ist eine
Einstellung der Gruppe und gilt für alle ihre Schaltflächen.

Im Verwendungsmodus wirkt eine Zusatzmerkmal-Schaltfläche auf die erste
vorhandene dieser Annotationen:

1. die gerade aufgezeichnete Annotation;
2. die in der Zeitleiste ausgewählte Annotation;
3. die zuletzt mit einer Tag-Schaltfläche aufgezeichnete Annotation.

Ein Druck auf die Schaltfläche oder ihr Tastenkürzel fügt das Zusatzmerkmal
hinzu, ein weiterer entfernt es. Die Schaltfläche ist hervorgehoben, solange
diese Annotation ihr Zusatzmerkmal hat. Gibt es keine solche Annotation, ändert
sich nichts, und eine Meldung sagt es. Zusatzmerkmal-Schaltflächen starten oder
beenden nie eine Aufzeichnung und wirken weder im Bearbeitungsmodus noch während
einer Tag-Änderung. Jede Änderung lässt sich rückgängig machen.

Um nur Annotationen mit bestimmten Zusatzmerkmalen zu sehen, filterst du die
Zeitleiste nach ihnen. Um sie Zeile für Zeile zu zählen und das Gezählte
abzuspielen, öffnest du die Matrix. Siehe „Nach Zusatzmerkmalen filtern“ und
„Clips aus der Matrix abspielen“ im
[Zeitleisten-Leitfaden](/DataballPro/de/annotation/timeline/).

### Zusatzmerkmale nur bei bestimmten Codes zeigen

Eine Zusatzmerkmal-Schaltfläche und die Textüberschrift, die ihre Gruppe
benennt, können nur bei bestimmten Codes erscheinen. Wähle sie im
Bearbeitungsmodus aus und füge unter **Nur bei diesen Codes zeigen** Codes hinzu:
Wähle einen Code des Layouts aus der Liste oder tippe einen ein und drücke Enter.
Ein Klick auf × entfernt einen Code; ist die Liste leer, erscheint die
Schaltfläche immer. Mehrere ausgewählte Schaltflächen änderst du zusammen in
einem Rückgängig-Schritt.

- Im Verwendungsmodus erscheint die Schaltfläche nur, solange die Annotation,
  auf die sie wirkt, einen dieser Codes als Kategorie, Unterkategorie oder Label
  hat. Solange sie verborgen ist, bewirkt ihr Tastenkürzel nichts.
- Im Bearbeitungsmodus wählst du eine Tag-Schaltfläche aus, um die für sie
  gezeigten Zusatzmerkmal-Schaltflächen zu sehen und zu bearbeiten.
- Der Detailbereich bietet der ausgewählten Annotation nur die
  Zusatzmerkmal-Schaltflächen an, die für sie erscheinen.

Verknüpfe zum Beispiel die `GOALSCORER`-Schaltflächen und ihre Überschrift mit
`GOAL`: Sie erscheinen, während du ein Tor aufzeichnest oder auswählst, und
überlassen den Platz sonst anderen Gruppen.

## Teams

Eine Annotation kann zum Heimteam, zum Auswärtsteam oder zu keinem Team
gehören. Welcher Verein Heim ist, bestimmen die Tracking-Daten des Projekts:
Schaltflächen und Listen nennen ein Team nach ihnen, etwa **Heim (Ajax)**, ohne
Tracking-Daten einfach Heim und Auswärts. Es gibt drei Wege, einer Annotation
ein Team zu geben:

- **Eine Tag-Schaltfläche, die ein Team aufzeichnet.** Wähle im
  Bearbeitungsmodus eine Tag-Schaltfläche aus und wähle unter **Team** die
  Option **Heim** oder **Auswärts**. Jede Annotation, die sie aufzeichnet,
  gehört dann zu diesem Team, und die Schaltfläche zeigt einen Punkt in der
  Farbe des Teams, Rot für Heim und Blau für Auswärts. **Kein Team** zeichnet
  ohne Team auf.
- **Team-Schaltflächen.** Klicke im Bearbeitungsmodus auf
  **Team-Schaltflächen hinzufügen** für eine Heim- und eine
  Auswärts-Schaltfläche. Im Verwendungsmodus gibt eine Team-Schaltfläche ihr
  Team der Annotation, auf die eine Zusatzmerkmal-Schaltfläche wirken würde:
  der gerade aufgezeichneten, sonst der in der Zeitleiste ausgewählten, sonst
  der zuletzt aufgezeichneten. Ein weiterer Druck entfernt das Team wieder. Die
  Schaltfläche ist hervorgehoben, solange diese Annotation ihr Team hat. Wie
  Zusatzmerkmal-Schaltflächen starten oder beenden Team-Schaltflächen nie eine
  Aufzeichnung, können nur bei bestimmten Codes erscheinen und wirken weder im
  Bearbeitungsmodus noch während einer Tag-Änderung.
- **Der Detailbereich.** Wähle eine Annotation aus und unter **Team** ihr Team
  oder **Kein Team**.

Jede Änderung lässt sich rückgängig machen. Änderst du den Tag einer Annotation
auf eine Schaltfläche, die ein Team aufzeichnet, übernimmt die Annotation dieses
Team; eine Schaltfläche ohne Team lässt das Team der Annotation unverändert.

In der Zeitleiste zeigt die **Team**-Liste die Annotationen eines Teams oder
beider; siehe „Teams“ im
[Zeitleisten-Leitfaden](/DataballPro/de/annotation/timeline/). Exporte
schreiben das Team in die Spalte `Annotation_Team`.

## FIFA-Vorlagen

**Vorlage** bietet in jedem Projekt drei Vorlagen des FIFA-Kodierschemas.
Die erste, die du lädst, legt dein eigenes Layout beiseite; **Mein Layout
wiederherstellen** im selben Menü holt es zurück.

- **FIFA-Phasen**: die zehn Phasen in zwei Spalten, In Possession und Out of
  Possession, jede neben ihren Zusatzmerkmalen. Eine Phasen-Schaltfläche
  zeichnet den Ballbesitz als Kategorie und die Phase als Unterkategorie auf,
  wie eine importierte FIFA-Zeitleiste. Darunter geben eine Heim- und eine
  Auswärts-Schaltfläche einer Phase ihr Team.
- **FIFA-Ereignisse**: die Ereignisarten der FIFA, etwa THROW IN, CORNER oder
  GOAL, gefolgt von einer Heim- und einer Auswärts-Schaltfläche. Die
  Zusatzmerkmale eines Ereignisses erscheinen nur bei ihm: Zeichne ein Tor auf
  oder wähle eines aus, um `GOALSCORER` und die anderen Gruppen eines Tores zu
  sehen.
- **FIFA-Spieler**: die eingesetzten Spieler des Spiels, nach Rückennummer unter
  dem Namen ihres Teams. Eine Spieler-Schaltfläche zeichnet den Teamnamen als
  Kategorie, Nummer und Namen als Unterkategorie und das Team auf. Die
  Zusatzmerkmal-Gruppen der Torhüter erscheinen nur bei den Torhütern.

Die Spieler stammen aus den Tracking-Daten des Projekts: Wer Tracking-Daten hat,
hat gespielt. Die Ereignisgruppen, die einen Spieler nennen, etwa `GOALSCORER`,
führen dieselben Spieler auf, jedes Team in eigenen Zeilen. Ohne Tracking-Daten
hat die Spielervorlage stattdessen die Plätze `home1` bis `away12`, und die
Ereignisgruppen, die einen Spieler nennen, fehlen.

Enthält das Projekt eine importierte
[FIFA-Zeitleiste](/DataballPro/de/tracking/importing/), nehmen die Vorlagen
ihre Ereignisse und Zusatzmerkmale aus ihr und behalten die FIFA-Schreibweise
der Spielernamen; sonst verwenden sie das Schema der FIFA selbst. Eine
importierte FIFA-Annotation hat dieselbe Kategorie, Unterkategorie, dasselbe
Label und Team, die ihre Vorlagen-Schaltfläche aufzeichnet; die
Zusatzmerkmal-Schaltflächen und **Tag ändern** behandeln sie also wie eine
eigene. Eine geladene Vorlage ist eine Kopie des Layouts: Lade sie nach dem
Import einer anderen Zeitleiste oder anderer Tracking-Daten erneut.

Die FIFA erfasst Pässe in den Spielerzeilen statt als Ereignisse: Ein Pass steht
in der Zeile des Passgebers, mit dem Zusatzmerkmal `DISTRIBUTION - TYPE: Pass`.
Deshalb hat die Vorlage **FIFA-Ereignisse** keine PASS-Schaltfläche.

## Tastatursteuerung im Code Window

Im Code Window stehen folgende Tastenkürzel zur Steuerung des Hauptfensters zur Verfügung:

| Tastenkürzel     | Funktion                                                                       |
| ---------------- | ------------------------------------------------------------------------------ |
| `Space`          | Wiedergabe/Pause des Videos im Hauptfenster umschalten                         |
| `←`              | Ein Bild im Hauptfenster zurückspringen                                        |
| `→`              | Ein Bild im Hauptfenster vorwärtsspringen                                      |
| Tag-Tastenkürzel | Annotation im Use-Modus starten/beenden; während einer Änderung den Tag wählen |
| `Enter`          | Aktuelle Tag-Änderung speichern                                                |
| `Esc`            | Aktuelle Tag-Änderung abbrechen                                                |

Diese Tastenkürzel funktionieren über das fensterübergreifende Ereignissystem und ermöglichen die Videosteuerung, ohne das Fenster wechseln zu müssen.
Während einer Tag-Änderung wählen an Tags gebundene Tasten den jeweiligen Tag.
Textfelder, Dialoge und die Befehlspalette behalten ihre eigene Tastatursteuerung.

## Import aus einem Kodierschema

Du kannst eine JSON-Datei mit einem Kodierschema importieren, die automatisch in Code-Window-Schaltflächen umgewandelt wird:

1. Öffne im Hauptfenster den Dialog **Import Scheme**
2. Wähle eine `.json`-Schemadatei aus
3. Nach dem Import wird automatisch das entsprechende Schaltflächenlayout erzeugt
