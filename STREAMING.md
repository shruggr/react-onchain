# ORDFS Stream Chunking

This document details the ORDFS stream chunking implementation in react-onchain, which provides an alternative to the original B protocol parallel chunking approach.

## Overview

ORDFS streaming is a protocol for chunking large files across a chain of ordinal reinscriptions. Instead of splitting files into parallel B protocol outputs with a manifest, stream chunking creates a sequential chain of ordinal inscriptions where each chunk spends and reinscribes the previous ordinal.

## Why Two Chunking Approaches?

React-onchain supports two distinct chunking strategies:

### 1. **B Protocol Parallel Chunking** (Original)
- Chunks inscribed as parallel B protocol outputs
- Requires a manifest file to reassemble chunks
- Service worker fetches chunks in parallel and reassembles
- More complex client-side assembly logic

### 2. **ORDFS Stream Chunking** (New)
- Chunks inscribed as sequential ordinal reinscriptions
- Self-describing chain (no manifest needed)
- Server traverses spending chain to reassemble
- Cleaner protocol, simpler implementation

## ORDFS Stream Protocol

### Transaction Chain Structure

For a file chunked into N chunks, ORDFS creates N+2 transactions:

1. **First Chunk (TX1)**: Creates initial ordinal with content-type header
   ```
   createOrdinals({
     contentType: "video/mp4; stream=ordfs"
     data: chunk0
   })
   → Creates 1-sat ordinal at vout=0
   ```

2. **Continuation Chunks (TX2-TXN)**: Spend and reinscribe previous ordinal
   ```
   sendOrdinals({
     ordinals: [previousOrdinalUtxo],
     contentType: "ordfs/stream",
     data: chunkN
   })
   → Spends previous 1-sat ordinal
   → Creates new 1-sat ordinal at vout=0 with next chunk
   ```

3. **Burn Transaction (TXN+1)**: Signals end-of-stream
   ```
   sendOrdinals({
     ordinals: [lastOrdinalUtxo],
     destinations: []  // Empty = burn to fees
   })
   → Spends final ordinal
   → No inscription output (ordinal burned)
   ```

### Content-Type Markers

The protocol uses specific content-type values to signal stream semantics:

- **First chunk**: `<original-type>; stream=ordfs` (e.g., `video/mp4; stream=ordfs`)
- **Continuation chunks**: `ordfs/stream`
- **Burn transaction**: No content-type (no inscription)

The server recognizes `stream=ordfs` on the first chunk and follows the spending chain to reassemble the file.

## Implementation Architecture

### Key Modules

#### 1. Stream Inscriber ([src/core/chunking/streamInscriber.ts](src/core/chunking/streamInscriber.ts))

Core module that handles the sequential chain inscription:

```typescript
export async function inscribeStreamedFile(
  fileBuffer: Buffer,
  originalContentType: string,
  chunkUtxos: Utxo[],        // N+1 pre-allocated UTXOs
  paymentPk: PrivateKey,
  indexer: IndexerService,
  satsPerKb: number,
  dryRun: boolean,
  destinationAddress: string,
  streamChunkSize: number,
  progressCallback?: (message: string) => void
): Promise<StreamInscriptionResult>
```

**Key Functions:**
- `splitIntoStreamChunks()`: Splits buffer into uniform chunks
- `buildAndBroadcastFirstChunk()`: Uses `createOrdinals` for initial chunk
- `buildAndBroadcastContinuationChunk()`: Uses `sendOrdinals` with inscription for reinscription
- `buildAndBroadcastBurnTransaction()`: Uses `sendOrdinals` with empty destinations

**Sequential Broadcasting:**
The inscriber builds and broadcasts transactions sequentially because each transaction needs the previous transaction's ID:

```typescript
for (let i = 0; i < chunks.length; i++) {
  const result = await buildAndBroadcast(...);

  // Set up ordinal UTXO for next chunk
  previousOrdinalUtxo = {
    txid: result.txid,
    vout: 0,
    satoshis: 1
  };
}
```

