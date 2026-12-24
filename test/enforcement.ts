import {mkdtempDisposableSync} from 'node:fs';
import {
  mkdir,
  readFile,
  symlink,
  writeFile,
} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {test, type TestContext} from 'node:test';
import {discoverAndLoadExtensions} from '@earendil-works/pi-coding-agent';

/**
 * Verify the selected real nono profile permits workspace reads but protects a
 * sibling file, including when the target is reached through a workspace link.
 */
void test('nono enforces filesystem boundaries on registered Pi tools', {timeout: 60_000}, async (t: TestContext) => {
  using root = mkdtempDisposableSync(resolve('.nono-test-'));
  const cwd = join(root.path, 'workspace');
  const sibling = join(root.path, 'sibling');
  await mkdir(cwd);
  await writeFile(join(cwd, 'sample'), 'visible');
  await writeFile(sibling, 'original');
  await symlink(sibling, join(cwd, 'link'));
  const loaded = await discoverAndLoadExtensions([resolve('src/index.ts')], cwd, root.path);
  t.assert.deepStrictEqual(loaded.errors, []);
  const [extension] = loaded.extensions;
  t.assert.ok(extension);
  const {tools} = extension;
  /**
   * Run the same registered implementation as Pi, with no extra test grants.
   */
  async function call(name: string, args: Record<string, unknown>) {
    const tool = tools.get(name)!.definition;
    // @ts-expect-error Minimal tool context for this integration fixture.
    return tool.execute('id', args, undefined, undefined, {cwd});
  }

  const read = await call('read', {path: 'sample'});
  t.assert.deepStrictEqual(read.content, [{type: 'text', text: 'visible'}]);
  const bash = await call('bash', {command: 'cat sample'});
  t.assert.deepStrictEqual(bash.content, read.content);
  await t.assert.rejects(call('write', {path: 'link', content: 'changed'}), /permission denied|operation not permitted|read-only file system/iv);
  const denied = await call('bash', {command: 'echo changed > ../sibling'});
  t.assert.strictEqual(denied.isError, true);
  t.assert.match(JSON.stringify(denied.content), /permission denied|operation not permitted|read-only file system/iv);
  t.assert.strictEqual(await readFile(sibling, 'utf8'), 'original');
});
