import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  vimeoSources: [] as string[],
  report: vi.fn(),
}));

vi.mock('@/components/video', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/video')>()),
  CustomVimeoPlayer: ({ vimeoId }: { vimeoId: string }) => {
    mock.vimeoSources.push(vimeoId);
    return <div data-testid="vimeo-player">{vimeoId}</div>;
  },
}));
vi.mock('@/lib/video/report-video-error', () => ({ reportVideoError: mock.report }));
vi.mock('@/lib/sanity', () => ({ urlFor: () => ({ width: () => ({ height: () => ({ url: () => '' }) }) }) }));
vi.mock('@/components/premium/PremiumVideoLock', () => ({ default: () => <div>lock</div> }));

import VideoSection from './VideoSection';

beforeEach(() => {
  mock.vimeoSources.length = 0;
  mock.report.mockReset();
});

describe('VideoSection', () => {
  it('一般公開の Vimeo は数字のIDだけをプレーヤーに渡す（従来と同じ）', () => {
    render(<VideoSection videoUrl="https://vimeo.com/881597102?share=copy" />);
    expect(mock.vimeoSources).toContain('881597102');
  });

  it('限定公開の Vimeo は鍵を捨てずにプレーヤーへ渡す', () => {
    render(<VideoSection videoUrl="https://vimeo.com/872416462/abc123def0" />);
    expect(screen.getByTestId('vimeo-player').textContent).toBe('https://vimeo.com/872416462/abc123def0');
  });

  it('player.vimeo.com の形も Vimeo として再生する', () => {
    render(<VideoSection videoUrl="https://player.vimeo.com/video/872416462?h=abc123def0" />);
    expect(screen.getByTestId('vimeo-player').textContent).toBe('https://vimeo.com/872416462/abc123def0');
  });

  it('YouTube の埋め込みURLは従来と同じ', () => {
    const { container } = render(<VideoSection videoUrl="https://youtu.be/YJG1nnmPpgw" />);
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe('https://www.youtube.com/embed/YJG1nnmPpgw');
  });

  it('YouTube の開始秒数を引き継ぐ', () => {
    const { container } = render(<VideoSection videoUrl="https://www.youtube.com/watch?v=4lPD5PtqMiE&t=90" />);
    expect(container.querySelector('iframe')?.getAttribute('src')).toBe('https://www.youtube.com/embed/4lPD5PtqMiE?start=90');
  });

  it('読めない URL はサムネだけにせず「読み込めませんでした」と元のURLを出し、記録する', () => {
    render(<VideoSection videoUrl="https://vimeo.com/user1/unknown-name" thumbnailUrl="https://example.com/a.jpg" />);
    expect(screen.getByRole('alert').textContent).toContain('動画を読み込めませんでした');
    expect(screen.getByRole('link').getAttribute('href')).toBe('https://vimeo.com/user1/unknown-name');
    expect(mock.report).toHaveBeenCalledWith({ reason: 'unparseable_url', platform: 'unknown' });
  });

  it('動画URLが空ならサムネイルを出す（従来どおり）', () => {
    render(<VideoSection videoUrl={null} thumbnailUrl="https://example.com/a.jpg" />);
    expect(screen.getByAltText('記事サムネイル')).toBeTruthy();
    expect(mock.report).not.toHaveBeenCalled();
  });
});
