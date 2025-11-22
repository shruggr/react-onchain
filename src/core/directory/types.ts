/**
 * Directory Inscription Types
 */

import type { InscribedFile } from '../inscription/inscription.types.js';

/**
 * Directory node in the file tree
 */
export interface DirectoryNode {
  /** Directory path (e.g., "assets", "assets/styles") */
  path: string;
  /** Files directly in this directory (not in subdirectories) */
  files: InscribedFile[];
  /** Subdirectories */
  subdirectories: Map<string, DirectoryNode>;
  /** Parent directory node (undefined for root) */
  parent?: DirectoryNode;
}

/**
 * Directory inscription result
 */
export interface DirectoryInscriptionResult {
  /** The inscribed directory */
  directory: InscribedFile;
  /** All directory inscriptions (including nested) */
  allDirectories: InscribedFile[];
}
