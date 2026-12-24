import {Buffer} from 'node:buffer';
import {homedir} from 'node:os';
import {resolve} from 'node:path';
import process from 'node:process';
import {
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  type ExtensionAPI,
  truncateHead,
} from '@earendil-works/pi-coding-agent';
import {execa} from 'execa';

// Non-interactive consent uses the profile's cwd mode, not a blanket write grant.
const run = ['--silent', 'run', '--allow-cwd', '--'];

/**
 * Keep policy selection with nono without handing Pi's credentials to commands.
 * Always start in Pi's cwd, never a model-supplied directory.
 */
function session(cwd: string, signal?: AbortSignal) {
  const {PATH, HOME, TMPDIR, LANG, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, NONO_PROFILE, NONO_NETWORK_PROFILE} = process.env;
  return execa({
    cwd,
    stdin: 'ignore',
    extendEnv: false,
    env: {
      PATH, HOME, TMPDIR, LANG, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, NONO_PROFILE, NONO_NETWORK_PROFILE,
    },
    ...(signal && {cancelSignal: signal}),
  });
}

/**
 * Keep paths out of shell syntax and preserve binary data and trailing newlines.
 */
function files(cwd: string, signal?: AbortSignal) {
  const exec = session(cwd, signal);
  let read: {path: string; contents: Uint8Array} | undefined;
  return {
    /**
     * Use the actual read as Pi's access check to avoid a separate sandbox startup.
     */
    async access(path: string) {
      const {stdout} = await exec('nono', [...run, 'cat', path], {encoding: 'buffer', stripFinalNewline: false});
      read = {path, contents: stdout};
    },
    /**
     * This snapshot belongs only to the current read or edit invocation.
     */
    async readFile(path: string) {
      if (read?.path !== path) {
        throw new Error('File was not opened through nono');
      }

      return Buffer.from(read.contents);
    },
    /**
     * Probe the file under the same policy as the actual read.
     */
    async detectImageMimeType(path: string) {
      const {stdout} = await exec('nono', [...run, 'file', '-Lb', '--mime-type', path]);
      return ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(stdout) ? stdout : undefined;
    },
    /**
     * Pi calls this before creating a new file, not before editing one.
     */
    async mkdir(path: string) {
      await exec('nono', [...run, 'mkdir', '-p', path]);
    },
    /**
     * Redirect inside the sandbox so the host never opens the target for writing.
     */
    async writeFile(path: string, content: string) {
      await exec('nono', [...run, 'sh', '-c', 'cat > "$1"', 'sh', path], {stdin: 'pipe', input: content});
    },
  };
}

/**
 * Keep search and directory output within Pi's normal line and byte limits.
 */
function listing(stdout: string, limit: number, empty: string) {
  const output = truncateHead(stdout, {maxLines: Math.max(1, Math.floor(limit))});
  const text = output.truncated ? `${output.content}\n[Results truncated]` : (stdout.length === 0 ? empty : stdout);
  return {content: [{type: 'text' as const, text}], details: output.truncated ? {truncation: output} : undefined};
}

// Translate only ripgrep's no-match status, not nono startup failures.
const search = 'rg "$@" || { status=$?; [ "$status" = 1 ] || exit "$status"; }';
const filters = ['--hidden', '--glob', '!**/.git/**', '--glob', '!**/node_modules/**'];

/**
 * Override built-ins without activating optional tools or changing Pi's tool selection.
 */
