/**
 * sessionStorage / localStorage 的安全读写包装：隐私模式、配额超限等受限
 * 浏览器环境下失败静默（读返回 null / 写删为 no-op），调用方无需逐处 try/catch。
 */

/** 从 sessionStorage 读取值；不可用（如隐私模式）或键不存在时返回 null。 */
export function storageGet(key: string): string | null {
  try {
    return globalThis.sessionStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 向 sessionStorage 写入值；失败静默忽略。 */
export function storageSet(key: string, value: string): void {
  try {
    globalThis.sessionStorage?.setItem(key, value);
  } catch {
    // 忽略隐私模式等受限浏览器环境下的 storage 写入失败。
  }
}

/** 从 sessionStorage 移除值；失败静默忽略。 */
export function storageRemove(key: string): void {
  try {
    globalThis.sessionStorage?.removeItem(key);
  } catch {
    // 忽略隐私模式等受限浏览器环境下的 storage 写入失败。
  }
}

/** 从 localStorage 读取值；不可用（如隐私模式）或键不存在时返回 null。 */
export function localGet(key: string): string | null {
  try {
    return globalThis.localStorage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** 向 localStorage 写入值；失败静默忽略（隐私模式、配额超限等）。 */
export function localSet(key: string, value: string): void {
  try {
    globalThis.localStorage?.setItem(key, value);
  } catch {
    // 忽略受限浏览器环境下的写入失败。
  }
}

/** 从 localStorage 移除值；失败静默忽略。 */
export function localRemove(key: string): void {
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // 忽略受限浏览器环境下的移除失败。
  }
}