#### 2. Fee Calculation ([src/core/inscription/parallelInscriber.ts#L191-L268](src/core/inscription/parallelInscriber.ts#L191-L268))

Stream jobs require calculating fees for N+1 transactions upfront:

```typescript
// Calculate fee for first chunk
const firstChunkResult = await createOrdinals({...});
totalFee += firstChunkResult.tx.getFee();
utxoAmounts.push(firstChunkFee);

// Calculate fees for continuation chunks
for (let i = 1; i < chunks.length; i++) {
  const continuationResult = await sendOrdinals({...});
  totalFee += continuationResult.tx.getFee();
  utxoAmounts.push(continuationFee);
}

// Calculate fee for burn transaction
const burnResult = await sendOrdinals({
  ordinals: [placeholderOrdinalUtxo],
  destinations: [],
  enforceUniformSend: false
});
totalFee += burnResult.tx.getFee();
utxoAmounts.push(burnFee);
```

The fee calculation uses **placeholder transactions** with dummy UTXOs to get exact fee amounts. The actual UTXOs are allocated later based on these calculations.

#### 3. UTXO Allocation ([src/core/inscription/parallelInscriber.ts#L353-L409](src/core/inscription/parallelInscriber.ts#L353-L409))

Stream jobs require multiple perfectly-sized UTXOs:

```typescript
// For each job, track which UTXOs belong to it
const jobUtxoRanges = new Map<number, { start: number; count: number }>();

for (let i = 0; i < feeCalculations.length; i++) {
  if (calc.utxoAmounts) {
    // Stream job: add N+1 UTXOs
    exactSatAmounts.push(...calc.utxoAmounts);
    jobUtxoRanges.set(i, { start: startIndex, count: calc.utxoAmounts.length });
  } else {
    // Regular job: add 1 UTXO
    exactSatAmounts.push(calc.requiredSats);
    jobUtxoRanges.set(i, { start: startIndex, count: 1 });
  }
}
```

All UTXOs are created in a **single split transaction**, with the `jobUtxoRanges` map tracking which UTXOs belong to which job.

#### 4. Build & Broadcast Integration ([src/core/inscription/parallelInscriber.ts#L629-L703](src/core/inscription/parallelInscriber.ts#L629-L703))

Stream jobs are separated from regular jobs and handled differently:

```typescript
// Separate stream jobs from regular jobs
const streamJobIndices: number[] = [];
const regularJobIndices: number[] = [];

for (let i = 0; i < jobs.length; i++) {
  if (jobs[i].type === 'stream') {
    streamJobIndices.push(i);
  } else {
    regularJobIndices.push(i);
  }
}

// Process stream jobs sequentially
for (const index of streamJobIndices) {
  const range = jobUtxoRanges.get(index);
  const streamUtxos = utxos.slice(range.start, range.start + range.count);

  const streamResult = await inscribeStreamedFile(...);
  // Convert to InscriptionResult
}

// Process regular jobs with existing parallel batch logic
```

**Why Separate Handling:**
- Stream jobs MUST be sequential (each tx needs previous txid)
- Regular jobs CAN be parallel (independent transactions)
- Stream jobs bypass the regular build/broadcast pipeline

## Configuration

### Environment Variables

```bash
USE_STREAM_CHUNKING=true          # Enable ORDFS stream chunking (default: false)
STREAM_CHUNK_SIZE=1048576         # Chunk size in bytes (default: 1MB)
```

### CLI Flags

```bash
react-onchain deploy \
  --stream-chunking \
  --stream-chunk-size 524288      # 512KB chunks
```

### Code Configuration

```typescript
const config: DeploymentConfig = {
  useStreamChunking: true,
  streamChunkSize: 1024 * 1024,  // 1MB
  // ... other options
};
```

## Job Creation

