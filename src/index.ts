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
import {execa, ExecaError} from 'execa';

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
      PATH, HOME, TMPDIR, LANG, XDG_CONFIG_HOME, XDG_DATA_HOME, XDG_STATE_HOME, NONO_NETWORK_PROFILE,
      // Environment values supplied by launchers don't get shell tilde expansion.
      NONO_PROFILE: NONO_PROFILE?.startsWith('~/') ? homedir() + NONO_PROFILE.slice(1) : NONO_PROFILE,
    },
    ...(signal && {cancelSignal: signal}),
  });
}

/**
 * Query a fresh sandbox with the same launch options. Pi itself is not inside
 * nono, so running why --self directly on the host would inspect the wrong policy.
 */
async function filesystem(cwd: string, signal: AbortSignal | undefined, path: string, command: string[], options?: {write: true; input?: string}) {
  const exec = session(cwd, signal);
  try {
    const {stdout} = await exec('nono', [...run, ...command], {
      encoding: 'buffer', stripFinalNewline: false,
      ...(options?.input !== undefined && {stdin: 'pipe' as const, input: options.input}),
    });
    return Buffer.from(stdout);
  } catch (error) {
    if (!(error instanceof ExecaError) || signal?.aborted === true || error.isCanceled) {
      throw error;
    }

    const bytes: unknown = error.stderr;
    const stderr = bytes instanceof Uint8Array ? Buffer.from(bytes).toString() : String(bytes);
    if (!/permission denied|operation not permitted|read-only file system|\b(?:eacces|eperm|erofs)\b/iv.test(stderr)) {
      throw error;
    }

    const op = options?.write ? 'write' : 'read';
    let diagnosis = 'Nono denial unconfirmed. Check the original error before suggesting policy changes.';
    try {
      const {stdout} = await exec('nono', [...run, 'nono', 'why', '--self', '--json', '--path', path, '--op', op], {
        timeout: 3000, maxBuffer: 16_384,
      });
      const result: unknown = JSON.parse(stdout);
      if (typeof result === 'object' && result !== null && 'status' in result && result.status === 'denied') {
        const reason = 'reason' in result && typeof result.reason === 'string' && /^[_a-z]{1,80}$/v.test(result.reason) ? ` (${result.reason})` : '';
        diagnosis = `nono why --self: ${op} denied for ${JSON.stringify(path)}${reason}. Ask the user to review only this ${op} permission in their nono profile.`;
      }
    } catch {
      // Diagnostics must never replace the failure or replay the original command.
    }

    throw new Error(`${error.message}\n\n${diagnosis}`, {cause: error});
  }
}

/**
 * Keep paths out of shell syntax and preserve binary data and trailing newlines.
 */
function files(cwd: string, signal?: AbortSignal) {
  let read: {path: string; contents: Uint8Array} | undefined;
  return {
    /**
     * Use the actual read as Pi's access check to avoid a separate sandbox startup.
     */
    async access(path: string) {
      read = {path, contents: await filesystem(cwd, signal, path, ['cat', path])};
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
      const output = await filesystem(cwd, signal, path, ['file', '-Lb', '--mime-type', path]);
      const stdout = output.toString().trimEnd();
      return ['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(stdout) ? stdout : undefined;
    },
    /**
     * Pi calls this before creating a new file, not before editing one.
     */
    async mkdir(path: string) {
      await filesystem(cwd, signal, path, ['mkdir', '-p', path], {write: true});
    },
    /**
     * Redirect inside the sandbox so the host never opens the target for writing.
     */
    async writeFile(path: string, content: string) {
      await filesystem(cwd, signal, path, ['sh', '-c', 'cat > "$1"', 'sh', path], {write: true, input: content});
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
  pi.on('before_agent_start',
    /**
     * Only the selected overrides are sandboxed, not the Pi process or its other tools.
     */
    ({systemPromptOptions}) => {
      const selected = systemPromptOptions.selectedTools ?? pi.getActiveTools();
      const active = ['bash', 'read', 'write', 'edit', 'ls', 'find', 'grep'].filter(name => selected.includes(name));
      if (active.length === 0) {
        return;
      }

      systemPromptOptions.sections.nono = [
        'Only these Pi tools run through nono: ' + active.join(', ') + '. Each operation starts a fresh sandbox. Pi, other extensions and interactive ! commands are not wrapped by this extension.',
        'NONO_PROFILE: ' + JSON.stringify(process.env.NONO_PROFILE ?? '(not set; native defaults)') + '. Do not infer grants from the profile name.',
        'Permission errors alone do not prove a nono denial. For a known path in wrapped bash, use nono why --self --path <path> --op <read|write>.',
        'For network issues, check nono why --self --host <host> separately. Timeouts alone are inconclusive.',
        'On confirmed denial, explain the smallest needed change and ask the user to review a native profile update or select another profile with NONO_PROFILE.',
        'Do not suggest sudo or chmod for nono denials. Never bypass restrictions, change policy or replay failed operations automatically.',
        'Profile file changes apply to new operations. Restart Pi to change its environment, not to refresh file grants.',
      ].join('\n');
    });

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
      const stdout = await filesystem(ctx.cwd, signal, directory, ['ls', '-1Ap', `${directory}/`]);
      return listing(stdout.toString().replace(/\r?\n$/v, ''), limit, '(empty directory)');
    },
  });
  pi.registerTool({
    ...createFindToolDefinition(cwd), defaultActive: false,
    /**
     * Pass the search root as an argument, never as a new nono cwd grant.
     */
    async execute(_id, {path = '.', pattern, limit = 1000}, signal, _update, ctx) {
      const directory = resolve(ctx.cwd, path.replace(/^~(?=\/|$)/v, () => homedir()));
      const stdout = await filesystem(ctx.cwd, signal, directory, [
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
      return listing(stdout.toString().replace(/\r?\n$/v, '').replaceAll(/^\.\//gmv, ''), limit, 'No files found matching pattern');
    },
  });
  pi.registerTool({
    ...createGrepToolDefinition(cwd), defaultActive: false,
    /**
     * Pi's grep operations hook still launches rg on the host. Run the whole search here.
     */
    async execute(_id, {path = '.', pattern, glob, literal, ignoreCase, context, limit = 100}, signal, _update, ctx) {
      const target = path.replace(/^~(?=\/|$)/v, () => homedir());
      const stdout = await filesystem(ctx.cwd, signal, resolve(ctx.cwd, target), [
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
        target,
      ]);
      return listing(stdout.toString().replace(/\r?\n$/v, ''), limit, 'No matches found');
    },
  });
}
