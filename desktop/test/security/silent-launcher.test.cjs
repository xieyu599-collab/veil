const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
for (const scenario of [{code:0,buildOnly:true,expected:0}, {code:7,buildOnly:true,expected:1}, {code:0,buildOnly:false,expected:1}]) {
  test(`Windows silent launcher handles stderr and exit status ${JSON.stringify(scenario)}`, { skip: process.platform !== 'win32' }, () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'veil-launcher-'))
    try {
      fs.copyFileSync(path.resolve(__dirname, '../../../start-veil.ps1'), path.join(root,'start.ps1'))
      fs.writeFileSync(path.join(root,'npm.cmd'), `@echo off\r\necho Build warning 1>&2\r\nexit /b ${scenario.code}\r\n`)
      const env = {...process.env, LOCALAPPDATA: root, APPDATA: root, VEIL_USER_DATA_DIR: path.join(root, 'profile')}
      const key = Object.keys(env).find(key => key.toLowerCase() === 'path')
      env[key] = `${root};${env[key]}`
      const result = spawnSync('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe', ['-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,'start.ps1'),'-Silent',...(scenario.buildOnly ? ['-BuildOnly'] : [])], {env,windowsHide:true,timeout:30000})
      assert.equal(result.status, scenario.expected, result.stderr?.toString())
      const log = fs.readFileSync(path.join(root,'Veil/logs/dev-build.log'),'utf8')
      assert.match(log,/Build warning/)
      if (scenario.code) assert.match(log,/Frontend build failed \(exit code 7\)/)
      else if (!scenario.buildOnly) assert.match(log,/FAILED at Electron launch: Electron dependencies are missing/)
      else assert.match(log,/Build verification succeeded/)
    } finally { fs.rmSync(root,{recursive:true,force:true}) }
  })
}
