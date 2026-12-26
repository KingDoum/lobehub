import type { HeteroCliArgumentOptions } from './buildExtraArgs';

export interface ExecOptions extends HeteroCliArgumentOptions {
  /** Explicit device protocol capability; unsupported native options fail closed. */
  codexAppServer?: boolean;
  command?: string;
  cwd?: string;
  image?: string[];
  inputJson?: string;
  memoryResume?: string;
  operationId?: string;
  prompt?: string;
  /** Standalone debug output, disabled for private memory. */
  rawDump?: string;
  /** Defaults to JSONL for standalone and none for server ingest. */
  render?: 'jsonl' | 'none';
  resume?: string;
  /** Enables server ingestion and requires a server-allocated operation id. */
  topic?: string;
}