When a file needs chunking and stream chunking is enabled, jobBuilder creates a single stream job:

```typescript
if (needsChunking && context.useStreamChunking) {
  jobs.push({
    id: `stream-${filePath}`,
    type: 'stream',
    filePath: fileRef.absolutePath,
    originalPath: filePath,
    contentType: fileRef.contentType,
    content,
    destinationAddress: context.destinationAddress,
    streamChunkSize: context.streamChunkSize,
  });
}
```

**Key Difference from Parallel Chunks:**
- Parallel chunking: Creates N separate jobs (one per chunk)
- Stream chunking: Creates 1 job (handles N+1 transactions internally)

## Result Format

Stream inscription returns a specialized result:

```typescript
interface StreamInscriptionResult {
  txid: string;              // First chunk's txid (entry point)
  vout: number;              // First chunk's vout
  urlPath: string;           // URL to access the stream
  totalSize: number;         // Total file size
  chunkCount: number;        // Number of chunks
  streamChain: ChunkReference[];  // Complete chain
  totalCost: number;         // Total fees paid
  allTxids: string[];        // All txids including burn
}
```

This gets converted to a standard `InscriptionResult` with stream metadata:

```typescript
const inscription: InscribedFile = {
  originalPath: job.originalPath,
  txid: streamResult.txid,
  vout: streamResult.vout,
  urlPath: streamResult.urlPath,
  size: streamResult.totalSize,
  contentHash: hash(job.content),
  isStreamed: true,          // Flag indicating stream
  streamChain: streamResult.streamChain  // Chain details
};
```

## Key Design Decisions

### 1. One Job vs. N+1 Jobs

**Decision:** Treat stream as ONE job that handles N+1 transactions internally.

**Rationale:**
- Conceptually, it's ONE FILE being inscribed
- Fee calculation needs to see all N+1 transactions together
- Sequential broadcasting is inherent to the job type
- Result is one inscription with a chain (not N separate inscriptions)

**Alternative Considered:**
Creating N+1 individual jobs marked as part of a sequence would have required:
- Sequence metadata on jobs
- Complex ordering logic in the batch processor
- Result grouping after inscription
- More code changes across the system

### 2. Pre-Allocated UTXOs

**Decision:** Pre-allocate all N+1 UTXOs in the split transaction.

**Rationale:**
- Follows existing pattern of exact fee calculation
- Single split transaction for the entire wave
- No change outputs on inscription transactions
- Cleaner integration with parallel inscriber

**Alternative Considered:**
Having `inscribeStreamedFile` manage its own UTXO chain internally would have:
- Required self-funding logic
- Created separate split transactions
- Broken the unified UTXO preparation phase
- Complicated the parallel inscriber flow

### 3. Burn Transaction

**Decision:** Always burn the final ordinal to fees (default behavior).

**Rationale:**
- Signals definitive end-of-stream to server
- Simpler protocol (no "keep or burn" logic)
- Minimal cost (burn tx has minimal fee)
- Clear semantic meaning

**Alternative Considered:**
Returning final satoshi to wallet would have required:
- Additional configuration option
- More complex burn transaction logic
- Unclear protocol semantics (is there another chunk?)

### 4. Sequential Broadcasting

**Decision:** Build and broadcast stream transactions sequentially, not upfront.

**Rationale:**
- Each transaction needs the previous transaction's ID
- Cannot build all transactions upfront like regular jobs
- Must wait for each broadcast to complete before building next

**Implementation:**
```typescript
for (let i = 0; i < chunks.length; i++) {
  // Build transaction using previous txid
  const result = await buildAndBroadcast(...);

  // Use this txid for next transaction
  previousOrdinalUtxo = { txid: result.txid, vout: 0, satoshis: 1 };
}
```

### 5. Content-Type Protocol

**Decision:** Use content-type headers to signal stream semantics.

**Format:**
- First chunk: `video/mp4; stream=ordfs`
- Continuation: `ordfs/stream`

