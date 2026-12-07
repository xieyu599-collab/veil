const KEY='veil-agent-display-v1'
export function readAgentDisplayCache(){
 try{const value=localStorage.getItem(KEY);if(!value||value.length>16384)return [];const rows=JSON.parse(value);return Array.isArray(rows)?rows.filter(row=>typeof row?.kind==='string'&&/^[a-z0-9._-]{1,100}$/i.test(row.kind)&&row.installed===true).slice(0,64).map(row=>({kind:row.kind,installed:true})):[]}catch{return []}
}
export function saveAgentDisplayCache(agents){
 try{localStorage.setItem(KEY,JSON.stringify(agents.filter(agent=>agent.installed||agent.ready).slice(0,64).map(agent=>({kind:agent.kind,installed:true}))))}catch{/* Optional display-only cache. */}
}