export default function nonoTools(pi: ExtensionAPI) {
  const cwd = process.cwd();
  pi.registerTool({
    ...createBashToolDefinition(cwd, {
      exposeSessionEnvironment: false,
      operations: {
        /**
         * Stream both pipes to Pi so its native progress and truncation still work.
         */
        async exec(command, directory, {onData, signal, timeout}) {
          const child = session(directory, signal)('nono', [...run, 'bash', '-c', command], {
            stdin: 'ignore', buffer: false, reject: false,
            ...(timeout !== undefined && {timeout: timeout * 1000}),
          });
          child.stdout?.on('data', onData);
          child.stderr?.on('data', onData);
          const result = await child;
          if (result.isCanceled) {
            throw new Error('aborted');
          }

          if (result.timedOut) {
            throw new Error(`timeout:${String(timeout)}`);
          }

          if (result.exitCode === undefined) {
            throw new Error(result.shortMessage);
          }

          return {exitCode: result.exitCode};
        },
      },
    }),
    defaultActive: false,
  });

  pi.registerTool({
    ...createReadToolDefinition(cwd), defaultActive: false,
    /**
     * Bind subprocess cancellation to this call only.
     */
    async execute(id, args, signal, update, ctx) {
      return createReadToolDefinition(ctx.cwd, {operations: files(ctx.cwd, signal)}).execute(id, args, signal, update, ctx);
    },
  });
  pi.registerTool({
    ...createWriteToolDefinition(cwd), defaultActive: false,
    /**
     * Retain Pi's per-file mutation queue.
     */
    async execute(id, args, signal, update, ctx) {
      return createWriteToolDefinition(ctx.cwd, {operations: files(ctx.cwd, signal)}).execute(id, args, signal, update, ctx);
    },
  });
  const edit = createEditToolDefinition(cwd);
  pi.registerTool({
    ...edit, defaultActive: false,
    /**
     * Pi's speculative diff reads the host file. Show only the actual edit result.
     */
    renderCall(args, theme, context) {
      return edit.renderCall!(args, theme, {...context, argsComplete: false});
    },
    /**
     * Pi handles matching and diffing, while nono controls both filesystem operations.
     */
    async execute(id, args, signal, update, ctx) {
      return createEditToolDefinition(ctx.cwd, {operations: files(ctx.cwd, signal)}).execute(id, args, signal, update, ctx);
    },
  });

  pi.registerTool({
    ...createLsToolDefinition(cwd), defaultActive: false,
    /**
     * One listing avoids spawning a sandbox per directory entry for Pi's stat calls.
     */
    async execute(_id, {path = '.', limit = 500}, signal, _update, ctx) {
      const directory = resolve(ctx.cwd, path.replace(/^~(?=\/|$)/v, () => homedir()));
      const {stdout} = await session(ctx.cwd, signal)('nono', [...run, 'ls', '-1Ap', `${directory}/`]);
      return listing(stdout, limit, '(empty directory)');
    },
  });
  pi.registerTool({
    ...createFindToolDefinition(cwd), defaultActive: false,
    /**
     * Pass the search root as an argument, never as a new nono cwd grant.
     */
    async execute(_id, {path = '.', pattern, limit = 1000}, signal, _update, ctx) {
      const directory = resolve(ctx.cwd, path.replace(/^~(?=\/|$)/v, () => homedir()));
      const {stdout} = await session(ctx.cwd, signal)('nono', [
        ...run,
        'sh',
        '-c',
        `cd "$1" || exit 2; shift; ${search}`,
        'sh',
        directory,
        '--files',
        '--glob',
        pattern,
        ...filters,
        '--',
        '.',
      ]);
      return listing(stdout.replaceAll(/^\.\//gmv, ''), limit, 'No files found matching pattern');
    },
  });
  pi.registerTool({
    ...createGrepToolDefinition(cwd), defaultActive: false,
    /**
     * Pi's grep operations hook still launches rg on the host. Run the whole search here.
     */
    async execute(_id, {path = '.', pattern, glob, literal, ignoreCase, context, limit = 100}, signal, _update, ctx) {
      const {stdout} = await session(ctx.cwd, signal)('nono', [
        ...run,
        'sh',
        '-c',
        search,
        'sh',
        ...filters,
        '--line-number',
        '--with-filename',
        '--color=never',
        ...(glob === undefined ? [] : ['--glob', glob]),
        ...(literal ? ['-F'] : []),
        ...(ignoreCase ? ['-i'] : []),
        ...(context === undefined ? [] : ['-C', String(context)]),
        '--',
        pattern,
        path.replace(/^~(?=\/|$)/v, () => homedir()),
      ]);
      return listing(stdout, limit, 'No matches found');
    },
  });
}