**Rationale:**
- Self-describing protocol (no external manifest)
- Server can detect stream by parsing first chunk
- Standard MIME type parameter syntax
- Original content type preserved for client

## Integration with Existing System

### Wave-Based Parallel Processing

Stream jobs integrate cleanly with the wave-based orchestration:

1. **Wave Calculation**: Stream files assigned to waves based on dependencies (same as regular files)
2. **Job Creation**: One stream job created per large file (instead of N chunk jobs)
3. **Fee Calculation**: Stream job returns total fee for N+1 transactions
4. **UTXO Allocation**: Stream job gets N+1 UTXOs (tracked via `jobUtxoRanges`)
5. **Inscription**: Stream job handled separately from parallel batch processing
6. **URL Mapping**: First chunk URL added to URL map (same as regular files)

### Result Processing

Stream files are treated as **regular files** in `processWaveResults`:

- They don't have `chunkIndex` (unlike parallel chunks)
- They're added to `regularFiles` array
- URL map points to first chunk (entry point)
- No manifest creation needed

This is correct because:
- The stream is self-describing (server follows chain)
- The first chunk URL is the entry point
- The `streamChain` metadata is already in the inscription object

## Testing

### Dry-Run Mode

Stream inscription supports dry-run mode for testing without broadcasting:

```bash
react-onchain deploy --dry-run --stream-chunking --stream-chunk-size 10000
```

In dry-run mode:
- All transactions are built
- Transaction IDs are calculated (`tx.id('hex')`)
- No actual broadcasting occurs
- Fee calculations are accurate

### Testing Strategy

1. **Small Chunks**: Test with very small chunk sizes (e.g., 10KB) for fast iteration
2. **Fee Accuracy**: Verify total cost matches sum of individual tx fees
3. **Chain Integrity**: Verify each chunk spends the previous ordinal
4. **Burn Transaction**: Verify final tx has no inscription output
5. **Content-Type Headers**: Verify first chunk and continuations have correct content-types

## Future Enhancements

### Potential Improvements

1. **Parallel Stream Processing**: Multiple stream files could be inscribed in parallel (different chains)
2. **Resumable Streams**: Save chain state to resume if broadcasting fails mid-stream
3. **Optimized Chunk Sizing**: Dynamic chunk sizing based on content type or network conditions
4. **Server-Side Assembly**: Implement ORDFS stream reassembly in ordfs-server
5. **Chain Validation**: Verify spending chain integrity after inscription

### Backward Compatibility

The implementation maintains full backward compatibility:

- B protocol chunking remains the default
- Existing deployments unaffected
- Both chunking modes can coexist
- Configuration determines which mode to use

## References

### Key Files

- **Stream Inscriber**: [src/core/chunking/streamInscriber.ts](src/core/chunking/streamInscriber.ts)
- **Parallel Inscriber**: [src/core/inscription/parallelInscriber.ts](src/core/inscription/parallelInscriber.ts)
- **Job Builder**: [src/core/orchestration/jobBuilder.ts](src/core/orchestration/jobBuilder.ts)
- **Configuration**: [src/lib/config.ts](src/lib/config.ts)
- **Type Definitions**: [src/core/chunking/chunking.types.ts](src/core/chunking/chunking.types.ts)

### External Dependencies

- **js-1sat-ord**: Provides `createOrdinals` and `sendOrdinals` functions
- **@bsv/sdk**: Bitcoin transaction building and signing
- **Indexer Service**: Transaction broadcasting abstraction

## Summary

ORDFS stream chunking provides a cleaner, more elegant approach to handling large files on-chain. By using ordinal spending chains instead of parallel B protocol outputs, the protocol becomes self-describing and eliminates the need for manifest files and complex client-side assembly logic.

The implementation integrates cleanly with react-onchain's existing wave-based parallel inscription system while maintaining full backward compatibility with the original B protocol chunking approach.
