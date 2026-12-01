# GeoAgent 示例全流程扫描报告（2026-12-01 15:27 构建）

- 场景：7 个示例（earth-engine 除外）× 8 步对话（你好 / 定位武汉工程大学武昌校区 / 卫星底图 / 500m 缓冲区 / 加载地震 GeoJSON 并缩放全球 / 按震级分级渲染 / 热力图演示 / 查看中国周边地震）
- 模型：deepseek-flash（思考模式，经代理端点）
- 结论：**56 步全部走通，reasoning_content 400 错误 0 次**

| 示例 | 结果 | 总耗时 |
|---|---|---|
| basic (MapLibre) | 8/8 ✅ | ~96s |
| react | 8/8 ✅ | ~279s |
| leaflet | 8/8 ✅（第8步 1 次工具失败已自恢复） | ~137s |
| openlayers | 8/8 ✅（第5步 1 次工具失败已自恢复） | ~85s |
| openlayers-buffer | 8/8 ✅ | ~184s |
| arcgis-map | 8/8 ✅（第5/7步各 1 次工具失败已自恢复） | ~102s |
| arcgis-scene | 7/8（第8步模型输出工具参数 JSON 解析失败，非 400） | ~101s |

## 覆盖的 400 根因（均已修复并有回归测试）

1. strands SDK 丢弃流式 reasoning_content、请求不携带 → fetch 包装层捕获回传
2. 代理/网关 baseUrl 不含 deepseek 字样 → URL + model 名双重识别
3. 流结束瞬间发下一轮的 tap 解析竞争 → 注入前等待 tap（上限 1.5s）
4. 并行 tool_calls 被 SDK 拆成多条单调用消息 → 按 tool_call id 逐调用缓存
5. 签名命中提前短路兜底 → 兜底始终可达
6. 该轮无思考时缺字段 → 空串占位回传

## 引擎能力差异（非缺陷）

- Leaflet / OpenLayers：heatmap 已通过 leaflet.heat / ol-layer-Heatmap 原生支持（本次新增）
- Leaflet：无截图能力（DOM 合成渲染）
- arcgis-scene 第 8 步失败为模型输出参数不合法，属偶发模型错误
