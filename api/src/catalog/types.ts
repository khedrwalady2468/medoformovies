// Catalog adapter contract (Stage 3.1) + shared types.

export type ItemKind = "movie" | "series" | "cartoon";

export interface CatalogItem {
  id: string;          // globally unique: "<sourceId>:<nativeId>"  e.g. "archive:night_of_the_living_dead"
  sourceId: string;    // "archive"
  title: string;
  year?: number;
  poster?: string | null;   // absolute URL or null
  kind: ItemKind;
  playable: boolean;  // known-good enough to offer a play button
}

export interface CatalogDetail extends CatalogItem {
  overview?: string;
  runtimeSec?: number;
  genres?: string[];
  creator?: string;
  note?: string;      // e.g. "playing the 720p mp4 derivative"
}

export interface ResolvedSource {
  kind: "file" | "hls" | "youtube";
  url: string;
  title: string;
  poster?: string | null;
  note?: string;
  rangeOk: boolean;   // did a byte-range probe succeed
}

export interface CatalogRow { key: string; title: string; items: CatalogItem[] }

export interface SearchResult {
  items: CatalogItem[];
  hasMore: boolean;
  cursor?: string | null;
}

export interface CatalogAdapter {
  id: string;                                        // "archive"
  label: string;                                     // "Internet Archive"
  rows(): Promise<CatalogRow[]>;                     // home shelves
  search(q: string, page: number): Promise<SearchResult>;
  details(nativeId: string): Promise<CatalogDetail>;
  resolve(nativeId: string): Promise<ResolvedSource>; // throws CatalogError with a code
}

export type CatalogErrorCode = "not_found" | "no_playable_file" | "source_blocked" | "upstream_timeout" | "unsupported";

export class CatalogError extends Error {
  readonly code: CatalogErrorCode;
  constructor(code: CatalogErrorCode, message: string) {
    super(message);
    this.name = "CatalogError";
    this.code = code;
  }
}
