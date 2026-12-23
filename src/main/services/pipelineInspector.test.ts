import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectPipeline } from './pipelineInspector';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('inspectPipeline', () => {
  it('maps keyframes, H3 takes, reports and allowed media roots by shot id', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-pipeline-'));
    tempDirs.push(root);

    const productionDir = path.join(root, 'productions', 'ep01');
    const mediaRoot = path.join(root, 'media');
    await fs.mkdir(productionDir, { recursive: true });
    await fs.mkdir(path.join(mediaRoot, 'keyframes-qwen'), { recursive: true });
    await fs.mkdir(path.join(mediaRoot, 'renders-h3-qwen', 's01'), { recursive: true });

    await fs.writeFile(
      path.join(productionDir, 'production.json'),
      JSON.stringify({
        project: { mediaRoot },
        shots: [
          { id: 's01', index: 1, title: '第一镜', durationSec: 3.75 },
          { id: 's02', index: 2, title: '第二镜', durationSec: 4 },
        ],
      }),
    );
    await fs.writeFile(path.join(mediaRoot, 'keyframes-qwen', 's01.png'), 'png');
    await fs.writeFile(path.join(mediaRoot, 'keyframes-qwen', 's02.png'), 'png');
    await fs.writeFile(path.join(mediaRoot, 'renders-h3-qwen', 's01', '01-draft.mp4'), 'mp4');
    await fs.writeFile(
      path.join(mediaRoot, 'renders-h3-qwen', 'render-report.json'),
      JSON.stringify({
        renders: {
          's01:01:draft': {
            shotId: 's01',
            profile: 'draft',
            steps: 8,
            elapsedSec: 476,
            file: path.join(mediaRoot, 'renders-h3-qwen', 's01', '01-draft.mp4'),
          },
        },
      }),
    );

    const snapshot = await inspectPipeline(root, productionDir);

    expect(snapshot.productionId).toBe('ep01');
    expect(snapshot.counts.keyframes).toBe(2);
    expect(snapshot.counts.videos).toBe(1);
    expect(snapshot.shots[0]).toMatchObject({
      shotId: 's01',
      status: 'rendered',
      renderSteps: 8,
      renderElapsedSec: 476,
    });
    expect(snapshot.shots[0].video?.absPath).toContain(path.join('s01', '01-draft.mp4'));
    expect(snapshot.shots[1]).toMatchObject({ shotId: 's02', status: 'keyframe_only' });
    expect(snapshot.reports.some((r) => r.name === 'production.json')).toBe(true);
    expect(snapshot.allowedRoots).toEqual(expect.arrayContaining([productionDir, mediaRoot]));
  });
});
