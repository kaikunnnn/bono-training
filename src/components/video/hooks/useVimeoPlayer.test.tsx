import { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useVimeoPlayer } from './useVimeoPlayer';

const mock = vi.hoisted(() => ({
  setCurrentTime: vi.fn(),
  handlers: new Map<string, (data: { seconds: number }) => void>(),
  constructorOptions: [] as Array<Record<string, unknown>>,
  ready: null as null | (() => Promise<void>),
  report: vi.fn(),
}));

vi.mock('@/lib/video/report-video-error', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/video/report-video-error')>()),
  reportVideoError: mock.report,
}));

vi.mock('@vimeo/player', () => ({
  default: class MockPlayer {
    constructor(_element: unknown, options: Record<string, unknown>) {
      mock.constructorOptions.push(options);
    }
    on(name: string, handler: (data: { seconds: number }) => void) {
      mock.handlers.set(name, handler);
    }
    ready() { return mock.ready ? mock.ready() : Promise.resolve(); }
    getDuration() { return Promise.resolve(100); }
    getVolume() { return Promise.resolve(1); }
    getTextTracks() { return Promise.resolve([]); }
    getChapters() { return Promise.resolve([]); }
    getMuted() { return Promise.resolve(false); }
    getCurrentTime() { return Promise.resolve(10); }
    setCurrentTime = mock.setCurrentTime;
    destroy() { return Promise.resolve(); }
  },
}));

function PlayerHarness({ onUpdate }: { onUpdate: (player: ReturnType<typeof useVimeoPlayer>) => void }) {
  const player = useVimeoPlayer('19231868');
  const { containerRef } = player;
  useEffect(() => { onUpdate(player); }, [player, onUpdate]);
  return <div ref={containerRef} />;
}

beforeEach(() => {
  mock.handlers.clear();
  mock.setCurrentTime.mockReset();
  mock.constructorOptions.length = 0;
  mock.ready = null;
  mock.report.mockReset();
});

function SourceHarness({
  source,
  onUpdate,
}: {
  source: string;
  onUpdate?: (player: ReturnType<typeof useVimeoPlayer>) => void;
}) {
  const player = useVimeoPlayer(source);
  const { containerRef } = player;
  useEffect(() => { onUpdate?.(player); }, [player, onUpdate]);
  return <div ref={containerRef} />;
}

// 変更前（main）のプレーヤー設定。一般公開の動画はこれと完全に同じであること
const PUBLIC_OPTIONS = {
  id: 872416462,
  controls: false,
  responsive: true,
  title: false,
  byline: false,
  portrait: false,
  autoplay: false,
  muted: false,
};

describe('Vimeo player options', () => {
  it('一般公開の動画は従来とまったく同じ設定でプレーヤーを作る', async () => {
    render(<SourceHarness source="872416462" />);
    await waitFor(() => expect(mock.constructorOptions).toHaveLength(1));
    expect(mock.constructorOptions[0]).toEqual(PUBLIC_OPTIONS);
  });

  it('共有URL（?share=copy）でも同じ設定', async () => {
    render(<SourceHarness source="https://vimeo.com/872416462?share=copy" />);
    await waitFor(() => expect(mock.constructorOptions).toHaveLength(1));
    expect(mock.constructorOptions[0]).toEqual(PUBLIC_OPTIONS);
  });

  it('限定公開の動画は鍵つきURLで渡す（ライブラリは h を送らないため）', async () => {
    render(<SourceHarness source="https://vimeo.com/872416462/abc123def0" />);
    await waitFor(() => expect(mock.constructorOptions).toHaveLength(1));
    const expected: Record<string, unknown> = { ...PUBLIC_OPTIONS, url: 'https://vimeo.com/872416462/abc123def0' };
    delete expected.id;
    expect(mock.constructorOptions[0]).toEqual(expected);
  });
});

describe('Vimeo load errors', () => {
  it('鍵違いなどで読み込めないとき、くるくるを止めてエラー状態にし、記録する', async () => {
    const privacyError = Object.assign(new Error('Because of its privacy settings, this video cannot be played here.'), { name: 'PrivacyError' });
    mock.ready = () => Promise.reject(privacyError);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let player!: ReturnType<typeof useVimeoPlayer>;
    render(<SourceHarness source="872416462" onUpdate={(value) => { player = value; }} />);
    await waitFor(() => expect(player.state.loadError).toBe('privacy'));
    expect(player.state.isReady).toBe(false);
    expect(mock.report).toHaveBeenCalledWith({
      reason: 'privacy',
      platform: 'vimeo',
      videoId: '872416462',
      errorName: 'PrivacyError',
    });
  });

  it('読み込み後の error イベント（自動再生のブロック等）ではエラー表示にしない', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let player!: ReturnType<typeof useVimeoPlayer>;
    render(<SourceHarness source="872416462" onUpdate={(value) => { player = value; }} />);
    await waitFor(() => expect(player.state.isReady).toBe(true));
    act(() => { mock.handlers.get('error')?.({ seconds: 0 }); });
    expect(player.state.loadError).toBeNull();
    expect(mock.report).not.toHaveBeenCalled();
  });

  it('動画として読めない値はプレーヤーを作らずエラー状態にする', async () => {
    let player!: ReturnType<typeof useVimeoPlayer>;
    render(<SourceHarness source="https://vimeo.com/user1/some-name" onUpdate={(value) => { player = value; }} />);
    await waitFor(() => expect(player.state.loadError).toBe('unparseable_url'));
    expect(mock.constructorOptions).toHaveLength(0);
    expect(mock.report).toHaveBeenCalledWith({ reason: 'unparseable_url', platform: 'vimeo' });
  });
});

describe('Vimeo seek feedback', () => {
  it('keeps the requested position visible until Vimeo confirms the seek', async () => {
    let player!: ReturnType<typeof useVimeoPlayer>;
    let resolveSeek!: (time: number) => void;
    mock.setCurrentTime.mockReturnValue(new Promise<number>((resolve) => {
      resolveSeek = resolve;
    }));
    render(<PlayerHarness onUpdate={(value) => { player = value; }} />);
    await waitFor(() => expect(player.state.isReady).toBe(true));

    act(() => { void player.seek(70); });
    expect(player.state.pendingSeekTime).toBe(70);
    expect(player.state.currentTime).toBe(10);

    act(() => { mock.handlers.get('timeupdate')?.({ seconds: 11 }); });
    expect(player.state.currentTime).toBe(11);
    expect(player.state.pendingSeekTime).toBe(70);

    await act(async () => { resolveSeek(69.5); });
    expect(player.state.pendingSeekTime).toBeNull();
    expect(player.state.currentTime).toBe(69.5);
  });
});
