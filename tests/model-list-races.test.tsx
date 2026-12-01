import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GeoAgentCore } from '../src/lib/core/GeoAgentCore';
import { GeoAgentPanel } from '../src/lib/panel/GeoAgentPanel';
import { GeoAgentControl } from '../src/lib/core/control/GeoAgentControl';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function configuredCore() {
  const core = new GeoAgentCore();
  core.setBaseUrl('https://a.example/v1');
  core.commitApiKey('key-a');
  core.setState({ collapsed: false });
  return core;
}
beforeEach(() => { sessionStorage.clear(); Element.prototype.scrollIntoView = vi.fn(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('model list request lifecycle', () => {
  it.each(['baseUrl', 'provider', 'key', 'setState', 'dispose'])('aborts pending HTTP requests on %s changes', async (change) => {
    const request = deferred<Response>();
    const fetchMock = vi.fn((_url: unknown, _options?: RequestInit) => request.promise);
    vi.stubGlobal('fetch', fetchMock);
    const core = configuredCore();
    const pending = core.fetchAvailableModels();
    const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    if (change === 'baseUrl') core.setBaseUrl('https://b.example/v1');
    if (change === 'provider') core.switchProvider('anthropic-compatible');
    if (change === 'key') core.commitApiKey('key-b');
    if (change === 'setState') core.setState({ baseUrl: 'https://b.example/v1' });
    if (change === 'dispose') core.dispose();
    const aborted = fetchMock.mock.calls[0][1]?.signal?.aborted;
    request.resolve(new Response(JSON.stringify({ data: [{ id: 'stale' }] })));
    await rejected;
    expect(aborted).toBe(true);
    core.dispose();
  });

  it('does not repopulate React models after an A → B → A configuration change', async () => {
    const core = configuredCore();
    const old = deferred<string[]>();
    vi.spyOn(core, 'fetchAvailableModels').mockReturnValue(old.promise);
    render(<GeoAgentPanel core={core} collapsed={false} />);
    if (!screen.queryByTestId('geoagent-fetch-models')) fireEvent.click(screen.getByTestId('geoagent-settings-summary'));
    fireEvent.click(screen.getByTestId('geoagent-fetch-models'));
    act(() => { core.setBaseUrl('https://b.example/v1'); core.setBaseUrl('https://a.example/v1'); });
    await act(async () => { old.resolve(['old-model']); await old.promise; });
    expect(screen.queryByTestId('geoagent-model-list')).toBeNull();
    core.dispose();
  });

  it('ignores a stale React error while a newer list is already loaded', async () => {
    const core = configuredCore();
    const old = deferred<string[]>();
    vi.spyOn(core, 'fetchAvailableModels').mockReturnValueOnce(old.promise).mockResolvedValueOnce(['new-model']);
    render(<GeoAgentPanel core={core} collapsed={false} />);
    if (!screen.queryByTestId('geoagent-fetch-models')) fireEvent.click(screen.getByTestId('geoagent-settings-summary'));
    fireEvent.click(screen.getByTestId('geoagent-fetch-models'));
    act(() => core.setBaseUrl('https://b.example/v1'));
    expect((screen.getByTestId('geoagent-fetch-models') as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { fireEvent.click(screen.getByTestId('geoagent-fetch-models')); });
    await act(async () => { old.reject(new Error('stale failure')); });
    expect(screen.getByTestId('geoagent-model-list')).toBeTruthy();
    expect(screen.queryByText('stale failure')).toBeNull();
    core.dispose();
  });

  it('keeps the newest native model list when an earlier request resolves last', async () => {
    const old = deferred<string[]>();
    const next = deferred<string[]>();
    vi.spyOn(GeoAgentCore.prototype, 'fetchAvailableModels').mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
    const container = document.createElement('div');
    document.body.appendChild(container);
    const control = new GeoAgentControl({ defaultBaseUrl: 'https://a.example/v1', defaultApiKey: 'key', collapsed: false });
    container.appendChild(control.onAdd({ getContainer: () => container, getStyle: () => ({ layers: [] }), on: vi.fn(), off: vi.fn() } as never));
    const input = container.querySelector<HTMLInputElement>('.geoagent-model-id')!;
    input.focus();
    input.blur();
    input.focus();
    await act(async () => { next.resolve(['new-model']); await next.promise; });
    await act(async () => { old.resolve(['old-model']); await old.promise; });
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    const suggestions = container.querySelector('.geoagent-model-suggestions')!;
    expect(suggestions.textContent).toContain('new-model');
    expect(suggestions.textContent).not.toContain('old-model');
    control.onRemove();
    container.remove();
  });
});
