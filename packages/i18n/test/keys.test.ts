// Every text key the code writes out in full exists in English, the one shipped language.
// Keys built from variables (`t(`ui.tabs.${id}`)`) are not checked.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { resources } from '../src/index.js';

type Tree = { [key: string]: string | Tree };

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCES = ['apps/web/src', 'apps/server/src', 'packages/core/src'];
const PLURAL = /_(zero|one|two|few|many|other)$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'demo' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

function has(tree: Tree, key: string): boolean {
  let node: string | Tree | undefined = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return false;
    node = node[part];
  }
  return node !== undefined;
}

describe('English texts', () => {
  const en = resources.en.translation as unknown as Tree;
  const roots = Object.keys(en).join('|');
  // `t('ui.nav.ctrlK')`, `i18n.t("...")` and `key: 'issues.x.title'` (a Msg from the core).
  const used = new RegExp(`(?:\\bt\\(\\s*|\\bkey:\\s*)['"\`]((?:${roots})(?:\\.\\w+)+)['"\`]`, 'g');

  it('has every key the code uses', () => {
    const missing: string[] = [];
    for (const dir of SOURCES)
      for (const file of files(join(ROOT, dir)))
        for (const m of readFileSync(file, 'utf8').matchAll(used)) {
          const key = m[1]!;
          if (!has(en, key) && !has(en, `${key}_other`) && !has(en, key.replace(PLURAL, '')))
            missing.push(`${file.slice(ROOT.length)}: ${key}`);
        }
    expect(missing).toEqual([]);
  });
});
