# annotation-compare

A standalone page that compares two raters' annotation exports, lets you
correct either rater's annotations, and writes the corrected file back out.
Open `tools/annotation-compare.html` in a browser and drop two CSVs: both Fused
Data exports or both Annotations Only exports (their Frame columns count
different clocks).

## Comparing

The timeline shows rater A above rater B for every value of the chosen level
(Category, Subcategory or Label). A run of one value on adjacent rows is one
segment; segments are matched one to one:

- **Agree**: same value, start and end each within ±frames, overlap ≥ the
  threshold.
- **Boundary**: same value, overlapping, but not close enough to agree.
- **Different**: different values sharing at least the threshold of the
  shorter segment.
- **Only A / Only B**: everything left over.

Because matching is one to one, a phase that one rater split into two segments,
even by a one-frame gap, leaves one piece without a partner.

## Agreement and κ

Click the score at the top left to switch between the two measures. The values
in the sidebar and the lowest-score sort switch with it.

- **Agreement** is the share of matched segments that agree. It depends on
  ±frames and the overlap threshold.
- **κ** is Cohen's κ on the level's column (`Annotation_Category`,
  `Annotation_Subcategory` or `Annotation_Label`), frame by frame. A frame's
  simultaneous values count as one category, and a frame with no value in that
  column is No Annotation. Frames neither rater annotated are left out while
  the files' `ball_status` says the ball is dead, and count as agreement
  otherwise; a frame either rater annotated always counts. This is the number
  the app's Reliability dialog reports for the same two files. It ignores
  ±frames, the overlap threshold and the filters.

  The score says `no ball_status` when neither file has one, so nothing could
  be left out, and `ball_status differs` when the files disagree. Frames they
  disagree on are kept.

  For a single value in the sidebar, κ is the binary κ of that value being
  present or absent on each of those frames.

Both measures are recomputed after every edit.

## Editing

Right-click a segment to edit the annotation under the pointer. Double-click
still zooms to the segment. When the segment is made of several annotations,
for example Build up → Progression → Creation forming one Attacking segment at
the Category level, the editor lists them so you can pick the one to change.

- **Tags**: Category, Subcategory and Label can only be chosen from values
  already in rater A's or rater B's file. Subcategories are limited to those
  that occur under the chosen category.
- **Frames**: the start and end frames are inclusive and snap to the rows the
  file has.
- **Merging**: an annotation that ends up overlapping or touching another one
  with the same tag merges with it; the CSV cannot tell them apart. Moving the
  start of the second annotation back over a gap closes it this way.
- **Overlaps**: one rater's phases do not run at once. While the edited range
  overlaps an annotation of another tag on the same rater, the editor lists it
  and Apply stays off until the start or end frame is changed. This includes
  overlaps already in the file, so such an annotation needs new frames before
  any other change; Delete still works.
- **Delete**: removes the chosen annotation. Rows it covered keep any other
  annotation they carry, and the export empties its cells on the rest.
- **Undo**: ⌘Z / Ctrl+Z undoes and ⇧⌘Z / Ctrl+Shift+Z redoes, also from the ↶ ↷
  buttons.
- **Marks**: edited segments carry a corner notch. The tooltip shows what they
  were before the edit, and each file's slot counts its edited, added and deleted
  annotations.

Edits live in the page only. Closing the page, or loading another file into a
slot, asks first while edits have not been exported.

## Adding

Right-click an empty part of a rater's lane, or hold Shift and drag across
one, to add an annotation for that rater. A drag without Shift still pans.

- **Prefill**: when the other rater has an annotation of the row's value at
  that frame (the middle of a dragged range), the new annotation takes its
  category, subcategory and label. A right-click also takes its frames; a drag
  keeps the dragged range. This is how an Only A or Only B difference is filled
  in. Otherwise only the row's value is filled in, and a right-click spans
  three seconds from the clicked frame.
- **Tags and frames**: as when editing. Tags come from either file, frames snap
  to the file's rows, and an annotation of the same tag it touches merges with
  it.
- **Overlaps**: one rater's phases do not run at once. While the range overlaps
  an annotation of another tag on the same rater, the editor lists it and Add
  stays off until the start or end frame is changed.
- Added annotations carry the same corner notch, the tooltip says "added",
  and each file's slot counts them. Adding is one undo step.

## Export

The **Export** menu offers:

- **Differences (current view)**: one row per listed difference.
- **Rater A CSV / Rater B CSV, with edits**: the loaded file with its edits
  applied, saved as `<name>_edited.csv`.

Only the annotation cells of rows whose annotations changed are rewritten. The
header, every other column, quoting, line endings and a BOM are copied byte for
byte. On a rewritten row:

- Simultaneous annotations are joined with `"; "`, ordered by start frame, end
  frame, then file order, as the app's export orders them.
- `Annotation_Notes` is rebuilt from each annotation's own notes. Notes may
  contain `;`, so an annotation's notes are taken from a row it has alone, or
  from a row whose cell splits into exactly one part per annotation;
  otherwise they are left empty.

The export reads the original file from disk again and checks that it still
has the rows and frames that were loaded. If it was moved or changed since, the
export fails and the edits stay in the page.

The exported file can be loaded back into this page, or given to Reliability in
the app.
