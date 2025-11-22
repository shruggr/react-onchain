/**
 * ORDFS Stream Inscription Module
 *
 * Implements sequential chain-based chunking for large files using the ORDFS streaming protocol.
 *
 * Architecture:
 * 1. Split file into chunks (configurable size)
 * 2. Use pre-allocated UTXOs from parallel inscriber (one per chunk)
 * 3. Sequentially build and broadcast transactions:
 *    - TX1: First chunk with "content-type: <mime>; stream=ordfs" (createOrdinals)
 *    - TX2-N: Continuation chunks (sendOrdinals: spend previous ordinal, content-type: ordfs/stream)
 *    - TXN+1: Final burn transaction (sendOrdinals: spend last ordinal to miner fees)
 *
 * The inscription chain is self-describing - no manifest needed.
 * The server traverses the spending chain to reassemble the file.
 */

import { PrivateKey } from '@bsv/sdk';
import type { Utxo } from 'js-1sat-ord';
import { createOrdinals, sendOrdinals } from 'js-1sat-ord';
import type { IndexerService } from '../../lib/service-providers/IndexerService.js';
import type { ChunkReference } from './chunking.types.js';
import { CONTENT_PATH } from '../../lib/service-providers/gorilla-pool/constants.js';
import { retryWithBackoff, shouldRetryError } from '../../utils/retry.js';
import {
  RETRY_MAX_ATTEMPTS,
  RETRY_INITIAL_DELAY_MS,
  RETRY_MAX_DELAY_MS,
} from '../../utils/constants.js';

/**
 * Result of streaming a file to the blockchain
 */
export interface StreamInscriptionResult {
  /** First chunk's txid (entry point for the stream) */
  txid: string;
  /** First chunk's vout */
  vout: number;
  /** URL path to access the streamed file */
  urlPath: string;
  /** Total size of all chunks */
  totalSize: number;
  /** Number of chunks in the stream */
  chunkCount: number;
  /** Complete chain of chunk references */
  streamChain: ChunkReference[];
  /** Total cost in satoshis (all fees) */
  totalCost: number;
  /** All transaction IDs in order (including burn tx) */
  allTxids: string[];
}

/**
 * Intermediate result for a single chunk transaction
 */
interface ChunkTransactionResult {
  txid: string;
  vout: number;
  size: number;
  fee: number;
}

/**
 * Splits a buffer into uniform chunks based on configured chunk size
 */
export function splitIntoStreamChunks(buffer: Buffer, chunkSize: number): Buffer[] {
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < buffer.length; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, buffer.length);
    chunks.push(buffer.subarray(offset, end));
  }
  return chunks;
}

/**
 * Builds and broadcasts the first chunk using createOrdinals
 */
async function buildAndBroadcastFirstChunk(
  chunkBuffer: Buffer,
  contentType: string,
  paymentUtxo: Utxo,
  paymentPk: PrivateKey,
  indexer: IndexerService,
  destinationAddress: string,
  satsPerKb: number,
  dryRun: boolean
): Promise<ChunkTransactionResult> {
  const inscriptionResult = await createOrdinals({
    utxos: [paymentUtxo],
    destinations: [
      {
        address: destinationAddress,
        inscription: {
          dataB64: chunkBuffer.toString('base64'),
          contentType,
        },
      },
    ],
    paymentPk,
    satsPerKb,
  });

  const tx = inscriptionResult.tx;
  const rawHex = tx.toHex();
  const fee = tx.getFee();

  let txid: string;
  if (dryRun) {
    txid = tx.id('hex') as string;
  } else {
    txid = await retryWithBackoff(
      async () => await indexer.broadcastTransaction(rawHex),
      {
        maxAttempts: RETRY_MAX_ATTEMPTS,
        initialDelayMs: RETRY_INITIAL_DELAY_MS,
        maxDelayMs: RETRY_MAX_DELAY_MS,
      },
      shouldRetryError
    );
  }

  return {
    txid,
    vout: 0,
    size: chunkBuffer.length,
    fee,
  };
}

/**
 * Builds and broadcasts a continuation chunk using sendOrdinals (spends previous ordinal)
 */
async function buildAndBroadcastContinuationChunk(
  chunkBuffer: Buffer,
  contentType: string,
  paymentUtxo: Utxo,
  previousOrdinalUtxo: Utxo,
  paymentPk: PrivateKey,
  indexer: IndexerService,
  destinationAddress: string,
  satsPerKb: number,
  dryRun: boolean
): Promise<ChunkTransactionResult> {
  const inscriptionResult = await sendOrdinals({
    ordinals: [previousOrdinalUtxo],
    paymentUtxos: [paymentUtxo],
    destinations: [
      {
        address: destinationAddress,
        inscription: {
          dataB64: chunkBuffer.toString('base64'),
          contentType,
        },
      },
    ],
    ordPk: paymentPk,
    paymentPk,
    satsPerKb,
  });

  const tx = inscriptionResult.tx;
  const rawHex = tx.toHex();
  const fee = tx.getFee();

  let txid: string;
  if (dryRun) {
    txid = tx.id('hex') as string;
  } else {
    txid = await retryWithBackoff(
      async () => await indexer.broadcastTransaction(rawHex),
      {
        maxAttempts: RETRY_MAX_ATTEMPTS,
        initialDelayMs: RETRY_INITIAL_DELAY_MS,
        maxDelayMs: RETRY_MAX_DELAY_MS,
      },
      shouldRetryError
    );
  }

  return {
    txid,
    vout: 0,
    size: chunkBuffer.length,
    fee,
  };
}

