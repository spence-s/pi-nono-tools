import {mkdtempDisposableSync} from 'node:fs';
import {readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import process from 'node:process';
import {test, type TestContext} from 'node:test';
import {discoverAndLoadExtensions} from '@earendil-works/pi-coding-agent';

/**
 * Exercise Pi's loader and tool implementations against a recording CLI.
 * This verifies routing, not sandbox enforcement.
 */
void test('Pi delegates tools to nono and never retries rejected operations locally', {timeout: 30_000}, async (t: TestContext) => {
  using root = mkdtempDisposableSync(join(tmpdir(), 'pi-nono-'));
  const cwd = root.path;
  const executable = join(cwd, 'nono');
  await writeFile(executable, `#!/bin/sh
set -e
[ "$1 $2 $3 $4" = '--silent run --allow-cwd --' ]
[ "$NONO_PROFILE" = fixture ]
[ -z "$PI_TEST_SECRET" ]
shift 4
echo "$1" >> calls
exec "$@"
`, {mode: 0o700});
  const {env} = process;
  // eslint-disable-next-line node-test/no-process-env-mutation -- Node 24 isolates this test file in a separate process.
  process.env = {
    ...env, PATH: `${cwd}:${env.PATH}`, NONO_PROFILE: 'fixture', PI_TEST_SECRET: 'must-not-leak',
  };
  const loaded = await discoverAndLoadExtensions([resolve(import.meta.dirname, '../src/index.ts')], cwd, cwd);
  t.assert.deepStrictEqual(loaded.errors, []);
  const [extension] = loaded.extensions;
  t.assert.ok(extension);
  const start = extension.handlers.get('before_agent_start')?.[0];
  t.assert.ok(start);
  const sections: Record<string, string> = {};
  await start({systemPromptOptions: {selectedTools: ['bash', 'read', 'custom'], sections}});
  t.assert.match(sections.nono!, /bash, read\./v);
  t.assert.match(sections.nono!, /NONO_PROFILE: "fixture"/v);
  t.assert.doesNotMatch(sections.nono!, /custom/v);
  const {tools} = extension;
  t.assert.deepStrictEqual(new Set(tools.keys()), new Set(['bash', 'edit', 'find', 'grep', 'ls', 'read', 'write']));
  /**
   * Only cwd is needed because these definitions never access Pi session secrets.
   */
  async function call(name: string, args: Record<string, unknown>) {
    const tool = tools.get(name)!.definition;
    // @ts-expect-error Minimal tool context for this integration fixture.
    const result = await tool.execute('id', args, undefined, undefined, {cwd});
    const [first] = result.content;
    return first?.type === 'text' ? first.text : '';
  }

  const path = 'nested/it\'s $(false).txt';
  await call('write', {path, content: 'first\nsecond\n'});
  await call('edit', {path, edits: [{oldText: 'second', newText: 'last'}]});
  t.assert.strictEqual(await readFile(join(cwd, path), 'utf8'), 'first\nlast\n');
  t.assert.match(await call('read', {path}), /first\nlast/v);
  t.assert.strictEqual(await call('bash', {command: 'printf "ok"'}), 'ok');
  t.assert.match(await call('ls', {path: 'nested'}), /\.txt/v);
  t.assert.strictEqual(await call('find', {pattern: '*.txt'}), path);
  t.assert.match(await call('grep', {pattern: 'last', path: 'nested'}), /2:last/v);
  const calls = await readFile(join(cwd, 'calls'), 'utf8');
  t.assert.strictEqual(calls, 'mkdir\nsh\ncat\nsh\ncat\nfile\nbash\nls\nsh\nsh\n');
  // eslint-disable-next-line node-test/no-process-env-mutation -- Simulate a launcher passing a literal tilde.
  process.env.NONO_PROFILE = '~/.config/nono/profiles/pi.json';
  await writeFile(executable, '#!/bin/sh\n[ "$NONO_PROFILE" = "$HOME/.config/nono/profiles/pi.json" ] || exit 1\necho expanded\n');
  t.assert.match(await call('bash', {command: 'true'}), /expanded/v);
  await writeFile(executable, '#!/bin/sh\necho denied >&2\nexit 1\n');
  await t.assert.rejects(call('write', {path, content: 'overwritten'}), /denied/v);
  await t.assert.rejects(call('grep', {pattern: 'last'}), /denied/v);
  t.assert.strictEqual(await readFile(join(cwd, path), 'utf8'), 'first\nlast\n');
  await writeFile(executable, `#!/bin/sh
set -e
shift 4
echo "$1" >> diagnostic-calls
case "$1" in
  mkdir) exit 0 ;;
  nono)
    [ "$2 $3 $4 $5" = 'why --self --json --path' ]
    [ "$7" = '--op' ]
    case "$8" in
      read) echo '{"status":"denied","reason":"path_not_granted","suggested_flag":"--allow /"}' ;;
      write) echo '{"status":"allowed"}' ;;
    esac ;;
  *) echo 'Permission denied' >&2; exit 1 ;;
esac
`);
  await t.assert.rejects(call('read', {path}), /Permission denied[\s\S]*read denied for .*path_not_granted/v);
  await t.assert.rejects(call('write', {path, content: 'blocked'}), /Permission denied[\s\S]*Nono denial unconfirmed/v);
  t.assert.strictEqual(await readFile(join(cwd, 'diagnostic-calls'), 'utf8'), 'cat\nnono\nmkdir\nsh\nnono\n');
});
