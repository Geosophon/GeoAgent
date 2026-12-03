/**
 * 工具入参解析与值规整：参数读取（number/string/object）、有限数防御、
 * slug 规整、GeoJSON 字符串入参解析与 SDK JSONValue 转换。
 * 从 geoagent-tools.ts 抽出；全部为纯函数。
 */
import type { JSONValue } from "@strands-agents/sdk";
import type { JsonObject } from "./geoagent-tools";

/** 等待 map 事件（style.load / idle / render）的超时上限（毫秒），超时后按失败处理。 */
export const MAP_EVENT_TIMEOUT_MS = 8000;

/**
 * 归一化工具入参里的 GeoJSON：模型经常把 GeoJSON 对象序列化成 JSON 字符串
 * 传入（模型侧的常见行为），这里直接解析兼容；不是合法 JSON 字符串时给出
 * 可指导的报错，而不是让下层校验报一句含糊的 "expected an object"。
 */
export function normalizeGeoJsonArg(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(
      "Invalid GeoJSON: data was a string but not valid JSON. Pass a GeoJSON Feature, FeatureCollection, or Geometry object, or the exact JSON text of one.",
    );
  }
}

/**
 * 从工具入参中取一个数值参数（number 或可转换的字符串），不合法时抛错。
 *
 * @param args - 工具入参对象
 * @param key - 参数名
 * @returns 转换后的有限数值
 * @throws 当值缺失、无法转为数字或为 NaN/Infinity 时抛出 Error
 */
export function numberArg(args: JsonObject, key: string): number {
  // 只接受 number 与 string 两种原始类型；对象/布尔等一律视为非法入参。
  const value = args[key];
  if (typeof value !== "number" && typeof value !== "string") {
    throw new Error(`Expected numeric argument: ${key}`);
  }
  // 空串/空白串经 Number 会静默变成 0（Number("") === 0），必须显式拒绝。
  if (typeof value === "string" && value.trim() === "") {
    throw new Error(`Expected numeric argument: ${key}`);
  }
  const numberValue = Number(value);
  // NaN / Infinity 会污染地图相机与几何计算，必须显式拒绝。
  if (!Number.isFinite(numberValue)) {
    throw new Error(`Expected finite numeric argument: ${key}`);
  }
  return numberValue;
}

/**
 * 把未知值转成有限数值；转换失败（NaN/Infinity/非数值字符串）时返回兜底
 * 值。Math.min/max 会放行 NaN，所以每个来自模型入参的数值样式值都必须先
 * 经此防御。
 */
export function finiteOr(value: unknown, fallback: number): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : fallback;
}

/** 把未知值夹取到 [0, 1]；转换失败时返回 fallback。 */
export function clampUnit(value: unknown, fallback: number): number {
  return Math.max(0, Math.min(1, finiteOr(value, fallback)));
}

/**
 * 从工具入参中取一个字符串参数，非字符串时返回兜底值（默认空串）。
 *
 * @param args - 工具入参对象
 * @param key - 参数名
 * @param fallback - 值缺失或类型不符时的默认值
 * @returns 字符串值或 fallback
 */
export function stringArg(args: JsonObject, key: string, fallback = ""): string {
  const value = args[key];
  return typeof value === "string" ? value : fallback;
}

/**
 * 从工具入参中取一个对象参数；缺失、非对象或数组时返回空对象 `{}`。
 *
 * @param args - 工具入参对象
 * @param key - 参数名
 * @returns 合法的普通对象，否则为 `{}`
 */
export function objectArg(args: JsonObject, key: string): JsonObject {
  const value = args[key];
  // 排除 null、数组等非普通对象形态，避免把数组当 style/spec 用。
  return value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
}

/**
 * 把任意值规整为可作 id 使用的 slug：小写、非法字符替换为连字符、去首尾
 * 连字符、截断到 60 字符；结果为空时回退为 "layer"。用于由图层名派生
 * source/layer id，保证 id 合法且可复现。
 *
 * @param value - 任意输入值
 * @returns 规整后的 slug 字符串
 */
export function slug(value: unknown): string {
  return (
    String(value || "layer")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "layer"
  );
}

/**
 * 把任意值安全转换为 Strands SDK 要求的 JSONValue：undefined 归一为 null，
 * 经一轮 JSON 序列化/反序列化剥掉函数等不可序列化内容；序列化失败时降级为
 * String(value)。
 *
 * @param value - 任意返回值
 * @returns 可安全放进工具结果 JSONValue
 */
export function toJsonValue(value: unknown): JSONValue {
  if (value === undefined) {
    return null;
  }
  try {
    // JSON 往返会丢弃循环引用与函数、把 undefined 属性剥掉，保证结果可序列化。
    return JSON.parse(JSON.stringify(value)) as JSONValue;
  } catch {
    // 循环引用等无法序列化的场景：退化为字符串表示，不让工具调用整体失败。
    return String(value);
  }
}
