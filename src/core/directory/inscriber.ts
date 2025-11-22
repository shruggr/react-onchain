/**
 * Directory Inscription
 *
 * Inscribes ordfs/dir directory maps to the blockchain.
 */

import { PrivateKey } from '@bsv/sdk';
import type { Utxo } from 'js-1sat-ord';
import { createOrdinals } from 'js-1sat-ord';
import type { IndexerService } from '../../lib/service-providers/IndexerService.js';
import type { InscribedFile } from '../inscription/inscription.types.js';
import type { InscriptionJob } from '../inscription/parallelInscriber.js';
import type { DirectoryNode, DirectoryInscriptionResult } from './types.js';
import { buildDirectoryTree, getDirectoriesBottomUp, createDirectoryMap } from './builder.js';
import { parallelInscribe } from '../inscription/parallelInscriber.js';
import { CONTENT_PATH } from '../../lib/service-providers/gorilla-pool/constants.js';
import { DEFAULT_SATS_PER_KB } from '../../utils/constants.js';
import { createHash } from 'crypto';

/**
 * Inscribes all directory structures for ordfs/dir deployment
 *
 * Process:
 * 1. Build directory tree from inscribed files
 * 2. Inscribe directories bottom-up (deepest first)
 * 3. Root directory is inscribed as 1-sat ordinal chain
 * 4. Intermediate directories are inscribed as B:// protocol files
 *
 * @param inscriptions - All inscribed files (from wave 1)
 * @param paymentKey - Payment key for inscriptions
 * @param indexer - Indexer service
 * @param destinationAddress - Destination address
 * @param satsPerKb - Fee rate
 * @param dryRun - Whether this is a dry run
 * @param rootOriginInscription - Existing root directory origin (for updates)
 * @param seedUtxo - Optional seed UTXO
 * @param spentUtxos - Set of spent UTXOs to track
 * @param onProgress - Progress callback
 * @returns Directory inscription result with root directory
 */
export async function inscribeDirectoryStructure(
  inscriptions: InscribedFile[],
  paymentKey: PrivateKey,
  indexer: IndexerService,
  destinationAddress: string,
  satsPerKb: number = DEFAULT_SATS_PER_KB,
  dryRun: boolean = false,
  rootOriginInscription?: string,
  seedUtxo?: Utxo,
  spentUtxos?: Set<string>,
  onProgress?: (message: string) => void
): Promise<DirectoryInscriptionResult> {
  onProgress?.('📁 Building directory structure...');

  // Build directory tree
  const root = buildDirectoryTree(inscriptions);
  const directories = getDirectoriesBottomUp(root);

  onProgress?.(
    `📁 Inscribing ${directories.length} directory inscription(s) (deepest first)...`
  );

  // Map to store inscribed directories
  const subdirInscriptions = new Map<string, InscribedFile>();
  const allDirectories: InscribedFile[] = [];

  // Inscribe directories bottom-up (children before parents)
  for (let i = 0; i < directories.length; i++) {
    const dirNode = directories[i];
    const isRoot = dirNode.path === '';
    const dirDisplayPath = isRoot ? '/' : `/${dirNode.path}/`;

    onProgress?.(`  Inscribing directory ${i + 1}/${directories.length}: ${dirDisplayPath}`);

    // Create directory map JSON
    const directoryMap = createDirectoryMap(dirNode, subdirInscriptions);
    const directoryJson = JSON.stringify(directoryMap, null, 2);
    const content = Buffer.from(directoryJson, 'utf-8');

    // Inscribe directory
    let directoryInscription: InscribedFile;

    if (isRoot) {
      // Root directory: 1-sat ordinal chain (supports :-1 resolution)
      directoryInscription = await inscribeRootDirectory(
        content,
        dirNode.path,
        paymentKey,
        indexer,
        destinationAddress,
        satsPerKb,
        dryRun,
        rootOriginInscription
      );
    } else {
      // Intermediate directory: B:// protocol
      directoryInscription = await inscribeIntermediateDirectory(
        content,
        dirNode.path,
        paymentKey,
        indexer,
        destinationAddress,
        satsPerKb,
        dryRun,
        seedUtxo,
        spentUtxos
      );
    }

    // Store for parent directory references
    subdirInscriptions.set(dirNode.path, directoryInscription);
    allDirectories.push(directoryInscription);

    onProgress?.(`  ✓ ${dirDisplayPath} → ${directoryInscription.urlPath}`);
  }

  const rootInscription = subdirInscriptions.get('') || allDirectories[allDirectories.length - 1];

  return {
    directory: rootInscription,
    allDirectories,
  };
}

