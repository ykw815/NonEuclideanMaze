import type { Plugin } from 'vite';
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';

/** Copy room JSON into dist/ and write index.json for static hosting (no dev API). */
export function staticRoomsPlugin(dirs: { src: string; dest: string }[]): Plugin {
  return {
    name: 'static-rooms',
    apply: 'build',
    async closeBundle() {
      const outDir = resolve('dist');
      for (const { src, dest } of dirs) {
        const srcDir = resolve(src);
        const destDir = join(outDir, dest);
        await fs.mkdir(destDir, { recursive: true });
        const files = await fs.readdir(srcDir);
        const ids: string[] = [];
        for (const file of files) {
          if (!file.endsWith('.json')) continue;
          await fs.copyFile(join(srcDir, file), join(destDir, file));
          ids.push(file.slice(0, -5));
        }
        ids.sort();
        await fs.writeFile(
          join(destDir, 'index.json'),
          JSON.stringify({ ids }, null, 2) + '\n',
          'utf8',
        );
      }
    },
  };
}
