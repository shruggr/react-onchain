/**
 * Directory Inscription Module
 *
 * Handles ordfs/dir directory inscriptions for preserving file structure.
 */

export { buildDirectoryTree, getDirectoriesBottomUp, createDirectoryMap } from './builder.js';
export { inscribeDirectoryStructure } from './inscriber.js';
export type { DirectoryNode, DirectoryInscriptionResult } from './types.js';
