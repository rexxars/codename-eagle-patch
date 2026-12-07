import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {setTimeout as delay} from 'node:timers/promises'

const supervisor = join(import.meta.dirname, 'supervise.sh')
const server = `
  require('node:fs').writeFileSync(process.env.TEST_DIR + '/server.pid', String(process.pid))
  setInterval(() => {}, 1000)
`

async function launch(t, {probe = 'exit 1', env = {}, command = server} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'ce-watchdog-'))
  const check = join(dir, 'healthcheck.sh')
  await writeFile(
    check,
    `count=0
if [ -f "$TEST_DIR/count" ]; then read -r count < "$TEST_DIR/count"; fi
count=$((count + 1))
printf '%s\\n' "$count" > "$TEST_DIR/count"
${probe}
`,
  )
  const child = spawn('/bin/bash', [supervisor, check, process.execPath, '-e', command], {
    detached: true,
    env: {
      ...process.env,
      TEST_DIR: dir,
      CE_WATCHDOG_START_PERIOD: '0',
      CE_WATCHDOG_INTERVAL: '1',
      CE_WATCHDOG_TIMEOUT: '1',
      CE_WATCHDOG_RETRIES: '2',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (data) => (output += data))
  child.stderr.on('data', (data) => (output += data))
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => resolve({code, signal}))
  })
  const closed = new Promise((resolve) => child.once('close', resolve))
  t.after(async () => {
    // Docker kills the remaining processes when its init exits. Do the same
    // for the isolated process group used by each host-side test.
    for (let attempt = 0; ; attempt++) {
      try {
        process.kill(-child.pid, 'SIGKILL')
        break
      } catch (error) {
        if (error.code === 'ESRCH') break
        // macOS can return EPERM for a group containing only unreaped zombies.
        // Retry briefly so real permission errors still fail cleanup.
        if (process.platform !== 'darwin' || error.code !== 'EPERM' || attempt === 50) throw error
        await delay(20)
      }
    }
    await closed
    await rm(dir, {recursive: true, force: true})
  })
  return {
    child,
    dir,
    exited,
    output: () => output,
    count: async () => Number(await readFile(join(dir, 'count'), 'utf8')),
  }
}

test('persistent query failures exit the launcher with an error', {timeout: 10000}, async (t) => {
  const run = await launch(t, {env: {CE_WATCHDOG_RETRIES: '3'}})
  assert.deepEqual(await run.exited, {code: 1, signal: null}, run.output())
  assert.equal(await run.count(), 3)
  assert.match(run.output(), /server unresponsive; exiting for Docker to restart/)
})

test('a successful query resets consecutive failures', {timeout: 10000}, async (t) => {
  const run = await launch(t, {
    probe: 'case "$count" in 2|4) exit 0 ;; *) exit 1 ;; esac',
  })
  assert.deepEqual(await run.exited, {code: 1, signal: null}, run.output())
  assert.equal(await run.count(), 6)
})

test(
  'startup failures are ignored until the first successful query',
  {timeout: 10000},
  async (t) => {
    const run = await launch(t, {
      env: {CE_WATCHDOG_START_PERIOD: '90'},
      probe: 'case "$count" in 3) exit 0 ;; *) exit 1 ;; esac',
    })
    assert.deepEqual(await run.exited, {code: 1, signal: null}, run.output())
    assert.equal(await run.count(), 5)
  },
)

test(
  'a server that never starts is stopped after the grace period',
  {timeout: 10000},
  async (t) => {
    const start = performance.now()
    const run = await launch(t, {
      env: {CE_WATCHDOG_START_PERIOD: '3', CE_WATCHDOG_RETRIES: '1'},
    })
    assert.deepEqual(await run.exited, {code: 1, signal: null}, run.output())
    assert.ok(performance.now() - start >= 2900, 'must allow the startup grace period')
  },
)

test('a stuck probe is bounded by the watchdog timeout', {timeout: 10000}, async (t) => {
  const run = await launch(t, {
    env: {CE_WATCHDOG_RETRIES: '1'},
    probe: "trap '' TERM; sleep 30",
  })
  assert.deepEqual(await run.exited, {code: 1, signal: null}, run.output())
  assert.equal(await run.count(), 1)
})

test('the server exit status is preserved', {timeout: 10000}, async (t) => {
  const run = await launch(t, {command: 'process.exit(7)'})
  assert.deepEqual(await run.exited, {code: 7, signal: null}, run.output())
})

test('a normal stop does not wait for startup grace to expire', {timeout: 10000}, async (t) => {
  const run = await launch(t, {env: {CE_WATCHDOG_START_PERIOD: '90'}})
  for (;;) {
    try {
      await readFile(join(run.dir, 'server.pid'))
      break
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      await delay(20)
    }
  }
  run.child.kill('SIGTERM')
  assert.deepEqual(await run.exited, {code: 143, signal: null}, run.output())
  assert.doesNotMatch(run.output(), /server unresponsive/)
})

test('invalid watchdog settings fail before starting the game', {timeout: 10000}, async (t) => {
  const run = await launch(t, {env: {CE_WATCHDOG_RETRIES: '0'}})
  assert.deepEqual(await run.exited, {code: 2, signal: null}, run.output())
  await assert.rejects(readFile(join(run.dir, 'server.pid')), {code: 'ENOENT'})
  assert.match(run.output(), /CE_WATCHDOG_RETRIES must be an integer/)
})
