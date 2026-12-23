import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProjectStore } from './projectStore';

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

describe('ProjectStore directories and H3 pipeline import', () => {
  it('imports an external production folder without moving media and lists its source directory', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-workspace-'));
    const productionDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-production-'));
    tempDirs.push(workspace, productionDir);

    await fs.writeFile(
      path.join(productionDir, 'production.json'),
      JSON.stringify({
        schema: 'cineforge.h3production/v1',
        project: { title: '断剑测试集', aspectRatio: '9:16', mediaRoot: productionDir },
        characters: [{ id: 'yunjue', name: '云绝', role: 'protagonist', sheetPrompt: '少年剑修' }],
        locations: [{ id: 'cliff', name: '问剑崖', platePrompt: '悬崖云海' }],
        shots: [
          {
            id: 's01',
            index: 1,
            title: '逼宫',
            durationSec: 4,
            characterIds: ['yunjue'],
            locationId: 'cliff',
            h3Prompt: '缓慢推镜',
            dialogue: [{ speakerId: 'narrator', text: '他不服。', emotion: '低沉' }],
          },
        ],
      }),
    );

    const store = new ProjectStore(workspace);
    const imported = await store.importPipelineProject(productionDir);

    expect(imported.id).toMatch(/^h3_/);
    expect(imported.title).toBe('断剑测试集');
    expect(imported.shots).toHaveLength(1);
    expect(imported.shots[0].dialogueLines?.[0]).toMatchObject({ speakerName: '旁白', text: '他不服。' });
    expect(imported.pipeline?.productionDir).toBe(path.resolve(productionDir));

    const reopened = await store.getProject(imported.id);
    expect(reopened.pipeline?.kind).toBe('h3_file_pipeline');
    expect(await store.getOpenDirectory(imported.id)).toBe(
      path.join(workspace, 'projects', imported.id),
    );

    const list = await store.listProjects();
    expect(list).toHaveLength(1);
    expect(list[0].productionDir).toBe(path.resolve(productionDir));
  });

  it('creates a new project inside a user-selected parent directory', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-default-workspace-'));
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-user-parent-'));
    tempDirs.push(workspace, parent);

    const store = new ProjectStore(workspace);
    const project = await store.createProject({
      title: '指定目录测试',
      genre: 'xianxia',
      aspectRatio: '9:16',
      visualStyle: 'cinematic_realism',
      parentDir: parent,
    });

    expect(project.directory).toBeTruthy();
    expect(project.directory?.startsWith(path.resolve(parent))).toBe(true);
    await expect(fs.stat(path.join(project.directory!, 'project.json'))).resolves.toBeTruthy();
    expect(await store.getOpenDirectory(project.id)).toBe(path.resolve(project.directory!));

    const list = await store.listProjects();
    expect(list[0].directory).toBe(path.resolve(project.directory!));
  });
});
