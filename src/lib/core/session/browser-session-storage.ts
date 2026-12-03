/**
 * 浏览器端 `Storage` 后端：把 Strands SDK 的会话快照落到
 * sessionStorage / localStorage。SDK 自带的三个后端（LocalFileStorage /
 * S3Storage / InMemoryStorage）都不适用于浏览器环境，这里按 SDK 的
 * `Storage` 接口（write / read / delete / list / namespace）实现一个
 * Web Storage 版本，供 GeoAgentCore 保存与恢复 agent 会话快照。
 */
import type { Storage } from '@strands-agents/sdk';

/** Web Storage API 的最小结构面（sessionStorage / localStorage 均满足）。 */
export interface WebStorageArea {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

/** Uint8Array → base64：分块转换，避免大快照撑爆 call stack。 */
function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // 4096 个参数的展开调用远低于各引擎的参数数量上限（原 0x8000=32768 已
  // 逼近部分实现边界），大快照（数 MB）也能安全转换。
  const chunk = 0x1000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** base64 → Uint8Array。 */
function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export class BrowserSessionStorage implements Storage {
  /** 存储区不可用（如隐私模式）时所有操作静默退化为 no-op / null。 */
  private readonly area: WebStorageArea | null;

  constructor(area: WebStorageArea | null, private readonly prefix: string) {
    this.area = area;
  }

  /** 完整存储键：前缀 + 相对键。 */
  private fullKey(key: string): string {
    return `${this.prefix}:${key}`;
  }

  async write(key: string, data: Uint8Array): Promise<void> {
    if (!this.area) return;
    try {
      this.area.setItem(this.fullKey(key), toBase64(data));
    } catch {
      // 写入失败（如配额超限）静默忽略：快照丢失只影响跨刷新恢复。
    }
  }

  async read(key: string): Promise<Uint8Array | null> {
    if (!this.area) return null;
    const raw = this.area.getItem(this.fullKey(key));
    if (raw === null) return null;
    try {
      return fromBase64(raw);
    } catch {
      return null;
    }
  }

  async delete(key: string): Promise<void> {
    if (!this.area) return;
    this.area.removeItem(this.fullKey(key));
  }

  /** 前缀匹配：返回去掉本实例前缀后的相对键，按字典序排序。 */
  async list(query: string = ''): Promise<string[]> {
    if (!this.area) return [];
    const base = `${this.prefix}:${query}`;
    const keys: string[] = [];
    for (let i = 0; i < this.area.length; i += 1) {
      const stored = this.area.key(i);
      if (stored !== null && stored.startsWith(base)) {
        keys.push(stored.slice(this.prefix.length + 1));
      }
    }
    keys.sort();
    return keys;
  }

  /** 返回所有键都再套一层 prefix 的存储视图；原实例不受影响。 */
  namespace(prefix: string): Storage {
    return new BrowserSessionStorage(this.area, `${this.prefix}/${prefix}`);
  }
}