// Developer utility only. No project code is executed by record, check or a plain watch.
'use strict'
const fs = require('node:fs')
const path = require('node:path')
const {createHash, randomUUID} = require('node:crypto')
const {spawnSync} = require('node:child_process')

const usage = `From the project root, use one file per independently generated target:
  node sync.cjs record STATE.json --ui FILE... [--generated FILE...]
  node sync.cjs check STATE.json
  node sync.cjs sync STATE.json -- COMMAND [ARG...]
  node sync.cjs watch STATE.json [-- COMMAND [ARG...]]
Only record verified pairs. COMMAND must regenerate and validate just this target.`
const [mode, file, ...args] = process.argv.slice(2)
const root = fs.realpathSync('.')
const isWatch = mode === 'watch'
function requireThat(ok, reason) {
  if (!ok) throw new Error(reason)
}
function local(name) {
  requireThat(typeof name === 'string' && name && !path.isAbsolute(name), 'Expected a relative file path')
  const absolute = path.resolve(root, name)
  const relative = path.relative(root, absolute).split(path.sep).join('/')
  requireThat(relative && !relative.startsWith('../') && relative !== '..' && !path.isAbsolute(relative) &&
    !relative.split('/').includes('.git'), 'Expected a project file outside .git')
  const parent = fs.realpathSync(path.dirname(absolute))
  requireThat(parent === path.dirname(absolute) && (!fs.existsSync(absolute) ||
    (fs.lstatSync(absolute).isFile() && fs.realpathSync(absolute) === absolute)), 'Use regular files without symlinks: '+relative)
  return relative
}
function snapshot(names) {
  return names.map(name => {
    const key = local(name)
    const hash = createHash('sha256').update(fs.readFileSync(key)).digest('hex')
    return {path:key,hash}
  })
}
function load() {
  const state = JSON.parse(fs.readFileSync(local(file), 'utf8'))
  requireThat(['skelecho-sync-v1','silhouette-sync-v1'].includes(state?.format) && Array.isArray(state.ui) && state.ui.length &&
    Array.isArray(state.generated) && [...state.ui,...state.generated].every(x=>
      typeof x?.path === 'string' && /^[a-f0-9]{64}$/.test(x.hash)), 'Invalid SkelEcho state')
  return state
}
function save(state) {
  const temp = file+'.'+randomUUID()+'.tmp'
  fs.writeFileSync(temp, JSON.stringify(state,null,2)+'\n', {flag:'wx'})
  try { fs.renameSync(temp,file) } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
}
function readPair(ui, generated) {
  const state = {format:'skelecho-sync-v1', ui:snapshot(ui), generated:snapshot(generated)}
  const all = [local(file), ...state.ui.map(x=>x.path), ...state.generated.map(x=>x.path)]
  requireThat(new Set(all).size === all.length, 'State, UI and generated files must be distinct')
  return state
}
function changes(before, after) {
  return before.filter((entry,i)=>entry.hash !== after[i].hash).map(x=>x.path)
}
function main() {
  if (mode === '--help') return console.log(usage)
  requireThat(['record','check','sync','watch'].includes(mode) && file?.endsWith('.json'), usage)
  const key = local(file)
  if (mode === 'record') {
    const split = args.indexOf('--generated')
    requireThat(args[0] === '--ui' && args[1] && (split === -1 || (split > 1 && args[split+1])), usage)
    if (fs.existsSync(key)) load() // Do not overwrite an unrelated JSON file.
    save(readPair(args.slice(1,split < 0 ? undefined : split), split < 0 ? [] : args.slice(split+1)))
    console.log('Recorded verified inputs and outputs:',key)
    return
  }
  const command = args.slice(1)
  requireThat((!args.length && mode !== 'sync') ||
    (mode !== 'check' && args[0] === '--' && command.length), usage)
  const state = load()
  const current = () => readPair(state.ui.map(x=>x.path), state.generated.map(x=>x.path))
  requireThat(!command.length || state.generated.length,'Automatic regeneration needs dedicated --generated files')
  let last
  function poll() {
    requireThat(JSON.stringify(load()) === JSON.stringify(state),'State changed elsewhere. Restart after review.')
    const observed = current()
    const ui = changes(state.ui,observed.ui)
    const generated = changes(state.generated,observed.generated)
    const message = JSON.stringify({ui,generated})
    if (message !== last) console.log(message)
    last = message
    if (!ui.length && !generated.length) return
    if (!command.length) {
      if (!isWatch) process.exitCode = 1
      return
    }
    requireThat(!generated.length,'Output edited separately. Review and record before syncing.')
    // Keep runs serial. A failed or concurrent edit never advances the verified baseline.
    const run = spawnSync(command[0], command.slice(1), {stdio:'inherit',shell:false})
    if (run.error) throw run.error
    requireThat(run.status === 0,'Generator or verification failed. Inspect outputs before retrying.')
    const after = current()
    requireThat(!changes(observed.ui,after.ui).length && JSON.stringify(load()) === JSON.stringify(state),
      'Inputs or state changed during sync. Review the result before retrying.')
    save(after)
    Object.assign(state,after)
    console.log('Synced',key)
  }
  poll()
  if (isWatch) setInterval(()=>{try {poll()} catch(error){fail(error);process.exit(2)}},750)
}
function fail(error) {
  console.error(error.message)
  process.exitCode = 2
}
try { main() } catch(error) { fail(error) }
