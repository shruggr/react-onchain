/**
 * Directory Tree Builder
 *
 * Organizes inscribed files into a directory tree structure for ordfs/dir inscriptions.
 */

import type { InscribedFile } from '../inscription/inscription.types.js';
import type { DirectoryNode } from './types.js';

/**
 * Builds a directory tree from inscribed files
 *
 * Organizes files by their directory path, creating a hierarchical structure.
 *
 * Example:
 *   Input files:
 *     - index.html
 *     - assets/main.js
 *     - assets/styles/main.css
 *
 *   Output tree:
 *     root/
 *       files: [index.html]
 *       subdirectories:
 *         assets/
 *           files: [main.js]
 *           subdirectories:
 *             styles/
 *               files: [main.css]
 *
 * @param inscriptions - All inscribed files
 * @returns Root directory node
 */
export function buildDirectoryTree(inscriptions: InscribedFile[]): DirectoryNode {
  const root: DirectoryNode = {
    path: '',
    files: [],
    subdirectories: new Map(),
  };

  for (const inscription of inscriptions) {
    const pathParts = inscription.originalPath.split('/');
    const filename = pathParts[pathParts.length - 1];
    const directoryPath = pathParts.slice(0, -1);

    // Navigate/create directory structure
    let currentNode = root;
    let currentPath = '';

    for (const dirName of directoryPath) {
      currentPath = currentPath ? `${currentPath}/${dirName}` : dirName;

      if (!currentNode.subdirectories.has(dirName)) {
        const newNode: DirectoryNode = {
          path: currentPath,
          files: [],
          subdirectories: new Map(),
          parent: currentNode,
        };
        currentNode.subdirectories.set(dirName, newNode);
      }

      currentNode = currentNode.subdirectories.get(dirName)!;
    }

    // Add file to the appropriate directory
    currentNode.files.push(inscription);
  }

  return root;
}

/**
 * Gets all directory nodes in bottom-up order (deepest first)
 *
 * This ensures child directories are inscribed before their parents,
 * so parent directories can reference child directory outpoints.
 *
 * @param root - Root directory node
 * @returns Array of directory nodes, deepest first
 */
export function getDirectoriesBottomUp(root: DirectoryNode): DirectoryNode[] {
  const directories: DirectoryNode[] = [];

  function traverse(node: DirectoryNode): void {
    // First, traverse all subdirectories (depth-first)
    for (const subdir of node.subdirectories.values()) {
      traverse(subdir);
    }

    // Then add this directory (if not root with no files)
    // Root is always added last, subdirectories added before parents
    if (node.path !== '' || node.files.length > 0 || node.subdirectories.size > 0) {
      directories.push(node);
    }
  }

  traverse(root);
  return directories;
}

/**
 * Creates the JSON map for a directory inscription
 *
 * Format: { "filename": "txid_vout", "dirname": "txid_vout" }
 *
 * @param node - Directory node
 * @param subdirInscriptions - Map of subdirectory paths to their inscriptions
 * @returns JSON map for ordfs/dir inscription
 */
export function createDirectoryMap(
  node: DirectoryNode,
  subdirInscriptions: Map<string, InscribedFile>
): Record<string, string> {
  const map: Record<string, string> = {};

  // Add files in this directory
  for (const file of node.files) {
    const pathParts = file.originalPath.split('/');
    const filename = pathParts[pathParts.length - 1];
    map[filename] = `${file.txid}_${file.vout}`;
  }

  // Add subdirectories
  for (const [dirName, subdir] of node.subdirectories) {
    const subdirInscription = subdirInscriptions.get(subdir.path);
    if (subdirInscription) {
      map[dirName] = `${subdirInscription.txid}_${subdirInscription.vout}`;
    }
  }

  return map;
}
