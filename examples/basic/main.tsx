/** MapLibre GL 基础示例通过 MapLibre 的 IControl 接口挂载浮动 GeoAgent 控件。 */
import { useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import maplibregl from 'maplibre-gl';
import { LayerControl } from 'maplibre-gl-layer-control';
import { MaplibreStarfieldLayer } from '@geoql/maplibre-gl-starfield';
import { GeoAgentControl } from '@/index';
import { EXAMPLE_PROMPT_PLACEHOLDER, ExampleShell } from '@/demo/example-shell';
import { applyExamplePageLocale, resolveExamplesLocale } from '@/demo/locale';
import { HOMEPAGE_I18N } from '@/demo/i18n';
import { readDemoPlaceSearchConfig, readDemoRoutePlanConfig, readLlmEnvConfig } from '@/demo/env';
import '@/demo/demo.css';
import 'maplibre-gl/dist/maplibre-gl.css';
import 'maplibre-gl-layer-control/style.css';
// ESO/S. Brunier 银河全景图（CC BY 4.0 授权），等距圆柱（equirectangular）投影，4096x2048。
import milkywayUrl from '../assets/milkyway.jpg';

// 跟随示例首页选择的语言（存储在 localStorage）。
const locale = resolveExamplesLocale();
// 从 .env 读取的部署默认值（LLM_API_URL / LLM_API_KEY / LLM_API_MODEL）。
const llm = readLlmEnvConfig();
applyExamplePageLocale(locale, {
  en: 'web-geoagent - MapLibre GL Example',
  zh: 'web-geoagent - MapLibre GL 示例',
  tw: 'web-geoagent - MapLibre GL 範例',
});

function BasicExample() {
  const mapContainer = useRef<HTMLDivElement>(null);

  // 空依赖数组：仅在组件首次挂载后执行一次地图初始化。
  useEffect(() => {
    // 容器尚未挂载时跳过初始化。
    if (!mapContainer.current) return;

    // 创建地图实例：使用 OpenFreeMap 的 Liberty 样式作为底图。
    const mapInstance = new maplibregl.Map({
      container: mapContainer.current,
      style: 'https://tiles.openfreemap.org/styles/liberty',
      // 初始视角带倾斜/旋转，使星空天球的银河带在加载后即可环绕地球可见。
      // 全球初始范围：加载时整个世界都在视野内。
      center: [10, 12],
      zoom: 2.6,
      bearing: 0, // 指北
      maxPitch: 85,
      // preserveDrawingBuffer 保留绘图缓冲区，agent 的地图截图工具才能从 canvas 读帧。
      canvasContextAttributes: { preserveDrawingBuffer: true },
    });

    // 右上角依次添加导航（缩放/罗盘）、全屏与 globe 投影切换控件。
    mapInstance.addControl(new maplibregl.NavigationControl(), 'top-right');
    mapInstance.addControl(new maplibregl.FullscreenControl(), 'top-right');
    mapInstance.addControl(new maplibregl.GlobeControl(), 'top-right');

    // 地图样式加载完成后，再添加依赖样式结构的图层与控件。
    mapInstance.once('load', () => {
      // 全球初始范围下使用球体（globe）投影：加载时整个地球都在视野内。
      // GlobeControl / agent 的 set_projection 工具可按需切换为平面 Mercator 投影。
      mapInstance.setProjection({ type: 'globe' });

      // 星空背景：Three.js 天球盒（skybox）上的银河全景图 + 数千个点状星星，
      // 插入到最底层，使地球渲染在其前方。
      mapInstance.addLayer(
        new MaplibreStarfieldLayer({
          galaxyTextureUrl: milkywayUrl,
          // ESO 全景图是真实的暗夜空照片；插件默认亮度 0.35 几乎全黑，
          // 调到 1.5 才能让银河带显现。
          galaxyBrightness: 1.5,
          starCount: 4000,
          starSize: 2.0,
        }),
        // 第二个参数为 beforeId：插到当前首个图层之前，即所有图层的最下方。
        mapInstance.getStyle().layers[0]?.id,
      );

      // 图层控制面板：默认折叠，可切换底图样式，面板宽度在 240–420px 间可拖拽。
      mapInstance.addControl(
        new LayerControl({
          collapsed: true,
          basemapStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
          panelWidth: 320,
          panelMinWidth: 240,
          panelMaxWidth: 420,
        }),
        'top-right',
      );
      mapInstance.addControl(
        new GeoAgentControl({
          title: 'GeoAgent（MapLibre GL）',
          locale,
          promptPlaceholder: EXAMPLE_PROMPT_PLACEHOLDER,
          collapsed: false,
          // 面板高度跟随地图容器：对话区随页面自适应延展，而不是按内容撑开。
          fitPanelHeight: true,
          defaultBaseUrl: llm.baseUrl,
          defaultApiKey: llm.apiKey,
          defaultModel: llm.model,
          placeSearch: readDemoPlaceSearchConfig(),
          routePlan: readDemoRoutePlanConfig(),
        }),
        'top-left',
      );
    });

    // 地图销毁时调用原生控件的 onRemove，释放监听器和地图资源。
    return () => {
      mapInstance.remove();
    };
  }, []);

  return <div ref={mapContainer} className="relative min-w-0 flex-1" />;
}

// 将示例挂载到 #root；外层 ExampleShell 提供页面标题与说明栏。
createRoot(document.getElementById('root')!).render(
  <ExampleShell title={HOMEPAGE_I18N[locale].basicTitle}>
    <BasicExample />
  </ExampleShell>,
);
