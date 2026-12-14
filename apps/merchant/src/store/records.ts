// Opaque record storage in PostgreSQL.
//
// This is the subset of the community SDK `Storage` contract the worker needs
// today: get, list, create, and compare-and-set update. Invoice records contain
// public invoice terms only. Any future record containing signer material must
// be encrypted before it reaches this layer.

import type { Db } from "../db.js";

export interface StoredRecord<T> {
  value: T;
  version: bigint;
  updatedAt: Date;
}

export interface RecordStore {
  get<T>(scope: string, key: string): Promise<StoredRecord<T> | null>;
  list<T>(scope: string): Promise<Array<{ key: string } & StoredRecord<T>>>;
  create<T>(scope: string, key: string, value: T): Promise<boolean>;
  compareAndSet<T>(
    scope: string,
    key: string,
    expectedVersion: bigint,
    value: T,
  ): Promise<boolean>;
}

interface RawRecordRow {
  key?: string;
  value: Uint8Array;
  version: bigint;
  updated_at: Date;
}

function decode<T>(raw: RawRecordRow): StoredRecord<T> {
  const text = Buffer.from(raw.value).toString("utf8");
  return {
    value: JSON.parse(text) as T,
    version: BigInt(raw.version),
    updatedAt: raw.updated_at,
  };
}

export class PostgresRecordStore implements RecordStore {
  constructor(private readonly db: Db) {}

  async get<T>(scope: string, key: string): Promise<StoredRecord<T> | null> {
    const rows = await this.db<RawRecordRow[]>`
      select value, version, updated_at
      from merchant_sdk_records
      where scope = ${scope} and key = ${key}
      limit 1
    `;
    const row = rows[0];
    return row ? decode<T>(row) : null;
  }

  async list<T>(
    scope: string,
  ): Promise<Array<{ key: string } & StoredRecord<T>>> {
    const rows = await this.db<RawRecordRow[]>`
      select key, value, version, updated_at
      from merchant_sdk_records
      where scope = ${scope}
      order by key asc
    `;
    return rows.map((row) => ({
      key: row.key ?? "",
      ...decode<T>(row),
    }));
  }

  async create<T>(scope: string, key: string, value: T): Promise<boolean> {
    const rows = await this.db`
      insert into merchant_sdk_records (scope, key, value, version)
      values (${scope}, ${key}, ${Buffer.from(JSON.stringify(value))}, 0)
      on conflict (scope, key) do nothing
      returning version
    `;
    return rows.length > 0;
  }

  async compareAndSet<T>(
    scope: string,
    key: string,
    expectedVersion: bigint,
    value: T,
  ): Promise<boolean> {
    const rows = await this.db`
      update merchant_sdk_records
      set value = ${Buffer.from(JSON.stringify(value))},
          version = version + 1,
          updated_at = now()
      where scope = ${scope} and key = ${key} and version = ${expectedVersion}
      returning version
    `;
    return rows.length > 0;
  }
}
