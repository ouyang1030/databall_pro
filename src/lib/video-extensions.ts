/**
 * Video containers the app opens. One list, because the create-project picker,
 * the relink picker and clip discovery each carried their own and disagreed —
 * a `.webm` could be relinked to and discovered as a clip, but never chosen
 * for a new project.
 */
export const VIDEO_EXTENSIONS = ['mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v']

/** Matches a file name ending in one of {@link VIDEO_EXTENSIONS}. */
export const VIDEO_EXTENSION_PATTERN = new RegExp(
  `\\.(${VIDEO_EXTENSIONS.join('|')})$`,
  'i'
)
