import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  addGeneratedMusicTrack,
  importMusicFiles,
  removeMusicTrack,
  scanMusicLibraries,
  updateMusicTrackGroups,
} from '../src/main/services/musicLibraryScanner';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cineforge-music-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe('music library scanner editing', () => {
  it('writes explicit mood groups and removes stale inferred keywords', async () => {
    const root = await makeTempDir();
    const libraryDir = path.join(root, 'pack');
    await fs.mkdir(libraryDir, { recursive: true });
    const manifestPath = path.join(libraryDir, 'library.json');
    await fs.writeFile(
      manifestPath,
      JSON.stringify({
        schemaVersion: 1,
        id: 'pack',
        name: 'Pack',
        tracks: [
          {
            id: 'dark',
            file: 'dark.mp3',
            title: 'Dark',
            moods: ['dark', 'judgment'],
          },
        ],
      }),
      'utf-8',
    );
    await fs.writeFile(path.join(libraryDir, 'dark.mp3'), 'audio', 'utf-8');

    await updateMusicTrackGroups(manifestPath, 'dark', ['sect_oppression']);
    const scanned = await scanMusicLibraries([root]);
    const track = scanned.libraries[0]?.tracks[0];

    expect(track?.moodGroups).toEqual(['sect_oppression']);
    expect(track?.moods).toEqual(['sect_oppression']);
    expect(scanned.groups.find((group) => group.id === 'sect_oppression')?.trackIds).toContain(
      'pack:dark',
    );
  });

  it('imports local audio into a managed music library and assigns mood', async () => {
    const root = await makeTempDir();
    const source = path.join(root, 'my track.mp3');
    await fs.writeFile(source, 'audio-bytes', 'utf-8');
    const libraryDir = path.join(root, 'user-library');

    const count = await importMusicFiles(libraryDir, [source], 'awakening_awe');
    const scanned = await scanMusicLibraries([libraryDir]);

    expect(count).toBe(1);
    expect(scanned.libraries[0]?.tracks[0]).toMatchObject({
      title: 'my track',
      moodGroups: ['awakening_awe'],
    });
    await expect(
      fs.access(path.join(libraryDir, 'my-track.mp3')),
    ).resolves.toBeUndefined();
  });

  it('replaces the same AI atmosphere track instead of accumulating versions', async () => {
    const root = await makeTempDir();
    const libraryDir = path.join(root, 'ai-library');
    const source1 = path.join(root, 'generation-1.mp3');
    const source2 = path.join(root, 'generation-2.mp3');
    await fs.writeFile(source1, 'audio-v1', 'utf-8');
    await fs.writeFile(source2, 'audio-v2', 'utf-8');

    const first = await addGeneratedMusicTrack(libraryDir, {
      sourcePath: source1,
      title: 'AI氛围·压迫',
      moodIds: ['sect_oppression'],
      prompt: 'first prompt',
      seed: 11,
      durationSec: 20,
      generationKey: 'mood:sect_oppression',
    });
    const second = await addGeneratedMusicTrack(libraryDir, {
      sourcePath: source2,
      title: 'AI氛围·压迫',
      moodIds: ['sect_oppression'],
      prompt: 'second prompt',
      seed: 22,
      durationSec: 24,
      generationKey: 'mood:sect_oppression',
    });

    const scanned = await scanMusicLibraries([libraryDir]);
    const tracks = scanned.libraries[0]?.tracks ?? [];
    const stored = await fs.readFile(path.join(libraryDir, second.file), 'utf-8');

    expect(tracks).toHaveLength(1);
    expect(first.id).toBe(second.id);
    expect(stored).toBe('audio-v2');
    expect(tracks[0]?.generation).toMatchObject({
      generationKey: 'mood:sect_oppression',
      seed: 22,
      prompt: 'second prompt',
    });
    expect(tracks[0]?.generation?.firstCreatedAt).toBeTruthy();
    expect(tracks[0]?.generation?.updatedAt).toBeTruthy();
  });

  it('keeps the previous AI track when explicitly generating a new version', async () => {
    const root = await makeTempDir();
    const libraryDir = path.join(root, 'ai-library');
    const source1 = path.join(root, 'generation-v1.mp3');
    const source2 = path.join(root, 'generation-v2.mp3');
    await fs.writeFile(source1, 'audio-v1', 'utf-8');
    await fs.writeFile(source2, 'audio-v2', 'utf-8');

    const first = await addGeneratedMusicTrack(libraryDir, {
      sourcePath: source1,
      title: 'AI氛围·日常',
      moodIds: ['daily_light'],
      prompt: 'first prompt',
      seed: 31,
      durationSec: 20,
      generationKey: 'mood:daily_light',
    });
    const second = await addGeneratedMusicTrack(libraryDir, {
      sourcePath: source2,
      title: 'AI氛围·日常',
      moodIds: ['daily_light'],
      prompt: 'second prompt',
      seed: 32,
      durationSec: 24,
      generationKey: 'mood:daily_light',
      createVersion: true,
    });

    const scanned = await scanMusicLibraries([libraryDir]);
    const tracks = scanned.libraries[0]?.tracks ?? [];

    expect(tracks).toHaveLength(2);
    expect(first.id).not.toBe(second.id);
    expect(first.file).not.toBe(second.file);
    await expect(fs.readFile(path.join(libraryDir, first.file), 'utf-8')).resolves.toBe('audio-v1');
    await expect(fs.readFile(path.join(libraryDir, second.file), 'utf-8')).resolves.toBe('audio-v2');
  });

  it('removes imported index entries without deleting audio files', async () => {
    const root = await makeTempDir();
    const source = path.join(root, 'keep-me.mp3');
    await fs.writeFile(source, 'imported-audio', 'utf-8');
    const libraryDir = path.join(root, 'user-library');

    await importMusicFiles(libraryDir, [source], 'calm_emotion');
    let scanned = await scanMusicLibraries([libraryDir]);
    const track = scanned.libraries[0]?.tracks[0];
    expect(track).toBeTruthy();

    const result = await removeMusicTrack(libraryDir, track!.id, { deleteFile: false });
    scanned = await scanMusicLibraries([libraryDir]);

    expect(result.deletedFile).toBe(false);
    expect(scanned.libraries[0]?.tracks).toHaveLength(0);
    expect(scanned.groups.find((group) => group.id === 'calm_emotion')?.trackIds ?? []).toHaveLength(0);
    await expect(fs.access(path.join(libraryDir, track!.file))).resolves.toBeUndefined();
    await expect(fs.access(source)).resolves.toBeUndefined();
  });

  it('can delete managed AI audio when explicitly requested', async () => {
    const root = await makeTempDir();
    const libraryDir = path.join(root, 'ai-library');
    const source = path.join(root, 'ai.mp3');
    await fs.writeFile(source, 'ai-audio', 'utf-8');

    const track = await addGeneratedMusicTrack(libraryDir, {
      sourcePath: source,
      title: 'AI氛围·觉醒',
      moodIds: ['awakening_awe'],
      prompt: 'awakening',
      seed: 9,
      generationKey: 'mood:awakening_awe',
    });

    const result = await removeMusicTrack(libraryDir, track.id, { deleteFile: true });

    expect(result.deletedFile).toBe(true);
    await expect(fs.access(path.join(libraryDir, track.file))).rejects.toThrow();
  });
});