/**
 * Builds and broadcasts the final burn transaction using sendOrdinals with no destinations
 */
async function buildAndBroadcastBurnTransaction(
  ordinalUtxo: Utxo,
  paymentUtxo: Utxo,
  paymentPk: PrivateKey,
  indexer: IndexerService,
  satsPerKb: number,
  dryRun: boolean
): Promise<string> {
  const inscriptionResult = await sendOrdinals({
    ordinals: [ordinalUtxo],
    paymentUtxos: [paymentUtxo],
    destinations: [],
    ordPk: paymentPk,
    paymentPk,
    satsPerKb,
    enforceUniformSend: false,
  });

  const tx = inscriptionResult.tx;
  const rawHex = tx.toHex();

  if (dryRun) {
    return tx.id('hex') as string;
  }

  return await indexer.broadcastTransaction(rawHex);
}

/**
 * Inscribes a large file as a sequential chain of chunks using ORDFS streaming protocol
 *
 * @param fileBuffer - Complete file content
 * @param originalContentType - Original MIME type (e.g., "video/mp4")
 * @param chunkUtxos - Pre-allocated UTXOs for payments (one per chunk + one for burn tx)
 * @param paymentPk - Private key for payment
 * @param indexer - Indexer service
 * @param satsPerKb - Satoshis per KB for fees
 * @param dryRun - Whether this is a dry run
 * @param destinationAddress - Address to receive ordinals
 * @param streamChunkSize - Chunk size in bytes
 * @param progressCallback - Optional progress callback
 * @returns Stream inscription result
 */
export async function inscribeStreamedFile(
  fileBuffer: Buffer,
  originalContentType: string,
  chunkUtxos: Utxo[],
  paymentPk: PrivateKey,
  indexer: IndexerService,
  satsPerKb: number,
  dryRun: boolean,
  destinationAddress: string,
  streamChunkSize: number,
  progressCallback?: (message: string) => void
): Promise<StreamInscriptionResult> {
  const chunks = splitIntoStreamChunks(fileBuffer, streamChunkSize);

  // Need one UTXO per chunk + one for burn transaction
  if (chunks.length + 1 !== chunkUtxos.length) {
    throw new Error(
      `UTXO count mismatch: ${chunkUtxos.length} UTXOs for ${chunks.length} chunks + 1 burn tx`
    );
  }

  progressCallback?.(
    `  Streaming ${chunks.length} chunk(s) (${(streamChunkSize / 1024 / 1024).toFixed(2)}MB each)...`
  );

  const streamChain: ChunkReference[] = [];
  const allTxids: string[] = [];
  let totalCost = 0;
  let previousOrdinalUtxo: Utxo | undefined;

  for (let i = 0; i < chunks.length; i++) {
    const isFirstChunk = i === 0;
    const contentType = isFirstChunk
      ? `${originalContentType}; stream=ordfs`
      : 'ordfs/stream';

    progressCallback?.(
      `  Broadcasting chunk ${i + 1}/${chunks.length} (${chunks[i].length} bytes)...`
    );

    let result: ChunkTransactionResult;

    if (isFirstChunk) {
      result = await buildAndBroadcastFirstChunk(
        chunks[i],
        contentType,
        chunkUtxos[i],
        paymentPk,
        indexer,
        destinationAddress,
        satsPerKb,
        dryRun
      );
    } else {
      if (!previousOrdinalUtxo) {
        throw new Error('Previous ordinal UTXO is missing for continuation chunk');
      }
      result = await buildAndBroadcastContinuationChunk(
        chunks[i],
        contentType,
        chunkUtxos[i],
        previousOrdinalUtxo,
        paymentPk,
        indexer,
        destinationAddress,
        satsPerKb,
        dryRun
      );
    }

    streamChain.push({
      index: i,
      txid: result.txid,
      vout: result.vout,
      size: result.size,
    });

    allTxids.push(result.txid);
    totalCost += result.fee;

    // Set up ordinal UTXO for next chunk
    previousOrdinalUtxo = {
      txid: result.txid,
      vout: 0,
      script: '', // Will be filled by sendOrdinals
      satoshis: 1,
    };
  }

  // Burn the final ordinal (signals end of stream)
  if (!previousOrdinalUtxo) {
    throw new Error('No ordinal to burn - stream is empty');
  }

  progressCallback?.(`  Broadcasting final burn transaction...`);
  const burnTxid = await buildAndBroadcastBurnTransaction(
    previousOrdinalUtxo,
    chunkUtxos[chunks.length],
    paymentPk,
    indexer,
    satsPerKb,
    dryRun
  );
  allTxids.push(burnTxid);

  const firstChunk = streamChain[0];
  const urlPath = `${CONTENT_PATH}/${firstChunk.txid}_${firstChunk.vout}`;

  return {
    txid: firstChunk.txid,
    vout: firstChunk.vout,
    urlPath,
    totalSize: fileBuffer.length,
    chunkCount: chunks.length,
    streamChain,
    totalCost,
    allTxids,
  };
}