/**
 * Inscribes root directory as 1-sat ordinal chain
 */
async function inscribeRootDirectory(
  content: Buffer,
  originalPath: string,
  paymentKey: PrivateKey,
  indexer: IndexerService,
  destinationAddress: string,
  satsPerKb: number,
  dryRun: boolean,
  rootOriginInscription?: string
): Promise<InscribedFile> {
  const contentType = 'ordfs/dir';

  if (rootOriginInscription) {
    // Update existing root directory chain using sendOrdinals
    // TODO: Implement sendOrdinals for directory updates
    // For now, create new ordinal (will be fixed when implementing chain updates)
    const result = await createOrdinals({
      paymentUtxos: async () => {
        const utxos = await indexer.listUnspentPaymentUtxos(destinationAddress);
        return utxos.filter((u) => u.satoshis && u.satoshis > 0);
      },
      paymentPk: paymentKey.toWif(),
      destinationAddress,
      data: [
        {
          dataB64: content.toString('base64'),
          contentType,
        },
      ],
      satsPerKb,
    });

    const tx = result.tx;
    const txHex = tx.toHex();

    let txid: string;
    if (dryRun) {
      txid = tx.id('hex');
    } else {
      txid = await indexer.broadcastTransaction(txHex);
    }

    const vout = 0;
    const contentHash = createHash('sha256').update(content).digest('hex');

    return {
      originalPath: originalPath || '/',
      txid,
      vout,
      urlPath: `${CONTENT_PATH}/${txid}_${vout}`,
      size: content.length,
      contentHash,
    };
  } else {
    // Create initial root directory ordinal
    const result = await createOrdinals({
      paymentUtxos: async () => {
        const utxos = await indexer.listUnspentPaymentUtxos(destinationAddress);
        return utxos.filter((u) => u.satoshis && u.satoshis > 0);
      },
      paymentPk: paymentKey.toWif(),
      destinationAddress,
      data: [
        {
          dataB64: content.toString('base64'),
          contentType,
        },
      ],
      satsPerKb,
    });

    const tx = result.tx;
    const txHex = tx.toHex();

    let txid: string;
    if (dryRun) {
      txid = tx.id('hex');
    } else {
      txid = await indexer.broadcastTransaction(txHex);
    }

    const vout = 0;
    const contentHash = createHash('sha256').update(content).digest('hex');

    return {
      originalPath: originalPath || '/',
      txid,
      vout,
      urlPath: `${CONTENT_PATH}/${txid}_${vout}`,
      size: content.length,
      contentHash,
    };
  }
}

/**
 * Inscribes intermediate directory as B:// protocol file
 */
async function inscribeIntermediateDirectory(
  content: Buffer,
  originalPath: string,
  paymentKey: PrivateKey,
  indexer: IndexerService,
  destinationAddress: string,
  satsPerKb: number,
  dryRun: boolean,
  seedUtxo?: Utxo,
  spentUtxos?: Set<string>
): Promise<InscribedFile> {
  const job: InscriptionJob = {
    id: `dir-${originalPath}`,
    type: 'bfile',
    filePath: originalPath,
    originalPath: originalPath,
    contentType: 'ordfs/dir',
    content,
    destinationAddress,
  };

  const results = await parallelInscribe(
    [job],
    paymentKey,
    indexer,
    satsPerKb,
    dryRun,
    seedUtxo,
    spentUtxos
  );

  return results[0].inscription;
}
