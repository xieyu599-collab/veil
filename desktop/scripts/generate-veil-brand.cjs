// Run with Electron. Source geometry is vector-native; PNG/ICO are derived assets.
const {app,BrowserWindow}=require('electron')
const fs=require('node:fs'),path=require('node:path')
const root=path.resolve(__dirname,'../../frontend/public/logos')
const blade='M43 30 Q41 27 47 29 L137 72 Q144 76 147 84 L157 106 Q160 112 152 109 L82 83 Q73 80 68 72Z'
function mark(color){return '<g transform="translate(24 24) scale(.8125)">'+[0,120,240].map(angle=>`<path d="${blade}" fill="${angle===120?'#A89D91':color}" transform="rotate(${angle} 128 128)"/>`).join('')+'</g>'}
const svg=body=>`<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">${body}</svg>`
for(const [suffix,color] of [['','#242321'],['-dark','#F1EBDD']]){
 fs.writeFileSync(path.join(root,`veil-mark${suffix}.svg`),svg(mark(color)))
 fs.writeFileSync(path.join(root,`veil-wordmark${suffix}.svg`),`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 410 128"><g transform="scale(.5)">${mark(color)}</g><text x="142" y="91" font-family="Segoe UI,Arial,sans-serif" font-size="84" font-weight="400" letter-spacing="-3" fill="${color}">Veil</text></svg>`)
}
fs.writeFileSync(path.join(root,'veil-app.svg'),svg(`<rect width="256" height="256" rx="54" fill="#222220"/>${mark('#F1EBDD')}`))
app.disableHardwareAcceleration()
app.whenReady().then(async()=>{
 try{
  const w=new BrowserWindow({show:false,width:256,height:256,useContentSize:true,transparent:true,frame:false,webPreferences:{offscreen:true}})
  const content=fs.readFileSync(path.join(root,'veil-app.svg'),'utf8')
  await w.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(`<style>html,body{margin:0;background:transparent;width:256px;height:256px;overflow:hidden}svg{width:256px;height:256px}</style>${content}`))
  await new Promise(resolve=>setTimeout(resolve,500))
  const image=await w.webContents.capturePage({x:0,y:0,width:256,height:256})
  fs.writeFileSync(path.join(root,'veil-app.png'),image.resize({width:256,height:256}).toPNG())
  for(const size of [16,32,64])fs.writeFileSync(path.join(root,`veil-favicon${size===64?'':`-${size}`}.png`),image.resize({width:size,height:size,quality:'best'}).toPNG())
  app.exit(0)
 }catch(error){console.error(error);app.exit(1)}
})
