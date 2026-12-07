const { spawn } = require('node:child_process')
const path = require('node:path')
const executable = process.platform === 'win32'
  ? require('./prepare-dev-runtime.cjs').prepare()
  : require('electron')
const child = spawn(executable, ['.', ...process.argv.slice(2)], {
  cwd: path.resolve(__dirname, '..'), stdio: 'inherit', windowsHide: true,
})
child.once('error', error => { console.error(error.message); process.exitCode = 1 })
child.once('exit', code => { process.exitCode = code ?? 1 })
