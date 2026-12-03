/**
 * BrowserSessionStorage 单测：用内存 Map 模拟 Web Storage，验证 SDK
 * Storage 接口语义（write/read/delete/list/namespace）与健壮性。
 */
import { describe, expect, it } from 'vitest';
import { BrowserSessionStorage, type WebStorageArea } from './browser-session-storage';

/** 内存版 WebStorageArea，行为对齐 sessionStorage 的最小面。 */
function memoryArea(): WebStorageArea {
  const map = new Map<string, string>();
  return {
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
  };
}

describe('BrowserSessionStorage', () => {
  it('write/read round-trips binary payloads unchanged', async () => {
    const store = new BrowserSessionStorage(memoryArea(), 'pfx');
    const data = new Uint8Array([0, 1, 2, 250, 255, 10, 13]);
    await store.write('snapshot_latest', data);
    const out = await store.read('snapshot_latest');
    expect(out).not.toBeNull();
    expect([...out!]).toEqual([...data]);
  });

  it('write/read round-trips multi-chunk payloads (base64 encode past parameter limits)', async () => {
    const store = new BrowserSessionStorage(memoryArea(), 'pfx');
    // 覆盖多个 4096 分块（含非整块尾部），验证 toBase64 分块转换的边界。
    const data = new Uint8Array(70_000);
    for (let i = 0; i < data.length; i += 1) data[i] = (i * 7 + 13) % 256;
    await store.write('big', data);
    const out = await store.read('big');
    expect(out).not.toBeNull();
    expect(out!.length).toBe(data.length);
    expect(out).toEqual(data);
  });

  it('read returns null for missing keys and corrupt base64', async () => {
    const area = memoryArea();
    const store = new BrowserSessionStorage(area, 'pfx');
    await expect(store.read('missing')).resolves.toBeNull();
    area.setItem('pfx:bad', '!!!not-base64!!!');
    await expect(store.read('bad')).resolves.toBeNull();
  });

  it('delete is a no-op for missing keys', async () => {
    const store = new BrowserSessionStorage(memoryArea(), 'pfx');
    await expect(store.delete('ghost')).resolves.toBeUndefined();
  });

  it('list filters by prefix under the instance namespace and sorts', async () => {
    const area = memoryArea();
    const store = new BrowserSessionStorage(area, 'pfx');
    await store.write('b.txt', new Uint8Array([1]));
    await store.write('a.txt', new Uint8Array([2]));
    area.setItem('other:x', 'not-mine');
    await expect(store.list()).resolves.toEqual(['a.txt', 'b.txt']);
    await expect(store.list('a.')).resolves.toEqual(['a.txt']);
  });

  it('namespace nests prefixes without touching the original', async () => {
    const area = memoryArea();
    const store = new BrowserSessionStorage(area, 'pfx');
    const nested = store.namespace('s1');
    await nested.write('k', new Uint8Array([9]));
    expect(area.getItem('pfx/s1:k')).not.toBeNull();
    await expect(store.read('k')).resolves.toBeNull();
    await expect(nested.read('k')).resolves.toEqual(new Uint8Array([9]));
  });

  it('degrades to no-op when the storage area is unavailable', async () => {
    const store = new BrowserSessionStorage(null, 'pfx');
    await store.write('k', new Uint8Array([1]));
    await expect(store.read('k')).resolves.toBeNull();
    await expect(store.list()).resolves.toEqual([]);
    await expect(store.delete('k')).resolves.toBeUndefined();
  });
});