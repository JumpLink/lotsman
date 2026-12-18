import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from '@gjsify/unit';

import { joinFolder, listFolders, parentFolder, parseFolderList } from '@lotsman/core';

export default async () => {
  await describe('folders for "Run where?" (#323)', async () => {
    await it('lists the visible subfolders, sorted, and nothing else', async () => {
      const root = mkdtempSync(join(tmpdir(), 'lotsman-folders-'));
      for (const name of ['b', 'a', '.hidden']) mkdirSync(join(root, name));
      writeFileSync(join(root, 'file.txt'), 'x');
      expect(listFolders(root)).toStrictEqual({ path: root, dirs: ['a', 'b'] });
    });

    await it('refuses a relative path and one that is not a folder', async () => {
      expect(() => listFolders('relative')).toThrow();
      expect(() => listFolders('/nonexistent-lotsman-dir')).toThrow();
    });

    await it('drops a malformed answer and odd names', async () => {
      expect(parseFolderList(null)).toBe(null);
      expect(parseFolderList({ path: '/x', dirs: ['ok', 3, 'a/b', '..'] })).toStrictEqual({
        path: '/x',
        dirs: ['ok'],
      });
    });

    await it('walks up and down without doubling a slash', async () => {
      expect(parentFolder('/home/p/x')).toBe('/home/p');
      expect(parentFolder('/home/')).toBe('/');
      expect(parentFolder('/')).toBe(null);
      expect(joinFolder('/', 'home')).toBe('/home');
      expect(joinFolder('/home/', 'p')).toBe('/home/p');
    });
  });
};
