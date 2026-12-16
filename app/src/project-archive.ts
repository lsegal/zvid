// The `.zvd` project archive: a gzip-compressed tar (ustar) stream holding the
// session as `project.json` and the media it links to under `media/`. Names
// that do not fit a ustar header (long or non-ASCII) are carried in PAX
// extended headers, so any standard `tar` can unpack the archive.

export {
  normalizeArchivePath,
  PROJECT_ARCHIVE_MEDIA_DIR,
  PROJECT_ARCHIVE_SESSION_PATH,
  type ProjectArchive,
  ProjectArchiveError,
  type ProjectArchiveMedia,
  type ProjectArchiveMediaInput,
} from "./project-archive-common.ts";
export {
  isProjectArchive,
  readProjectArchive,
} from "./project-archive-read.ts";
export { writeProjectArchive } from "./project-archive-write.ts";
